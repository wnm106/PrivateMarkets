-- Accounting: the figures a consolidated view of a fund and the entities it
-- holds is worked out from (docs/FUND_ACCOUNTING.md, section 3).
--
--   accounting_consolidation   a book and every entity under it through
--                              holdings in force, any number of levels down:
--                              each entity's balances by account at a day and
--                              their movement in a period, and each holding
--                              with what the holder has booked for it by
--                              account. Read-only; it books nothing.
--
-- Which entities are consolidated, what is eliminated and what belongs to
-- outside owners is worked out from this by one interpreter
-- (fund-accounting/consolidation.ts). Names are read by the caller through the
-- shared record readers. Safe to run again.

CREATE OR REPLACE FUNCTION public.accounting_consolidation(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_family UUID[];
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    -- Down only: what the book holds, and what those hold. A loop cannot be saved, and UNION ends one if read.
    WITH RECURSIVE family(id) AS (
        SELECT p_book_id
        UNION
        SELECT h.investee_book_id FROM family f JOIN accounting.holdings_in_force(v_client) h ON h.holder_book_id = f.id
    )
    SELECT array_agg(id) INTO v_family FROM family;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to, 'bookId', p_book_id,
        'entities', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', f.id,
                'canSee', accounting.can_read(f.id),
                'keptHere', EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = f.id AND c.basis_code = p_basis_code AND c.position_id IS NULL),
                'lockedThrough', CASE WHEN accounting.can_read(f.id) THEN accounting.locked_through(f.id, p_basis_code) END,
                -- Balances from the live journal: every line to the end day, and the lines of the period.
                'balances', CASE WHEN accounting.can_read(f.id) THEN COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'name', COALESCE(b.name, b.account_code), 'type', b.account_type, 'closing', b.closing, 'movement', b.movement) ORDER BY b.account_code)
                    FROM (
                        SELECT jl.account_code, MIN(c.name) AS name, MIN(c.account_type) AS account_type, SUM(jl.amount) AS closing,
                               COALESCE(SUM(jl.amount) FILTER (WHERE COALESCE(e.adjusts_date, e.accounting_date) >= p_from), 0) AS movement
                        FROM accounting.journal_entries e
                        JOIN accounting.journal_lines jl ON jl.entry_id = e.id
                        LEFT JOIN LATERAL (
                            SELECT a.name, a.account_type FROM accounting.accounts a
                            WHERE a.code = jl.account_code AND (a.client_id IS NULL OR a.client_id = v_client) ORDER BY a.client_id NULLS LAST LIMIT 1
                        ) c ON TRUE
                        WHERE e.book_id = f.id AND e.basis_code = p_basis_code AND e.as_known_run IS NULL AND e.accounting_date <= p_to
                        GROUP BY jl.account_code
                    ) b
                    WHERE b.closing <> 0 OR b.movement <> 0
                ), '[]'::JSONB) END
            ) ORDER BY f.id)
            FROM unnest(v_family) f(id)
        ), '[]'::JSONB),
        'holdings', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'holderId', h.holder_book_id, 'investeeId', h.investee_book_id, 'method', h.method, 'share', h.share,
                -- What the holder's pickups have booked for this investee, by the account each line went to.
                'booked', CASE WHEN accounting.can_read(h.holder_book_id) THEN COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('role', k.role, 'account', k.account, 'closing', k.closing, 'movement', k.movement) ORDER BY k.role)
                    FROM (
                        SELECT l ->> 'role' AS role,
                               COALESCE(accounting.role_account(v_client, h.holder_book_id, l ->> 'role'), l ->> 'role') AS account,
                               SUM((l ->> 'amount')::NUMERIC) AS closing,
                               COALESCE(SUM((l ->> 'amount')::NUMERIC) FILTER (WHERE e.effective_date >= p_from), 0) AS movement
                        FROM accounting.events e CROSS JOIN LATERAL jsonb_array_elements(e.detail -> 'lines') l
                        WHERE e.book_id = h.holder_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT
                          AND e.superseded_at IS NULL AND e.status = 'ACTIVE' AND e.effective_date <= p_to
                        GROUP BY l ->> 'role'
                    ) k
                ), '[]'::JSONB) END
            ) ORDER BY h.holder_book_id, h.investee_book_id)
            FROM accounting.holdings_in_force(v_client) h
            WHERE h.holder_book_id = ANY (v_family)
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE) IS
    'A book and every entity under it through holdings in force, for a consolidated view of a period: each entity with whether the reader can see it, whether its books are kept here on the basis, the day it is locked through, and its balances by account (closing to the end day, movement in the period; debits positive); and each holding with its method, share and what the holder''s pickups have booked for it by account. Balances of an entity the reader cannot see are null. Read-only.';
REVOKE ALL ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE) TO authenticated;
