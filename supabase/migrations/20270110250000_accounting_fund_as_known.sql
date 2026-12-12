-- Fund accounting read as known at an earlier time (docs/INVESTMENT_ACCOUNTING.md, "As Of and Known").
--
-- A book read at a past Known reads its ledger from an as-known run (p_run_id), worked out from what was
-- on record at the run's knowledge instant. The fund-level reads beside it ignored that: the owners'
-- classes, interests and capital events, the fees and carry terms and accruals, the kept allocations,
-- the structure and consolidation, and the administrator's side were read as they stand now, and their
-- ledger balances from the live books. Each now takes p_run_id like the ledger readers: with a run, every
-- record is read as it was on record at the run's knowledge instant (set_at / recorded_at by then, and not
-- superseded by then) and every ledger balance from that run; another entity's balances come from its own
-- as-known run for the same instant, and an entity with none yet says so (knownRunMissing) so the caller
-- can ask for it. With none, the live books, as before.
--
-- Ledger balances count each entry on the day it belongs to (accounting.entry_day), as the roll-forward
-- does: a prior-day adjustment booked after As Of for a day on or before it is in the books As Of then.
--
-- Schema and functions only; no records. Safe to run again.

-- ---------------------------------------------------------------------------
-- 1. Reading a record as known at an instant ('infinity' is now).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.alive_at(p_recorded_at TIMESTAMPTZ, p_superseded_at TIMESTAMPTZ, p_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
    SELECT p_recorded_at <= p_at AND (p_superseded_at IS NULL OR p_superseded_at > p_at);
$$;
COMMENT ON FUNCTION accounting.alive_at(TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) IS
    'Whether a versioned row was the current version at an instant: recorded by then and not yet superseded. With infinity, the current version now.';

-- The instant a read is as known at: the as-known run's, else now (infinity).
CREATE OR REPLACE FUNCTION accounting.read_at(p_run_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE((SELECT r.knowledge_at FROM accounting.runs r WHERE r.id = p_run_id AND r.kind = 'AS_KNOWN'), 'infinity'::TIMESTAMPTZ);
$$;

-- Another book's as-known run for the same instant, if one has been worked out (null for the live books).
CREATE OR REPLACE FUNCTION accounting.run_at(p_book_id UUID, p_basis_code TEXT, p_at TIMESTAMPTZ)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT CASE WHEN p_at = 'infinity'::TIMESTAMPTZ THEN NULL ELSE (
        SELECT r.id FROM accounting.runs r
        WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'AS_KNOWN' AND r.knowledge_at = p_at
        ORDER BY r.finished_at DESC LIMIT 1) END;
$$;

CREATE OR REPLACE FUNCTION accounting.fund_part_keepers_at(p_book_id UUID, p_at TIMESTAMPTZ)
RETURNS TABLE (part TEXT, kept_by TEXT, starts_on DATE)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT p.part,
           COALESCE(s.kept_by, CASE WHEN p.part IN ('INVESTMENTS', 'CASH') THEN 'OURS' ELSE 'OFF' END),
           s.starts_on
    FROM unnest(ARRAY['INVESTMENTS', 'CASH', 'CAPITAL', 'FEES', 'ALLOCATION', 'CARRY']) WITH ORDINALITY p(part, n)
    LEFT JOIN LATERAL (
        SELECT f.kept_by, f.starts_on FROM accounting.fund_parts f
        WHERE f.book_id = p_book_id AND f.part = p.part AND f.set_at <= p_at ORDER BY f.set_at DESC LIMIT 1
    ) s ON TRUE
    ORDER BY p.n;
$$;

CREATE OR REPLACE FUNCTION accounting.fund_classes_at(p_book_id UUID, p_at TIMESTAMPTZ)
RETURNS SETOF accounting.fund_classes
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT DISTINCT ON (code) * FROM accounting.fund_classes WHERE book_id = p_book_id AND set_at <= p_at ORDER BY code, set_at DESC;
$$;

CREATE OR REPLACE FUNCTION accounting.interests_at(p_book_id UUID, p_at TIMESTAMPTZ)
RETURNS SETOF accounting.interests
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT DISTINCT ON (code) * FROM accounting.interests WHERE book_id = p_book_id AND set_at <= p_at ORDER BY code, set_at DESC;
$$;

CREATE OR REPLACE FUNCTION accounting.holdings_in_force_at(p_client_id UUID, p_at TIMESTAMPTZ)
RETURNS SETOF accounting.holdings
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT h.* FROM (
        SELECT DISTINCT ON (holder_book_id, investee_book_id) * FROM accounting.holdings
        WHERE client_id = p_client_id AND set_at <= p_at ORDER BY holder_book_id, investee_book_id, set_at DESC
    ) h WHERE h.method <> 'ENDED';
$$;

REVOKE ALL ON FUNCTION accounting.alive_at(TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.read_at(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.run_at(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.fund_part_keepers_at(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.fund_classes_at(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.interests_at(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.holdings_in_force_at(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. An entity's net assets and result for a period, from the live books or one as-known run.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.investee_figures_at(p_client_id UUID, p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    WITH chart AS (
        SELECT DISTINCT ON (code) code, name, account_type FROM accounting.accounts
        WHERE (client_id IS NULL OR client_id = p_client_id) ORDER BY code, client_id NULLS LAST
    ), l AS (
        SELECT accounting.entry_day(e.accounting_date, e.adjusts_date) AS day, jl.account_code, jl.amount, c.name, c.account_type
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines jl ON jl.entry_id = e.id
        LEFT JOIN chart c ON c.code = jl.account_code
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, p_run_id) AND accounting.entry_day(e.accounting_date, e.adjusts_date) <= p_to
    )
    SELECT jsonb_build_object(
        'openingNetAssets', COALESCE((SELECT SUM(amount) FROM l WHERE account_type IN ('ASSET', 'LIABILITY') AND day < p_from), 0),
        'closingNetAssets', COALESCE((SELECT SUM(amount) FROM l WHERE account_type IN ('ASSET', 'LIABILITY')), 0),
        -- Equity is a credit: what owners put in less what they took out is its movement with the sign turned.
        'capital', COALESCE((SELECT -SUM(amount) FROM l WHERE account_type = 'EQUITY' AND day >= p_from), 0),
        'result', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', account_code, 'name', COALESCE(name, account_code), 'type', account_type, 'amount', -total) ORDER BY account_code)
            FROM (SELECT account_code, MIN(name) AS name, MIN(account_type) AS account_type, SUM(amount) AS total FROM l
                  WHERE account_type IN ('INCOME', 'EXPENSE') AND day >= p_from GROUP BY account_code HAVING SUM(amount) <> 0) r
        ), '[]'::JSONB),
        'lockedThrough', CASE WHEN p_run_id IS NULL THEN accounting.locked_through(p_book_id, p_basis_code)
                            ELSE (SELECT r.locked_through FROM accounting.runs r WHERE r.id = p_run_id) END
    );
$$;
REVOKE ALL ON FUNCTION accounting.investee_figures_at(UUID, UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon, authenticated;

-- The live books, as before (callers that act now).
CREATE OR REPLACE FUNCTION accounting.investee_figures(p_client_id UUID, p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.investee_figures_at(p_client_id, p_book_id, p_basis_code, p_from, p_to, NULL);
$$;
REVOKE ALL ON FUNCTION accounting.investee_figures(UUID, UUID, TEXT, DATE, DATE) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The fund-level reads, each with p_run_id.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.accounting_capital(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_capital(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_run UUID := (accounting.known_run(p_book_id, p_basis_code, p_run_id)).id;
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id) AND v_run IS NULL,
        'keptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers_at(p_book_id, v_at) k WHERE k.part = 'CAPITAL'),
        'classes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', c.code, 'name', c.name, 'measure', c.measure, 'feeRate', c.fee_rate, 'feeBase', c.fee_base,
                                                'carry', c.carry, 'investments', c.investments, 'status', c.status) ORDER BY c.code)
            FROM accounting.fund_classes_at(p_book_id, v_at) c
        ), '[]'::JSONB),
        'interests', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', i.code, 'ownerId', i.owner_id, 'ownerName', i.owner_name, 'ownerKind', i.owner_kind, 'classCode', i.class_code,
                                                'feeOverride', i.fee_override, 'feeRate', i.fee_rate, 'excused', i.excused, 'admittedOn', i.admitted_on,
                                                'note', i.note, 'status', i.status) ORDER BY i.code)
            FROM accounting.interests_at(p_book_id, v_at) i
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('key', e.event_key, 'version', e.version, 'kind', e.kind, 'date', e.effective_date, 'amount', e.amount,
                                                'lines', e.lines, 'detail', e.detail, 'posts', e.posts, 'status', e.status, 'recordedAt', e.recorded_at)
                             ORDER BY e.effective_date, e.recorded_at)
            FROM accounting.capital_events e
            WHERE e.book_id = p_book_id AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.effective_date <= p_to
        ), '[]'::JSONB),
        -- What the ledger holds on the accounts the subledger must agree to, on this basis, to the day.
        'ledger', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('role', r.role, 'account', r.account, 'balance', COALESCE((
                SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND accounting.in_books(je.as_known_run, v_run) AND accounting.entry_day(je.accounting_date, je.adjusts_date) <= p_to AND jl.account_code = r.account
            ), 0)) ORDER BY r.n)
            FROM (SELECT x.role, x.n, accounting.role_account(v_client, p_book_id, x.role) AS account
                  FROM unnest(ARRAY['CALL_RECEIVABLE', 'CONTRIBUTED_CAPITAL', 'CAPITAL_DISTRIBUTIONS', 'DISTRIBUTION_PAYABLE', 'MANAGEMENT_FEE_EXPENSE']) WITH ORDINALITY x(role, n)) r
        ), '[]'::JSONB),
        'figures', accounting.investee_figures_at(v_client, p_book_id, p_basis_code, p_from, p_to, v_run)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE, UUID) IS
    'A book''s owners to a day: its classes and interests, every live capital event to the day with its lines by interest, the ledger balance of each account the owners'' subledger must agree to on the basis, and the book''s net assets and result by account for the period. With p_run_id (an as-known run of the book), as known at the run''s knowledge instant and from that run''s ledger.';
REVOKE ALL ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE, UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_fees_and_carry(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_run UUID := (accounting.known_run(p_book_id, p_basis_code, p_run_id)).id;
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id) AND v_run IS NULL,
        'feesKeptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers_at(p_book_id, v_at) k WHERE k.part = 'FEES'),
        'carryKeptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers_at(p_book_id, v_at) k WHERE k.part = 'CARRY'),
        'terms', (SELECT jsonb_build_object('carryRate', t.carry_rate, 'preferredRate', t.preferred_rate, 'compounding', t.compounding, 'catchUpShare', t.catch_up_share, 'note', t.note, 'setAt', t.set_at)
                  FROM accounting.carry_terms t WHERE t.book_id = p_book_id AND t.set_at <= v_at ORDER BY t.set_at DESC LIMIT 1),
        -- Every live accrual event to the day: carry adds up to what is accrued; the fee is by period.
        'accruals', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('kind', e.source_id, 'periodEnd', e.effective_date, 'from', e.detail ->> 'from',
                                                'amount', (e.detail #>> '{lines,0,amount}')::NUMERIC, 'version', e.version, 'bookedAt', e.recorded_at) ORDER BY e.effective_date DESC, e.source_id)
            FROM accounting.events e
            WHERE e.book_id = p_book_id AND e.source_kind = 'FUND_ACCRUAL' AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.status = 'ACTIVE' AND e.effective_date <= p_to
        ), '[]'::JSONB),
        'ledger', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('role', r.role, 'account', r.account,
                'balance', COALESCE((SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                    WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND accounting.in_books(je.as_known_run, v_run) AND accounting.entry_day(je.accounting_date, je.adjusts_date) <= p_to AND jl.account_code = r.account), 0),
                'period', COALESCE((SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                    WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND accounting.in_books(je.as_known_run, v_run) AND accounting.entry_day(je.accounting_date, je.adjusts_date) <= p_to
                      AND accounting.entry_day(je.accounting_date, je.adjusts_date) >= p_from AND jl.account_code = r.account), 0)) ORDER BY r.n)
            FROM (SELECT x.role, x.n, accounting.role_account(v_client, p_book_id, x.role) AS account
                  FROM unnest(ARRAY['MANAGEMENT_FEE_EXPENSE', 'MANAGEMENT_FEE_PAYABLE', 'CARRY_EXPENSE', 'CARRY_PAYABLE']) WITH ORDINALITY x(role, n)) r
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE, UUID) IS
    'A fund''s fees and carry to a day: who keeps those parts of its books, its waterfall terms, each management fee and carry accrual booked, and the ledger balance and period movement of the fee and carry expense and payable accounts on the basis. With p_run_id (an as-known run of the book), as known at the run''s knowledge instant and from that run''s ledger.';
REVOKE ALL ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE, UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.accounting_owner_allocations(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_owner_allocations(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_run UUID := (accounting.known_run(p_book_id, p_basis_code, p_run_id)).id;
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
    v_client UUID := accounting.client_of(p_book_id);
    v_last DATE;
    v_open DATE;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    SELECT MAX(a.period_end) INTO v_last FROM accounting.owner_allocations a
    WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND accounting.alive_at(a.recorded_at, a.superseded_at, v_at) AND a.status = 'ACTIVE' AND a.period_end <= p_to;
    v_open := GREATEST(p_from, COALESCE(v_last + 1, p_from));
    RETURN jsonb_build_object(
        'lockedThrough', CASE WHEN v_run IS NULL THEN accounting.locked_through(p_book_id, p_basis_code) ELSE accounting.locked_through_at(p_book_id, p_basis_code, v_at) END,
        'keptThrough', v_last,
        'openFrom', v_open,
        -- The ledger's figures for the stretch of the period no allocation is kept for yet.
        'openFigures', CASE WHEN v_open <= p_to THEN accounting.investee_figures_at(v_client, p_book_id, p_basis_code, v_open, p_to, v_run) END,
        'kept', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('from', a.period_from, 'periodEnd', a.period_end, 'version', a.version, 'total', a.total, 'lines', a.lines,
                                                'keptAt', a.recorded_at, 'by', a.detail ->> 'recordedByName') ORDER BY a.period_end)
            FROM accounting.owner_allocations a
            WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND accounting.alive_at(a.recorded_at, a.superseded_at, v_at) AND a.status = 'ACTIVE' AND a.period_end <= p_to
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE, UUID) IS
    'A fund''s kept allocations on a basis to a day: each period kept with its lines by interest and class of income, the day they are kept through, the first day of the period not yet kept (openFrom) and the ledger''s net assets and result by account from that day to the end day. With p_run_id (an as-known run of the book), as known at the run''s knowledge instant and from that run''s ledger.';
REVOKE ALL ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE, UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.accounting_structure(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_structure(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_run UUID := (accounting.known_run(p_book_id, p_basis_code, p_run_id)).id;
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id) AND v_run IS NULL,
        'investmentAccount', accounting.role_account(v_client, p_book_id, 'AFFILIATE_INVESTMENT'),
        'holds', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'investeeId', h.investee_book_id, 'method', h.method, 'share', h.share, 'startsOn', h.starts_on, 'note', h.note,
                'canSee', accounting.can_read(h.investee_book_id),
                'keptHere', EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = h.investee_book_id AND c.basis_code = p_basis_code AND c.position_id IS NULL AND c.set_at <= v_at),
                'knownRunMissing', v_run IS NOT NULL AND accounting.can_read(h.investee_book_id) AND accounting.run_at(h.investee_book_id, p_basis_code, v_at) IS NULL,
                'figures', CASE WHEN accounting.can_read(h.investee_book_id) AND (v_run IS NULL OR accounting.run_at(h.investee_book_id, p_basis_code, v_at) IS NOT NULL)
                            THEN accounting.investee_figures_at(v_client, h.investee_book_id, p_basis_code, p_from, p_to, accounting.run_at(h.investee_book_id, p_basis_code, v_at)) END,
                -- What the holder has booked for this investee so far: its carrying amount and each pickup.
                'carrying', COALESCE((
                    SELECT SUM((l ->> 'amount')::NUMERIC) FROM accounting.events e CROSS JOIN LATERAL jsonb_array_elements(e.detail -> 'lines') l
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at)
                      AND e.status = 'ACTIVE' AND e.effective_date <= p_to AND l ->> 'role' = 'AFFILIATE_INVESTMENT'
                ), 0),
                'carryingBefore', COALESCE((
                    SELECT SUM((l ->> 'amount')::NUMERIC) FROM accounting.events e CROSS JOIN LATERAL jsonb_array_elements(e.detail -> 'lines') l
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at)
                      AND e.status = 'ACTIVE' AND e.effective_date < p_from AND l ->> 'role' = 'AFFILIATE_INVESTMENT'
                ), 0),
                'pickups', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('periodEnd', e.effective_date, 'from', e.detail ->> 'from', 'method', e.detail ->> 'method', 'amount', e.amount, 'version', e.version, 'bookedAt', e.recorded_at) ORDER BY e.effective_date DESC)
                    FROM accounting.events e
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.status = 'ACTIVE'
                ), '[]'::JSONB)
            ) ORDER BY h.share DESC, h.investee_book_id)
            FROM accounting.holdings_in_force_at(v_client, v_at) h
            WHERE h.holder_book_id = p_book_id
        ), '[]'::JSONB),
        'heldBy', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('holderId', h.holder_book_id, 'canSee', accounting.can_read(h.holder_book_id),
                                                'method', h.method, 'share', h.share, 'startsOn', h.starts_on) ORDER BY h.share DESC, h.holder_book_id)
            FROM accounting.holdings_in_force_at(v_client, v_at) h
            WHERE h.investee_book_id = p_book_id
        ), '[]'::JSONB),
        -- The books of the client the reader can see, to choose an investee from. Names are read by the caller through the shared record readers.
        'entities', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', b.book_id) ORDER BY b.book_id)
            FROM (SELECT DISTINCT book_id FROM accounting.coverage WHERE client_id = v_client AND position_id IS NULL) b
            WHERE b.book_id <> p_book_id AND accounting.can_read(b.book_id)
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE, UUID) IS
    'A book''s place in the fund structure for a period on a basis: the entities it holds (share, method, each investee''s net assets at both ends, owners'' capital movement, result by account and lock day, and what has been picked up), the entities that hold it, and the books a holding can name. With p_run_id (an as-known run of the book), as known at the run''s knowledge instant: each entity''s balances from its own as-known run for that instant, and knownRunMissing on an entity that has none yet.';
REVOKE ALL ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE, UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.accounting_consolidation(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_consolidation(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_run UUID := (accounting.known_run(p_book_id, p_basis_code, p_run_id)).id;
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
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
        SELECT h.investee_book_id FROM family f JOIN accounting.holdings_in_force_at(v_client, v_at) h ON h.holder_book_id = f.id
    )
    SELECT array_agg(id) INTO v_family FROM family;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to, 'bookId', p_book_id,
        'entities', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', f.id,
                'canSee', accounting.can_read(f.id),
                'keptHere', EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = f.id AND c.basis_code = p_basis_code AND c.position_id IS NULL AND c.set_at <= v_at),
                'knownRunMissing', v_run IS NOT NULL AND accounting.can_read(f.id) AND (f.id <> p_book_id) AND accounting.run_at(f.id, p_basis_code, v_at) IS NULL,
                'lockedThrough', CASE WHEN accounting.can_read(f.id) THEN CASE WHEN v_run IS NULL THEN accounting.locked_through(f.id, p_basis_code) ELSE accounting.locked_through_at(f.id, p_basis_code, v_at) END END,
                -- Balances from the books read (live, or each entity's as-known run): every line to the end day, and the lines of the period.
                'balances', CASE WHEN accounting.can_read(f.id) AND (v_run IS NULL OR f.id = p_book_id OR accounting.run_at(f.id, p_basis_code, v_at) IS NOT NULL) THEN COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'name', COALESCE(b.name, b.account_code), 'type', b.account_type, 'closing', b.closing, 'movement', b.movement) ORDER BY b.account_code)
                    FROM (
                        SELECT jl.account_code, MIN(c.name) AS name, MIN(c.account_type) AS account_type, SUM(jl.amount) AS closing,
                               COALESCE(SUM(jl.amount) FILTER (WHERE accounting.entry_day(e.accounting_date, e.adjusts_date) >= p_from), 0) AS movement
                        FROM accounting.journal_entries e
                        JOIN accounting.journal_lines jl ON jl.entry_id = e.id
                        LEFT JOIN LATERAL (
                            SELECT a.name, a.account_type FROM accounting.accounts a
                            WHERE a.code = jl.account_code AND (a.client_id IS NULL OR a.client_id = v_client) ORDER BY a.client_id NULLS LAST LIMIT 1
                        ) c ON TRUE
                        WHERE e.book_id = f.id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, CASE WHEN f.id = p_book_id THEN v_run ELSE accounting.run_at(f.id, p_basis_code, v_at) END)
                          AND accounting.entry_day(e.accounting_date, e.adjusts_date) <= p_to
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
                          AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.status = 'ACTIVE' AND e.effective_date <= p_to
                        GROUP BY l ->> 'role'
                    ) k
                ), '[]'::JSONB) END
            ) ORDER BY h.holder_book_id, h.investee_book_id)
            FROM accounting.holdings_in_force_at(v_client, v_at) h
            WHERE h.holder_book_id = ANY (v_family)
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE, UUID) IS
    'A book and every entity under it through holdings in force, for a consolidated view of a period: each entity with whether the reader can see it, whether its books are kept here on the basis, the day it is locked through, and its balances by account (closing to the end day, movement in the period; debits positive); and each holding with its method, share and what the holder''s pickups have booked for it by account. Balances of an entity the reader cannot see are null. Read-only. With p_run_id (an as-known run of the book), as known at the run''s knowledge instant: each entity''s balances from its own as-known run for that instant, and knownRunMissing on an entity that has none yet.';
REVOKE ALL ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_consolidation(UUID, TEXT, DATE, DATE, UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.accounting_admin_book(UUID, DATE, INTEGER);
CREATE OR REPLACE FUNCTION public.accounting_admin_book(p_book_id UUID, p_to DATE DEFAULT NULL, p_entries INTEGER DEFAULT 100, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_at TIMESTAMPTZ := accounting.read_at(p_run_id);
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.runs r WHERE r.id = p_run_id AND r.kind = 'AS_KNOWN' AND r.book_id = p_book_id) THEN
        RAISE EXCEPTION 'There is no such run of the books as known at an earlier time. It may have been pruned; ask again.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'to', v_to,
        'canManage', accounting.can_manage(p_book_id) AND p_run_id IS NULL,
        'clearingAccount', accounting.role_account(v_client, NULL, 'ADMIN_CLEARING'),
        'parts', (SELECT jsonb_agg(jsonb_build_object('part', k.part, 'keptBy', k.kept_by, 'startsOn', k.starts_on)) FROM accounting.fund_part_keepers_at(p_book_id, v_at) k),
        -- Every account of the chart that takes postings, with its part and who keeps it, and what the administrator's journals to the day add up to on it.
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', a.code, 'name', a.name, 'type', a.account_type, 'part', a.fund_part, 'keptBy', k.kept_by,
                                                'adminBalance', COALESCE(b.balance, 0), 'adminLines', COALESCE(b.lines, 0)) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = v_client) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
            JOIN accounting.fund_part_keepers_at(p_book_id, v_at) k ON k.part = a.fund_part
            LEFT JOIN (
                SELECT l ->> 'account' AS account, SUM((l ->> 'amount')::NUMERIC) AS balance, COUNT(*) AS lines
                FROM accounting.admin_entries e CROSS JOIN LATERAL jsonb_array_elements(e.lines) l
                WHERE e.book_id = p_book_id AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.effective_date <= v_to
                GROUP BY 1
            ) b ON b.account = a.code
            WHERE NOT a.is_header
        ), '[]'::JSONB),
        'entryCount', (SELECT COUNT(*) FROM accounting.admin_entries e WHERE e.book_id = p_book_id AND accounting.alive_at(e.recorded_at, e.superseded_at, v_at) AND e.effective_date <= v_to),
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('ref', e.entry_ref, 'date', e.effective_date, 'description', e.description, 'version', e.version,
                                                'postedDebits', e.posted_debits, 'recordedAt', e.recorded_at, 'lines', e.lines) ORDER BY e.effective_date DESC, e.entry_ref)
            FROM (
                SELECT * FROM accounting.admin_entries x
                WHERE x.book_id = p_book_id AND accounting.alive_at(x.recorded_at, x.superseded_at, v_at) AND x.effective_date <= v_to
                ORDER BY x.effective_date DESC, x.entry_ref LIMIT GREATEST(1, LEAST(COALESCE(p_entries, 100), 1000))
            ) e
        ), '[]'::JSONB),
        'loads', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', d.id, 'file', d.file_name, 'entries', d.entries, 'new', d.entries_new, 'changed', d.entries_changed, 'same', d.entries_same,
                                                'firstDate', d.first_date, 'lastDate', d.last_date, 'loadedAt', d.loaded_at, 'loadedByName', p.display_name) ORDER BY d.loaded_at DESC)
            FROM (SELECT * FROM accounting.admin_loads x WHERE x.book_id = p_book_id AND x.loaded_at <= v_at ORDER BY x.loaded_at DESC LIMIT 20) d
            LEFT JOIN tenancy.profiles p ON p.id = d.loaded_by
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('adminAccount', m.admin_account, 'account', m.account_code, 'thisBookOnly', m.book_id IS NOT NULL) ORDER BY m.admin_account)
            FROM (
                SELECT DISTINCT ON (admin_account) * FROM accounting.admin_account_map
                WHERE client_id = v_client AND (book_id = p_book_id OR book_id IS NULL)
                ORDER BY admin_account, (book_id IS NOT NULL) DESC
            ) m
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER, UUID) IS
    'A book''s fund book setting and administrator side to a day: who keeps each part, each account with its part and the administrator''s balance on it, the newest journals loaded, the files loaded and the account map. The NAV proof is built from this and the book''s trial balance (nav-proof.ts). With p_run_id (an as-known run of the book), the administrator''s journals, loads and part keepers as on record at the run''s knowledge instant.';
REVOKE ALL ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_admin_book(UUID, DATE, INTEGER, UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
