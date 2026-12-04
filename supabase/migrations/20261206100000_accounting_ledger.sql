-- =============================================================================
-- Accounting: amortization, tax lot detail, the transaction listing, the chart
-- of accounts and policies set from the page
-- =============================================================================
-- docs/INVESTMENT_ACCOUNTING.md, "The ledger views". What this adds:
--
--   - Discount and premium amortize down to the lot on a basis that accrues
--     (AMORTIZATION_METHOD: EFFECTIVE_INTEREST, STRAIGHT_LINE or NONE). Each lot
--     keeps what has amortized, and each run keeps the lot's amortization
--     stretches (accounting.amortization_segments) beside its accrual segments.
--     A day's amortization posts in the day's ACCRUAL entry.
--   - Relief takes the amortization out with the face, and keeps the method used
--     and the days held; face moves keep the cost that moved with the face.
--   - The chart of accounts has headings (is_header): they group accounts and
--     take no postings.
--   - accounting_transactions  every entry in a period with its amounts by role,
--                              and each position's accrual and amortization by month
--   - accounting_setup         the caller's client's chart, map, posting rules and policies
--   - accounting_set_policy    sets a policy (lot relief, paydown relief, amortization,
--                              trade or settle date) for the client, a book or a position
-- =============================================================================

-- 1. Schema.
ALTER TABLE accounting.accounts ADD COLUMN IF NOT EXISTS is_header BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN accounting.accounts.is_header IS 'A heading in the chart: it groups the accounts under it (parent_code) and takes no postings.';

ALTER TABLE accounting.posting_rules DROP CONSTRAINT IF EXISTS posting_rules_amount_key_check;
ALTER TABLE accounting.posting_rules ADD CONSTRAINT posting_rules_amount_key_check
    CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL', 'AMORTIZATION', 'AMORTIZATION_RELIEVED'));

ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS amortized NUMERIC(20, 2) NOT NULL DEFAULT 0;
ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS amortization_method TEXT;
ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS maturity DATE;
ALTER TABLE accounting.lots ADD COLUMN IF NOT EXISTS yield NUMERIC(14, 10);
COMMENT ON COLUMN accounting.lots.amortized IS 'Discount accreted (positive) or premium amortized (negative) and still held: amortized cost is cost plus this.';

ALTER TABLE accounting.lot_reliefs ADD COLUMN IF NOT EXISTS amortization NUMERIC(20, 2) NOT NULL DEFAULT 0;
ALTER TABLE accounting.lot_reliefs ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE accounting.lot_reliefs ADD COLUMN IF NOT EXISTS holding_days INTEGER;
COMMENT ON COLUMN accounting.lot_reliefs.amortization IS 'Amortization relieved with the face. The gain is proceeds less cost less this.';

ALTER TABLE accounting.face_moves ADD COLUMN IF NOT EXISTS cost NUMERIC(20, 2) NOT NULL DEFAULT 0;
COMMENT ON COLUMN accounting.face_moves.cost IS 'Cost that moved with the face: paid on a purchase, capitalized with PIK, relieved (negative) on a sale or paydown.';

CREATE TABLE IF NOT EXISTS accounting.amortization_segments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    lot_key TEXT NOT NULL,
    position_id UUID NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE NOT NULL,
    days INTEGER NOT NULL,
    face NUMERIC(20, 2) NOT NULL,
    carrying_start NUMERIC(20, 2) NOT NULL,
    carrying_end NUMERIC(20, 2) NOT NULL,
    amount NUMERIC(20, 2) NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('EFFECTIVE_INTEREST', 'STRAIGHT_LINE')),
    yield NUMERIC(14, 10),
    coupon_rate NUMERIC(12, 8),
    maturity DATE NOT NULL,
    note TEXT,
    CHECK (ends_on > starts_on)
);
CREATE INDEX IF NOT EXISTS idx_accounting_amortization ON accounting.amortization_segments (book_id, basis_code, position_id, starts_on);
COMMENT ON TABLE accounting.amortization_segments IS
    'Each lot''s stretches of amortization at one yield (or straight line), from starts_on up to (not including) ends_on: amortized cost at each end and what amortized. Never crosses a month end or a change to the lot.';
ALTER TABLE accounting.amortization_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.amortization_segments FROM PUBLIC, anon, authenticated;

-- 2. The setup a book runs on, with headings, and policies newest first.
CREATE OR REPLACE FUNCTION accounting.setup_for(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT jsonb_build_object(
        'bases', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'kind', b.kind, 'engineReady', b.engine_ready) ORDER BY b.kind, b.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.bases
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) b
        ), '[]'::JSONB),
        'eventTypes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label, 'level', t.level, 'effect', t.effect, 'cashflowTypes', to_jsonb(t.cashflow_types)) ORDER BY t.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.event_types
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) t
        ), '[]'::JSONB),
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.account_type, 'parent', a.parent_code, 'isControl', a.is_control, 'isHeader', a.is_header) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = p_client_id) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('basis', m.basis_code, 'bookId', m.book_id, 'role', m.role_code, 'account', m.account_code))
            FROM (
                SELECT DISTINCT ON (COALESCE(basis_code, ''), book_id, role_code) * FROM accounting.account_map
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY COALESCE(basis_code, ''), book_id, role_code, client_id NULLS LAST
            ) m
        ), '[]'::JSONB),
        -- A client's rows for an event type and basis replace every shared row for that pair.
        'rules', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('eventType', r.event_type, 'basis', r.basis_code, 'lineNo', r.line_no, 'role', r.role_code, 'side', r.side, 'amountKey', r.amount_key, 'cause', r.cause) ORDER BY r.event_type, r.basis_code, r.line_no)
            FROM accounting.posting_rules r
            WHERE r.client_id = p_client_id
               OR (r.client_id IS NULL AND NOT EXISTS (
                    SELECT 1 FROM accounting.posting_rules c
                    WHERE c.client_id = p_client_id AND c.event_type = r.event_type
                      AND c.basis_code IS NOT DISTINCT FROM r.basis_code
               ))
        ), '[]'::JSONB),
        'policies', COALESCE((
            -- Newest first: of two rows for the same scope and day, the one set last wins.
            SELECT jsonb_agg(jsonb_build_object('basis', p.basis_code, 'key', p.policy_key, 'value', p.value, 'bookId', p.book_id, 'positionId', p.position_id,
                                                'validFrom', p.valid_from, 'setAt', p.created_at) ORDER BY p.created_at DESC)
            FROM accounting.policies p
            WHERE p.client_id IS NULL OR p.client_id = p_client_id
        ), '[]'::JSONB),
        'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label) ORDER BY code) FROM accounting.account_roles), '[]'::JSONB)
    );
$$;

-- 3. Write a run, with its amortization stretches, lot detail and relief methods.
CREATE OR REPLACE FUNCTION public.accounting_write_run(
    p_book_id UUID,
    p_basis_code TEXT,
    p_locked_through DATE,
    p_run JSONB,
    p_job_run_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_run UUID;
    v_entry JSONB;
    v_entry_id UUID;
    v_replaced_entries INTEGER;
    v_replaced_pnl NUMERIC;
    v_entries INTEGER := 0;
    v_adjustments INTEGER := 0;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    SELECT COUNT(DISTINCT e.id), COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0)
    INTO v_replaced_entries, v_replaced_pnl
    FROM accounting.journal_entries e
    JOIN accounting.journal_lines l ON l.entry_id = e.id
    LEFT JOIN LATERAL (
        SELECT account_type FROM accounting.accounts x
        WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
        ORDER BY x.client_id NULLS LAST LIMIT 1
    ) a ON TRUE
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED';

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl)
    ) RETURNING id INTO v_run;

    DELETE FROM accounting.journal_entries
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED';

    FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_run -> 'entries', '[]'::JSONB)) LOOP
        IF p_locked_through IS NOT NULL AND (v_entry ->> 'accountingDate')::DATE <= p_locked_through THEN
            RAISE EXCEPTION 'An entry for % falls in a locked day.', v_entry ->> 'accountingDate' USING ERRCODE = '22023';
        END IF;
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, run_id, entry_key, accounting_date, adjusts_date, kind, event_key, description)
        VALUES (
            v_client, p_book_id, p_basis_code, v_run, v_entry ->> 'key', (v_entry ->> 'accountingDate')::DATE,
            NULLIF(v_entry ->> 'adjustsDate', '')::DATE, v_entry ->> 'kind', v_entry ->> 'eventId', COALESCE(v_entry ->> 'description', '')
        ) RETURNING id INTO v_entry_id;

        INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, role_code, amount, position_id, lot_key, cause)
        SELECT v_entry_id, l.ordinality::INTEGER, l.value ->> 'account', COALESCE(l.value ->> 'role', ''),
               round((l.value ->> 'amount')::NUMERIC, 2), NULLIF(l.value ->> 'positionId', '')::UUID,
               NULLIF(l.value ->> 'lotId', ''), l.value ->> 'cause'
        FROM jsonb_array_elements(v_entry -> 'lines') WITH ORDINALITY l;

        v_entries := v_entries + 1;
        IF v_entry ->> 'kind' = 'PRIOR_DAY' THEN
            v_adjustments := v_adjustments + 1;
        END IF;
    END LOOP;

    DELETE FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.face_moves WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.accrual_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;
    DELETE FROM accounting.amortization_segments WHERE book_id = p_book_id AND basis_code = p_basis_code;

    INSERT INTO accounting.lots (
        client_id, book_id, basis_code, run_id, lot_key, position_id, opened_by, trade_date, original_face, original_cost, face, cost,
        amortized, amortization_method, maturity, yield
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, l ->> 'id', (l ->> 'positionId')::UUID, l ->> 'openedBy', (l ->> 'tradeDate')::DATE,
           round((l ->> 'originalFace')::NUMERIC, 2), round((l ->> 'originalCost')::NUMERIC, 2),
           round((l ->> 'face')::NUMERIC, 2), round((l ->> 'cost')::NUMERIC, 2),
           round(COALESCE((l ->> 'amortized')::NUMERIC, 0), 2), l -> 'amortization' ->> 'method',
           NULLIF(l -> 'amortization' ->> 'maturity', '')::DATE, (l -> 'amortization' ->> 'yield')::NUMERIC
    FROM jsonb_array_elements(COALESCE(p_run -> 'lots', '[]'::JSONB)) l;

    INSERT INTO accounting.lot_reliefs (
        client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, relief_date, face, cost, proceeds, gain,
        amortization, method, holding_days
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, r ->> 'lotId', (r ->> 'positionId')::UUID, r ->> 'eventId', (r ->> 'date')::DATE,
           round((r ->> 'face')::NUMERIC, 2), round((r ->> 'cost')::NUMERIC, 2),
           round((r ->> 'proceeds')::NUMERIC, 2), round((r ->> 'gain')::NUMERIC, 2),
           round(COALESCE((r ->> 'amortization')::NUMERIC, 0), 2), r ->> 'method', (r ->> 'holdingDays')::INTEGER
    FROM jsonb_array_elements(COALESCE(p_run -> 'reliefs', '[]'::JSONB)) r;

    INSERT INTO accounting.face_moves (client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, move_date, face, cost, cause)
    SELECT v_client, p_book_id, p_basis_code, v_run, m ->> 'lotId', (m ->> 'positionId')::UUID, m ->> 'eventId', (m ->> 'date')::DATE,
           round((m ->> 'face')::NUMERIC, 2), round(COALESCE((m ->> 'cost')::NUMERIC, 0), 2), m ->> 'cause'
    FROM jsonb_array_elements(COALESCE(p_run -> 'faceMoves', '[]'::JSONB)) m;

    INSERT INTO accounting.amortization_segments (
        client_id, book_id, basis_code, run_id, lot_key, position_id, starts_on, ends_on, days, face, carrying_start, carrying_end,
        amount, method, yield, coupon_rate, maturity, note
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, a ->> 'lotId', (a ->> 'positionId')::UUID, (a ->> 'startsOn')::DATE, (a ->> 'endsOn')::DATE,
           (a ->> 'days')::INTEGER, round((a ->> 'face')::NUMERIC, 2), round((a ->> 'carryingStart')::NUMERIC, 2), round((a ->> 'carryingEnd')::NUMERIC, 2),
           round((a ->> 'amount')::NUMERIC, 2), a ->> 'method', (a ->> 'yield')::NUMERIC, (a ->> 'couponRate')::NUMERIC,
           (a ->> 'maturity')::DATE, a ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'amortization', '[]'::JSONB)) a;

    INSERT INTO accounting.accrual_segments (
        client_id, book_id, basis_code, run_id, lot_key, position_id, starts_on, ends_on, days, face, rate_kind, index_code, index_rate,
        index_from, spread, floor_rate, all_in_rate, pik_rate, day_count, year_fraction, cash, pik, terms_from, contract_id, term_label, note
    )
    SELECT v_client, p_book_id, p_basis_code, v_run, s ->> 'lotId', (s ->> 'positionId')::UUID, (s ->> 'startsOn')::DATE, (s ->> 'endsOn')::DATE,
           (s ->> 'days')::INTEGER, round((s ->> 'face')::NUMERIC, 2), s ->> 'kind', s ->> 'index', (s ->> 'indexRate')::NUMERIC,
           s ->> 'indexFrom', (s ->> 'spread')::NUMERIC, (s ->> 'floor')::NUMERIC, (s ->> 'allInRate')::NUMERIC,
           COALESCE((s ->> 'pikRate')::NUMERIC, 0), s ->> 'dayCount', (s ->> 'yearFraction')::NUMERIC,
           round((s ->> 'cash')::NUMERIC, 2), round((s ->> 'pik')::NUMERIC, 2), s ->> 'termsFrom',
           NULLIF(s ->> 'contractId', '')::UUID, COALESCE(s ->> 'termLabel', ''), s ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'segments', '[]'::JSONB)) s;

    UPDATE accounting.runs SET entry_count = v_entries, adjustment_count = v_adjustments WHERE id = v_run;
    RETURN v_run;
END;
$$;

-- 4. The book and a position's activity, with amortization.
CREATE OR REPLACE FUNCTION public.accounting_book(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE DEFAULT NULL,
    p_to DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
    v_from DATE := COALESCE(p_from, date_trunc('month', COALESCE(p_to, CURRENT_DATE))::DATE);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from > v_to THEN
        RAISE EXCEPTION 'The first day is after the last.' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
        'bookId', p_book_id,
        'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = p_book_id),
        'basis', p_basis_code,
        'from', v_from,
        'to', v_to,
        'setup', accounting.setup_for(v_client),
        'coverage', accounting.coverage_for(p_book_id),
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code),
        'canManage', accounting.can_manage(p_book_id),
        'locks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lockedThrough', l.locked_through, 'postedEntries', l.posted_entries, 'note', l.note,
                                                'lockedAt', l.locked_at, 'lockedBy', l.locked_by) ORDER BY l.locked_at DESC)
            FROM (SELECT * FROM accounting.day_locks WHERE book_id = p_book_id AND basis_code = p_basis_code ORDER BY locked_at DESC LIMIT 60) l
        ), '[]'::JSONB),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'lockedThrough', r.locked_through, 'events', r.event_count,
                                      'entries', r.entry_count, 'adjustments', r.adjustment_count, 'flags', r.flags, 'skipped', r.skipped, 'replaced', r.replaced)
            FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'runs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                                'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags), 'replaced', r.replaced) ORDER BY r.finished_at DESC)
            FROM (SELECT * FROM accounting.runs WHERE book_id = p_book_id AND basis_code = p_basis_code ORDER BY finished_at DESC LIMIT 20) r
        ), '[]'::JSONB),
        'eventsSinceRun', (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = p_book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code), '-infinity'::TIMESTAMPTZ)
        ),
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'amount', b.amount) ORDER BY b.account_code)
            FROM (
                SELECT l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date < v_from
                GROUP BY l.account_code
                HAVING SUM(l.amount) <> 0
            ) b
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(x.line ORDER BY x.accounting_date, x.entry_key, x.line_no)
            FROM (
                SELECT e.accounting_date, e.entry_key, l.line_no, jsonb_build_object(
                    'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind, 'status', e.status,
                    'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                    'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount
                ) AS line
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN v_from AND v_to
                  AND e.kind <> 'ACCRUAL'
                UNION ALL
                -- A day's accrual, one line per account and cause for the whole book.
                SELECT e.accounting_date, e.entry_key, MIN(l.line_no), jsonb_build_object(
                    'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind, 'status', e.status,
                    'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', MIN(l.role_code),
                    'positionId', NULL, 'lotId', NULL, 'cause', l.cause, 'amount', SUM(l.amount), 'positions', COUNT(DISTINCT l.position_id)
                )
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN v_from AND v_to
                  AND e.kind = 'ACCRUAL'
                GROUP BY e.id, e.accounting_date, e.entry_key, e.adjusts_date, e.kind, e.status, e.event_key, e.description, l.account_code, l.cause
            ) x
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', lot_key, 'positionId', position_id, 'openedBy', opened_by, 'tradeDate', trade_date,
                                                'originalFace', original_face, 'originalCost', original_cost, 'face', face, 'cost', cost,
                                                'amortized', amortized,
                                                'amortization', CASE WHEN amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', amortization_method, 'maturity', maturity, 'yield', yield) END
                                                ) ORDER BY position_id, trade_date, lot_key)
            FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', relief_date,
                                                'face', face, 'cost', cost, 'amortization', amortization, 'proceeds', proceeds, 'gain', gain,
                                                'method', method, 'holdingDays', holding_days) ORDER BY relief_date, id)
            FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_activity(
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_book_id UUID DEFAULT NULL,
    p_position_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_books UUID[];
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    IF p_position_ids IS NULL OR cardinality(p_position_ids) = 0 THEN
        RAISE EXCEPTION 'Give the positions.' USING ERRCODE = '22023';
    END IF;
    IF cardinality(p_position_ids) > 200 THEN
        RAISE EXCEPTION 'At most 200 positions at a time.' USING ERRCODE = '22023';
    END IF;
    IF p_book_id IS NOT NULL AND NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;

    SELECT array_agg(DISTINCT b) INTO v_books
    FROM (
        SELECT p_book_id AS b WHERE p_book_id IS NOT NULL
        UNION
        SELECT DISTINCT l.book_id FROM accounting.lots l
        WHERE p_book_id IS NULL AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
    ) x
    WHERE accounting.can_read(b);

    RETURN jsonb_build_object(
        'lines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', e.book_id, 'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind,
                'status', e.status, 'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount
            ) ORDER BY e.accounting_date, e.entry_key, l.line_no)
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
              AND l.position_id = ANY (p_position_ids)
              AND (e.kind <> 'ACCRUAL' OR cardinality(p_position_ids) <= 5)
        ), '[]'::JSONB),
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', s.book_id, 'lotId', s.lot_key, 'positionId', s.position_id, 'startsOn', s.starts_on, 'endsOn', s.ends_on, 'days', s.days,
                'face', s.face, 'kind', s.rate_kind, 'index', s.index_code, 'indexRate', s.index_rate, 'indexFrom', s.index_from, 'spread', s.spread,
                'floor', s.floor_rate, 'allInRate', s.all_in_rate, 'pikRate', s.pik_rate, 'dayCount', s.day_count, 'yearFraction', s.year_fraction,
                'cash', s.cash, 'pik', s.pik, 'termsFrom', s.terms_from, 'contractId', s.contract_id, 'termLabel', s.term_label, 'note', s.note
            ) ORDER BY s.position_id, s.starts_on, s.lot_key)
            FROM accounting.accrual_segments s
            WHERE s.book_id = ANY (v_books) AND s.basis_code = p_basis_code AND s.position_id = ANY (p_position_ids)
              AND s.starts_on <= p_to AND s.ends_on > p_from
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'lotId', f.lot_key, 'positionId', f.position_id, 'eventId', f.event_key,
                                                'date', f.move_date, 'face', f.face, 'cost', f.cost, 'cause', f.cause) ORDER BY f.move_date, f.id)
            FROM accounting.face_moves f
            WHERE f.book_id = ANY (v_books) AND f.basis_code = p_basis_code AND f.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', l.book_id, 'id', l.lot_key, 'positionId', l.position_id, 'openedBy', l.opened_by,
                                                'tradeDate', l.trade_date, 'originalFace', l.original_face, 'originalCost', l.original_cost,
                                                'face', l.face, 'cost', l.cost, 'amortized', l.amortized,
                                                'amortization', CASE WHEN l.amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', l.amortization_method, 'maturity', l.maturity, 'yield', l.yield) END
                                                ) ORDER BY l.trade_date, l.lot_key)
            FROM accounting.lots l
            WHERE l.book_id = ANY (v_books) AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', r.book_id, 'lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key,
                                                'date', r.relief_date, 'face', r.face, 'cost', r.cost, 'amortization', r.amortization,
                                                'proceeds', r.proceeds, 'gain', r.gain, 'method', r.method, 'holdingDays', r.holding_days) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND r.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'amortization', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', a.book_id, 'lotId', a.lot_key, 'positionId', a.position_id, 'startsOn', a.starts_on, 'endsOn', a.ends_on, 'days', a.days,
                'face', a.face, 'carryingStart', a.carrying_start, 'carryingEnd', a.carrying_end, 'amount', a.amount, 'method', a.method,
                'yield', a.yield, 'couponRate', a.coupon_rate, 'maturity', a.maturity, 'note', a.note
            ) ORDER BY a.position_id, a.starts_on, a.lot_key)
            FROM accounting.amortization_segments a
            WHERE a.book_id = ANY (v_books) AND a.basis_code = p_basis_code AND a.position_id = ANY (p_position_ids)
              AND a.starts_on <= p_to
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', ev.book_id, 'id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'face', ev.face,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = ANY (v_books) AND ev.superseded_at IS NULL AND ev.status = 'ACTIVE' AND ev.position_id = ANY (p_position_ids)
              AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;

-- 5. The transaction listing: every entry in the period that is not a day's
-- accrual, with its amounts by role and the event it came from, and each
-- position's accrual and amortization by month.
CREATE OR REPLACE FUNCTION public.accounting_transactions(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object(
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'entryId', x.id, 'date', x.accounting_date, 'adjustsDate', x.adjusts_date, 'kind', x.kind, 'status', x.status,
                'eventId', x.event_key, 'description', x.description, 'positionId', x.position_id, 'byRole', x.by_role, 'causes', x.causes,
                'event', x.event
            ) ORDER BY x.accounting_date, x.entry_key)
            FROM (
                SELECT e.id, e.accounting_date, e.adjusts_date, e.kind, e.status, e.event_key, e.entry_key, e.description,
                       (array_agg(l.position_id) FILTER (WHERE l.position_id IS NOT NULL))[1] AS position_id,
                       (SELECT jsonb_object_agg(r.role_code, r.amount) FROM (
                            SELECT l2.role_code, SUM(l2.amount) AS amount FROM accounting.journal_lines l2
                            WHERE l2.entry_id = e.id GROUP BY l2.role_code
                        ) r) AS by_role,
                       to_jsonb(array_agg(DISTINCT l.cause)) AS causes,
                       (SELECT jsonb_build_object('typeCode', ev.type_code, 'effectiveDate', ev.effective_date, 'settleDate', ev.settle_date,
                                                  'amount', ev.amount, 'face', ev.face, 'currency', ev.currency, 'sourceKind', ev.source_kind,
                                                  'sourceLabel', ev.source_label)
                        FROM accounting.events ev
                        WHERE ev.book_id = e.book_id AND ev.event_key = e.event_key AND ev.superseded_at IS NULL
                        LIMIT 1) AS event
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND e.kind <> 'ACCRUAL'
                GROUP BY e.id
                ORDER BY e.accounting_date, e.entry_key
                LIMIT 3000
            ) x
        ), '[]'::JSONB),
        'accruals', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'positionId', a.position_id, 'month', a.month, 'from', a.first_day, 'to', a.last_day, 'days', a.days,
                'cause', a.cause, 'role', a.role_code, 'amount', a.amount, 'status', a.status
            ) ORDER BY a.month, a.position_id, a.cause, a.role_code)
            FROM (
                SELECT l.position_id, to_char(e.accounting_date, 'YYYY-MM') AS month, MIN(e.accounting_date) AS first_day, MAX(e.accounting_date) AS last_day,
                       COUNT(DISTINCT e.accounting_date) AS days, l.cause, l.role_code, SUM(l.amount) AS amount,
                       CASE WHEN bool_and(e.status = 'POSTED') THEN 'POSTED' WHEN bool_or(e.status = 'POSTED') THEN 'PART' ELSE 'COMPUTED' END AS status
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND e.kind = 'ACCRUAL'
                GROUP BY l.position_id, to_char(e.accounting_date, 'YYYY-MM'), l.cause, l.role_code
            ) a
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key, 'date', r.relief_date,
                                                'face', r.face, 'cost', r.cost, 'amortization', r.amortization, 'proceeds', r.proceeds, 'gain', r.gain,
                                                'method', r.method, 'holdingDays', r.holding_days) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.relief_date BETWEEN p_from AND p_to
        ), '[]'::JSONB)
    );
END;
$$;

-- 6. The caller's client's setup: chart, map, posting rules, roles and policies,
-- with the names of the books and positions policies are narrowed to.
CREATE OR REPLACE FUNCTION public.accounting_setup(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
BEGIN
    IF p_client_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = p_client_id) THEN
            RAISE EXCEPTION 'You cannot see that client.' USING ERRCODE = '42501';
        END IF;
        v_client := p_client_id;
    ELSE
        -- The client whose books are in Accounting, of those the caller sees.
        SELECT c INTO v_client
        FROM tenancy.current_client_ids() c
        ORDER BY EXISTS (SELECT 1 FROM accounting.coverage cv WHERE cv.client_id = c) DESC, c
        LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'You are not in a client.' USING ERRCODE = '42501';
    END IF;

    RETURN jsonb_build_object(
        'clientId', v_client,
        'canManage', COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE),
        'setup', accounting.setup_for(v_client),
        'names', COALESCE((
            SELECT jsonb_object_agg(e.id, COALESCE(NULLIF(e.entity_name, ''), e.entity_code))
            FROM entity_instances.master_entities e
            WHERE e.id IN (
                SELECT p.book_id FROM accounting.policies p WHERE p.client_id = v_client AND p.book_id IS NOT NULL
                UNION SELECT p.position_id FROM accounting.policies p WHERE p.client_id = v_client AND p.position_id IS NOT NULL
            )
        ), '{}'::JSONB),
        'books', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b.book_id, 'bookName', b.name) ORDER BY b.name)
            FROM (
                SELECT DISTINCT cv.book_id, COALESCE(NULLIF(e.entity_name, ''), e.entity_code) AS name
                FROM accounting.coverage cv
                JOIN entity_instances.master_entities e ON e.id = cv.book_id
                WHERE cv.client_id = v_client AND cv.position_id IS NULL AND accounting.can_read(cv.book_id)
            ) b
        ), '[]'::JSONB)
    );
END;
$$;

-- 7. Set a policy for the client, a book or a position, from a day. The newest
-- row for a scope and day wins, so a policy's history is kept.
CREATE OR REPLACE FUNCTION public.accounting_set_policy(
    p_basis_code TEXT,
    p_policy_key TEXT,
    p_value TEXT,
    p_book_id UUID DEFAULT NULL,
    p_position_id UUID DEFAULT NULL,
    p_valid_from DATE DEFAULT NULL,
    p_client_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_value TEXT := upper(btrim(COALESCE(p_value, '')));
    v_id UUID;
BEGIN
    IF p_policy_key NOT IN ('LOT_RELIEF', 'PAYDOWN_RELIEF', 'AMORTIZATION_METHOD', 'TRADE_RECOGNITION') THEN
        RAISE EXCEPTION 'There is no policy %.', p_policy_key USING ERRCODE = '22023';
    END IF;
    IF (p_policy_key IN ('LOT_RELIEF', 'PAYDOWN_RELIEF')
            AND v_value NOT IN ('FIFO', 'LIFO', 'HIGHEST_COST', 'LOWEST_COST', 'AVERAGE', 'PRO_RATA', 'SPECIFIC', 'LOWEST_TAX'))
        OR (p_policy_key = 'AMORTIZATION_METHOD' AND v_value NOT IN ('EFFECTIVE_INTEREST', 'STRAIGHT_LINE', 'NONE'))
        OR (p_policy_key = 'TRADE_RECOGNITION' AND v_value NOT IN ('TRADE_DATE', 'SETTLE_DATE')) THEN
        RAISE EXCEPTION '% is not a choice for %.', p_value, p_policy_key USING ERRCODE = '22023';
    END IF;

    v_client := COALESCE(accounting.client_of(p_book_id), accounting.client_of(p_position_id), p_client_id);
    IF v_client IS NULL THEN
        SELECT c INTO v_client FROM tenancy.current_client_ids() c
        ORDER BY EXISTS (SELECT 1 FROM accounting.coverage cv WHERE cv.client_id = c) DESC, c LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'Say which client the policy is for.' USING ERRCODE = '22023';
    END IF;
    IF p_position_id IS NOT NULL AND accounting.client_of(p_position_id) IS DISTINCT FROM v_client THEN
        RAISE EXCEPTION 'That position is not in this client.' USING ERRCODE = '22023';
    END IF;

    IF p_book_id IS NOT NULL THEN
        IF NOT accounting.can_manage(p_book_id) THEN
            RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
        END IF;
    ELSIF NOT ops.is_service_role() AND NOT (
        EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = v_client)
        AND COALESCE(tenancy.has_permission(v_client, 'accounting.manage'), FALSE)
    ) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission for this client.' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM accounting.bases b WHERE b.code = p_basis_code AND (b.client_id IS NULL OR b.client_id = v_client)) THEN
        RAISE EXCEPTION 'There is no basis %.', p_basis_code USING ERRCODE = '22023';
    END IF;

    -- The clock, not the transaction's start: two settings in one transaction keep their order.
    INSERT INTO accounting.policies (client_id, basis_code, policy_key, value, book_id, position_id, valid_from, created_by, created_at)
    VALUES (v_client, p_basis_code, p_policy_key, v_value, p_book_id, p_position_id, COALESCE(p_valid_from, DATE '1900-01-01'), auth.uid(), clock_timestamp())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- 8. Grants.
REVOKE ALL ON FUNCTION public.accounting_transactions(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_setup(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_transactions(UUID, TEXT, DATE, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_setup(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
