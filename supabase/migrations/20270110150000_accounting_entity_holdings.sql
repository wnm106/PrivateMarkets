-- Accounting: one entity's holding in another, the method the holder accounts
-- for it by, and the pickup that carries the investee's result up
-- (docs/FUND_ACCOUNTING.md, section 3).
--
--   accounting.holdings        a holder book's stake in an investee: its share
--                              and its method (FAIR_VALUE, EQUITY_PICKUP,
--                              PASS_THROUGH, COST). Append-only; the newest row
--                              for a holder and investee wins; ENDED closes it.
--   accounting_set_holding     records or changes a holding. A holding that
--                              would make a loop in the structure is refused.
--   accounting_structure       a book's place in the structure to a day: what it
--                              holds and who holds it, with each investee's net
--                              assets at both ends of the period, its capital
--                              movement and its result by account, and what has
--                              been picked up so far.
--   accounting_post_pickup     books a period's pickup in the holder's book as
--                              one event. The investee must be locked through
--                              the period's end. Booking a period again replaces
--                              the event with a new version.
--
-- The amounts are worked out by one interpreter (holdings.ts); this file keeps
-- the records and the rules. Consolidation is not here yet. Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.holdings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    holder_book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    investee_book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    method TEXT NOT NULL CHECK (method IN ('FAIR_VALUE', 'EQUITY_PICKUP', 'PASS_THROUGH', 'COST', 'ENDED')),
    share NUMERIC(12,10) NOT NULL CHECK (share >= 0 AND share <= 1),
    starts_on DATE NOT NULL,
    note TEXT,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (holder_book_id <> investee_book_id)
);
CREATE INDEX IF NOT EXISTS idx_accounting_holdings_holder ON accounting.holdings (holder_book_id, investee_book_id, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_holdings_investee ON accounting.holdings (investee_book_id, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_holdings_client ON accounting.holdings (client_id);
ALTER TABLE accounting.holdings ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.holdings IS
    'One entity''s holding in another: the share of the investee it owns (a fraction) and the method the holder accounts for it by. Append-only; the newest row for a holder and investee wins, and ENDED closes the holding.';

DROP TRIGGER IF EXISTS trg_accounting_holdings_append_only ON accounting.holdings;
CREATE TRIGGER trg_accounting_holdings_append_only
    BEFORE UPDATE OR DELETE ON accounting.holdings
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

-- The holdings in force for a client: the newest row of each pair, ended ones left out.
CREATE OR REPLACE FUNCTION accounting.holdings_in_force(p_client_id UUID)
RETURNS SETOF accounting.holdings
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT h.* FROM (
        SELECT DISTINCT ON (holder_book_id, investee_book_id) * FROM accounting.holdings
        WHERE client_id = p_client_id ORDER BY holder_book_id, investee_book_id, set_at DESC
    ) h WHERE h.method <> 'ENDED';
$$;
REVOKE ALL ON FUNCTION accounting.holdings_in_force(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_holding(p_holder_book_id UUID, p_investee_book_id UUID, p_method TEXT, p_share NUMERIC, p_starts_on DATE, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_holder_book_id);
    v_method TEXT := upper(COALESCE(p_method, ''));
    v_others NUMERIC;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_holder_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_holder_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_investee_book_id IS NULL OR accounting.client_of(p_investee_book_id) IS DISTINCT FROM v_client OR NOT accounting.can_read(p_investee_book_id) THEN
        RAISE EXCEPTION 'There is no such entity to hold, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_investee_book_id = p_holder_book_id THEN
        RAISE EXCEPTION 'An entity cannot hold itself.' USING ERRCODE = '22023';
    END IF;
    IF v_method NOT IN ('FAIR_VALUE', 'EQUITY_PICKUP', 'PASS_THROUGH', 'COST', 'ENDED') THEN
        RAISE EXCEPTION 'The method is FAIR_VALUE, EQUITY_PICKUP, PASS_THROUGH or COST (or ENDED to close the holding).' USING ERRCODE = '22023';
    END IF;
    IF p_share IS NULL OR p_share < 0 OR p_share > 1 OR p_starts_on IS NULL THEN
        RAISE EXCEPTION 'Give the share held as a fraction from 0 to 1, and the day it starts.' USING ERRCODE = '22023';
    END IF;
    IF v_method <> 'ENDED' THEN
        -- A loop: the investee already holds the holder, directly or through others.
        IF EXISTS (
            WITH RECURSIVE below(book_id) AS (
                SELECT p_investee_book_id
                UNION
                SELECT h.investee_book_id FROM below b JOIN accounting.holdings_in_force(v_client) h ON h.holder_book_id = b.book_id
            )
            SELECT 1 FROM below WHERE book_id = p_holder_book_id
        ) THEN
            RAISE EXCEPTION 'That would make a loop: the entity already holds this one, directly or through others.' USING ERRCODE = '22023';
        END IF;
        SELECT COALESCE(SUM(h.share), 0) INTO v_others FROM accounting.holdings_in_force(v_client) h
        WHERE h.investee_book_id = p_investee_book_id AND h.holder_book_id <> p_holder_book_id;
        IF v_others + p_share > 1 THEN
            RAISE EXCEPTION 'Other entities already hold % of it, so this share would take it past the whole.', round(v_others * 100, 4) || '%' USING ERRCODE = '22023';
        END IF;
    END IF;
    INSERT INTO accounting.holdings (client_id, holder_book_id, investee_book_id, method, share, starts_on, note, set_by)
    VALUES (v_client, p_holder_book_id, p_investee_book_id, v_method, p_share, p_starts_on, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'method', v_method, 'share', p_share);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_holding(UUID, UUID, TEXT, NUMERIC, DATE, TEXT) IS
    'Records or changes one entity''s holding in another: the share held (a fraction) and the method (FAIR_VALUE, EQUITY_PICKUP, PASS_THROUGH, COST; ENDED closes it). Refused when it would make a loop or take the investee past wholly held. Needs accounting.manage on the holder.';
REVOKE ALL ON FUNCTION public.accounting_set_holding(UUID, UUID, TEXT, NUMERIC, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_holding(UUID, UUID, TEXT, NUMERIC, DATE, TEXT) TO authenticated;

-- An investee's figures for a period on a basis, from its live journal: net assets at both ends, what its
-- owners put in less took out, and its result by account. Null figures when the reader cannot see it.
CREATE OR REPLACE FUNCTION accounting.investee_figures(p_client_id UUID, p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    WITH chart AS (
        SELECT DISTINCT ON (code) code, name, account_type FROM accounting.accounts
        WHERE (client_id IS NULL OR client_id = p_client_id) ORDER BY code, client_id NULLS LAST
    ), l AS (
        SELECT COALESCE(e.adjusts_date, e.accounting_date) AS day, jl.account_code, jl.amount, c.name, c.account_type
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines jl ON jl.entry_id = e.id
        LEFT JOIN chart c ON c.code = jl.account_code
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.as_known_run IS NULL AND e.accounting_date <= p_to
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
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code)
    );
$$;
REVOKE ALL ON FUNCTION accounting.investee_figures(UUID, UUID, TEXT, DATE, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_structure(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id),
        'investmentAccount', accounting.role_account(v_client, p_book_id, 'AFFILIATE_INVESTMENT'),
        'holds', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'investeeId', h.investee_book_id, 'method', h.method, 'share', h.share, 'startsOn', h.starts_on, 'note', h.note,
                'canSee', accounting.can_read(h.investee_book_id),
                'keptHere', EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = h.investee_book_id AND c.basis_code = p_basis_code AND c.position_id IS NULL),
                'figures', CASE WHEN accounting.can_read(h.investee_book_id) THEN accounting.investee_figures(v_client, h.investee_book_id, p_basis_code, p_from, p_to) END,
                -- What the holder has booked for this investee so far: its carrying amount and each pickup.
                'carrying', COALESCE((
                    SELECT SUM((l ->> 'amount')::NUMERIC) FROM accounting.events e CROSS JOIN LATERAL jsonb_array_elements(e.detail -> 'lines') l
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND e.superseded_at IS NULL
                      AND e.status = 'ACTIVE' AND e.effective_date <= p_to AND l ->> 'role' = 'AFFILIATE_INVESTMENT'
                ), 0),
                'carryingBefore', COALESCE((
                    SELECT SUM((l ->> 'amount')::NUMERIC) FROM accounting.events e CROSS JOIN LATERAL jsonb_array_elements(e.detail -> 'lines') l
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND e.superseded_at IS NULL
                      AND e.status = 'ACTIVE' AND e.effective_date < p_from AND l ->> 'role' = 'AFFILIATE_INVESTMENT'
                ), 0),
                'pickups', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object('periodEnd', e.effective_date, 'from', e.detail ->> 'from', 'method', e.detail ->> 'method', 'amount', e.amount, 'version', e.version, 'bookedAt', e.recorded_at) ORDER BY e.effective_date DESC)
                    FROM accounting.events e
                    WHERE e.book_id = p_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT AND e.superseded_at IS NULL AND e.status = 'ACTIVE'
                ), '[]'::JSONB)
            ) ORDER BY h.share DESC, h.investee_book_id)
            FROM accounting.holdings_in_force(v_client) h
            WHERE h.holder_book_id = p_book_id
        ), '[]'::JSONB),
        'heldBy', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('holderId', h.holder_book_id, 'canSee', accounting.can_read(h.holder_book_id),
                                                'method', h.method, 'share', h.share, 'startsOn', h.starts_on) ORDER BY h.share DESC, h.holder_book_id)
            FROM accounting.holdings_in_force(v_client) h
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
COMMENT ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE) IS
    'A book''s place in the fund structure for a period on a basis: the entities it holds (share, method, each investee''s net assets at both ends, owners'' capital movement, result by account and lock day, and what has been picked up), the entities that hold it, and the books a holding can name.';
REVOKE ALL ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_structure(UUID, TEXT, DATE, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_post_pickup(p_holder_book_id UUID, p_investee_book_id UUID, p_basis_code TEXT, p_from DATE, p_period_end DATE, p_method TEXT, p_lines JSONB, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_holder_book_id);
    v_holding accounting.holdings;
    v_locked DATE;
    v_key TEXT := 'pickup:' || p_investee_book_id::TEXT || ':' || p_period_end::TEXT;
    v_current accounting.events;
    v_name TEXT;
    v_total NUMERIC;
    v_debits NUMERIC;
    v_lines JSONB;
    v_detail JSONB;
    v_bad TEXT;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_holder_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_holder_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_holding FROM accounting.holdings_in_force(v_client) h WHERE h.holder_book_id = p_holder_book_id AND h.investee_book_id = p_investee_book_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This book does not hold that entity.' USING ERRCODE = 'P0002';
    END IF;
    IF v_holding.method IS DISTINCT FROM p_method THEN
        RAISE EXCEPTION 'The holding''s method is %. Work the pickup out again.', v_holding.method USING ERRCODE = '22023';
    END IF;
    IF p_period_end IS NULL OR p_from IS NULL OR p_from > p_period_end OR p_period_end > CURRENT_DATE THEN
        RAISE EXCEPTION 'Give the period: a first day and an end day, not after today.' USING ERRCODE = '22023';
    END IF;
    v_locked := accounting.locked_through(p_investee_book_id, p_basis_code);
    IF v_locked IS NULL OR v_locked < p_period_end THEN
        RAISE EXCEPTION 'The entity held is locked through % on %. Lock it through % first: a pickup carries figures that can no longer move.', COALESCE(v_locked::TEXT, 'no day'), p_basis_code, p_period_end USING ERRCODE = '22023';
    END IF;
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
        RAISE EXCEPTION 'There is nothing to pick up for the period.' USING ERRCODE = '22023';
    END IF;
    SELECT SUM(round((l ->> 'amount')::NUMERIC, 2)), SUM(GREATEST(round((l ->> 'amount')::NUMERIC, 2), 0)),
           jsonb_agg(jsonb_build_object('role', l ->> 'role', 'amount', round((l ->> 'amount')::NUMERIC, 2)) ORDER BY n)
    INTO v_total, v_debits, v_lines FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, n);
    IF v_total <> 0 THEN
        RAISE EXCEPTION 'The pickup does not balance: debits less credits is %.', v_total USING ERRCODE = '22023';
    END IF;
    -- Every line names a role that is mapped, or an account that takes postings.
    SELECT l ->> 'role' INTO v_bad FROM jsonb_array_elements(v_lines) l
    WHERE accounting.role_account(v_client, p_holder_book_id, l ->> 'role') IS NULL
      AND NOT EXISTS (SELECT 1 FROM accounting.accounts a WHERE a.code = l ->> 'role' AND (a.client_id = v_client OR a.client_id IS NULL) AND a.is_active AND NOT a.is_header AND NOT a.is_control)
    LIMIT 1;
    IF v_bad IS NOT NULL THEN
        RAISE EXCEPTION 'No account is mapped for %, and it is not an account that takes postings.', v_bad USING ERRCODE = '22023';
    END IF;

    v_name := COALESCE(NULLIF(btrim(p_detail ->> 'investee'), ''), 'an entity held');
    v_detail := COALESCE(p_detail, '{}'::JSONB) || jsonb_build_object('lines', v_lines, 'from', p_from, 'method', p_method, 'share', v_holding.share, 'basis', p_basis_code, 'investeeId', p_investee_book_id, 'investeeLockedThrough', v_locked);
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_holder_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events WHERE book_id = p_holder_book_id AND event_key = v_key AND superseded_at IS NULL;
    IF FOUND AND v_current.status = 'ACTIVE' AND v_current.detail -> 'lines' = v_lines THEN
        RETURN jsonb_build_object('id', v_current.id, 'key', v_key, 'version', v_current.version, 'changed', FALSE);
    END IF;
    IF FOUND THEN
        UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    END IF;
    INSERT INTO accounting.events (
        client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
        currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
    ) VALUES (
        v_client, p_holder_book_id, NULL, v_key, COALESCE(v_current.version, 0) + 1, 'MANUAL', p_period_end, p_period_end, v_debits, NULL,
        'USD', v_detail, 'PICKUP', p_investee_book_id::TEXT, left('Pickup from ' || v_name || ', ' || p_from::TEXT || ' to ' || p_period_end::TEXT, 200),
        'ACTIVE', md5(v_detail::TEXT), auth.uid()
    ) RETURNING id INTO v_id;
    PERFORM public.accounting_request_run(p_holder_book_id, NULL);
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'version', COALESCE(v_current.version, 0) + 1, 'changed', TRUE);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) IS
    'Books a period''s pickup from an entity this book holds, as one event the next run posts as written. lines: [{ role, amount }], debit positive, adding to zero. The investee must be locked through the period''s end on the basis. Booking the same period again with the same lines writes nothing; with other lines it is a new version. Needs accounting.manage on the holder.';
REVOKE ALL ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) TO authenticated;
