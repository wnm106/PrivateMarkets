-- Investment accounting core: coverage, events, runs, day locks and the controls
-- the database keeps. Run by scripts/db-tests/accounting-core.ts, which puts the
-- shared setup (supabase/seed/accounting_standard.sql) in first, and the migration
-- too when the database does not have it yet. Everything is rolled back; any failed
-- check raises. See supabase/migrations/20261204100000_accounting_core.sql.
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
    v_b UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();     -- Client Administrator of A
    v_viewer UUID := gen_random_uuid();    -- a member of A with no accounting.manage
    v_outsider UUID := gen_random_uuid();  -- a member of B
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_pos_domain TEXT;
    v_json JSONB;
    v_run UUID;
    v_failed BOOLEAN;
    v_events JSONB;
    v_entry JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACC_A', 'Accounting A'), (v_b, 'ACC_B', 'Accounting B');
    INSERT INTO auth.users (id, email) VALUES
        (v_admin, 'acc-admin@example.test'), (v_viewer, 'acc-viewer@example.test'), (v_outsider, 'acc-outsider@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_admin, 'Admin', TRUE), (v_viewer, 'Viewer', TRUE), (v_outsider, 'Outsider', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_a, v_admin, TRUE), (v_a, v_viewer, TRUE), (v_b, v_outsider, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'ACC_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Accounting test fund', v_a),
        (v_pos, 'ACC_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Accounting test position', v_a);

    -- Coverage: the admin may set it; a viewer and an outsider may not.
    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', DATE '2026-01-01');
    -- A basis that is not set up is refused.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_coverage(v_book, 'NO_SUCH_BASIS', 'SHADOW', DATE '2026-01-01');
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'coverage was set on a basis that is not set up'; END IF;

    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_coverage(v_book, 'CASH', 'BOOK_OF_RECORD', DATE '2026-01-01');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer set coverage'; END IF;

    PERFORM pg_temp.act_as(v_outsider);
    IF jsonb_array_length(public.accounting_books()) <> 0 THEN RAISE EXCEPTION 'an outsider sees another client''s books'; END IF;
    IF NOT (public.accounting_bases() @> '[{"code": "CASH", "engineReady": true}]'::JSONB) THEN RAISE EXCEPTION 'bases: %', public.accounting_bases(); END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_book(v_book, 'CASH');
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider read another client''s book'; END IF;

    -- Only the worker records events and writes runs.
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_record_events(v_book, '[]'::JSONB);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a person recorded events directly'; END IF;

    PERFORM pg_temp.act_as_worker();
    IF (SELECT COUNT(*) FROM jsonb_array_elements(public.accounting_engine_books(v_a))) <> 1 THEN RAISE EXCEPTION 'the worker does not see the covered book'; END IF;

    v_events := jsonb_build_array(
        jsonb_build_object('key', 'cf:buy', 'typeCode', 'BUY', 'positionId', v_pos, 'effectiveDate', '2026-01-10', 'settleDate', '2026-01-10',
                           'amount', 980, 'face', 1000, 'currency', 'USD', 'sourceKind', 'POSITION_CASHFLOW', 'sourceId', 'buy'),
        jsonb_build_object('key', 'cf:int', 'typeCode', 'INTEREST', 'positionId', v_pos, 'effectiveDate', '2026-01-20', 'settleDate', '2026-01-20',
                           'amount', 25, 'currency', 'USD', 'sourceKind', 'POSITION_CASHFLOW', 'sourceId', 'int')
    );
    v_json := public.accounting_record_events(v_book, v_events, ARRAY['POSITION_CASHFLOW']);
    IF (v_json ->> 'inserted')::INT <> 2 THEN RAISE EXCEPTION 'first record: %', v_json; END IF;
    v_json := public.accounting_record_events(v_book, v_events, ARRAY['POSITION_CASHFLOW']);
    IF (v_json ->> 'unchanged')::INT <> 2 OR (v_json ->> 'inserted')::INT <> 0 THEN RAISE EXCEPTION 'recording the same events again changed something: %', v_json; END IF;
    v_json := public.accounting_record_events(v_book, jsonb_set(v_events, '{1,amount}', '30'), ARRAY['POSITION_CASHFLOW']);
    IF (v_json ->> 'changed')::INT <> 1 THEN RAISE EXCEPTION 'a changed event was not versioned: %', v_json; END IF;
    IF (SELECT COUNT(*) FROM accounting.events WHERE book_id = v_book AND event_key = 'cf:int') <> 2 THEN RAISE EXCEPTION 'the old version was not kept'; END IF;

    v_failed := FALSE;
    BEGIN UPDATE accounting.events SET amount = 1 WHERE book_id = v_book AND superseded_at IS NULL AND event_key = 'cf:buy';
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an event was changed in place'; END IF;

    v_json := public.accounting_run_inputs(v_book, 'CASH');
    IF jsonb_array_length(v_json -> 'events') <> 2 OR (v_json -> 'setup' -> 'rules') IS NULL OR jsonb_array_length(v_json -> 'setup' -> 'rules') < 10 THEN
        RAISE EXCEPTION 'run inputs: %', v_json;
    END IF;

    -- A run: buy and interest in January.
    v_run := public.accounting_write_run(v_book, 'CASH', NULL, jsonb_build_object(
        'eventCount', 2,
        'entries', jsonb_build_array(
            jsonb_build_object('key', 'cf:buy', 'accountingDate', '2026-01-10', 'kind', 'ENGINE', 'eventId', 'cf:buy', 'description', 'Purchase',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', 980, 'positionId', v_pos, 'lotId', 'cf:buy', 'cause', 'PURCHASE'),
                    jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', -980, 'positionId', v_pos, 'lotId', 'cf:buy', 'cause', 'PURCHASE'))),
            jsonb_build_object('key', 'cf:int', 'accountingDate', '2026-01-20', 'kind', 'ENGINE', 'eventId', 'cf:int', 'description', 'Interest',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 30, 'positionId', v_pos, 'cause', 'INTEREST_INCOME'),
                    jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', -30, 'positionId', v_pos, 'cause', 'INTEREST_INCOME')))
        ),
        'lots', jsonb_build_array(jsonb_build_object('id', 'cf:buy', 'positionId', v_pos, 'openedBy', 'cf:buy', 'tradeDate', '2026-01-10',
                                                     'originalFace', 1000, 'originalCost', 980, 'face', 1000, 'cost', 980))
    ));
    IF (SELECT entry_count FROM accounting.runs WHERE id = v_run) <> 2 THEN RAISE EXCEPTION 'run did not count its entries'; END IF;

    -- An entry that does not balance is refused, and the run with it.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_write_run(v_book, 'CASH', NULL, jsonb_build_object('entries', jsonb_build_array(
        jsonb_build_object('key', 'x', 'accountingDate', '2026-01-21', 'kind', 'ENGINE', 'lines', jsonb_build_array(
            jsonb_build_object('account', '1000', 'amount', 5, 'cause', 'X'), jsonb_build_object('account', '4000', 'amount', -4, 'cause', 'X'))))));
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an unbalanced entry was written'; END IF;
    IF (SELECT COUNT(*) FROM accounting.journal_entries WHERE book_id = v_book) <> 2 THEN RAISE EXCEPTION 'the refused run changed the journal'; END IF;

    -- Locking: a viewer may not; the admin locks January through the 15th.
    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_lock_day(v_book, 'CASH', DATE '2026-01-15');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer locked a day'; END IF;

    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_lock_day(v_book, 'CASH', DATE '2026-01-15', 'Test lock');
    IF (v_json ->> 'postedEntries')::INT <> 1 THEN RAISE EXCEPTION 'lock: %', v_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_lock_day(v_book, 'CASH', DATE '2026-01-12');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a lock moved backwards'; END IF;

    v_json := public.accounting_book(v_book, 'CASH', DATE '2026-01-01', DATE '2026-01-31');
    IF jsonb_array_length(v_json -> 'lines') <> 4 OR (v_json ->> 'lockedThrough') <> '2026-01-15' OR jsonb_array_length(v_json -> 'lots') <> 1 THEN
        RAISE EXCEPTION 'book read: %', v_json;
    END IF;
    IF (SELECT COUNT(*) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'status' = 'POSTED') <> 2 THEN RAISE EXCEPTION 'posted lines: %', v_json -> 'lines'; END IF;

    -- A posted entry never changes or goes away, even for the worker.
    PERFORM pg_temp.act_as_worker();
    v_failed := FALSE;
    BEGIN DELETE FROM accounting.journal_entries WHERE book_id = v_book AND status = 'POSTED';
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a posted entry was deleted'; END IF;
    v_failed := FALSE;
    BEGIN DELETE FROM accounting.journal_lines WHERE entry_id IN (SELECT id FROM accounting.journal_entries WHERE book_id = v_book AND status = 'POSTED');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a posted line was deleted'; END IF;

    -- A run computed before the lock is refused; one that writes into a locked day too.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_write_run(v_book, 'CASH', NULL, '{}'::JSONB);
    EXCEPTION WHEN serialization_failure THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a stale run was written'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_write_run(v_book, 'CASH', DATE '2026-01-15', jsonb_build_object('entries', jsonb_build_array(
        jsonb_build_object('key', 'late', 'accountingDate', '2026-01-14', 'kind', 'ENGINE', 'lines', jsonb_build_array(
            jsonb_build_object('account', '1000', 'amount', 5, 'cause', 'X'), jsonb_build_object('account', '4000', 'amount', -5, 'cause', 'X'))))));
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a run wrote into a locked day'; END IF;

    -- The next run replaces the open day and keeps the posted one.
    v_run := public.accounting_write_run(v_book, 'CASH', DATE '2026-01-15', jsonb_build_object('entries', jsonb_build_array(
        jsonb_build_object('key', 'cf:int', 'accountingDate', '2026-01-20', 'kind', 'ENGINE', 'eventId', 'cf:int', 'lines', jsonb_build_array(
            jsonb_build_object('account', '1000', 'amount', 30, 'cause', 'INTEREST_INCOME'), jsonb_build_object('account', '4000', 'amount', -30, 'cause', 'INTEREST_INCOME'))))));
    IF (SELECT replaced ->> 'entries' FROM accounting.runs WHERE id = v_run) <> '1' THEN RAISE EXCEPTION 'recompute log did not count the replaced entry'; END IF;
    IF (SELECT COUNT(*) FROM accounting.journal_entries WHERE book_id = v_book) <> 2 THEN RAISE EXCEPTION 'open day not replaced'; END IF;

    -- The start date is part of the books once a day is locked.
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', DATE '2025-12-01');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the start date moved after a lock'; END IF;
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'BOOK_OF_RECORD', DATE '2026-01-01');

    -- Taking a cash flow off cancels its event.
    PERFORM pg_temp.act_as_worker();
    v_json := public.accounting_record_events(v_book, jsonb_build_array(v_events -> 0), ARRAY['POSITION_CASHFLOW']);
    IF (v_json ->> 'cancelled')::INT <> 1 THEN RAISE EXCEPTION 'a removed cash flow was not cancelled: %', v_json; END IF;
    IF jsonb_array_length(public.accounting_run_inputs(v_book, 'CASH') -> 'events') <> 1 THEN RAISE EXCEPTION 'a cancelled event is still read'; END IF;

    -- Events changed since the run, so a lock waits for the next run.
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_lock_day(v_book, 'CASH', DATE '2026-01-31');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a day was locked on a stale run'; END IF;
END;
$$;
ROLLBACK;
