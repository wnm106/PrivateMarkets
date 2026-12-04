-- Books as known at an earlier instant, and each entry read on the day it belongs to
-- (docs/INVESTMENT_ACCOUNTING.md, "As Of and Known").
--
-- As Of picks the day the books are read at: an entry counts on the day it belongs to, the day it
-- adjusts when it is a prior-day adjustment for a locked day, else its own accounting day. So a
-- paydown dated in November and booked after November was locked is in the books As Of the November
-- month end, once it is known.
--
-- Known picks which version of the books is read. The live books are the books as known now. An
-- as-known run is the books worked out by the engine from what was on record at an earlier instant
-- (values and links as known then, coverage set by then, days locked by then, entries posted by
-- then, manual events recorded by then). Its rows sit in the same tables as the live books, marked
-- with the run (as_known_run); the live books are the rows with none. Every reader takes p_run_id:
-- null reads the live books, an as-known run's id reads that run. As-known runs are never posted,
-- locked or written back, and are pruned after seven days.
--
-- Schema and functions only; no records.

-- ---------------------------------------------------------------------------
-- 1. Runs say which kind they are and, for an as-known run, the instant it was worked out as of.
-- ---------------------------------------------------------------------------

ALTER TABLE accounting.runs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'LIVE';
ALTER TABLE accounting.runs ADD COLUMN IF NOT EXISTS knowledge_at TIMESTAMPTZ;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounting_runs_kind_check') THEN
        ALTER TABLE accounting.runs ADD CONSTRAINT accounting_runs_kind_check
            CHECK (kind IN ('LIVE', 'AS_KNOWN') AND (kind = 'LIVE') = (knowledge_at IS NULL));
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_accounting_runs_known ON accounting.runs (book_id, basis_code, knowledge_at) WHERE kind = 'AS_KNOWN';
COMMENT ON COLUMN accounting.runs.kind IS
    'LIVE: the books as known now, replaced by each run. AS_KNOWN: the books worked out from what was on record at knowledge_at, kept beside the live books for seven days.';

-- ---------------------------------------------------------------------------
-- 2. The derived rows say which as-known run they belong to; the live books have none.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['journal_entries', 'lots', 'lot_reliefs', 'face_moves', 'accrual_segments',
                             'amortization_segments', 'commitment_segments', 'borrowing_segments'] LOOP
        EXECUTE format('ALTER TABLE accounting.%I ADD COLUMN IF NOT EXISTS as_known_run UUID REFERENCES accounting.runs(id) ON DELETE CASCADE', t);
        EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON accounting.%I (as_known_run) WHERE as_known_run IS NOT NULL', 'idx_accounting_' || t || '_known', t);
        EXECUTE format('COMMENT ON COLUMN accounting.%I.as_known_run IS %L', t,
                       'The as-known run this row belongs to; null for the live books.');
    END LOOP;
END $$;

-- A lot key is unique within the live books, and within each as-known run.
ALTER TABLE accounting.lots DROP CONSTRAINT IF EXISTS lots_book_id_basis_code_lot_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_lots_live ON accounting.lots (book_id, basis_code, lot_key) WHERE as_known_run IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounting_lots_known ON accounting.lots (as_known_run, lot_key) WHERE as_known_run IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. The two rules, each in one place. Plain SQL with no settings, so the planner inlines them.
-- ---------------------------------------------------------------------------

-- The day an entry counts on: the day it adjusts, or its own.
CREATE OR REPLACE FUNCTION accounting.entry_day(p_accounting_date DATE, p_adjusts_date DATE)
RETURNS DATE
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
    SELECT COALESCE(p_adjusts_date, p_accounting_date);
$$;
COMMENT ON FUNCTION accounting.entry_day(DATE, DATE) IS
    'The day a journal entry counts on As Of and in a period: the day it adjusts when it is a prior-day adjustment, else its own accounting day.';

-- Whether a derived row is in the books read: the live books (null) or one as-known run.
CREATE OR REPLACE FUNCTION accounting.in_books(p_as_known_run UUID, p_run_id UUID)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
    SELECT p_as_known_run IS NOT DISTINCT FROM p_run_id;
$$;
COMMENT ON FUNCTION accounting.in_books(UUID, UUID) IS
    'Whether a ledger row is in the books read: with no run, the live books (rows with no as-known run); with a run, that run''s rows.';

CREATE INDEX IF NOT EXISTS idx_accounting_entries_day
    ON accounting.journal_entries (book_id, basis_code, (accounting.entry_day(accounting_date, adjusts_date)));

-- The day a book's basis was locked through, as known at an instant.
CREATE OR REPLACE FUNCTION accounting.locked_through_at(p_book_id UUID, p_basis_code TEXT, p_knowledge TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT MAX(locked_through) FROM accounting.day_locks
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND locked_at <= p_knowledge;
$$;

-- A book's coverage as set at an instant: the latest row of each basis and position set by then.
CREATE OR REPLACE FUNCTION accounting.coverage_at(p_book_id UUID, p_knowledge TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'basis', c.basis_code, 'positionId', c.position_id, 'mode', c.mode, 'startsOn', c.starts_on,
        'note', c.note, 'setAt', c.set_at, 'setBy', c.set_by
    ) ORDER BY c.basis_code, c.position_id NULLS FIRST), '[]'::JSONB)
    FROM (
        SELECT DISTINCT ON (basis_code, position_id) *
        FROM accounting.coverage
        WHERE book_id = p_book_id AND set_at <= p_knowledge
        ORDER BY basis_code, position_id, set_at DESC
    ) c;
$$;

-- The run a reader reads with: the as-known run asked for, which must be this book's and basis's.
CREATE OR REPLACE FUNCTION accounting.known_run(p_book_id UUID, p_basis_code TEXT, p_run_id UUID)
RETURNS accounting.runs
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_run accounting.runs;
BEGIN
    IF p_run_id IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_run FROM accounting.runs
    WHERE id = p_run_id AND kind = 'AS_KNOWN' AND basis_code = p_basis_code AND (p_book_id IS NULL OR book_id = p_book_id);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such run of the books as known at an earlier time. It may have been pruned; ask again.' USING ERRCODE = 'P0002';
    END IF;
    RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION accounting.entry_day(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.in_books(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.locked_through_at(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.coverage_at(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION accounting.known_run(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Writing a run: one writer of the derived rows, for the live books and for an as-known run.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.write_run_rows(
    p_client UUID,
    p_book_id UUID,
    p_basis_code TEXT,
    p_run_id UUID,
    p_as_known UUID,
    p_locked_through DATE,
    p_run JSONB
)
RETURNS INTEGER[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_entry JSONB;
    v_entry_id UUID;
    v_entries INTEGER := 0;
    v_adjustments INTEGER := 0;
BEGIN
    FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_run -> 'entries', '[]'::JSONB)) LOOP
        IF p_locked_through IS NOT NULL AND (v_entry ->> 'accountingDate')::DATE <= p_locked_through THEN
            RAISE EXCEPTION 'An entry for % falls in a locked day.', v_entry ->> 'accountingDate' USING ERRCODE = '22023';
        END IF;
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, run_id, as_known_run, entry_key, accounting_date, adjusts_date, kind, event_key, description)
        VALUES (
            p_client, p_book_id, p_basis_code, p_run_id, p_as_known, v_entry ->> 'key', (v_entry ->> 'accountingDate')::DATE,
            NULLIF(v_entry ->> 'adjustsDate', '')::DATE, v_entry ->> 'kind', v_entry ->> 'eventId', COALESCE(v_entry ->> 'description', '')
        ) RETURNING id INTO v_entry_id;

        INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, role_code, amount, position_id, lot_key, cause, currency, local_amount)
        SELECT v_entry_id, l.ordinality::INTEGER, l.value ->> 'account', COALESCE(l.value ->> 'role', ''),
               round((l.value ->> 'amount')::NUMERIC, 2), NULLIF(l.value ->> 'positionId', '')::UUID,
               NULLIF(l.value ->> 'lotId', ''), l.value ->> 'cause',
               NULLIF(l.value ->> 'currency', ''), round((l.value ->> 'localAmount')::NUMERIC, 2)
        FROM jsonb_array_elements(v_entry -> 'lines') WITH ORDINALITY l;

        v_entries := v_entries + 1;
        IF v_entry ->> 'kind' = 'PRIOR_DAY' THEN
            v_adjustments := v_adjustments + 1;
        END IF;
    END LOOP;

    INSERT INTO accounting.lots (
        client_id, book_id, basis_code, run_id, as_known_run, lot_key, position_id, opened_by, trade_date, original_face, original_cost, face, cost,
        amortized, amortization_method, maturity, yield, currency, redemption
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, l ->> 'id', (l ->> 'positionId')::UUID, l ->> 'openedBy', (l ->> 'tradeDate')::DATE,
           round((l ->> 'originalFace')::NUMERIC, 2), round((l ->> 'originalCost')::NUMERIC, 2),
           round((l ->> 'face')::NUMERIC, 2), round((l ->> 'cost')::NUMERIC, 2),
           round(COALESCE((l ->> 'amortized')::NUMERIC, 0), 2), l -> 'amortization' ->> 'method',
           NULLIF(l -> 'amortization' ->> 'maturity', '')::DATE, (l -> 'amortization' ->> 'yield')::NUMERIC,
           NULLIF(l ->> 'currency', ''), round((l -> 'amortization' ->> 'redemption')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'lots', '[]'::JSONB)) l;

    INSERT INTO accounting.lot_reliefs (
        client_id, book_id, basis_code, run_id, as_known_run, lot_key, position_id, event_key, relief_date, face, cost, proceeds, gain,
        amortization, method, holding_days, fx_gain
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, r ->> 'lotId', (r ->> 'positionId')::UUID, r ->> 'eventId', (r ->> 'date')::DATE,
           round((r ->> 'face')::NUMERIC, 2), round((r ->> 'cost')::NUMERIC, 2),
           round((r ->> 'proceeds')::NUMERIC, 2), round((r ->> 'gain')::NUMERIC, 2),
           round(COALESCE((r ->> 'amortization')::NUMERIC, 0), 2), r ->> 'method', (r ->> 'holdingDays')::INTEGER,
           round(COALESCE((r ->> 'fxGain')::NUMERIC, 0), 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'reliefs', '[]'::JSONB)) r;

    INSERT INTO accounting.face_moves (client_id, book_id, basis_code, run_id, as_known_run, lot_key, position_id, event_key, move_date, face, cost, cause, currency)
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, m ->> 'lotId', (m ->> 'positionId')::UUID, m ->> 'eventId', (m ->> 'date')::DATE,
           round((m ->> 'face')::NUMERIC, 2), round(COALESCE((m ->> 'cost')::NUMERIC, 0), 2), m ->> 'cause', NULLIF(m ->> 'currency', '')
    FROM jsonb_array_elements(COALESCE(p_run -> 'faceMoves', '[]'::JSONB)) m;

    INSERT INTO accounting.amortization_segments (
        client_id, book_id, basis_code, run_id, as_known_run, lot_key, position_id, starts_on, ends_on, days, face, carrying_start, carrying_end,
        amount, method, yield, coupon_rate, maturity, note, redemption
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, a ->> 'lotId', (a ->> 'positionId')::UUID, (a ->> 'startsOn')::DATE, (a ->> 'endsOn')::DATE,
           (a ->> 'days')::INTEGER, round((a ->> 'face')::NUMERIC, 2), round((a ->> 'carryingStart')::NUMERIC, 2), round((a ->> 'carryingEnd')::NUMERIC, 2),
           round((a ->> 'amount')::NUMERIC, 2), a ->> 'method', (a ->> 'yield')::NUMERIC, (a ->> 'couponRate')::NUMERIC,
           (a ->> 'maturity')::DATE, a ->> 'note', round((a ->> 'redemption')::NUMERIC, 2)
    FROM jsonb_array_elements(COALESCE(p_run -> 'amortization', '[]'::JSONB)) a;

    INSERT INTO accounting.accrual_segments (
        client_id, book_id, basis_code, run_id, as_known_run, lot_key, position_id, starts_on, ends_on, days, face, rate_kind, index_code, index_rate,
        index_from, spread, floor_rate, all_in_rate, pik_rate, day_count, year_fraction, cash, pik, terms_from, contract_id, term_label, note,
        pay_date, payment_end, adjustment
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, s ->> 'lotId', (s ->> 'positionId')::UUID, (s ->> 'startsOn')::DATE, (s ->> 'endsOn')::DATE,
           (s ->> 'days')::INTEGER, round((s ->> 'face')::NUMERIC, 2), s ->> 'kind', s ->> 'index', (s ->> 'indexRate')::NUMERIC,
           s ->> 'indexFrom', (s ->> 'spread')::NUMERIC, (s ->> 'floor')::NUMERIC, (s ->> 'allInRate')::NUMERIC,
           COALESCE((s ->> 'pikRate')::NUMERIC, 0), s ->> 'dayCount', (s ->> 'yearFraction')::NUMERIC,
           round((s ->> 'cash')::NUMERIC, 2), round((s ->> 'pik')::NUMERIC, 2), s ->> 'termsFrom',
           NULLIF(s ->> 'contractId', '')::UUID, COALESCE(s ->> 'termLabel', ''), s ->> 'note',
           NULLIF(s ->> 'payDate', '')::DATE, NULLIF(s ->> 'paymentEnd', '')::DATE,
           CASE WHEN jsonb_typeof(s -> 'adjustment') = 'object' THEN s -> 'adjustment' END
    FROM jsonb_array_elements(COALESCE(p_run -> 'segments', '[]'::JSONB)) s;

    INSERT INTO accounting.commitment_segments (
        client_id, book_id, basis_code, run_id, as_known_run, position_id, revolving, starts_on, ends_on, days, commitment, funded, undrawn,
        fee_rate, day_count, year_fraction, fee, contract_id, term_label, note
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, (c ->> 'positionId')::UUID, COALESCE((c ->> 'revolving')::BOOLEAN, FALSE),
           (c ->> 'startsOn')::DATE, (c ->> 'endsOn')::DATE, (c ->> 'days')::INTEGER,
           round((c ->> 'commitment')::NUMERIC, 2), round((c ->> 'funded')::NUMERIC, 2), round((c ->> 'undrawn')::NUMERIC, 2),
           (c ->> 'feeRate')::NUMERIC, c ->> 'dayCount', (c ->> 'yearFraction')::NUMERIC, round(COALESCE((c ->> 'fee')::NUMERIC, 0), 2),
           NULLIF(c ->> 'contractId', '')::UUID, COALESCE(c ->> 'termLabel', ''), c ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'commitments', '[]'::JSONB)) c;

    INSERT INTO accounting.borrowing_segments (
        client_id, book_id, basis_code, run_id, as_known_run, facility_id, starts_on, ends_on, days, drawn, charged, commitment, undrawn,
        index_code, index_rate, spread, all_in_rate, day_count, year_fraction, interest, fee_rate, fee, contract_id, term_label, note
    )
    SELECT p_client, p_book_id, p_basis_code, p_run_id, p_as_known, (b ->> 'facilityId')::UUID, (b ->> 'startsOn')::DATE, (b ->> 'endsOn')::DATE,
           (b ->> 'days')::INTEGER, round((b ->> 'drawn')::NUMERIC, 2), round((b ->> 'charged')::NUMERIC, 2),
           round((b ->> 'commitment')::NUMERIC, 2), round(COALESCE((b ->> 'undrawn')::NUMERIC, 0), 2),
           b ->> 'index', (b ->> 'indexRate')::NUMERIC, (b ->> 'spread')::NUMERIC, (b ->> 'allInRate')::NUMERIC,
           b ->> 'dayCount', (b ->> 'yearFraction')::NUMERIC, round(COALESCE((b ->> 'interest')::NUMERIC, 0), 2),
           (b ->> 'feeRate')::NUMERIC, round(COALESCE((b ->> 'fee')::NUMERIC, 0), 2),
           NULLIF(b ->> 'contractId', '')::UUID, COALESCE(b ->> 'termLabel', ''), b ->> 'note'
    FROM jsonb_array_elements(COALESCE(p_run -> 'borrowings', '[]'::JSONB)) b;

    RETURN ARRAY[v_entries, v_adjustments];
END;
$$;
REVOKE ALL ON FUNCTION accounting.write_run_rows(UUID, UUID, TEXT, UUID, UUID, DATE, JSONB) FROM PUBLIC, anon, authenticated;

-- The live run's figures on each position, written back as dated values. Filled in by
-- 20261213120000_accounting_position_figures.sql; until then it writes nothing.
CREATE OR REPLACE FUNCTION accounting.write_position_figures(p_book_id UUID, p_basis_code TEXT)
RETURNS INTEGER
LANGUAGE sql
SET search_path = accounting, pg_temp
AS $$ SELECT 0 $$;
REVOKE ALL ON FUNCTION accounting.write_position_figures(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- The live books: replaces the open days and the derived rows, and records what the run restated.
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
    v_counts INTEGER[];
    v_replaced_entries INTEGER;
    v_replaced_pnl NUMERIC;
    v_prev_at TIMESTAMPTZ;
    v_old_days JSONB;
    v_new_days JSONB;
    v_restated JSONB := '{}'::JSONB;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    -- The live run this one replaces, and its P&L by the day each entry belongs to.
    SELECT r.finished_at INTO v_prev_at FROM accounting.runs r
    WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE'
    ORDER BY r.finished_at DESC LIMIT 1;
    SELECT COUNT(*) INTO v_replaced_entries
    FROM accounting.journal_entries e
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED' AND e.as_known_run IS NULL;
    SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB), COALESCE(SUM(x.pnl), 0)
    INTO v_old_days, v_replaced_pnl
    FROM (
        SELECT accounting.entry_day(e.accounting_date, e.adjusts_date)::TEXT AS day,
               COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines l ON l.entry_id = e.id
        LEFT JOIN LATERAL (
            SELECT account_type FROM accounting.accounts x
            WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
            ORDER BY x.client_id NULLS LAST LIMIT 1
        ) a ON TRUE
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED' AND e.as_known_run IS NULL
        GROUP BY 1
    ) x;

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced, sweeps, true_ups, kind)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl),
        COALESCE(p_run -> 'sweeps', '[]'::JSONB),
        COALESCE(p_run -> 'trueUps', '[]'::JSONB),
        'LIVE'
    ) RETURNING id INTO v_run;

    DELETE FROM accounting.journal_entries
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND as_known_run IS NULL;
    DELETE FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.face_moves WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.accrual_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.amortization_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.commitment_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.borrowing_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;

    v_counts := accounting.write_run_rows(v_client, p_book_id, p_basis_code, v_run, NULL, p_locked_through, p_run);
    -- The figures on each position follow the books in the same transaction.
    PERFORM accounting.write_position_figures(p_book_id, p_basis_code);

    -- What the run restated: each day it moved the P&L of against the run before, and the events
    -- recorded or changed since that run that are dated before it (a backdated paydown, a correction).
    IF v_prev_at IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB) INTO v_new_days
        FROM (
            SELECT accounting.entry_day(e.accounting_date, e.adjusts_date)::TEXT AS day,
                   COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            LEFT JOIN LATERAL (
                SELECT account_type FROM accounting.accounts x
                WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
                ORDER BY x.client_id NULLS LAST LIMIT 1
            ) a ON TRUE
            WHERE e.run_id = v_run
            GROUP BY 1
        ) x;
        WITH days AS (
            SELECT k AS day, COALESCE((v_old_days ->> k)::NUMERIC, 0) AS before, COALESCE((v_new_days ->> k)::NUMERIC, 0) AS after
            FROM (SELECT jsonb_object_keys(v_old_days) AS k UNION SELECT jsonb_object_keys(v_new_days)) keys
        ), moved AS (
            SELECT * FROM days
            WHERE abs(after - before) >= 0.005 AND (v_old_days ? day OR day::DATE < v_prev_at::DATE)
        )
        SELECT jsonb_build_object(
            'since', v_prev_at,
            'pnl', COALESCE((SELECT round(SUM(after - before), 2) FROM moved), 0),
            'dayCount', (SELECT COUNT(*) FROM moved),
            'days', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', day, 'before', round(before, 2), 'after', round(after, 2)) ORDER BY day)
                              FROM (SELECT * FROM moved ORDER BY day LIMIT 400) m), '[]'::JSONB),
            'events', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                    'effectiveDate', ev.effective_date, 'amount', ev.amount, 'recordedAt', ev.recorded_at,
                                                    'change', CASE WHEN ev.status = 'CANCELLED' THEN 'CANCELLED' WHEN ev.version > 1 THEN 'CHANGED' ELSE 'NEW' END,
                                                    'label', ev.source_label)
                                 ORDER BY ev.effective_date, ev.event_key)
                FROM (
                    SELECT * FROM accounting.events ev
                    WHERE ev.book_id = p_book_id AND ev.superseded_at IS NULL
                      AND ev.recorded_at > v_prev_at AND ev.effective_date < v_prev_at::DATE
                    ORDER BY ev.effective_date, ev.event_key LIMIT 50
                ) ev
            ), '[]'::JSONB)
        ) INTO v_restated;
    END IF;

    UPDATE accounting.runs SET entry_count = v_counts[1], adjustment_count = v_counts[2], restated = v_restated WHERE id = v_run;
    RETURN v_run;
END;
$$;

-- Drops as-known runs with their rows. The rows go first: each also points at its run through run_id,
-- whose check runs before the as_known_run cascade would take them.
CREATE OR REPLACE FUNCTION accounting.drop_known_runs(p_runs UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    DELETE FROM accounting.journal_entries WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.lot_reliefs WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.lots WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.face_moves WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.accrual_segments WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.amortization_segments WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.commitment_segments WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.borrowing_segments WHERE as_known_run = ANY (p_runs);
    DELETE FROM accounting.runs WHERE id = ANY (p_runs) AND kind = 'AS_KNOWN';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION accounting.drop_known_runs(UUID[]) FROM PUBLIC, anon, authenticated;

-- The books as known at an earlier instant, kept beside the live books. Its entries are split at the
-- day lock known then; it replaces nothing, is never posted, locked or written back.
CREATE OR REPLACE FUNCTION public.accounting_write_known_run(
    p_book_id UUID,
    p_basis_code TEXT,
    p_knowledge TIMESTAMPTZ,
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
    v_counts INTEGER[];
    v_at TIMESTAMPTZ := date_trunc('minute', p_knowledge);
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    IF p_knowledge IS NULL OR p_knowledge >= now() THEN
        RAISE EXCEPTION 'The books as known now are the live books; give an earlier time.' USING ERRCODE = '22023';
    END IF;
    IF accounting.locked_through_at(p_book_id, p_basis_code, p_knowledge) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'The run was split at a lock other than the one known then.' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-known:' || p_book_id::TEXT || ':' || p_basis_code || ':' || v_at::TEXT, 0));
    -- One as-known run per book, basis and minute: a second worked out for the same minute replaces it.
    PERFORM accounting.drop_known_runs(ARRAY(
        SELECT id FROM accounting.runs WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'AS_KNOWN' AND knowledge_at = v_at));

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced, sweeps, true_ups, kind, knowledge_at)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        '{}'::JSONB,
        COALESCE(p_run -> 'sweeps', '[]'::JSONB),
        COALESCE(p_run -> 'trueUps', '[]'::JSONB),
        'AS_KNOWN', v_at
    ) RETURNING id INTO v_run;

    v_counts := accounting.write_run_rows(v_client, p_book_id, p_basis_code, v_run, v_run, p_locked_through, p_run);
    UPDATE accounting.runs SET entry_count = v_counts[1], adjustment_count = v_counts[2] WHERE id = v_run;
    RETURN v_run;
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_write_known_run(UUID, TEXT, TIMESTAMPTZ, DATE, JSONB, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_write_known_run(UUID, TEXT, TIMESTAMPTZ, DATE, JSONB, UUID) TO service_role;

-- As-known runs older than the days given go, with their rows.
CREATE OR REPLACE FUNCTION public.accounting_prune_known_runs(p_days INTEGER DEFAULT 7)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.require_service_role();
    RETURN accounting.drop_known_runs(ARRAY(
        SELECT id FROM accounting.runs WHERE kind = 'AS_KNOWN' AND finished_at < now() - make_interval(days => GREATEST(COALESCE(p_days, 7), 1))));
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_prune_known_runs(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_prune_known_runs(INTEGER) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. What a run reads: as known now, or as known at an instant.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.accounting_run_inputs(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.accounting_run_inputs(
    p_book_id UUID,
    p_basis_code TEXT,
    p_knowledge TIMESTAMPTZ DEFAULT NULL,
    p_derived_kinds TEXT[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE := CASE WHEN p_knowledge IS NULL THEN accounting.locked_through(p_book_id, p_basis_code)
                          ELSE accounting.locked_through_at(p_book_id, p_basis_code, p_knowledge) END;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'clientId', v_client,
        'bookId', p_book_id,
        'basis', p_basis_code,
        'lockedThrough', v_locked,
        'knowledge', p_knowledge,
        'setup', accounting.setup_for(v_client),
        'coverage', CASE WHEN p_knowledge IS NULL THEN accounting.coverage_for(p_book_id) ELSE accounting.coverage_at(p_book_id, p_knowledge) END,
        -- As known at an instant: the version of each event in force then. The events the engine records
        -- from what is on file (p_derived_kinds) are left out: the run works them out from the values as known then.
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', e.event_key, 'typeCode', e.type_code, 'bookId', e.book_id, 'positionId', e.position_id,
                'effectiveDate', e.effective_date, 'settleDate', e.settle_date, 'amount', e.amount, 'face', e.face,
                'currency', e.currency, 'lines', e.detail -> 'lines', 'lotIds', e.detail -> 'lotIds',
                'settleGiven', COALESCE((e.detail ->> 'settleGiven')::BOOLEAN, FALSE), 'accruedInterest', (e.detail ->> 'accruedInterest')::NUMERIC,
                'source', jsonb_build_object('kind', e.source_kind, 'id', e.source_id, 'label', e.source_label)
            ) ORDER BY e.effective_date, e.event_key)
            FROM accounting.events e
            WHERE e.book_id = p_book_id AND e.status = 'ACTIVE'
              AND CASE WHEN p_knowledge IS NULL THEN e.superseded_at IS NULL
                       ELSE e.recorded_at <= p_knowledge AND (e.superseded_at IS NULL OR e.superseded_at > p_knowledge)
                            AND NOT (e.source_kind = ANY (COALESCE(p_derived_kinds, '{}'))) END
        ), '[]'::JSONB),
        'posted', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'cause', l.cause, 'amount', l.amount
            ))
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'POSTED' AND e.as_known_run IS NULL
              AND (p_knowledge IS NULL OR e.posted_at <= p_knowledge)
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_run_inputs(UUID, TEXT, TIMESTAMPTZ, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_run_inputs(UUID, TEXT, TIMESTAMPTZ, TEXT[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Asking for the books as known at an instant: the cached run, or a queued job.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accounting_request_known_run(p_book_id UUID, p_basis_code TEXT, p_knowledge TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_at TIMESTAMPTZ := date_trunc('minute', p_knowledge);
    v_run accounting.runs;
    v_key TEXT;
    v_job UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_knowledge IS NULL OR p_knowledge >= now() THEN
        RETURN jsonb_build_object('status', 'LIVE');
    END IF;
    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'AS_KNOWN' AND knowledge_at = v_at
    ORDER BY finished_at DESC LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object('status', 'READY', 'runId', v_run.id, 'knowledgeAt', v_run.knowledge_at, 'finishedAt', v_run.finished_at);
    END IF;

    -- Anyone who can read the book may ask: the job works out what was on record then, and changes nothing live.
    v_key := 'accounting-known:' || p_book_id::TEXT || ':' || p_basis_code || ':' || to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, run_after, dedupe_key, requested_by)
    VALUES (v_client, 'accounting.as_known',
            jsonb_build_object('bookId', p_book_id, 'basis', p_basis_code, 'knowledge', v_at),
            2, NOW(), v_key, auth.uid())
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
    RETURNING id INTO v_job;
    IF v_job IS NULL THEN
        SELECT id INTO v_job FROM ops.job_runs WHERE dedupe_key = v_key AND status IN ('QUEUED', 'RUNNING');
    END IF;
    RETURN jsonb_build_object('status', 'PENDING', 'jobRunId', v_job, 'knowledgeAt', v_at);
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_request_known_run(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_request_known_run(UUID, TEXT, TIMESTAMPTZ) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The readers: the live books, or one as-known run; each entry on the day it belongs to.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.accounting_book(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_book(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE DEFAULT NULL,
    p_to DATE DEFAULT NULL,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
    v_from DATE := COALESCE(p_from, date_trunc('month', COALESCE(p_to, CURRENT_DATE))::DATE);
    v_known accounting.runs;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from > v_to THEN
        RAISE EXCEPTION 'The first day is after the last.' USING ERRCODE = '22023';
    END IF;
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);

    RETURN jsonb_build_object(
        'bookId', p_book_id,
        'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = p_book_id),
        'basis', p_basis_code,
        'from', v_from,
        'to', v_to,
        'asKnown', CASE WHEN v_known.id IS NULL THEN NULL ELSE jsonb_build_object('runId', v_known.id, 'knowledgeAt', v_known.knowledge_at, 'finishedAt', v_known.finished_at) END,
        'setup', accounting.setup_for(v_client),
        'coverage', CASE WHEN v_known.id IS NULL THEN accounting.coverage_for(p_book_id) ELSE accounting.coverage_at(p_book_id, v_known.knowledge_at) END,
        'lockedThrough', CASE WHEN v_known.id IS NULL THEN accounting.locked_through(p_book_id, p_basis_code) ELSE v_known.locked_through END,
        'canManage', accounting.can_manage(p_book_id) AND v_known.id IS NULL,
        'locks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lockedThrough', l.locked_through, 'postedEntries', l.posted_entries, 'note', l.note,
                                                'lockedAt', l.locked_at, 'lockedBy', l.locked_by) ORDER BY l.locked_at DESC)
            FROM (SELECT * FROM accounting.day_locks WHERE book_id = p_book_id AND basis_code = p_basis_code
                    AND (v_known.id IS NULL OR locked_at <= v_known.knowledge_at)
                  ORDER BY locked_at DESC LIMIT 60) l
        ), '[]'::JSONB),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'lockedThrough', r.locked_through, 'events', r.event_count,
                                      'entries', r.entry_count, 'adjustments', r.adjustment_count, 'flags', r.flags, 'skipped', r.skipped, 'replaced', r.replaced,
                                      'kind', r.kind, 'knowledgeAt', r.knowledge_at)
            FROM accounting.runs r
            WHERE CASE WHEN v_known.id IS NULL THEN r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE' ELSE r.id = v_known.id END
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'runs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                                'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags), 'replaced', r.replaced) ORDER BY r.finished_at DESC)
            FROM (SELECT * FROM accounting.runs WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE' ORDER BY finished_at DESC LIMIT 20) r
        ), '[]'::JSONB),
        'eventsSinceRun', CASE WHEN v_known.id IS NULL THEN (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = p_book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE'), '-infinity'::TIMESTAMPTZ)
        ) ELSE 0 END,
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'amount', b.amount) ORDER BY b.account_code)
            FROM (
                SELECT l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) < v_from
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
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN v_from AND v_to AND e.accounting_date >= v_from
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
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN v_from AND v_to AND e.accounting_date >= v_from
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
            FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', relief_date,
                                                'face', face, 'cost', cost, 'amortization', amortization, 'proceeds', proceeds, 'gain', gain,
                                                'method', method, 'holdingDays', holding_days) ORDER BY relief_date, id)
            FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE, UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.accounting_rollforward(TEXT, DATE, DATE, UUID, UUID[]);
CREATE OR REPLACE FUNCTION public.accounting_rollforward(
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_book_id UUID DEFAULT NULL,
    p_position_ids UUID[] DEFAULT NULL,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_books UUID[];
    v_known accounting.runs;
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
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);

    SELECT array_agg(DISTINCT b) INTO v_books
    FROM (
        SELECT COALESCE(p_book_id, v_known.book_id) AS b WHERE COALESCE(p_book_id, v_known.book_id) IS NOT NULL
        UNION
        SELECT DISTINCT l.book_id FROM accounting.lots l
        WHERE p_book_id IS NULL AND v_known.id IS NULL AND l.as_known_run IS NULL
          AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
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
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) < p_from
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
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN p_from AND p_to AND e.accounting_date >= p_from
                  AND (p_position_ids IS NULL OR l.position_id = ANY (p_position_ids))
                GROUP BY e.book_id, l.position_id, l.account_code, l.cause
                HAVING SUM(l.amount) <> 0
            ) m
        ), '[]'::JSONB),
        'faceOpening', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'positionId', f.position_id, 'face', f.face))
            FROM (
                SELECT book_id, position_id, SUM(face) AS face FROM accounting.face_moves
                WHERE book_id = ANY (v_books) AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id) AND move_date < p_from
                  AND (p_position_ids IS NULL OR position_id = ANY (p_position_ids))
                GROUP BY book_id, position_id
            ) f
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'positionId', f.position_id, 'cause', f.cause, 'face', f.face))
            FROM (
                SELECT book_id, position_id, cause, SUM(face) AS face FROM accounting.face_moves
                WHERE book_id = ANY (v_books) AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id) AND move_date BETWEEN p_from AND p_to
                  AND (p_position_ids IS NULL OR position_id = ANY (p_position_ids))
                GROUP BY book_id, position_id, cause
            ) f
        ), '[]'::JSONB),
        'books', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b, 'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = b),
                                                'lockedThrough', CASE WHEN v_known.id IS NULL THEN accounting.locked_through(b, p_basis_code) ELSE v_known.locked_through END,
                                                'canManage', accounting.can_manage(b) AND v_known.id IS NULL))
            FROM unnest(v_books) b
        ), '[]'::JSONB),
        -- The chart and map the balances are read through: the client's, with the shared rows it has not replaced.
        'setup', CASE WHEN cardinality(v_books) > 0 THEN accounting.setup_for(accounting.client_of(v_books[1])) END
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_rollforward(TEXT, DATE, DATE, UUID, UUID[], UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_rollforward(TEXT, DATE, DATE, UUID, UUID[], UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.accounting_transactions(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_transactions(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_known accounting.runs;
BEGIN
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);

    RETURN jsonb_build_object(
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'entryId', x.id, 'date', x.accounting_date, 'adjustsDate', x.adjusts_date, 'kind', x.kind, 'status', x.status,
                'eventId', x.event_key, 'description', x.description, 'positionId', x.position_id, 'byRole', x.by_role, 'causes', x.causes,
                'event', x.event, 'byRoleLocal', x.by_role_local, 'currencies', x.currencies
            ) ORDER BY x.accounting_date, x.entry_key)
            FROM (
                SELECT e.id, e.accounting_date, e.adjusts_date, e.kind, e.status, e.event_key, e.entry_key, e.description,
                       (array_agg(l.position_id) FILTER (WHERE l.position_id IS NOT NULL))[1] AS position_id,
                       (SELECT jsonb_object_agg(r.role_code, r.amount) FROM (
                            SELECT l2.role_code, SUM(l2.amount) AS amount FROM accounting.journal_lines l2
                            WHERE l2.entry_id = e.id GROUP BY l2.role_code
                        ) r) AS by_role,
                       CASE WHEN bool_or(l.local_amount IS DISTINCT FROM l.amount AND l.local_amount IS NOT NULL) THEN
                           (SELECT jsonb_object_agg(r.role_code, jsonb_build_object('currency', r.currency, 'amount', r.amount)) FROM (
                                SELECT l2.role_code, MIN(l2.currency) AS currency, SUM(COALESCE(l2.local_amount, l2.amount)) AS amount
                                FROM accounting.journal_lines l2
                                WHERE l2.entry_id = e.id GROUP BY l2.role_code
                            ) r)
                       END AS by_role_local,
                       to_jsonb(array_agg(DISTINCT l.currency) FILTER (WHERE l.currency IS NOT NULL)) AS currencies,
                       to_jsonb(array_agg(DISTINCT l.cause)) AS causes,
                       (SELECT jsonb_build_object('typeCode', ev.type_code, 'effectiveDate', ev.effective_date, 'settleDate', ev.settle_date,
                                                  'amount', ev.amount, 'face', ev.face, 'currency', ev.currency, 'sourceKind', ev.source_kind,
                                                  'sourceId', ev.source_id, 'sourceLabel', ev.source_label)
                        FROM accounting.events ev
                        WHERE ev.book_id = e.book_id AND ev.event_key = e.event_key
                          AND CASE WHEN v_known.id IS NULL THEN ev.superseded_at IS NULL
                                   ELSE ev.recorded_at <= v_known.knowledge_at AND (ev.superseded_at IS NULL OR ev.superseded_at > v_known.knowledge_at) END
                        ORDER BY ev.version DESC
                        LIMIT 1) AS event
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN p_from AND p_to AND e.accounting_date >= p_from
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
                SELECT l.position_id, to_char(accounting.entry_day(e.accounting_date, e.adjusts_date), 'YYYY-MM') AS month,
                       MIN(accounting.entry_day(e.accounting_date, e.adjusts_date)) AS first_day, MAX(accounting.entry_day(e.accounting_date, e.adjusts_date)) AS last_day,
                       COUNT(DISTINCT accounting.entry_day(e.accounting_date, e.adjusts_date)) AS days, l.cause, l.role_code, SUM(l.amount) AS amount,
                       CASE WHEN bool_and(e.status = 'POSTED') THEN 'POSTED' WHEN bool_or(e.status = 'POSTED') THEN 'PART' ELSE 'COMPUTED' END AS status
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN p_from AND p_to AND e.accounting_date >= p_from
                  AND e.kind = 'ACCRUAL'
                GROUP BY l.position_id, to_char(accounting.entry_day(e.accounting_date, e.adjusts_date), 'YYYY-MM'), l.cause, l.role_code
            ) a
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key, 'date', r.relief_date,
                                                'face', r.face, 'cost', r.cost, 'amortization', r.amortization, 'proceeds', r.proceeds, 'gain', r.gain,
                                                'method', r.method, 'holdingDays', r.holding_days, 'fxGain', r.fx_gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND accounting.in_books(r.as_known_run, v_known.id)
              AND r.relief_date BETWEEN p_from AND p_to
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_transactions(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_transactions(UUID, TEXT, DATE, DATE, UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.accounting_activity(TEXT, DATE, DATE, UUID, UUID[]);
CREATE OR REPLACE FUNCTION public.accounting_activity(
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_book_id UUID DEFAULT NULL,
    p_position_ids UUID[] DEFAULT NULL,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_books UUID[];
    v_known accounting.runs;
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
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);

    SELECT array_agg(DISTINCT b) INTO v_books
    FROM (
        SELECT COALESCE(p_book_id, v_known.book_id) AS b WHERE COALESCE(p_book_id, v_known.book_id) IS NOT NULL
        UNION
        SELECT DISTINCT l.book_id FROM accounting.lots l
        WHERE p_book_id IS NULL AND v_known.id IS NULL AND l.as_known_run IS NULL
          AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
    ) x
    WHERE accounting.can_read(b);

    RETURN jsonb_build_object(
        -- Interest received against accrued, payment by payment, from each book's latest live run (or the as-known run).
        'trueUps', COALESCE((
            SELECT jsonb_agg(t.value || jsonb_build_object('bookId', lr.book_id) ORDER BY t.value ->> 'positionId', t.value ->> 'paymentEnd')
            FROM (
                SELECT DISTINCT ON (r.book_id) r.book_id, r.true_ups
                FROM accounting.runs r
                WHERE CASE WHEN v_known.id IS NULL THEN r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND r.kind = 'LIVE' ELSE r.id = v_known.id END
                ORDER BY r.book_id, r.finished_at DESC
            ) lr
            CROSS JOIN LATERAL jsonb_array_elements(lr.true_ups) t
            WHERE (t.value ->> 'positionId')::UUID = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', e.book_id, 'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind,
                'status', e.status, 'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount,
                'currency', l.currency, 'localAmount', l.local_amount
            ) ORDER BY e.accounting_date, e.entry_key, l.line_no)
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
              AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN p_from AND p_to AND e.accounting_date >= p_from
              AND l.position_id = ANY (p_position_ids)
              AND (e.kind <> 'ACCRUAL' OR cardinality(p_position_ids) <= 5)
        ), '[]'::JSONB),
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', s.book_id, 'lotId', s.lot_key, 'positionId', s.position_id, 'startsOn', s.starts_on, 'endsOn', s.ends_on, 'days', s.days,
                'face', s.face, 'kind', s.rate_kind, 'index', s.index_code, 'indexRate', s.index_rate, 'indexFrom', s.index_from, 'spread', s.spread,
                'floor', s.floor_rate, 'allInRate', s.all_in_rate, 'pikRate', s.pik_rate, 'dayCount', s.day_count, 'yearFraction', s.year_fraction,
                'cash', s.cash, 'pik', s.pik, 'termsFrom', s.terms_from, 'contractId', s.contract_id, 'termLabel', s.term_label, 'note', s.note,
                'payDate', s.pay_date, 'paymentEnd', s.payment_end, 'adjustment', s.adjustment
            ) ORDER BY s.position_id, s.starts_on, s.lot_key)
            FROM accounting.accrual_segments s
            WHERE s.book_id = ANY (v_books) AND s.basis_code = p_basis_code AND accounting.in_books(s.as_known_run, v_known.id)
              AND s.position_id = ANY (p_position_ids) AND s.starts_on <= p_to AND s.ends_on > p_from
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'lotId', f.lot_key, 'positionId', f.position_id, 'eventId', f.event_key,
                                                'date', f.move_date, 'face', f.face, 'cost', f.cost, 'cause', f.cause, 'currency', f.currency) ORDER BY f.move_date, f.id)
            FROM accounting.face_moves f
            WHERE f.book_id = ANY (v_books) AND f.basis_code = p_basis_code AND accounting.in_books(f.as_known_run, v_known.id)
              AND f.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', l.book_id, 'id', l.lot_key, 'positionId', l.position_id, 'openedBy', l.opened_by,
                                                'tradeDate', l.trade_date, 'originalFace', l.original_face, 'originalCost', l.original_cost,
                                                'face', l.face, 'cost', l.cost, 'amortized', l.amortized, 'currency', l.currency,
                                                'amortization', CASE WHEN l.amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', l.amortization_method, 'maturity', l.maturity, 'yield', l.yield, 'redemption', l.redemption) END
                                                ) ORDER BY l.trade_date, l.lot_key)
            FROM accounting.lots l
            WHERE l.book_id = ANY (v_books) AND l.basis_code = p_basis_code AND accounting.in_books(l.as_known_run, v_known.id)
              AND l.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', r.book_id, 'lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key,
                                                'date', r.relief_date, 'face', r.face, 'cost', r.cost, 'amortization', r.amortization,
                                                'proceeds', r.proceeds, 'gain', r.gain, 'method', r.method, 'holdingDays', r.holding_days, 'fxGain', r.fx_gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND accounting.in_books(r.as_known_run, v_known.id)
              AND r.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'amortization', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', a.book_id, 'lotId', a.lot_key, 'positionId', a.position_id, 'startsOn', a.starts_on, 'endsOn', a.ends_on, 'days', a.days,
                'face', a.face, 'carryingStart', a.carrying_start, 'carryingEnd', a.carrying_end, 'amount', a.amount, 'method', a.method,
                'yield', a.yield, 'couponRate', a.coupon_rate, 'maturity', a.maturity, 'note', a.note, 'redemption', a.redemption
            ) ORDER BY a.position_id, a.starts_on, a.lot_key)
            FROM accounting.amortization_segments a
            WHERE a.book_id = ANY (v_books) AND a.basis_code = p_basis_code AND accounting.in_books(a.as_known_run, v_known.id)
              AND a.position_id = ANY (p_position_ids) AND a.starts_on <= p_to
        ), '[]'::JSONB),
        'commitments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', c.book_id, 'positionId', c.position_id, 'revolving', c.revolving, 'startsOn', c.starts_on, 'endsOn', c.ends_on,
                'days', c.days, 'commitment', c.commitment, 'funded', c.funded, 'undrawn', c.undrawn, 'feeRate', c.fee_rate,
                'dayCount', c.day_count, 'yearFraction', c.year_fraction, 'fee', c.fee, 'contractId', c.contract_id,
                'termLabel', c.term_label, 'note', c.note
            ) ORDER BY c.position_id, c.starts_on)
            FROM accounting.commitment_segments c
            WHERE c.book_id = ANY (v_books) AND c.basis_code = p_basis_code AND accounting.in_books(c.as_known_run, v_known.id)
              AND c.position_id = ANY (p_position_ids) AND c.starts_on <= p_to AND c.ends_on > p_from
        ), '[]'::JSONB),
        -- What the positions' lines added up to before the first day, by book, position and account.
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b.book_id, 'positionId', b.position_id, 'account', b.account_code, 'amount', b.amount)
                             ORDER BY b.book_id, b.position_id, b.account_code)
            FROM (
                SELECT e.book_id, l.position_id, l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) < p_from
                  AND l.position_id = ANY (p_position_ids)
                GROUP BY e.book_id, l.position_id, l.account_code
                HAVING SUM(l.amount) <> 0
            ) b
        ), '[]'::JSONB),
        -- With more than five positions each day's accrual entry is added up by account and cause over the positions.
        'accrualDays', CASE WHEN cardinality(p_position_ids) <= 5 THEN '[]'::JSONB ELSE COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', a.book_id, 'entryId', a.entry_id, 'accountingDate', a.accounting_date, 'adjustsDate', a.adjusts_date,
                                                'status', a.status, 'description', a.description, 'account', a.account_code, 'role', a.role_code,
                                                'cause', a.cause, 'amount', a.amount, 'positions', a.positions)
                             ORDER BY a.accounting_date, a.book_id, a.account_code, a.cause)
            FROM (
                SELECT e.book_id, e.id AS entry_id, e.accounting_date, e.adjusts_date, e.status, e.description, l.account_code, l.role_code, l.cause,
                       SUM(l.amount) AS amount, COUNT(DISTINCT l.position_id) AS positions
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN p_from AND p_to AND e.accounting_date >= p_from
                  AND e.kind = 'ACCRUAL' AND l.position_id = ANY (p_position_ids)
                GROUP BY e.book_id, e.id, e.accounting_date, e.adjusts_date, e.status, e.description, l.account_code, l.role_code, l.cause
            ) a
        ), '[]'::JSONB) END,
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', ev.book_id, 'id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'face', ev.face, 'currency', ev.currency,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = ANY (v_books) AND ev.status = 'ACTIVE' AND ev.position_id = ANY (p_position_ids)
              AND CASE WHEN v_known.id IS NULL THEN ev.superseded_at IS NULL
                       ELSE ev.recorded_at <= v_known.knowledge_at AND (ev.superseded_at IS NULL OR ev.superseded_at > v_known.knowledge_at) END
              AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_activity(TEXT, DATE, DATE, UUID, UUID[], UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_activity(TEXT, DATE, DATE, UUID, UUID[], UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.accounting_borrowings(UUID, TEXT, DATE, DATE);
CREATE OR REPLACE FUNCTION public.accounting_borrowings(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_known accounting.runs;
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);
    RETURN jsonb_build_object(
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'facilityId', b.facility_id, 'startsOn', b.starts_on, 'endsOn', b.ends_on, 'days', b.days, 'drawn', b.drawn,
                'charged', b.charged, 'commitment', b.commitment, 'undrawn', b.undrawn, 'index', b.index_code, 'indexRate', b.index_rate,
                'spread', b.spread, 'allInRate', b.all_in_rate, 'dayCount', b.day_count, 'yearFraction', b.year_fraction,
                'interest', b.interest, 'feeRate', b.fee_rate, 'fee', b.fee, 'contractId', b.contract_id, 'termLabel', b.term_label, 'note', b.note
            ) ORDER BY b.facility_id, b.starts_on)
            FROM accounting.borrowing_segments b
            WHERE b.book_id = p_book_id AND b.basis_code = p_basis_code AND accounting.in_books(b.as_known_run, v_known.id)
              AND b.starts_on <= p_to AND b.ends_on > p_from
        ), '[]'::JSONB),
        'sweeps', COALESCE((
            SELECT r.sweeps FROM accounting.runs r
            WHERE CASE WHEN v_known.id IS NULL THEN r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE' ELSE r.id = v_known.id END
            ORDER BY r.finished_at DESC LIMIT 1
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', ev.event_key, 'typeCode', ev.type_code, 'facilityId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'currency', ev.currency,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = p_book_id AND ev.status = 'ACTIVE'
              AND CASE WHEN v_known.id IS NULL THEN ev.superseded_at IS NULL
                       ELSE ev.recorded_at <= v_known.knowledge_at AND (ev.superseded_at IS NULL OR ev.superseded_at > v_known.knowledge_at) END
              AND ev.source_kind IN ('FACILITY_DRAW', 'BORROWING_OPENING') AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_borrowings(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_borrowings(UUID, TEXT, DATE, DATE, UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.accounting_restated(UUID, TEXT);
CREATE OR REPLACE FUNCTION public.accounting_restated(p_book_id UUID, p_basis_code TEXT, p_run_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    -- An as-known run restates nothing: it replaces no run.
    IF p_run_id IS NOT NULL THEN
        PERFORM accounting.known_run(p_book_id, p_basis_code, p_run_id);
        RETURN NULL;
    END IF;
    RETURN (
        SELECT jsonb_build_object('runId', r.id, 'finishedAt', r.finished_at, 'restated', r.restated)
        FROM accounting.runs r
        WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE'
        ORDER BY r.finished_at DESC LIMIT 1
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_restated(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_restated(UUID, TEXT, UUID) TO authenticated, service_role;

-- The books list reads the live runs only.
CREATE OR REPLACE FUNCTION public.accounting_books()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
    WITH current AS (
        SELECT DISTINCT ON (book_id, basis_code) *
        FROM accounting.coverage
        WHERE position_id IS NULL
          AND client_id IN (SELECT tenancy.current_client_ids())
        ORDER BY book_id, basis_code, set_at DESC
    ),
    visible AS (
        SELECT c.* FROM current c WHERE accounting.can_read(c.book_id)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'bookId', v.book_id,
        'bookCode', e.entity_code,
        'bookName', e.entity_name,
        'clientId', v.client_id,
        'basis', v.basis_code,
        'mode', v.mode,
        'startsOn', v.starts_on,
        'lockedThrough', accounting.locked_through(v.book_id, v.basis_code),
        'positionOverrides', (SELECT COUNT(DISTINCT p.position_id) FROM accounting.coverage p WHERE p.book_id = v.book_id AND p.basis_code = v.basis_code AND p.position_id IS NOT NULL),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                      'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags))
            FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code AND r.kind = 'LIVE'
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'eventsSinceRun', (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = v.book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code AND r.kind = 'LIVE'), '-infinity'::TIMESTAMPTZ)
        ),
        'canManage', accounting.can_manage(v.book_id)
    ) ORDER BY e.entity_name, v.basis_code), '[]'::JSONB)
    FROM visible v
    JOIN entity_instances.master_entities e ON e.id = v.book_id;
$$;

-- The positions the engine keeps are those in the live books.
CREATE OR REPLACE FUNCTION public.accounting_kept_positions(p_basis_code TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('bookId', k.book_id, 'basis', k.basis_code, 'positionId', k.position_id)), '[]'::JSONB)
    FROM (SELECT DISTINCT book_id, basis_code, position_id FROM accounting.lots
          WHERE as_known_run IS NULL AND (p_basis_code IS NULL OR basis_code = p_basis_code)) k
    WHERE accounting.can_read(k.book_id);
$$;

-- A lock posts the live books' open days, from the latest live run.
CREATE OR REPLACE FUNCTION public.accounting_lock_day(
    p_book_id UUID,
    p_basis_code TEXT,
    p_through DATE,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
    v_run accounting.runs;
    v_blocking INTEGER;
    v_posted INTEGER;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_through IS NULL OR p_through > CURRENT_DATE THEN
        RAISE EXCEPTION 'A day can be locked once it has started, not before.' USING ERRCODE = '22023';
    END IF;

    -- One lock at a time per book and basis.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_locked IS NOT NULL AND p_through <= v_locked THEN
        RAISE EXCEPTION 'Already locked through %.', v_locked USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Run the books before locking a day.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RAISE EXCEPTION 'Events have changed since the last run. Run the books, then lock.' USING ERRCODE = '22023';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE');
    IF v_blocking > 0 THEN
        RAISE EXCEPTION 'The last run left % event(s) unposted (no account, no rule, no exchange rate, or not in balance). Fix them before locking.', v_blocking USING ERRCODE = '22023';
    END IF;

    UPDATE accounting.journal_entries
    SET status = 'POSTED', posted_at = NOW(), posted_by = auth.uid()
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND as_known_run IS NULL AND accounting_date <= p_through;
    GET DIAGNOSTICS v_posted = ROW_COUNT;

    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through, run_id, posted_entries, note, locked_by)
    VALUES (v_client, p_book_id, p_basis_code, p_through, v_run.id, v_posted, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());

    RETURN jsonb_build_object('lockedThrough', p_through, 'postedEntries', v_posted, 'previous', v_locked);
END;
$$;

NOTIFY pgrst, 'reload schema';
