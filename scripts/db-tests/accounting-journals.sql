-- Accounting: the journal desk. Run by scripts/db-tests/accounting-journals.ts, which puts the
-- shared setup and the migrations in first. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270270100000_accounting_journals.sql and the two after it.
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
CREATE OR REPLACE FUNCTION pg_temp.run_event(p_book UUID, p_basis TEXT, p_key TEXT) RETURNS JSONB LANGUAGE sql AS $f$
    SELECT e FROM jsonb_array_elements(public.accounting_run_inputs(p_book, p_basis) -> 'events') e WHERE e ->> 'id' = p_key LIMIT 1;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_maker UUID := gen_random_uuid();
    v_checker UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_pos1 UUID := gen_random_uuid();
    v_pos2 UUID := gen_random_uuid();
    v_domain TEXT;
    v_good JSONB := '[{"account": "5300", "amount": 250, "memo": "Audit, Q4"}, {"account": "2100", "amount": -250}]'::JSONB;
    v_json JSONB;
    v_key TEXT;
    v_id UUID;
    v_n INTEGER;
    v_sched UUID;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AJD_A', 'Journal desk A');
    INSERT INTO auth.users (id, email) VALUES (v_maker, 'ajd-maker@example.test'), (v_checker, 'ajd-checker@example.test'), (v_viewer, 'ajd-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_maker, 'Maker', TRUE), (v_checker, 'Checker', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_maker, TRUE), (v_a, v_checker, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, u, id FROM tenancy.roles, unnest(ARRAY[v_maker, v_checker]) u WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'AJD_B_' || left(v_book::TEXT, 8), v_domain, 'Desk fund', v_a),
        (v_pos1, 'AJD_P1_' || left(v_pos1::TEXT, 8), v_domain, 'Position one', v_a),
        (v_pos2, 'AJD_P2_' || left(v_pos2::TEXT, 8), v_domain, 'Position two', v_a);
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', CURRENT_DATE - 400);
    PERFORM public.accounting_set_coverage(v_book, 'CASH', 'SHADOW', CURRENT_DATE - 400);

    -- Options: the currency given, one basis, a memo; a basis the book does not keep and a bad currency are refused.
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 3, 'Accrue audit', v_good, NULL, '{"currency":"eur","basis":"GAAP"}');
    v_key := v_json ->> 'key';
    PERFORM pg_temp.act_as_worker();
    v_json := pg_temp.run_event(v_book, 'GAAP', v_key);
    IF v_json ->> 'currency' <> 'EUR' OR v_json -> 'lines' -> 0 ->> 'basis' <> 'GAAP' OR v_json -> 'lines' -> 0 ->> 'memo' <> 'Audit, Q4' THEN
        RAISE EXCEPTION 'options are not on the event: %', v_json;
    END IF;
    PERFORM pg_temp.act_as(v_maker);
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'x', v_good, '{"basis":"IFRS"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a basis the book does not keep was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'x', v_good, '{"currency":"EURO"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a bad currency was taken'; END IF;

    -- An accrual that reverses itself: the reversal is a second event on the later day; voiding the journal voids it too.
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 2, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'x', v_good, jsonb_build_object('reversesOn', CURRENT_DATE - 2))) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a reversal on the same day was taken'; END IF;
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 2, 'Accrue legal', v_good, NULL, jsonb_build_object('reversesOn', CURRENT_DATE + 5));
    v_key := v_json ->> 'key';
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_book AND event_key = v_key || ':rev' AND superseded_at IS NULL AND status = 'ACTIVE'
        AND effective_date = CURRENT_DATE + 5 AND (detail -> 'lines' -> 0 ->> 'amount')::NUMERIC = -250;
    IF v_n <> 1 THEN RAISE EXCEPTION 'the reversal was not booked on its day'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_void_manual_journal(%L, %L, %L)', v_book, v_key || ':rev', 'no')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a reversal was voided on its own'; END IF;
    PERFORM public.accounting_void_manual_journal(v_book, v_key, 'Not needed');
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = v_book AND event_key = v_key || ':rev' AND superseded_at IS NULL AND status <> 'CANCELLED') THEN RAISE EXCEPTION 'the reversal outlived its journal'; END IF;

    -- Reverse on a day: a new journal with the lines turned round, once.
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 10, 'Fee reclass', v_good);
    v_key := v_json ->> 'key';
    IF pg_temp.refused(format('SELECT public.accounting_reverse_manual_journal(%L, %L, CURRENT_DATE - 1, %L)', v_book, v_key, '')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a reversal with no reason was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_reverse_manual_journal(%L, %L, CURRENT_DATE - 11, %L)', v_book, v_key, 'early')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a reversal before the journal was taken'; END IF;
    v_json := public.accounting_reverse_manual_journal(v_book, v_key, CURRENT_DATE - 1, 'Wrong period');
    IF (SELECT (detail -> 'lines' -> 0 ->> 'amount')::NUMERIC FROM accounting.events WHERE book_id = v_book AND event_key = v_json ->> 'key' AND superseded_at IS NULL) <> -250
       OR (SELECT detail ->> 'reversalOf' FROM accounting.events WHERE book_id = v_book AND event_key = v_json ->> 'key' AND superseded_at IS NULL) <> v_key THEN
        RAISE EXCEPTION 'the reversal: %', v_json;
    END IF;
    IF pg_temp.refused(format('SELECT public.accounting_reverse_manual_journal(%L, %L, CURRENT_DATE - 1, %L)', v_book, v_key, 'again')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a journal was reversed twice'; END IF;

    -- A file of journals books all or none, and names the journal that stops it.
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_book AND superseded_at IS NULL;
    BEGIN
        PERFORM public.accounting_post_manual_journals(v_book, jsonb_build_array(
            jsonb_build_object('ref', 'A1', 'date', CURRENT_DATE - 1, 'description', 'one', 'lines', v_good),
            jsonb_build_object('ref', 'A2', 'date', CURRENT_DATE - 1, 'description', 'two', 'lines', '[{"account": "5300", "amount": 1}, {"account": "2100", "amount": -2}]'::JSONB)
        ), '{"name":"journals.csv"}');
        RAISE EXCEPTION 'a file with a bad journal was booked';
    EXCEPTION WHEN SQLSTATE '22023' THEN
        IF SQLERRM NOT LIKE 'Journal 2 (A2)%' THEN RAISE EXCEPTION 'the refusal does not name the journal: %', SQLERRM; END IF;
    END;
    IF (SELECT COUNT(*) FROM accounting.events WHERE book_id = v_book AND superseded_at IS NULL) <> v_n THEN RAISE EXCEPTION 'part of a refused file was booked'; END IF;
    v_json := public.accounting_post_manual_journals(v_book, jsonb_build_array(
        jsonb_build_object('ref', 'A1', 'date', CURRENT_DATE - 1, 'description', 'one', 'lines', v_good),
        jsonb_build_object('ref', 'A2', 'date', CURRENT_DATE - 1, 'description', 'two', 'lines', v_good)
    ), '{"name":"journals.csv","hash":"h1"}');
    IF (v_json ->> 'booked')::INT <> 2 OR NOT EXISTS (SELECT 1 FROM accounting.events WHERE book_id = v_book AND detail #>> '{batch,file}' = 'journals.csv' AND detail #>> '{batch,ref}' = 'A2') THEN
        RAISE EXCEPTION 'the file: %', v_json;
    END IF;

    -- A draft need not balance; booked, it carries its documents to the journal.
    v_json := public.accounting_save_journal_draft(NULL, v_book, CURRENT_DATE - 1, 'Half done', '[{"account": "5300", "amount": 10}]');
    v_id := (v_json ->> 'id')::UUID;
    IF pg_temp.refused(format('SELECT public.accounting_add_journal_document(%L, NULL, %L, %L, %L, NULL, 10)', v_book, v_id, 'elsewhere/x.pdf', 'x.pdf')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a file outside the book''s folder was taken'; END IF;
    PERFORM public.accounting_add_journal_document(v_book, NULL, v_id, v_a::TEXT || '/' || v_book::TEXT || '/inv.pdf', 'inv.pdf', 'application/pdf', 10);
    PERFORM public.accounting_save_journal_draft(v_id, v_book, CURRENT_DATE - 1, 'Done', v_good);
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 1, 'Done', v_good, NULL, jsonb_build_object('draftId', v_id));
    IF (SELECT status FROM accounting.journal_drafts WHERE id = v_id) <> 'BOOKED'
       OR (SELECT journal_key FROM accounting.journal_documents WHERE draft_id = v_id) IS DISTINCT FROM v_json ->> 'key' THEN
        RAISE EXCEPTION 'the draft did not become the journal';
    END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 1, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'again', v_good, jsonb_build_object('draftId', v_id))) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a draft was booked twice'; END IF;

    -- Templates: lines on accounts that take postings; the same name replaces.
    IF pg_temp.refused(format('SELECT public.accounting_save_journal_template(NULL, %L, %L, %L, %L::JSONB)', v_book, 'Bad', '', '[{"account": "1200"}, {"account": "2100"}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a template on a control account was kept'; END IF;
    PERFORM public.accounting_save_journal_template(NULL, v_book, 'Audit accrual', 'monthly', '[{"account": "5300"}, {"account": "2100"}]');
    PERFORM public.accounting_save_journal_template(NULL, v_book, 'audit accrual ', 'monthly', '[{"account": "5310"}, {"account": "2100"}]');
    IF (SELECT COUNT(*) FROM accounting.journal_templates WHERE book_id = v_book AND retired_at IS NULL) <> 1 THEN RAISE EXCEPTION 'a template of the same name was not replaced'; END IF;

    -- Position adjustments: an adjustable control account with its position; reclass between two; anything else refused.
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 1, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'x',
        '[{"account": "1200", "amount": -10, "position": "' || v_pos1 || '"}, {"account": "4000", "amount": 10}]', '{"adjustment":true}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'cost was adjusted'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 1, %L, %L::JSONB, NULL, %L::JSONB)', v_book, 'x',
        '[{"account": "1100", "amount": -10}, {"account": "4000", "amount": 10}]', '{"adjustment":true}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a receivable was adjusted with no position'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_manual_journal(%L, CURRENT_DATE - 1, %L, %L::JSONB)', v_book, 'x',
        '[{"account": "1100", "amount": -10, "position": "' || v_pos1 || '"}, {"account": "4000", "amount": 10}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an ordinary journal reached a control account'; END IF;
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 1, 'Reclass accrued between positions',
        ('[{"account": "1100", "amount": -40, "position": "' || v_pos1 || '"}, {"account": "1100", "amount": 30, "position": "' || v_pos2 || '"}, {"account": "4000", "amount": 10}]')::JSONB,
        NULL, '{"adjustment":true}');
    PERFORM pg_temp.act_as_worker();
    v_json := pg_temp.run_event(v_book, 'GAAP', v_json ->> 'key');
    IF v_json -> 'lines' -> 0 ->> 'position' <> v_pos1::TEXT OR NOT (v_json -> 'lines' -> 1 ->> 'subledger')::BOOLEAN OR v_json -> 'lines' -> 2 ? 'subledger' THEN
        RAISE EXCEPTION 'the adjustment lines: %', v_json;
    END IF;
    PERFORM pg_temp.act_as(v_maker);

    -- Maker-checker with an amount: at or below it a journal books at once, above it it waits; the lock waits for it.
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    PERFORM public.accounting_set_journal_approval_over(v_a, 1000);
    IF public.accounting_post_manual_journal(v_book, CURRENT_DATE - 1, 'Small', v_good) ->> 'status' <> 'ACTIVE' THEN RAISE EXCEPTION 'a journal under the amount waited'; END IF;
    v_json := public.accounting_post_manual_journal(v_book, CURRENT_DATE - 1, 'Large', '[{"account": "5300", "amount": 5000}, {"account": "2100", "amount": -5000}]');
    IF v_json ->> 'status' <> 'PROPOSED' THEN RAISE EXCEPTION 'a journal over the amount booked at once'; END IF;
    v_key := v_json ->> 'key';
    INSERT INTO accounting.runs (client_id, book_id, basis_code, kind, finished_at, flags)
    SELECT v_a, v_book, 'GAAP', 'LIVE', clock_timestamp(), '[]'::JSONB
    WHERE NOT EXISTS (SELECT 1 FROM accounting.runs WHERE book_id = v_book AND basis_code = 'GAAP');
    IF accounting.lock_refusal(v_book, 'GAAP') NOT LIKE '%wait for approval%' THEN RAISE EXCEPTION 'the lock does not wait for the journal: %', accounting.lock_refusal(v_book, 'GAAP'); END IF;
    PERFORM pg_temp.act_as(v_checker);
    PERFORM public.accounting_decide_manual_journal(v_book, v_key, TRUE, 'ok');
    IF accounting.lock_refusal(v_book, 'GAAP') LIKE '%wait for approval%' THEN RAISE EXCEPTION 'the lock still waits after approval'; END IF;

    -- The desk: books with their positions, journals now, and as known before the large one was approved.
    PERFORM pg_temp.act_as(v_viewer);
    v_json := public.accounting_journal_desk(CURRENT_DATE, NULL, 500);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'books') b WHERE b ->> 'bookId' = v_book::TEXT AND NOT (b ->> 'canManage')::BOOLEAN)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Large' AND j ->> 'status' = 'ACTIVE' AND j ->> 'approvedByName' = 'Checker')
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Done' AND jsonb_array_length(j -> 'documents') = 1)
       OR NOT (v_json -> 'adjustable') ? '1100' OR (v_json -> 'adjustable') ? '1200' THEN
        RAISE EXCEPTION 'the desk: %', v_json -> 'books';
    END IF;
    v_json := public.accounting_journal_desk(CURRENT_DATE, (SELECT recorded_at FROM accounting.events WHERE book_id = v_book AND event_key = v_key AND version = 1), 500);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Large' AND j ->> 'status' = 'PROPOSED') THEN
        RAISE EXCEPTION 'the desk as known then shows the large journal as %', (SELECT j ->> 'status' FROM jsonb_array_elements(v_json -> 'journals') j WHERE j ->> 'description' = 'Large');
    END IF;

    -- Schedules: one over the amount waits; the maker cannot approve it; once approved its ended periods book once.
    PERFORM pg_temp.act_as(v_maker);
    IF pg_temp.refused(format('SELECT public.accounting_set_journal_schedule(%L, %L, %L, %L, %L, 100, %L, CURRENT_DATE - 100)', v_book, 'Bad', 'FIXED', '1200', '2100', 'MONTHLY')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a schedule on a control account was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_journal_schedule(%L, %L, %L, %L, %L, 100, %L, CURRENT_DATE - 100)', v_book, 'Bad', 'AMORTIZE', '5300', '1450', 'MONTHLY')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a spread with no end was taken'; END IF;
    v_json := public.accounting_set_journal_schedule(v_book, 'Audit fee', 'FIXED', '5300', '2100', 1500, 'MONTHLY', (date_trunc('month', CURRENT_DATE) - INTERVAL '3 months')::DATE);
    v_sched := (v_json ->> 'id')::UUID;
    IF v_json ->> 'status' <> 'PROPOSED' THEN RAISE EXCEPTION 'a schedule over the amount did not wait'; END IF;
    IF (public.accounting_book_due_schedules(v_book) ->> 'booked')::INT <> 0 THEN RAISE EXCEPTION 'a schedule waiting for approval booked'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_decide_journal_schedule(%L, TRUE)', v_sched)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'the maker approved their own schedule'; END IF;
    PERFORM pg_temp.act_as(v_checker);
    PERFORM public.accounting_decide_journal_schedule(v_sched, TRUE, 'agreed');
    PERFORM pg_temp.act_as_worker();
    v_n := (public.accounting_book_due_schedules(v_book) ->> 'booked')::INT;
    IF v_n <> 3 THEN RAISE EXCEPTION 'three month ends were due, % booked', v_n; END IF;
    IF (public.accounting_book_due_schedules(v_book) ->> 'booked')::INT <> 0 THEN RAISE EXCEPTION 'a period was booked twice'; END IF;
    v_key := 'sched:' || v_sched::TEXT || ':' || (date_trunc('month', CURRENT_DATE) - INTERVAL '1 day')::DATE::TEXT;
    IF (SELECT (detail -> 'lines' -> 0 ->> 'amount')::NUMERIC FROM accounting.events WHERE book_id = v_book AND event_key = v_key AND superseded_at IS NULL) <> 1500 THEN RAISE EXCEPTION 'last month end is not booked'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_void_manual_journal(v_book, v_key, 'Invoice came in lower');
    IF (public.accounting_book_due_schedules(v_book) ->> 'booked')::INT <> 0 THEN RAISE EXCEPTION 'a voided period was booked again'; END IF;
    PERFORM public.accounting_end_journal_schedule(v_sched, CURRENT_DATE, 'Auditor changed');
    IF (SELECT status FROM accounting.journal_schedules WHERE id = v_sched) <> 'ENDED' THEN RAISE EXCEPTION 'the schedule did not end'; END IF;

    -- A spread amount: evenly over its periods, the last taking the rounding; a cap stops a fixed one.
    PERFORM public.accounting_set_journal_approval_over(v_a, NULL);
    PERFORM public.accounting_set_workflow_approval(v_a, FALSE);
    v_json := public.accounting_set_journal_schedule(v_book, 'Insurance', 'AMORTIZE', '5000', '1450', 100, 'MONTHLY', (date_trunc('month', CURRENT_DATE) - INTERVAL '3 months')::DATE, (date_trunc('month', CURRENT_DATE) - INTERVAL '1 day')::DATE);
    IF v_json ->> 'status' <> 'ACTIVE' THEN RAISE EXCEPTION 'a schedule waited with maker-checker off'; END IF;
    PERFORM public.accounting_book_due_schedules(v_book);
    SELECT array_agg((detail -> 'lines' -> 0 ->> 'amount')::NUMERIC ORDER BY effective_date)::TEXT INTO v_key FROM accounting.events
    WHERE book_id = v_book AND detail ->> 'scheduleId' = v_json ->> 'id' AND superseded_at IS NULL;
    IF v_key <> '{33.33,33.33,33.34}' THEN RAISE EXCEPTION 'the spread: %', v_key; END IF;
    v_json := public.accounting_set_journal_schedule(v_book, 'Organisation costs', 'FIXED', '5500', '2100', 400, 'MONTHLY', (date_trunc('month', CURRENT_DATE) - INTERVAL '3 months')::DATE, NULL, '{"cap": 1000}');
    PERFORM public.accounting_book_due_schedules(v_book);
    SELECT array_agg((detail -> 'lines' -> 0 ->> 'amount')::NUMERIC ORDER BY effective_date)::TEXT INTO v_key FROM accounting.events
    WHERE book_id = v_book AND detail ->> 'scheduleId' = v_json ->> 'id' AND superseded_at IS NULL;
    IF v_key <> '{400.00,400.00,200.00}' THEN RAISE EXCEPTION 'the cap: %', v_key; END IF;
    v_json := public.accounting_journal_schedules(CURRENT_DATE);
    IF jsonb_array_length(v_json) <> 3 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json) s, jsonb_array_elements(s -> 'periods') p WHERE s ->> 'name' = 'Audit fee' AND p ->> 'booked' = 'CANCELLED') THEN
        RAISE EXCEPTION 'the schedules read: %', v_json;
    END IF;

    -- Maker-checker on fund postings: a fee accrual is worked out, kept and booked only when a second person approves.
    PERFORM public.accounting_set_fund_book(v_book, '{"FEES":"OURS","CARRY":"OURS"}', CURRENT_DATE - 400);
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    IF pg_temp.refused(format('SELECT public.accounting_post_fund_accrual(%L, %L, CURRENT_DATE - 30, CURRENT_DATE - 1, -5)', v_book, 'MANAGEMENT_FEE')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a bad fee was kept for approval'; END IF;
    IF EXISTS (SELECT 1 FROM accounting.pending_postings WHERE book_id = v_book) THEN RAISE EXCEPTION 'a refused fee was kept'; END IF;
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_post_fund_accrual(%L, %L, CURRENT_DATE - 30, CURRENT_DATE - 1, 1500)', v_book, 'MANAGEMENT_FEE')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer kept a fee'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    v_json := public.accounting_post_fund_accrual(v_book, 'MANAGEMENT_FEE', CURRENT_DATE - 30, CURRENT_DATE - 1, 1500);
    v_id := (v_json ->> 'pendingId')::UUID;
    IF v_json ->> 'status' <> 'PROPOSED' OR v_id IS NULL THEN RAISE EXCEPTION 'the fee was not kept: %', v_json; END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = v_book AND source_kind = 'FUND_ACCRUAL') THEN RAISE EXCEPTION 'the fee reached the books before approval'; END IF;
    IF accounting.lock_refusal(v_book, 'GAAP') NOT LIKE '%wait for approval%' THEN RAISE EXCEPTION 'the lock does not wait for the posting'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_decide_pending_posting(%L, %L)', v_id, 'APPROVE')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'the maker approved their own posting'; END IF;
    PERFORM pg_temp.act_as(v_checker);
    IF pg_temp.refused(format('SELECT public.accounting_decide_pending_posting(%L, %L)', v_id, 'REJECT')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a rejection with no reason was taken'; END IF;
    v_json := public.accounting_decide_pending_posting(v_id, 'APPROVE', 'agreed to the calculation');
    IF v_json ->> 'status' <> 'APPROVED' OR NOT EXISTS (SELECT 1 FROM accounting.events WHERE book_id = v_book AND source_kind = 'FUND_ACCRUAL' AND superseded_at IS NULL AND status = 'ACTIVE') THEN
        RAISE EXCEPTION 'the approved fee did not book: %', v_json;
    END IF;
    IF pg_temp.refused(format('SELECT public.accounting_decide_pending_posting(%L, %L)', v_id, 'APPROVE')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a posting was approved twice'; END IF;
    -- The maker withdraws one; nobody else can.
    PERFORM pg_temp.act_as(v_maker);
    v_id := (public.accounting_post_fund_accrual(v_book, 'CARRY', CURRENT_DATE - 30, CURRENT_DATE - 1, 900) ->> 'pendingId')::UUID;
    PERFORM pg_temp.act_as(v_checker);
    IF pg_temp.refused(format('SELECT public.accounting_decide_pending_posting(%L, %L)', v_id, 'WITHDRAW')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'someone else withdrew a posting'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_decide_pending_posting(v_id, 'WITHDRAW');
    v_json := public.accounting_pending_postings(50);
    IF jsonb_array_length(v_json) <> 2 OR v_json -> 0 ->> 'status' NOT IN ('APPROVED', 'WITHDRAWN') OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json) p WHERE p ->> 'summary' LIKE 'Management fee%' AND (p ->> 'amount')::NUMERIC = 1500) THEN
        RAISE EXCEPTION 'the postings read: %', v_json;
    END IF;
    -- With maker-checker off it books at once, as before.
    PERFORM public.accounting_set_workflow_approval(v_a, FALSE);
    v_json := public.accounting_post_fund_accrual(v_book, 'CARRY', CURRENT_DATE - 30, CURRENT_DATE - 1, 900);
    IF v_json ? 'pendingId' THEN RAISE EXCEPTION 'a posting waited with maker-checker off'; END IF;
    -- No one calls a booking function directly.
    IF has_function_privilege('authenticated', 'accounting.book_fund_accrual(uuid, text, date, date, numeric, jsonb)', 'EXECUTE') THEN RAISE EXCEPTION 'a booking function is open to people'; END IF;
END $$;
ROLLBACK;
