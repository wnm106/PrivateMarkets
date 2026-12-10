-- Accounting: the month-end close of a book (submit, send back, close, reopen).
-- Run by scripts/db-tests/accounting-period-close.ts, which puts the shared setup
-- (supabase/seed/accounting_standard.sql) in first, and the migration too when the
-- database does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270110100000_accounting_period_close.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.act_as_worker() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_maker UUID := gen_random_uuid();     -- Client Administrator of A
    v_checker UUID := gen_random_uuid();   -- another Client Administrator of A
    v_viewer UUID := gen_random_uuid();    -- a member of A with no accounting.manage
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    -- The three months before this one, so the test holds whatever day it runs.
    v_m3 DATE := (date_trunc('month', CURRENT_DATE) - INTERVAL '1 day')::DATE;
    v_m2 DATE := (date_trunc('month', CURRENT_DATE) - INTERVAL '1 month 1 day')::DATE;
    v_m1 DATE := (date_trunc('month', CURRENT_DATE) - INTERVAL '2 months 1 day')::DATE;
    v_start DATE := date_trunc('month', (date_trunc('month', CURRENT_DATE) - INTERVAL '2 months 1 day'))::DATE;
    v_figures JSONB := '{"netAssets": {"label": "Net assets", "value": 980}}'::JSONB;
    v_json JSONB;
    v_cert UUID;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'APC_A', 'Period close A');
    INSERT INTO auth.users (id, email) VALUES
        (v_maker, 'apc-maker@example.test'), (v_checker, 'apc-checker@example.test'), (v_viewer, 'apc-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_maker, 'Maker', TRUE), (v_checker, 'Checker', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_maker, TRUE), (v_a, v_checker, TRUE), (v_a, v_viewer, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_maker, v_admin_role), (v_a, v_checker, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'APC_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Period close fund', v_a);

    -- Each basis has its own close process.
    IF NOT EXISTS (SELECT 1 FROM golden_master.certification_processes WHERE code = 'ACCOUNTING_CLOSE_CASH' AND has_period) THEN
        RAISE EXCEPTION 'the Cash basis has no close process';
    END IF;

    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', v_start);

    -- Three ended months, all open, newest first.
    v_json := public.accounting_periods(v_book, 'CASH');
    IF jsonb_array_length(v_json -> 'periods') <> 3 OR v_json -> 'periods' -> 0 ->> 'periodEnd' <> v_m3::TEXT
       OR v_json -> 'periods' -> 2 ->> 'status' <> 'OPEN' OR (v_json ->> 'approvalRequired')::BOOLEAN THEN
        RAISE EXCEPTION 'periods at the start: %', v_json;
    END IF;

    -- Nothing closes before the books are run.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m1, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month closed with no run'; END IF;

    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'CASH', NULL, jsonb_build_object('eventCount', 1, 'entries', jsonb_build_array(
        jsonb_build_object('key', 'cf:buy', 'accountingDate', v_start + 9, 'kind', 'ENGINE', 'description', 'Purchase',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', 980, 'cause', 'PURCHASE'),
                jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', -980, 'cause', 'PURCHASE'))))));

    -- A viewer may read the months and may not close one.
    PERFORM pg_temp.act_as(v_viewer);
    IF (public.accounting_periods(v_book, 'CASH') ->> 'canManage')::BOOLEAN THEN RAISE EXCEPTION 'a viewer is told they may close'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m1, 'CLOSE');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer closed a month'; END IF;

    -- Month ends only, ended months only, and in order.
    PERFORM pg_temp.act_as(v_maker);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m1 - 3, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a period closed on a day that is not a month end'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month - 1 day')::DATE, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed AND CURRENT_DATE <> (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month - 1 day')::DATE THEN RAISE EXCEPTION 'a month closed before it ended'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the second month closed before the first'; END IF;

    -- Maker-checker off: one person closes. The month's days are locked and the book is certified.
    v_json := public.accounting_close_period(v_book, 'CASH', v_m1, 'CLOSE', 'First close', v_figures);
    v_cert := (v_json ->> 'certificationId')::UUID;
    IF v_json ->> 'status' <> 'CLOSED' OR (v_json ->> 'lockedThrough')::DATE <> v_m1 OR (v_json ->> 'postedEntries')::INT <> 1 OR v_cert IS NULL THEN
        RAISE EXCEPTION 'first close: %', v_json;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM golden_master.certifications WHERE id = v_cert AND process_code = 'ACCOUNTING_CLOSE_CASH'
                   AND subject_entity_id = v_book AND period_end = v_m1 AND revoked_at IS NULL AND figures = v_figures) THEN
        RAISE EXCEPTION 'the close was not certified';
    END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m1, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a closed month closed again'; END IF;

    -- The history is append-only.
    v_failed := FALSE;
    BEGIN UPDATE accounting.period_closes SET note = 'x' WHERE book_id = v_book;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the close history was changed in place'; END IF;

    -- Maker-checker on: the month is submitted, and the person who submitted it cannot close it.
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'CLOSE');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month closed with no review while maker-checker is on'; END IF;
    v_json := public.accounting_close_period(v_book, 'CASH', v_m2, 'SUBMIT', 'Ready', v_figures);
    IF v_json ->> 'status' <> 'IN_REVIEW' THEN RAISE EXCEPTION 'submitted: %', v_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'CLOSE');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the preparer closed their own month'; END IF;

    IF (SELECT b -> 'inReview' ->> 'byName' FROM jsonb_array_elements(public.accounting_books()) b WHERE b ->> 'bookId' = v_book::TEXT) IS DISTINCT FROM 'Maker' THEN RAISE EXCEPTION 'the book list does not say who submitted the month'; END IF;

    -- The reviewer sends it back with a reason; the preparer submits again; the reviewer closes.
    PERFORM pg_temp.act_as(v_checker);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'RETURN', ' ');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month was sent back with no reason'; END IF;
    v_json := public.accounting_close_period(v_book, 'CASH', v_m2, 'RETURN', 'Accrual looks short');
    IF v_json ->> 'status' <> 'OPEN' THEN RAISE EXCEPTION 'sent back: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'SUBMIT', 'Fixed', v_figures);
    PERFORM pg_temp.act_as(v_checker);
    v_json := public.accounting_close_period(v_book, 'CASH', v_m2, 'CLOSE', NULL, v_figures);
    IF v_json ->> 'status' <> 'CLOSED' OR (v_json ->> 'lockedThrough')::DATE <> v_m2 THEN RAISE EXCEPTION 'reviewed close: %', v_json; END IF;

    -- The months read back with their history and certification.
    v_json := public.accounting_periods(v_book, 'CASH');
    IF v_json -> 'periods' -> 1 ->> 'status' <> 'CLOSED' OR jsonb_array_length(v_json -> 'periods' -> 1 -> 'history') <> 4
       OR v_json -> 'periods' -> 1 -> 'history' -> 0 ->> 'byName' <> 'Checker' OR v_json -> 'periods' -> 1 -> 'certification' ->> 'certifiedByName' <> 'Checker'
       OR NOT (v_json -> 'periods' -> 1 ->> 'locked')::BOOLEAN OR v_json -> 'periods' -> 0 ->> 'status' <> 'OPEN' OR NOT (v_json ->> 'approvalRequired')::BOOLEAN THEN
        RAISE EXCEPTION 'periods after two closes: %', v_json;
    END IF;

    -- The list of books says where each close stands.
    v_json := (SELECT b FROM jsonb_array_elements(public.accounting_books()) b WHERE b ->> 'bookId' = v_book::TEXT);
    IF v_json ->> 'closedThrough' <> v_m2::TEXT OR v_json -> 'inReview' <> 'null'::JSONB THEN RAISE EXCEPTION 'books after two closes: %', v_json; END IF;

    -- Reopening: a reason is needed, and the latest closed month goes first.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'REOPEN');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month was reopened with no reason'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m1, 'REOPEN', 'Late invoice');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month was reopened under a later closed month'; END IF;
    v_json := public.accounting_close_period(v_book, 'CASH', v_m2, 'REOPEN', 'Late invoice');
    IF v_json ->> 'status' <> 'REOPENED' THEN RAISE EXCEPTION 'reopened: %', v_json; END IF;
    IF (SELECT COUNT(*) FROM golden_master.certifications WHERE process_code = 'ACCOUNTING_CLOSE_CASH' AND subject_entity_id = v_book AND period_end = v_m2 AND revoked_at IS NOT NULL) <> 1 THEN
        RAISE EXCEPTION 'reopening did not revoke the certification';
    END IF;
    -- The days stay locked: a reopened month takes corrections as prior-day adjustments.
    IF accounting.locked_through(v_book, 'CASH') <> v_m2 THEN RAISE EXCEPTION 'reopening unlocked the days'; END IF;
    -- The month after cannot close while this one is reopened.
    PERFORM pg_temp.act_as(v_maker);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_close_period(v_book, 'CASH', v_m3, 'SUBMIT');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a month was submitted over a reopened one'; END IF;

    -- Closed again, it is certified again as a new version.
    PERFORM public.accounting_close_period(v_book, 'CASH', v_m2, 'SUBMIT', 'Invoice booked', v_figures);
    PERFORM pg_temp.act_as(v_checker);
    v_json := public.accounting_close_period(v_book, 'CASH', v_m2, 'CLOSE', NULL, v_figures);
    IF v_json ->> 'status' <> 'CLOSED' THEN RAISE EXCEPTION 'closed again: %', v_json; END IF;
    IF (SELECT version FROM golden_master.certifications WHERE id = (v_json ->> 'certificationId')::UUID) <> 2 THEN RAISE EXCEPTION 'the second close is not version 2'; END IF;

    -- A correction to the first month, booked in the open month after the second close: the schedule
    -- puts it against the month it corrects, in the month it was booked, as recorded after that close.
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'CASH', v_m2, jsonb_build_object('eventCount', 2, 'entries', jsonb_build_array(
        jsonb_build_object('key', 'adj:late', 'accountingDate', v_m2 + 3, 'adjustsDate', v_m1 - 2, 'kind', 'PRIOR_DAY', 'description', 'Late interest',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 40, 'cause', 'INTEREST_INCOME'),
                jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', -40, 'cause', 'INTEREST_INCOME'))))));
    -- One transaction has one clock: move the entry's record time past the close, as it would be.
    -- (The journal's own guard refuses any change to an entry, so it is stepped around for this one line.)
    PERFORM set_config('session_replication_role', 'replica', TRUE);
    UPDATE accounting.journal_entries SET created_at = created_at + INTERVAL '1 hour' WHERE book_id = v_book AND entry_key = 'adj:late';
    PERFORM set_config('session_replication_role', 'origin', TRUE);
    PERFORM pg_temp.act_as(v_viewer);
    v_json := public.accounting_prior_period_adjustments(v_book, 'CASH');
    IF (v_json ->> 'entryCount')::INT <> 1 OR jsonb_array_length(v_json -> 'schedule') <> 1
       OR v_json -> 'schedule' -> 0 ->> 'correctsMonth' <> v_m1::TEXT OR v_json -> 'schedule' -> 0 ->> 'bookedMonth' <> v_m3::TEXT
       OR NOT (v_json -> 'schedule' -> 0 ->> 'afterClose')::BOOLEAN OR (v_json -> 'schedule' -> 0 ->> 'pnl')::NUMERIC <> 40
       OR (v_json -> 'schedule' -> 0 ->> 'netAssets')::NUMERIC <> 40 OR v_json -> 'entries' -> 0 ->> 'description' <> 'Late interest' THEN
        RAISE EXCEPTION 'prior-period schedule: %', v_json;
    END IF;
END $$;
ROLLBACK;
