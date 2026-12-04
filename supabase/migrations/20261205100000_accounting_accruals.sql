-- =============================================================================
-- Accounting: accruals down to the lot, marks, and the position-up reads
-- =============================================================================
-- docs/INVESTMENT_ACCOUNTING.md, "Built from the position up". GAAP is kept by
-- the engine from here: interest and PIK accrue daily from accrual segments,
-- marks post the change in unrealized, and the opening brings in accrued
-- interest and unrealized. The fund accountant's views read the books position
-- by position:
--
--   accounting_rollforward     opening balances and movements by position, account and cause
--   accounting_activity        a position's (or a facility's holders') lines, segments, face moves and lots
--   accounting_kept_positions  the positions the engine keeps, by book, for the Facilities tree
--
-- Two run results are kept beside lots, and replaced with them by each run:
--   accounting.face_moves        face into and out of each lot, by cause: the par roll-forward
--   accounting.accrual_segments  each lot's stretches of constant face, rate and day count
--
-- A day's accrual is one journal entry of kind ACCRUAL, with a line pair for each
-- position. accounting_book returns those entries summed by account and cause, so
-- the book's journal stays readable; the position reads return its own lines.
-- =============================================================================

-- 1. What the engine now makes and posts.
ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED'));

ALTER TABLE accounting.posting_rules DROP CONSTRAINT IF EXISTS posting_rules_amount_key_check;
ALTER TABLE accounting.posting_rules ADD CONSTRAINT posting_rules_amount_key_check
    CHECK (amount_key IN ('COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL'));

ALTER TABLE accounting.journal_entries DROP CONSTRAINT IF EXISTS journal_entries_kind_check;
ALTER TABLE accounting.journal_entries ADD CONSTRAINT journal_entries_kind_check
    CHECK (kind IN ('ENGINE', 'MANUAL', 'PRIOR_DAY', 'ACCRUAL'));

-- 2. Run results kept beside the lots.
CREATE TABLE IF NOT EXISTS accounting.face_moves (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    run_id UUID REFERENCES accounting.runs(id),
    lot_key TEXT NOT NULL,
    position_id UUID NOT NULL,
    event_key TEXT NOT NULL,
    move_date DATE NOT NULL,
    face NUMERIC(20, 2) NOT NULL,
    cause TEXT NOT NULL CHECK (cause IN ('OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK'))
);
CREATE INDEX IF NOT EXISTS idx_accounting_face_moves ON accounting.face_moves (book_id, basis_code, position_id, move_date);
COMMENT ON TABLE accounting.face_moves IS
    'Face into (positive) and out of (negative) each lot, by cause, as the latest run worked it out: a position''s par roll-forward.';

CREATE TABLE IF NOT EXISTS accounting.accrual_segments (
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
    rate_kind TEXT NOT NULL CHECK (rate_kind IN ('FIXED', 'FLOATING', 'NONE')),
    index_code TEXT,
    index_rate NUMERIC(12, 8),
    index_from TEXT,
    spread NUMERIC(12, 8),
    floor_rate NUMERIC(12, 8),
    all_in_rate NUMERIC(12, 8),
    pik_rate NUMERIC(12, 8) NOT NULL DEFAULT 0,
    day_count TEXT NOT NULL,
    year_fraction NUMERIC(14, 10) NOT NULL,
    cash NUMERIC(20, 2) NOT NULL,
    pik NUMERIC(20, 2) NOT NULL,
    terms_from TEXT CHECK (terms_from IN ('CONTRACT', 'SECURITY', 'POSITION')),
    contract_id UUID,
    term_label TEXT NOT NULL DEFAULT '',
    note TEXT,
    CHECK (ends_on > starts_on)
);
CREATE INDEX IF NOT EXISTS idx_accounting_segments ON accounting.accrual_segments (book_id, basis_code, position_id, starts_on);
COMMENT ON TABLE accounting.accrual_segments IS
    'Each lot''s stretches of constant face, rate and day count, from starts_on up to (not including) ends_on, and what each accrued. Never crosses a month end, an event or a change of terms.';

ALTER TABLE accounting.face_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting.accrual_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.face_moves FROM PUBLIC, anon, authenticated;
REVOKE ALL ON accounting.accrual_segments FROM PUBLIC, anon, authenticated;

-- 3. Write a run, with its face moves and segments.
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

    INSERT INTO accounting.lots (client_id, book_id, basis_code, run_id, lot_key, position_id, opened_by, trade_date, original_face, original_cost, face, cost)
    SELECT v_client, p_book_id, p_basis_code, v_run, l ->> 'id', (l ->> 'positionId')::UUID, l ->> 'openedBy', (l ->> 'tradeDate')::DATE,
           round((l ->> 'originalFace')::NUMERIC, 2), round((l ->> 'originalCost')::NUMERIC, 2),
           round((l ->> 'face')::NUMERIC, 2), round((l ->> 'cost')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'lots', '[]'::JSONB)) l;

    INSERT INTO accounting.lot_reliefs (client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, relief_date, face, cost, proceeds, gain)
    SELECT v_client, p_book_id, p_basis_code, v_run, r ->> 'lotId', (r ->> 'positionId')::UUID, r ->> 'eventId', (r ->> 'date')::DATE,
           round((r ->> 'face')::NUMERIC, 2), round((r ->> 'cost')::NUMERIC, 2),
           round((r ->> 'proceeds')::NUMERIC, 2), round((r ->> 'gain')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'reliefs', '[]'::JSONB)) r;

    INSERT INTO accounting.face_moves (client_id, book_id, basis_code, run_id, lot_key, position_id, event_key, move_date, face, cause)
    SELECT v_client, p_book_id, p_basis_code, v_run, m ->> 'lotId', (m ->> 'positionId')::UUID, m ->> 'eventId', (m ->> 'date')::DATE,
           round((m ->> 'face')::NUMERIC, 2), m ->> 'cause'
    FROM jsonb_array_elements(COALESCE(p_run -> 'faceMoves', '[]'::JSONB)) m;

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

-- 4. The book, with each day's accrual summed by account and cause.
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
                                                'originalFace', original_face, 'originalCost', original_cost, 'face', face, 'cost', cost) ORDER BY position_id, trade_date, lot_key)
            FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', relief_date,
                                                'face', face, 'cost', cost, 'proceeds', proceeds, 'gain', gain) ORDER BY relief_date, id)
            FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code
        ), '[]'::JSONB)
    );
END;
$$;

-- 5. Opening balances and movements, by book, position, account and cause.
-- Either one book (and optionally some of its positions), or some positions in
-- whichever books the caller can read. Face comes from the face moves.
CREATE OR REPLACE FUNCTION public.accounting_rollforward(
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
    IF p_book_id IS NULL AND p_position_ids IS NULL THEN
        RAISE EXCEPTION 'Give a book or some positions.' USING ERRCODE = '22023';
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
        'basis', p_basis_code,
        'from', p_from,
        'to', p_to,
        'opening', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', o.book_id, 'positionId', o.position_id, 'account', o.account_code, 'amount', o.amount))
            FROM (
                SELECT e.book_id, l.position_id, l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date < p_from
                  AND (p_position_ids IS NULL OR l.position_id = ANY (p_position_ids))
                GROUP BY e.book_id, l.position_id, l.account_code
                HAVING SUM(l.amount) <> 0
            ) o
        ), '[]'::JSONB),
        'moves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', m.book_id, 'positionId', m.position_id, 'account', m.account_code, 'cause', m.cause, 'amount', m.amount))
            FROM (
                SELECT e.book_id, l.position_id, l.account_code, l.cause, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND (p_position_ids IS NULL OR l.position_id = ANY (p_position_ids))
                GROUP BY e.book_id, l.position_id, l.account_code, l.cause
                HAVING SUM(l.amount) <> 0
            ) m
        ), '[]'::JSONB),
        'faceOpening', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'positionId', f.position_id, 'face', f.face))
            FROM (
                SELECT book_id, position_id, SUM(face) AS face FROM accounting.face_moves
                WHERE book_id = ANY (v_books) AND basis_code = p_basis_code AND move_date < p_from
                  AND (p_position_ids IS NULL OR position_id = ANY (p_position_ids))
                GROUP BY book_id, position_id
            ) f
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'positionId', f.position_id, 'cause', f.cause, 'face', f.face))
            FROM (
                SELECT book_id, position_id, cause, SUM(face) AS face FROM accounting.face_moves
                WHERE book_id = ANY (v_books) AND basis_code = p_basis_code AND move_date BETWEEN p_from AND p_to
                  AND (p_position_ids IS NULL OR position_id = ANY (p_position_ids))
                GROUP BY book_id, position_id, cause
            ) f
        ), '[]'::JSONB),
        'books', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b, 'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = b),
                                                'lockedThrough', accounting.locked_through(b, p_basis_code), 'canManage', accounting.can_manage(b)))
            FROM unnest(v_books) b
        ), '[]'::JSONB),
        -- The chart and map the balances are read through: the client's, with the shared rows it has not replaced.
        'setup', CASE WHEN cardinality(v_books) > 0 THEN accounting.setup_for(accounting.client_of(v_books[1])) END
    );
END;
$$;

-- 6. What builds a position's P&L: its own journal lines, accrual segments, face
-- moves and lots for the days chosen. Given a book, its positions there; given
-- positions alone, those positions in every book the caller can read.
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
                                                'date', f.move_date, 'face', f.face, 'cause', f.cause) ORDER BY f.move_date, f.id)
            FROM accounting.face_moves f
            WHERE f.book_id = ANY (v_books) AND f.basis_code = p_basis_code AND f.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', l.book_id, 'id', l.lot_key, 'positionId', l.position_id, 'openedBy', l.opened_by,
                                                'tradeDate', l.trade_date, 'originalFace', l.original_face, 'originalCost', l.original_cost,
                                                'face', l.face, 'cost', l.cost) ORDER BY l.trade_date, l.lot_key)
            FROM accounting.lots l
            WHERE l.book_id = ANY (v_books) AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', r.book_id, 'lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key,
                                                'date', r.relief_date, 'face', r.face, 'cost', r.cost, 'proceeds', r.proceeds, 'gain', r.gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND r.position_id = ANY (p_position_ids)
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

-- 7. The positions the engine keeps, by book and basis (every basis when none is
-- given), for the Facilities tree.
CREATE OR REPLACE FUNCTION public.accounting_kept_positions(p_basis_code TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('bookId', k.book_id, 'basis', k.basis_code, 'positionId', k.position_id)), '[]'::JSONB)
    FROM (SELECT DISTINCT book_id, basis_code, position_id FROM accounting.lots WHERE p_basis_code IS NULL OR basis_code = p_basis_code) k
    WHERE accounting.can_read(k.book_id);
$$;

-- 8. Grants.
REVOKE ALL ON FUNCTION public.accounting_rollforward(TEXT, DATE, DATE, UUID, UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_activity(TEXT, DATE, DATE, UUID, UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_kept_positions(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_rollforward(TEXT, DATE, DATE, UUID, UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_activity(TEXT, DATE, DATE, UUID, UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_kept_positions(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
