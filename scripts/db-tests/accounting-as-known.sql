-- As Of and Known on the books: an entry counts on the day it belongs to (a prior-day adjustment on the
-- day it adjusts), and an as-known run sits beside the live books without touching them. Run by
-- scripts/db-tests/accounting-as-known.ts, which puts the shared setup in first, and the migration too
-- when the database does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261213110000_accounting_as_known_runs.sql.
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
CREATE OR REPLACE FUNCTION pg_temp.entry(p_key TEXT, p_day DATE, p_adjusts DATE, p_kind TEXT, p_pos UUID, p_amount NUMERIC) RETURNS JSONB LANGUAGE sql AS $f$
    SELECT jsonb_build_object('key', p_key, 'accountingDate', p_day, 'adjustsDate', p_adjusts, 'kind', p_kind, 'description', p_key,
        'lines', jsonb_build_array(
            jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', p_amount, 'positionId', p_pos, 'cause', 'INTEREST_RECEIVED'),
            jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', -p_amount, 'positionId', p_pos, 'cause', 'INTEREST_INCOME')));
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_known_pos UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_pos_domain TEXT;
    v_known UUID;
    v_live UUID;
    v_at TIMESTAMPTZ := TIMESTAMPTZ '2026-11-30 23:59:00+00';
    v_json JSONB;
    v_failed BOOLEAN;
    v_count INTEGER;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AKN_A', 'As known A');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'akn-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'AKN_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'As known test fund', v_a),
        (v_pos, 'AKN_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'As known test position', v_a),
        (v_known_pos, 'AKN_POS_' || left(v_known_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Held as known then only', v_a);

    -- Coverage set in January (coverage is append-only, so the row goes in with that time), so the
    -- books as known at an earlier Known are covered too.
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on, set_by, set_at)
    VALUES (v_a, v_book, 'GAAP', 'SHADOW', DATE '2026-01-01', v_admin, TIMESTAMPTZ '2026-01-01 00:00:00+00');

    -- The live books: 100 of interest on 10 January, and 5 more for 20 January booked on 1 February
    -- as a prior-day adjustment (January was locked when it was learnt).
    PERFORM pg_temp.act_as_worker();
    v_live := public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object('eventCount', 2, 'entries', jsonb_build_array(
        pg_temp.entry('int:jan10', DATE '2026-01-10', NULL, 'ENGINE', v_pos, 100),
        pg_temp.entry('pda:jan20', DATE '2026-02-01', DATE '2026-01-20', 'PRIOR_DAY', v_pos, 5)),
        'lots', jsonb_build_array(jsonb_build_object('id', 'L1', 'positionId', v_pos, 'openedBy', 'buy', 'tradeDate', '2026-01-02',
                                                     'originalFace', 1000, 'originalCost', 1000, 'face', 1000, 'cost', 1000))));

    -- As Of the January month end the adjustment is in, on the day it adjusts.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31');
    IF (SELECT COALESCE(SUM((l ->> 'amount')::NUMERIC), 0) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'account' = '1000') <> 105 THEN
        RAISE EXCEPTION 'January read does not count the adjustment on the day it adjusts: %', v_json -> 'lines';
    END IF;
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    IF jsonb_array_length(v_json -> 'lines') <> 0 THEN RAISE EXCEPTION 'February read lists the adjustment for January'; END IF;
    IF (SELECT (b ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'broughtForward') b WHERE b ->> 'account' = '1000') <> 105 THEN
        RAISE EXCEPTION 'February does not bring the adjustment forward';
    END IF;
    v_json := public.accounting_rollforward('GAAP', DATE '2026-01-01', DATE '2026-01-31', v_book);
    IF (SELECT SUM((m ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_json -> 'moves') m WHERE m ->> 'account' = '1000') <> 105 THEN
        RAISE EXCEPTION 'roll-forward for January does not count the adjustment';
    END IF;
    v_json := public.accounting_transactions(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31');
    IF jsonb_array_length(v_json -> 'entries') <> 2 THEN RAISE EXCEPTION 'January transactions miss the adjustment'; END IF;

    -- The books as known at the November month end, before the adjustment was learnt: 100 only, and
    -- another position the live books no longer hold.
    PERFORM pg_temp.act_as_worker();
    v_failed := FALSE;
    BEGIN
        PERFORM public.accounting_write_known_run(v_book, 'GAAP', now() + INTERVAL '1 hour', NULL, '{}'::JSONB);
    EXCEPTION WHEN SQLSTATE '22023' THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an as-known run for a time not yet past was written'; END IF;
    v_known := public.accounting_write_known_run(v_book, 'GAAP', v_at + INTERVAL '20 seconds', NULL, jsonb_build_object('eventCount', 1, 'entries', jsonb_build_array(
        pg_temp.entry('int:jan10', DATE '2026-01-10', NULL, 'ENGINE', v_pos, 100)),
        'lots', jsonb_build_array(jsonb_build_object('id', 'L1', 'positionId', v_known_pos, 'openedBy', 'buy', 'tradeDate', '2026-01-02',
                                                     'originalFace', 500, 'originalCost', 500, 'face', 500, 'cost', 500))));
    IF (SELECT kind || '/' || knowledge_at FROM accounting.runs WHERE id = v_known) IS DISTINCT FROM 'AS_KNOWN/' || v_at THEN
        RAISE EXCEPTION 'as-known run not kept to the minute: %', (SELECT knowledge_at FROM accounting.runs WHERE id = v_known);
    END IF;

    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31', v_known);
    IF (SELECT COALESCE(SUM((l ->> 'amount')::NUMERIC), 0) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'account' = '1000') <> 100 THEN
        RAISE EXCEPTION 'the books as known then hold the adjustment learnt later';
    END IF;
    IF (v_json -> 'asKnown' ->> 'runId')::UUID IS DISTINCT FROM v_known OR (v_json ->> 'canManage')::BOOLEAN THEN
        RAISE EXCEPTION 'as-known read not marked, or offered for changes';
    END IF;
    IF (v_json -> 'lots' -> 0 ->> 'positionId')::UUID IS DISTINCT FROM v_known_pos THEN RAISE EXCEPTION 'as-known read shows the live lots'; END IF;

    -- The live books are untouched by it.
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31');
    IF (SELECT COALESCE(SUM((l ->> 'amount')::NUMERIC), 0) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'account' = '1000') <> 105
       OR (v_json -> 'lastRun' ->> 'id')::UUID IS DISTINCT FROM v_live OR v_json -> 'asKnown' <> 'null'::JSONB THEN
        RAISE EXCEPTION 'the live books changed or read the as-known run';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_kept_positions('GAAP')) k WHERE (k ->> 'positionId')::UUID = v_known_pos) THEN
        RAISE EXCEPTION 'kept positions read the as-known lots';
    END IF;
    IF (SELECT (b -> 'lastRun' ->> 'id')::UUID FROM jsonb_array_elements(public.accounting_books()) b WHERE (b ->> 'bookId')::UUID = v_book) IS DISTINCT FROM v_live THEN
        RAISE EXCEPTION 'the books list reads the as-known run as the last run';
    END IF;
    IF jsonb_array_length(public.accounting_activity('GAAP', DATE '2026-01-01', DATE '2026-01-31', v_book, ARRAY[v_known_pos], v_known) -> 'lots') <> 1 THEN
        RAISE EXCEPTION 'activity does not read the as-known run';
    END IF;

    -- A lock posts the live entries only; a later live run leaves the as-known run whole.
    PERFORM public.accounting_lock_day(v_book, 'GAAP', DATE '2026-01-31');
    IF EXISTS (SELECT 1 FROM accounting.journal_entries WHERE as_known_run = v_known AND status <> 'COMPUTED') THEN
        RAISE EXCEPTION 'a lock posted the as-known run';
    END IF;
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', DATE '2026-01-31', jsonb_build_object('eventCount', 1, 'entries', jsonb_build_array(
        pg_temp.entry('pda:jan20', DATE '2026-02-01', DATE '2026-01-20', 'PRIOR_DAY', v_pos, 5))));
    IF (SELECT COUNT(*) FROM accounting.journal_entries WHERE as_known_run = v_known) <> 1
       OR (SELECT COUNT(*) FROM accounting.lots WHERE as_known_run = v_known) <> 1 THEN
        RAISE EXCEPTION 'a live run replaced the as-known rows';
    END IF;

    -- Asking for the books as known then returns the run; another time queues the job; now is the live books.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_request_known_run(v_book, 'GAAP', v_at + INTERVAL '40 seconds');
    IF v_json ->> 'status' <> 'READY' OR (v_json ->> 'runId')::UUID IS DISTINCT FROM v_known THEN RAISE EXCEPTION 'cached run not found: %', v_json; END IF;
    v_json := public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-10-31 23:59:00+00');
    IF v_json ->> 'status' <> 'PENDING' OR NOT EXISTS (SELECT 1 FROM ops.job_runs WHERE id = (v_json ->> 'jobRunId')::UUID AND job_type = 'accounting.as_known') THEN
        RAISE EXCEPTION 'as-known job not queued: %', v_json;
    END IF;
    IF (public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-10-31 23:59:30+00') ->> 'jobRunId') IS DISTINCT FROM (v_json ->> 'jobRunId') THEN
        RAISE EXCEPTION 'a second job queued for the same minute';
    END IF;
    IF public.accounting_request_known_run(v_book, 'GAAP', now() + INTERVAL '1 minute') ->> 'status' <> 'LIVE' THEN RAISE EXCEPTION 'now is not the live books'; END IF;

    -- Nothing to show is answered, not asked for again (20261213150000): before any coverage was set,
    -- with no job; a job that finished without a run, with its reason; a job that just failed, with its error.
    v_json := public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2025-06-30 12:00:00+00');
    IF v_json ->> 'status' <> 'NONE' OR EXISTS (SELECT 1 FROM ops.job_runs WHERE dedupe_key LIKE 'accounting-known:' || v_book::TEXT || ':GAAP:2025-06-30%') THEN
        RAISE EXCEPTION 'books before coverage not answered as none: %', v_json;
    END IF;
    UPDATE ops.job_runs SET status = 'SUCCEEDED', finished_at = now(), result = jsonb_build_object('runId', NULL, 'skipped', 'Nothing kept then.')
    WHERE dedupe_key = 'accounting-known:' || v_book::TEXT || ':GAAP:2026-10-31T23:59';
    v_json := public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-10-31 23:59:00+00');
    IF v_json ->> 'status' <> 'NONE' OR v_json ->> 'reason' <> 'Nothing kept then.'
       OR (SELECT COUNT(*) FROM ops.job_runs WHERE dedupe_key = 'accounting-known:' || v_book::TEXT || ':GAAP:2026-10-31T23:59') <> 1 THEN
        RAISE EXCEPTION 'a finished job with no run was queued again: %', v_json;
    END IF;
    v_json := public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-09-30 23:59:00+00');
    UPDATE ops.job_runs SET status = 'FAILED', finished_at = now(), error_message = 'Out of memory'
    WHERE id = (v_json ->> 'jobRunId')::UUID;
    v_json := public.accounting_request_known_run(v_book, 'GAAP', TIMESTAMPTZ '2026-09-30 23:59:00+00');
    IF v_json ->> 'status' <> 'FAILED' OR v_json ->> 'reason' <> 'Out of memory' THEN RAISE EXCEPTION 'a failed job was not reported: %', v_json; END IF;

    -- A run of another book is refused.
    v_failed := FALSE;
    BEGIN
        PERFORM public.accounting_book(v_book, 'GAAP', NULL, NULL, v_live);
    EXCEPTION WHEN SQLSTATE 'P0002' THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a live run was read as an as-known run'; END IF;

    -- Runs more than seven days old go, with their rows.
    PERFORM pg_temp.act_as_worker();
    UPDATE accounting.runs SET finished_at = now() - INTERVAL '8 days' WHERE id = v_known;
    v_count := public.accounting_prune_known_runs(7);
    IF v_count < 1 OR EXISTS (SELECT 1 FROM accounting.journal_entries WHERE as_known_run = v_known)
       OR EXISTS (SELECT 1 FROM accounting.lots WHERE as_known_run = v_known) THEN
        RAISE EXCEPTION 'old as-known run not pruned with its rows: runs %, entries %, lots %',
            (SELECT COUNT(*) FROM accounting.runs WHERE id = v_known),
            (SELECT COUNT(*) FROM accounting.journal_entries WHERE as_known_run = v_known),
            (SELECT COUNT(*) FROM accounting.lots WHERE as_known_run = v_known);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.runs WHERE id = v_live) THEN RAISE EXCEPTION 'pruning took a live run'; END IF;

    RAISE NOTICE 'accounting as known: all checks passed';
END $$;
ROLLBACK;
