-- Accounting: manual journals (post, approve, reject, void). Run by
-- scripts/db-tests/accounting-manual-journals.ts, which puts the shared setup in first, and the
-- migration too when the database does not have it yet. Everything is rolled back; any failed check
-- raises. See supabase/migrations/20270110130000_accounting_manual_journals.sql.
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
CREATE OR REPLACE FUNCTION pg_temp.refused(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
BEGIN
    EXECUTE p_sql;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_maker UUID := gen_random_uuid();
    v_checker UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_control TEXT;
    v_header TEXT;
    v_good JSONB := '[{"account": "5000", "amount": 125.50}, {"account": "2100", "amount": -125.50}]'::JSONB;
    v_json JSONB;
    v_key TEXT;
    v_post TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AMJ_A', 'Manual journals A');
    INSERT INTO auth.users (id, email) VALUES (v_maker, 'amj-maker@example.test'), (v_checker, 'amj-checker@example.test'), (v_viewer, 'amj-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_maker, 'Maker', TRUE), (v_checker, 'Checker', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_maker, TRUE), (v_a, v_checker, TRUE), (v_a, v_viewer, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_maker, v_admin_role), (v_a, v_checker, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_book, 'AMJ_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Manual journal fund', v_a);
    SELECT code INTO v_control FROM accounting.accounts WHERE client_id IS NULL AND is_control AND NOT is_header ORDER BY code LIMIT 1;
    SELECT code INTO v_header FROM accounting.accounts WHERE client_id IS NULL AND is_header ORDER BY code LIMIT 1;
    IF v_control IS NULL OR v_header IS NULL THEN RAISE EXCEPTION 'the shared chart has no control account or heading to test with'; END IF;

    PERFORM pg_temp.act_as(v_maker);
    v_post := format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 1, %%L, %%L::JSONB)', v_book);
    -- A book with no coverage takes no journal.
    IF pg_temp.refused(format(v_post, 'Accrue audit fee', v_good)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was booked on a book that is not set up'; END IF;
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', CURRENT_DATE - 40);

    -- What is refused: a viewer, no description, one line, out of balance, a control account, a heading, an unknown account, a day before the books start.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format(v_post, 'Accrue audit fee', v_good)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer booked a journal'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    IF pg_temp.refused(format(v_post, ' ', v_good)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal with no description was booked'; END IF;
    IF pg_temp.refused(format(v_post, 'x', '[{"account": "5000", "amount": 1}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a one-line journal was booked'; END IF;
    IF pg_temp.refused(format(v_post, 'x', '[{"account": "5000", "amount": 10}, {"account": "2100", "amount": -9}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal out of balance was booked'; END IF;
    IF pg_temp.refused(format(v_post, 'x', jsonb_build_array(jsonb_build_object('account', v_control, 'amount', 10), jsonb_build_object('account', '2100', 'amount', -10)))) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal posted to a control account'; END IF;
    IF pg_temp.refused(format(v_post, 'x', jsonb_build_array(jsonb_build_object('account', v_header, 'amount', 10), jsonb_build_object('account', '2100', 'amount', -10)))) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal posted to a heading'; END IF;
    IF pg_temp.refused(format(v_post, 'x', '[{"account": "NOPE", "amount": 10}, {"account": "2100", "amount": -10}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal posted to an account not in the chart'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 90, %L, %L::JSONB)', v_book, 'x', v_good)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was booked before the books start'; END IF;

    -- Maker-checker off: it is recorded active, and the run reads it with its lines.
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 1, 'Accrue audit fee', v_good);
    v_key := v_json ->> 'key';
    IF v_json ->> 'status' <> 'ACTIVE' OR (v_json ->> 'debits')::NUMERIC <> 125.50 THEN RAISE EXCEPTION 'posted: %', v_json; END IF;
    PERFORM pg_temp.act_as_worker();
    v_json := (SELECT e FROM jsonb_array_elements(public.accounting_run_inputs(v_book, 'CASH') -> 'events') e WHERE e ->> 'id' = v_key OR e ->> 'key' = v_key LIMIT 1);
    IF v_json IS NULL OR v_json ->> 'typeCode' <> 'MANUAL' OR v_json -> 'lines' -> 0 ->> 'role' <> '5000' OR (v_json -> 'lines' -> 1 ->> 'amount')::NUMERIC <> -125.50 THEN
        RAISE EXCEPTION 'the run does not read the journal: %', v_json;
    END IF;

    -- Voided with a reason: every version is kept and the run no longer reads it.
    PERFORM pg_temp.act_as(v_maker);
    IF pg_temp.refused(format('SELECT public.accounting_void_manual_journal(%L, %L, %L)', v_book, v_key, '')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was voided with no reason'; END IF;
    PERFORM public.accounting_void_manual_journal(v_book, v_key, 'Booked twice');
    IF (SELECT COUNT(*) FROM accounting.events WHERE book_id = v_book AND event_key = v_key) <> 2 THEN RAISE EXCEPTION 'the voided journal lost a version'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_void_manual_journal(%L, %L, %L)', v_book, v_key, 'again')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was voided twice'; END IF;
    PERFORM pg_temp.act_as_worker();
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_run_inputs(v_book, 'CASH') -> 'events') e WHERE e ->> 'id' = v_key OR e ->> 'key' = v_key) THEN RAISE EXCEPTION 'the run still reads a voided journal'; END IF;

    -- Maker-checker on: held as proposed; the person who entered it cannot approve; a second person does.
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 2, 'Reclass fee', v_good);
    v_key := v_json ->> 'key';
    IF v_json ->> 'status' <> 'PROPOSED' THEN RAISE EXCEPTION 'proposed: %', v_json; END IF;
    PERFORM pg_temp.act_as_worker();
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_run_inputs(v_book, 'CASH') -> 'events') e WHERE e ->> 'id' = v_key OR e ->> 'key' = v_key) THEN RAISE EXCEPTION 'the run reads a journal not approved yet'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    IF pg_temp.refused(format('SELECT public.accounting_decide_manual_journal(%L, %L, TRUE)', v_book, v_key)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'the maker approved their own journal'; END IF;
    PERFORM pg_temp.act_as(v_checker);
    IF pg_temp.refused(format('SELECT public.accounting_decide_manual_journal(%L, %L, FALSE)', v_book, v_key)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was rejected with no reason'; END IF;
    v_json := public.accounting_decide_manual_journal(v_book, v_key, TRUE, 'Agreed to the invoice');
    IF v_json ->> 'status' <> 'ACTIVE' THEN RAISE EXCEPTION 'approved: %', v_json; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_decide_manual_journal(%L, %L, TRUE)', v_book, v_key)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was approved twice'; END IF;

    -- A second one is rejected.
    PERFORM pg_temp.act_as(v_maker);
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 2, 'Wrong account', v_good);
    PERFORM pg_temp.act_as(v_checker);
    v_json := public.accounting_decide_manual_journal(v_book, v_json ->> 'key', FALSE, 'Use 5100');
    IF v_json ->> 'status' <> 'CANCELLED' THEN RAISE EXCEPTION 'rejected: %', v_json; END IF;

    -- The list: three journals, newest day first, with who did what; a viewer reads it.
    PERFORM pg_temp.act_as(v_viewer);
    v_json := public.accounting_manual_journals(v_book);
    IF (v_json ->> 'count')::INT <> 3 OR (v_json ->> 'canManage')::BOOLEAN OR NOT (v_json ->> 'approvalRequired')::BOOLEAN
       OR v_json -> 'journals' -> 0 ->> 'description' <> 'Accrue audit fee' OR v_json -> 'journals' -> 0 ->> 'voidReason' <> 'Booked twice'
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Reclass fee' AND j ->> 'status' = 'ACTIVE' AND j ->> 'approvedByName' = 'Checker' AND j ->> 'enteredByName' = 'Maker' AND j -> 'lines' -> 0 ->> 'name' IS NOT NULL)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Wrong account' AND j ->> 'rejectionNote' = 'Use 5100') THEN
        RAISE EXCEPTION 'the list: %', v_json;
    END IF;
END $$;
ROLLBACK;
