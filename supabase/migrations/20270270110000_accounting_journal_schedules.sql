-- Accounting: recurring journals and expense schedules (Accounting > Journals > Recurring).
--
-- A schedule books the same journal each month or quarter end on one book: a fixed amount accrued
-- each period (audit, administration, legal: debit the expense, credit the accrual), or a prepaid
-- amount spread evenly over its periods (debit the expense, credit the prepaid asset). A cap stops
-- it once that much is booked in all (organisational costs borne by the fund up to a limit).
--
-- It is approved once: with maker-checker on, a schedule waits for a second person before it books
-- anything, unless each period's amount is at or below the client's journal amount. Each period is
-- then a manual journal of its own (source MANUAL_JOURNAL, key sched:<schedule>:<period end>, detail
-- scheduleId), so it lists, voids, reverses and locks like any journal. A period whose journal was
-- voided is not booked again.
--
--   accounting_set_journal_schedule     records a schedule.
--   accounting_decide_journal_schedule  approves or rejects one waiting (not the person who entered it).
--   accounting_end_journal_schedule     ends one from a day, with a reason.
--   accounting_book_due_schedules       books every period that has ended and is not booked yet, on
--                                       one book or every book the caller manages; the accounting
--                                       run calls it for its book first.
--   accounting_journal_schedules        what the Recurring tab reads.
--
-- Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.journal_schedules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    kind TEXT NOT NULL CHECK (kind IN ('FIXED', 'AMORTIZE')),
    debit_account TEXT NOT NULL,
    credit_account TEXT NOT NULL,
    amount NUMERIC(20, 2) NOT NULL CHECK (amount > 0),
    frequency TEXT NOT NULL CHECK (frequency IN ('MONTHLY', 'QUARTERLY')),
    starts_on DATE NOT NULL,
    ends_on DATE,
    cap NUMERIC(20, 2) CHECK (cap IS NULL OR cap > 0),
    basis TEXT,
    currency TEXT,
    status TEXT NOT NULL CHECK (status IN ('PROPOSED', 'ACTIVE', 'REJECTED', 'ENDED')),
    note TEXT,
    entered_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    decision_note TEXT,
    ended_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ended_at TIMESTAMPTZ,
    end_reason TEXT,
    stopped_on DATE,
    CHECK (kind <> 'AMORTIZE' OR ends_on IS NOT NULL),
    CHECK (ends_on IS NULL OR ends_on >= starts_on),
    CHECK (debit_account <> credit_account)
);
CREATE INDEX IF NOT EXISTS idx_accounting_journal_schedules ON accounting.journal_schedules (book_id, status);
COMMENT ON TABLE accounting.journal_schedules IS
    'A recurring journal on a book: FIXED books amount each period end (debit, credit); AMORTIZE spreads amount evenly over the periods from starts_on to ends_on. cap stops it at that total. Approved once; each period is a manual journal keyed sched:<id>:<period end>.';
ALTER TABLE accounting.journal_schedules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.journal_schedules FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.schedule_periods(p_schedule accounting.journal_schedules, p_through DATE)
RETURNS TABLE (period_end DATE, amount NUMERIC)
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    v_step INTERVAL := CASE WHEN p_schedule.frequency = 'QUARTERLY' THEN INTERVAL '3 months' ELSE INTERVAL '1 month' END;
    v_unit TEXT := CASE WHEN p_schedule.frequency = 'QUARTERLY' THEN 'quarter' ELSE 'month' END;
    v_first DATE := (date_trunc(v_unit, p_schedule.starts_on) + v_step - INTERVAL '1 day')::DATE;
    v_last DATE := COALESCE(p_schedule.ends_on, p_through);
    v_count INT;
    v_each NUMERIC;
    v_at INT := 0;
    v_day DATE;
    v_total NUMERIC := 0;
    v_amount NUMERIC;
BEGIN
    -- Every period end from the first to the schedule's end (or the day asked for), each the last day of its period.
    IF p_schedule.kind = 'AMORTIZE' THEN
        SELECT COUNT(*) INTO v_count FROM generate_series(0, 1200) i
        WHERE (date_trunc(v_unit, v_first + (i * v_step)) + v_step - INTERVAL '1 day')::DATE <= (date_trunc(v_unit, p_schedule.ends_on) + v_step - INTERVAL '1 day')::DATE;
        v_each := round(p_schedule.amount / GREATEST(v_count, 1), 2);
    END IF;
    LOOP
        v_day := (date_trunc(v_unit, p_schedule.starts_on + (v_at * v_step)) + v_step - INTERVAL '1 day')::DATE;
        EXIT WHEN v_day > (date_trunc(v_unit, v_last) + v_step - INTERVAL '1 day')::DATE OR v_day > p_through OR v_at > 1200;
        v_at := v_at + 1;
        IF p_schedule.kind = 'AMORTIZE' THEN
            -- The last period takes what rounding left.
            v_amount := CASE WHEN v_at = v_count THEN p_schedule.amount - v_each * (v_count - 1) ELSE v_each END;
        ELSE
            v_amount := p_schedule.amount;
        END IF;
        IF p_schedule.cap IS NOT NULL THEN
            v_amount := LEAST(v_amount, p_schedule.cap - v_total);
        END IF;
        EXIT WHEN v_amount <= 0;
        v_total := v_total + v_amount;
        period_end := v_day;
        amount := v_amount;
        RETURN NEXT;
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION accounting.schedule_periods(accounting.journal_schedules, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_journal_schedule(
    p_book_id UUID, p_name TEXT, p_kind TEXT, p_debit_account TEXT, p_credit_account TEXT, p_amount NUMERIC,
    p_frequency TEXT, p_starts_on DATE, p_ends_on DATE DEFAULT NULL, p_options JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_basis TEXT := NULLIF(btrim(COALESCE(p_options ->> 'basis', '')), '');
    v_cap NUMERIC := NULLIF(p_options ->> 'cap', '')::NUMERIC;
    v_currency TEXT := upper(NULLIF(btrim(COALESCE(p_options ->> 'currency', '')), ''));
    v_starts DATE;
    v_refusal TEXT;
    v_status TEXT;
    v_row accounting.journal_schedules;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF NULLIF(btrim(COALESCE(p_name, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Name the schedule: say what it books.' USING ERRCODE = '22023';
    END IF;
    IF p_kind NOT IN ('FIXED', 'AMORTIZE') OR p_frequency NOT IN ('MONTHLY', 'QUARTERLY') THEN
        RAISE EXCEPTION 'A schedule is FIXED or AMORTIZE, MONTHLY or QUARTERLY.' USING ERRCODE = '22023';
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'The amount is more than zero.' USING ERRCODE = '22023';
    END IF;
    IF p_starts_on IS NULL OR (p_ends_on IS NOT NULL AND p_ends_on < p_starts_on) OR (p_kind = 'AMORTIZE' AND p_ends_on IS NULL) THEN
        RAISE EXCEPTION 'A schedule starts on a day and ends on or after it; one that spreads an amount needs its end.' USING ERRCODE = '22023';
    END IF;
    SELECT MIN(c.starts_on) INTO v_starts FROM accounting.coverage c WHERE c.book_id = p_book_id AND c.position_id IS NULL;
    IF v_starts IS NULL THEN
        RAISE EXCEPTION 'This book is not set up in Accounting.' USING ERRCODE = '22023';
    END IF;
    IF p_starts_on < v_starts THEN
        RAISE EXCEPTION 'A schedule starts on or after % (when the books start).', v_starts USING ERRCODE = '22023';
    END IF;
    IF v_basis IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.coverage WHERE book_id = p_book_id AND position_id IS NULL AND basis_code = v_basis) THEN
        RAISE EXCEPTION 'This book does not keep the % basis.', v_basis USING ERRCODE = '22023';
    END IF;
    v_refusal := accounting.manual_journal_refusal(v_client, jsonb_build_array(
        jsonb_build_object('account', p_debit_account, 'amount', 1), jsonb_build_object('account', p_credit_account, 'amount', -1)));
    IF v_refusal IS NOT NULL OR p_debit_account = p_credit_account THEN
        RAISE EXCEPTION '%', COALESCE(v_refusal, 'The debit and credit are on two accounts.') USING ERRCODE = '22023';
    END IF;
    v_status := CASE WHEN accounting.journal_needs_approval(v_client, p_amount) THEN 'PROPOSED' ELSE 'ACTIVE' END;
    INSERT INTO accounting.journal_schedules (
        client_id, book_id, name, kind, debit_account, credit_account, amount, frequency, starts_on, ends_on, cap, basis, currency, status, note, entered_by
    ) VALUES (
        v_client, p_book_id, btrim(p_name), p_kind, p_debit_account, p_credit_account, round(p_amount, 2), p_frequency, p_starts_on, p_ends_on,
        round(v_cap, 2), v_basis, v_currency, v_status, NULLIF(btrim(COALESCE(p_options ->> 'note', '')), ''), auth.uid()
    ) RETURNING * INTO v_row;
    RETURN jsonb_build_object('id', v_row.id, 'status', v_row.status);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_journal_schedule(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, DATE, DATE, JSONB) IS
    'Records a recurring journal on a book: FIXED books the amount each month or quarter end; AMORTIZE spreads it over the periods to ends_on. options { basis, cap, currency, note }. Waits for a second person when maker-checker is on and the amount is over the client''s journal amount. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_decide_journal_schedule(p_schedule_id UUID, p_approve BOOLEAN, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.journal_schedules;
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
    SELECT * INTO v_row FROM accounting.journal_schedules WHERE id = p_schedule_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_manage(v_row.book_id) THEN
        RAISE EXCEPTION 'There is no such schedule, or you cannot change it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT tenancy.has_permission(v_row.client_id, 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to approve or reject a schedule.' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'PROPOSED' THEN
        RAISE EXCEPTION 'Only a schedule waiting for approval can be approved or rejected.' USING ERRCODE = '22023';
    END IF;
    IF p_approve AND v_row.entered_by IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'You entered this schedule. A second person approves it.' USING ERRCODE = '42501';
    END IF;
    IF NOT p_approve AND v_note IS NULL THEN
        RAISE EXCEPTION 'Say why the schedule is rejected.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.journal_schedules
    SET status = CASE WHEN p_approve THEN 'ACTIVE' ELSE 'REJECTED' END, decided_by = auth.uid(), decided_at = NOW(), decision_note = v_note
    WHERE id = p_schedule_id;
    RETURN jsonb_build_object('id', p_schedule_id, 'status', CASE WHEN p_approve THEN 'ACTIVE' ELSE 'REJECTED' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_end_journal_schedule(p_schedule_id UUID, p_ends_on DATE, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.journal_schedules;
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
    SELECT * INTO v_row FROM accounting.journal_schedules WHERE id = p_schedule_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_manage(v_row.book_id) THEN
        RAISE EXCEPTION 'There is no such schedule, or you cannot change it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.status NOT IN ('ACTIVE', 'PROPOSED') THEN
        RAISE EXCEPTION 'This schedule has already ended or was rejected.' USING ERRCODE = '22023';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the schedule ends.' USING ERRCODE = '22023';
    END IF;
    IF p_ends_on IS NULL OR p_ends_on < v_row.starts_on - 1 THEN
        RAISE EXCEPTION 'A schedule ends on or after the day before it starts.' USING ERRCODE = '22023';
    END IF;
    -- Periods ending after the day given are not booked; a spread amount leaves the rest unbooked.
    UPDATE accounting.journal_schedules
    SET status = 'ENDED', ended_by = auth.uid(), ended_at = NOW(), end_reason = v_reason, stopped_on = p_ends_on
    WHERE id = p_schedule_id;
    RETURN jsonb_build_object('id', p_schedule_id, 'status', 'ENDED');
END;
$$;

-- Books each ended period of the schedules on a book (or every book the caller manages) not booked yet.
CREATE OR REPLACE FUNCTION public.accounting_book_due_schedules(p_book_id UUID DEFAULT NULL, p_through DATE DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_through DATE := LEAST(COALESCE(p_through, CURRENT_DATE), CURRENT_DATE);
    v_worker BOOLEAN := auth.uid() IS NULL AND COALESCE(current_setting('request.jwt.claims', TRUE)::JSONB ->> 'role', '') = 'service_role';
    v_row accounting.journal_schedules;
    v_period RECORD;
    v_key TEXT;
    v_starts DATE;
    v_locked DATE;
    v_booked INT := 0;
    v_books UUID[] := '{}';
BEGIN
    IF p_book_id IS NOT NULL AND NOT v_worker AND NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    FOR v_row IN
        SELECT * FROM accounting.journal_schedules s
        WHERE s.status IN ('ACTIVE', 'ENDED') AND (p_book_id IS NULL OR s.book_id = p_book_id)
          AND (v_worker OR accounting.can_manage(s.book_id))
        ORDER BY s.book_id, s.starts_on
    LOOP
        SELECT MIN(c.starts_on) INTO v_starts FROM accounting.coverage c WHERE c.book_id = v_row.book_id AND c.position_id IS NULL;
        CONTINUE WHEN v_starts IS NULL;
        PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || v_row.book_id::TEXT, 0));
        FOR v_period IN SELECT * FROM accounting.schedule_periods(v_row, v_through) LOOP
            CONTINUE WHEN v_period.period_end < v_starts;
            -- A schedule that ended books only the periods it was in force for.
            CONTINUE WHEN v_row.stopped_on IS NOT NULL AND v_period.period_end > v_row.stopped_on;
            v_key := 'sched:' || v_row.id::TEXT || ':' || v_period.period_end::TEXT;
            CONTINUE WHEN EXISTS (SELECT 1 FROM accounting.events WHERE book_id = v_row.book_id AND event_key = v_key);
            INSERT INTO accounting.events (
                client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
                currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
            ) VALUES (
                v_row.client_id, v_row.book_id, NULL, v_key, 1, 'MANUAL', v_period.period_end, v_period.period_end, v_period.amount, NULL,
                COALESCE(v_row.currency, 'USD'),
                jsonb_strip_nulls(jsonb_build_object(
                    'lines', jsonb_build_array(
                        jsonb_strip_nulls(jsonb_build_object('role', v_row.debit_account, 'amount', v_period.amount, 'basis', v_row.basis)),
                        jsonb_strip_nulls(jsonb_build_object('role', v_row.credit_account, 'amount', -v_period.amount, 'basis', v_row.basis))),
                    'basis', v_row.basis, 'scheduleId', v_row.id, 'scheduleName', v_row.name,
                    'enteredBy', v_row.entered_by, 'enteredByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = v_row.entered_by), 'enteredAt', clock_timestamp(),
                    'approvedBy', v_row.decided_by, 'approvedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = v_row.decided_by), 'approvedAt', v_row.decided_at
                )),
                'MANUAL_JOURNAL', v_key, v_row.name || ', ' || to_char(v_period.period_end, 'Mon YYYY'), 'ACTIVE',
                md5(v_key || ':' || v_period.amount::TEXT), auth.uid()
            );
            v_booked := v_booked + 1;
            IF NOT v_row.book_id = ANY (v_books) THEN v_books := v_books || v_row.book_id; END IF;
        END LOOP;
    END LOOP;
    IF NOT v_worker THEN
        PERFORM public.accounting_request_run(b, NULL) FROM unnest(v_books) b;
    END IF;
    RETURN jsonb_build_object('booked', v_booked, 'books', to_jsonb(v_books));
END;
$$;
COMMENT ON FUNCTION public.accounting_book_due_schedules(UUID, DATE) IS
    'Books every ended period of the approved schedules on a book (or every book the caller manages) that is not booked yet, each as a manual journal keyed sched:<schedule>:<period end>. A voided period is not booked again. The accounting run calls it for its book first. Needs accounting.manage, or the worker.';

CREATE OR REPLACE FUNCTION public.accounting_journal_schedules(p_to DATE DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', s.id, 'clientId', s.client_id, 'bookId', s.book_id,
        'name', s.name, 'kind', s.kind, 'debitAccount', s.debit_account, 'creditAccount', s.credit_account, 'amount', s.amount,
        'frequency', s.frequency, 'startsOn', s.starts_on, 'endsOn', s.ends_on, 'cap', s.cap, 'basis', s.basis, 'currency', s.currency,
        'status', s.status, 'note', s.note, 'enteredBy', s.entered_by,
        'enteredByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.entered_by), 'enteredAt', s.entered_at,
        'decidedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.decided_by), 'decidedAt', s.decided_at, 'decisionNote', s.decision_note,
        'endedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.ended_by), 'endedAt', s.ended_at, 'endReason', s.end_reason, 'stoppedOn', s.stopped_on,
        'canManage', accounting.can_manage(s.book_id),
        'periods', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('periodEnd', p.period_end, 'amount', p.amount,
                'booked', e.status, 'key', 'sched:' || s.id::TEXT || ':' || p.period_end::TEXT) ORDER BY p.period_end)
            FROM accounting.schedule_periods(s, COALESCE(s.ends_on, (date_trunc('year', COALESCE(p_to, CURRENT_DATE)) + INTERVAL '2 years' - INTERVAL '1 day')::DATE)) p
            LEFT JOIN accounting.events e ON e.book_id = s.book_id AND e.event_key = 'sched:' || s.id::TEXT || ':' || p.period_end::TEXT AND e.superseded_at IS NULL
        ), '[]'::JSONB)
    ) ORDER BY s.book_id, s.name), '[]'::JSONB)
    FROM accounting.journal_schedules s
    WHERE s.client_id IN (SELECT tenancy.current_client_ids()) AND accounting.can_read(s.book_id);
$$;
COMMENT ON FUNCTION public.accounting_journal_schedules(DATE) IS
    'Every schedule on the books the caller reads, with its periods (through its end, or two years on for one with no end) and each period''s journal status.';

REVOKE ALL ON FUNCTION public.accounting_set_journal_schedule(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, DATE, DATE, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_decide_journal_schedule(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_end_journal_schedule(UUID, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_book_due_schedules(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_journal_schedules(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_journal_schedule(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT, DATE, DATE, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_decide_journal_schedule(UUID, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_end_journal_schedule(UUID, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_book_due_schedules(UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_journal_schedules(DATE) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
