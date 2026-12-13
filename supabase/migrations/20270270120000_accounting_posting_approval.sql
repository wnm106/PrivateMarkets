-- Accounting: maker-checker on every posting a person makes, not only workflows and manual journals.
--
-- Capital events and their cancellation, investor closes, management fee and carry accruals, pickups
-- from held entities and administrator loads booked straight to the ledger on one person's click.
-- With maker-checker on for the client (accounting.workflow_settings), each now waits for a second
-- person:
--
--   * The function a person calls is a gate in front of the one that books. The gate works the
--     booking out in full inside a savepoint (so every check the booking makes is made now, and the
--     person is told at once what is wrong), rolls it back, and keeps the call as a posting waiting
--     for approval (accounting.pending_postings): what it is, its book, day and amount, and the
--     arguments it was called with. Nothing reaches the books or the owners' records.
--   * accounting_decide_pending_posting approves it (another person with accounting.approve), which
--     makes the same call then, or rejects it with a reason. The person who entered it may withdraw it.
--   * With maker-checker off, or for the worker, or inside another booking (an investor close books
--     its capital events), the gate calls straight through, as before.
--
-- The booking functions keep their bodies; they move to the accounting schema under the names
-- accounting.book_<name> and are not callable by a person. A later migration that changes one
-- changes accounting.book_<name>, not the public gate.
--
-- Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.pending_postings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('CAPITAL_EVENT', 'CAPITAL_CANCEL', 'INVESTOR_CLOSE', 'FUND_ACCRUAL', 'PICKUP', 'ADMIN_LOAD')),
    summary TEXT NOT NULL,
    effective_date DATE,
    amount NUMERIC(20, 2),
    call JSONB NOT NULL,
    preview JSONB,
    status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
    entered_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    note TEXT,
    result JSONB
);
CREATE INDEX IF NOT EXISTS idx_accounting_pending_postings ON accounting.pending_postings (client_id, status, entered_at DESC);
COMMENT ON TABLE accounting.pending_postings IS
    'A booking a person asked for while maker-checker is on, waiting for a second person: a capital event or its cancellation, an investor close, a fee or carry accrual, a pickup, or an administrator load. call holds the arguments; approving makes the call. Kept whatever is decided.';
ALTER TABLE accounting.pending_postings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.pending_postings FROM PUBLIC, anon, authenticated;

-- Move each booking function behind its gate, once.
DO $move$
DECLARE
    v_item RECORD;
BEGIN
    FOR v_item IN SELECT * FROM (VALUES
        ('accounting_post_capital_event', 'book_capital_event', 'uuid, text, date, jsonb, jsonb, text'),
        ('accounting_cancel_capital_event', 'book_capital_cancel', 'uuid, text, text'),
        ('accounting_post_investor_close', 'book_investor_close', 'uuid, date, jsonb, jsonb, text'),
        ('accounting_post_fund_accrual', 'book_fund_accrual', 'uuid, text, date, date, numeric, jsonb'),
        ('accounting_post_pickup', 'book_pickup', 'uuid, uuid, text, date, date, text, jsonb, jsonb'),
        ('accounting_load_admin_entries', 'book_admin_entries', 'uuid, jsonb, jsonb, boolean')
    ) AS t(public_name, inner_name, args) LOOP
        IF to_regprocedure(format('accounting.%s(%s)', v_item.inner_name, v_item.args)) IS NULL THEN
            EXECUTE format('ALTER FUNCTION public.%s(%s) SET SCHEMA accounting', v_item.public_name, v_item.args);
            EXECUTE format('ALTER FUNCTION accounting.%s(%s) RENAME TO %s', v_item.public_name, v_item.args, v_item.inner_name);
        END IF;
        EXECUTE format('REVOKE ALL ON FUNCTION accounting.%s(%s) FROM PUBLIC, anon, authenticated', v_item.inner_name, v_item.args);
    END LOOP;
END
$move$;

-- Whether a booking goes straight through: maker-checker off, the worker, or a booking inside another.
CREATE OR REPLACE FUNCTION accounting.posting_goes_through(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(current_setting('accounting.posting_through', TRUE), '') = 'on'
        OR auth.uid() IS NULL
        OR NOT accounting.approval_required(p_client_id);
$$;
REVOKE ALL ON FUNCTION accounting.posting_goes_through(UUID) FROM PUBLIC, anon, authenticated;

-- Makes a kept call: the booking function the kind names, with the arguments as kept. Bookings
-- inside it go straight through.
CREATE OR REPLACE FUNCTION accounting.make_posting_call(p_kind TEXT, p_call JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_before TEXT := COALESCE(current_setting('accounting.posting_through', TRUE), '');
    v_out JSONB;
BEGIN
    PERFORM set_config('accounting.posting_through', 'on', TRUE);
    v_out := CASE p_kind
        WHEN 'CAPITAL_EVENT' THEN accounting.book_capital_event((p_call ->> 'p_book_id')::UUID, p_call ->> 'p_kind', (p_call ->> 'p_date')::DATE,
            p_call -> 'p_lines', COALESCE(p_call -> 'p_detail', '{}'::JSONB), p_call ->> 'p_key')
        WHEN 'CAPITAL_CANCEL' THEN accounting.book_capital_cancel((p_call ->> 'p_book_id')::UUID, p_call ->> 'p_key', p_call ->> 'p_reason')
        WHEN 'INVESTOR_CLOSE' THEN accounting.book_investor_close((p_call ->> 'p_book_id')::UUID, (p_call ->> 'p_date')::DATE, p_call -> 'p_events',
            COALESCE(p_call -> 'p_detail', '{}'::JSONB), p_call ->> 'p_key')
        WHEN 'FUND_ACCRUAL' THEN accounting.book_fund_accrual((p_call ->> 'p_book_id')::UUID, p_call ->> 'p_kind', (p_call ->> 'p_from')::DATE,
            (p_call ->> 'p_period_end')::DATE, (p_call ->> 'p_amount')::NUMERIC, COALESCE(p_call -> 'p_detail', '{}'::JSONB))
        WHEN 'PICKUP' THEN accounting.book_pickup((p_call ->> 'p_holder_book_id')::UUID, (p_call ->> 'p_investee_book_id')::UUID, p_call ->> 'p_basis_code',
            (p_call ->> 'p_from')::DATE, (p_call ->> 'p_period_end')::DATE, p_call ->> 'p_method', p_call -> 'p_lines', COALESCE(p_call -> 'p_detail', '{}'::JSONB))
        WHEN 'ADMIN_LOAD' THEN accounting.book_admin_entries((p_call ->> 'p_book_id')::UUID, p_call -> 'p_file', p_call -> 'p_entries', FALSE)
    END;
    PERFORM set_config('accounting.posting_through', v_before, TRUE);
    RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION accounting.make_posting_call(TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- The gate: straight through, or worked out in a savepoint, rolled back and kept for a second person.
CREATE OR REPLACE FUNCTION accounting.gate_posting(p_kind TEXT, p_book_id UUID, p_summary TEXT, p_date DATE, p_amount NUMERIC, p_call JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_preview JSONB;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR accounting.posting_goes_through(v_client) THEN
        RETURN accounting.make_posting_call(p_kind, p_call);
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    BEGIN
        v_preview := accounting.make_posting_call(p_kind, p_call);
        RAISE EXCEPTION 'posting worked out' USING ERRCODE = 'P0A01';
    EXCEPTION WHEN SQLSTATE 'P0A01' THEN
        NULL;
    END;
    INSERT INTO accounting.pending_postings (client_id, book_id, kind, summary, effective_date, amount, call, preview, entered_by)
    VALUES (v_client, p_book_id, p_kind, p_summary, p_date, round(p_amount, 2), p_call, v_preview, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('status', 'PROPOSED', 'pendingId', v_id, 'waitsForApproval', TRUE, 'preview', v_preview);
END;
$$;
REVOKE ALL ON FUNCTION accounting.gate_posting(TEXT, UUID, TEXT, DATE, NUMERIC, JSONB) FROM PUBLIC, anon, authenticated;

-- The gates, under the names people call.
CREATE OR REPLACE FUNCTION public.accounting_post_capital_event(p_book_id UUID, p_kind TEXT, p_date DATE, p_lines JSONB, p_detail JSONB DEFAULT '{}'::JSONB, p_key TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.gate_posting('CAPITAL_EVENT', p_book_id,
        initcap(lower(COALESCE(p_kind, ''))) || ' of capital',
        p_date,
        (SELECT SUM(abs(COALESCE((l ->> 'amount')::NUMERIC, 0))) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::JSONB END) l),
        jsonb_build_object('p_book_id', p_book_id, 'p_kind', p_kind, 'p_date', p_date, 'p_lines', p_lines, 'p_detail', COALESCE(p_detail, '{}'::JSONB), 'p_key', p_key));
$$;
COMMENT ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) IS
    'Records a capital event on a book (accounting.book_capital_event says how). With maker-checker on it is kept for a second person instead (status PROPOSED, pendingId). Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_cancel_capital_event(p_book_id UUID, p_key TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.gate_posting('CAPITAL_CANCEL', p_book_id,
        'Cancel capital event: ' || COALESCE(NULLIF(btrim(p_reason), ''), p_key),
        (SELECT c.effective_date FROM accounting.capital_events c WHERE c.book_id = p_book_id AND c.event_key = p_key AND c.superseded_at IS NULL LIMIT 1),
        NULL,
        jsonb_build_object('p_book_id', p_book_id, 'p_key', p_key, 'p_reason', p_reason));
$$;
COMMENT ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) IS
    'Cancels a capital event with a reason (accounting.book_capital_cancel). With maker-checker on it is kept for a second person instead. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_post_investor_close(p_book_id UUID, p_date DATE, p_events JSONB, p_detail JSONB DEFAULT '{}'::JSONB, p_key TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.gate_posting('INVESTOR_CLOSE', p_book_id,
        'Investor close: ' || COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(p_events) = 'array' THEN p_events ELSE '[]'::JSONB END), 0)::TEXT || ' capital events',
        p_date, NULL,
        jsonb_build_object('p_book_id', p_book_id, 'p_date', p_date, 'p_events', p_events, 'p_detail', COALESCE(p_detail, '{}'::JSONB), 'p_key', p_key));
$$;
COMMENT ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) IS
    'Books an investor close as its capital events, all or none (accounting.book_investor_close). With maker-checker on it is kept for a second person instead. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_post_fund_accrual(p_book_id UUID, p_kind TEXT, p_from DATE, p_period_end DATE, p_amount NUMERIC, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.gate_posting('FUND_ACCRUAL', p_book_id,
        CASE upper(COALESCE(p_kind, '')) WHEN 'CARRY' THEN 'Carry accrual' ELSE 'Management fee' END || ', ' || p_from::TEXT || ' to ' || p_period_end::TEXT,
        p_period_end, abs(p_amount),
        jsonb_build_object('p_book_id', p_book_id, 'p_kind', p_kind, 'p_from', p_from, 'p_period_end', p_period_end, 'p_amount', p_amount, 'p_detail', COALESCE(p_detail, '{}'::JSONB)));
$$;
COMMENT ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) IS
    'Books a period''s MANAGEMENT_FEE or CARRY accrual (accounting.book_fund_accrual). With maker-checker on it is kept for a second person instead. Needs accounting.manage.';

CREATE OR REPLACE FUNCTION public.accounting_post_pickup(p_holder_book_id UUID, p_investee_book_id UUID, p_basis_code TEXT, p_from DATE, p_period_end DATE, p_method TEXT, p_lines JSONB, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT accounting.gate_posting('PICKUP', p_holder_book_id,
        'Pickup from ' || COALESCE(p_detail ->> 'investee', 'a held entity') || ', ' || p_from::TEXT || ' to ' || p_period_end::TEXT,
        p_period_end,
        (SELECT SUM(GREATEST(COALESCE((l ->> 'amount')::NUMERIC, 0), 0)) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::JSONB END) l),
        jsonb_build_object('p_holder_book_id', p_holder_book_id, 'p_investee_book_id', p_investee_book_id, 'p_basis_code', p_basis_code, 'p_from', p_from,
            'p_period_end', p_period_end, 'p_method', p_method, 'p_lines', p_lines, 'p_detail', COALESCE(p_detail, '{}'::JSONB)));
$$;
COMMENT ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) IS
    'Books a period''s pickup from an entity the book holds (accounting.book_pickup). With maker-checker on it is kept for a second person instead. Needs accounting.manage on the holder.';

-- An administrator load checked only (p_check_only) books nothing and always answers at once.
CREATE OR REPLACE FUNCTION public.accounting_load_admin_entries(p_book_id UUID, p_file JSONB, p_entries JSONB, p_check_only BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    IF COALESCE(p_check_only, FALSE) THEN
        RETURN accounting.book_admin_entries(p_book_id, p_file, p_entries, TRUE);
    END IF;
    RETURN accounting.gate_posting('ADMIN_LOAD', p_book_id,
        'Administrator file ' || COALESCE(p_file ->> 'name', '') || ': ' || COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(p_entries) = 'array' THEN p_entries ELSE '[]'::JSONB END), 0)::TEXT || ' journals',
        (SELECT MAX(NULLIF(e ->> 'date', '')::DATE) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_entries) = 'array' THEN p_entries ELSE '[]'::JSONB END) e),
        (SELECT SUM(GREATEST(COALESCE((l ->> 'amount')::NUMERIC, 0), 0)) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_entries) = 'array' THEN p_entries ELSE '[]'::JSONB END) e,
            jsonb_array_elements(CASE WHEN jsonb_typeof(e -> 'lines') = 'array' THEN e -> 'lines' ELSE '[]'::JSONB END) l),
        jsonb_build_object('p_book_id', p_book_id, 'p_file', p_file, 'p_entries', p_entries));
END;
$$;
COMMENT ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) IS
    'Loads an administrator''s journals onto a book (accounting.book_admin_entries); check_only checks and writes nothing. With maker-checker on a load is kept for a second person instead. Needs accounting.manage.';

-- Deciding: a second person approves (making the call now) or rejects with a reason; the maker may withdraw.
CREATE OR REPLACE FUNCTION public.accounting_decide_pending_posting(p_id UUID, p_action TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.pending_postings;
    v_action TEXT := upper(COALESCE(p_action, ''));
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_result JSONB;
BEGIN
    SELECT * INTO v_row FROM accounting.pending_postings WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_manage(v_row.book_id) THEN
        RAISE EXCEPTION 'There is no such posting, or you cannot change it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.status <> 'PROPOSED' THEN
        RAISE EXCEPTION 'This posting has already been decided.' USING ERRCODE = '22023';
    END IF;
    IF v_action = 'WITHDRAW' THEN
        IF v_row.entered_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'Only the person who entered a posting withdraws it.' USING ERRCODE = '42501';
        END IF;
        UPDATE accounting.pending_postings SET status = 'WITHDRAWN', decided_by = auth.uid(), decided_at = NOW(), note = v_note WHERE id = p_id;
        RETURN jsonb_build_object('id', p_id, 'status', 'WITHDRAWN');
    END IF;
    IF v_action NOT IN ('APPROVE', 'REJECT') THEN
        RAISE EXCEPTION 'Approve, reject or withdraw.' USING ERRCODE = '22023';
    END IF;
    IF NOT tenancy.has_permission(v_row.client_id, 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to approve or reject a posting.' USING ERRCODE = '42501';
    END IF;
    IF v_action = 'REJECT' THEN
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the posting is rejected.' USING ERRCODE = '22023';
        END IF;
        UPDATE accounting.pending_postings SET status = 'REJECTED', decided_by = auth.uid(), decided_at = NOW(), note = v_note WHERE id = p_id;
        RETURN jsonb_build_object('id', p_id, 'status', 'REJECTED');
    END IF;
    IF v_row.entered_by IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'You entered this posting. A second person approves it.' USING ERRCODE = '42501';
    END IF;
    -- Made now, on the books as they are now: a refusal (a month closed since, a changed record) stops the approval.
    v_result := accounting.make_posting_call(v_row.kind, v_row.call);
    UPDATE accounting.pending_postings SET status = 'APPROVED', decided_by = auth.uid(), decided_at = NOW(), note = v_note, result = v_result WHERE id = p_id;
    RETURN jsonb_build_object('id', p_id, 'status', 'APPROVED', 'result', v_result);
END;
$$;
COMMENT ON FUNCTION public.accounting_decide_pending_posting(UUID, TEXT, TEXT) IS
    'APPROVE (another person with accounting.approve: the booking is made now), REJECT (with a reason) or WITHDRAW (the person who entered it) a posting waiting for approval.';

CREATE OR REPLACE FUNCTION public.accounting_pending_postings(p_limit INTEGER DEFAULT 200)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', p.id, 'clientId', p.client_id, 'bookId', p.book_id,
        'kind', p.kind, 'summary', p.summary, 'date', p.effective_date, 'amount', p.amount, 'status', p.status,
        'enteredBy', p.entered_by, 'enteredByName', (SELECT x.display_name FROM tenancy.profiles x WHERE x.id = p.entered_by), 'enteredAt', p.entered_at,
        'decidedByName', (SELECT x.display_name FROM tenancy.profiles x WHERE x.id = p.decided_by), 'decidedAt', p.decided_at, 'note', p.note,
        'canManage', accounting.can_manage(p.book_id), 'canApprove', tenancy.has_permission(p.client_id, 'accounting.approve')
    ) ORDER BY (p.status = 'PROPOSED') DESC, p.entered_at DESC), '[]'::JSONB)
    FROM (
        SELECT * FROM accounting.pending_postings p
        WHERE p.client_id IN (SELECT tenancy.current_client_ids()) AND accounting.can_read(p.book_id)
        ORDER BY (p.status = 'PROPOSED') DESC, p.entered_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000)
    ) p;
$$;
COMMENT ON FUNCTION public.accounting_pending_postings(INTEGER) IS
    'Postings kept for a second person on the books the caller reads: those waiting first, then those decided, newest first.';

-- A day with a posting waiting for approval on or before it is not locked.
CREATE OR REPLACE FUNCTION accounting.lock_refusal(p_book_id UUID, p_basis_code TEXT)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_run accounting.runs;
    v_blocking INTEGER;
    v_waiting INTEGER;
BEGIN
    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RETURN 'Run the books before locking a day.';
    END IF;
    -- A journal or posting waiting for a second person would land in the locked days as a prior-day adjustment.
    SELECT COUNT(*) INTO v_waiting FROM accounting.events
    WHERE book_id = p_book_id AND superseded_at IS NULL AND status = 'PROPOSED' AND source_kind = 'MANUAL_JOURNAL'
      AND effective_date <= CURRENT_DATE AND (detail ->> 'basis' IS NULL OR detail ->> 'basis' = p_basis_code);
    v_waiting := v_waiting + (SELECT COUNT(*) FROM accounting.pending_postings
        WHERE book_id = p_book_id AND status = 'PROPOSED' AND (effective_date IS NULL OR effective_date <= CURRENT_DATE));
    IF v_waiting > 0 THEN
        RETURN format('%s journal(s) or posting(s) on this book wait for approval. Approve or reject them in Accounting > Journals, then lock.', v_waiting);
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RETURN 'Events have changed since the last run. Run the books, then lock.';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE', 'CARRY_MISSING', 'CARRY_OVER_SHARED');
    IF v_blocking > 0 THEN
        RETURN format('The last run left %s event(s) unposted (no account, no rule, no exchange rate, not in balance, or a carry in with nothing to take). Fix them before locking.', v_blocking);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION accounting.lock_refusal(UUID, TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_decide_pending_posting(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_pending_postings(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_post_pickup(UUID, UUID, TEXT, DATE, DATE, TEXT, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_load_admin_entries(UUID, JSONB, JSONB, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_decide_pending_posting(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_pending_postings(INTEGER) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
