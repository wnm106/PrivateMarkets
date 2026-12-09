-- Accounting: the fund book by part and the administrator's journals loaded onto it. Run by
-- scripts/db-tests/accounting-fund-book.ts. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270110140000_accounting_fund_book.sql.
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
    v_user UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_json JSONB;
    v_entries JSONB;
    v_n INTEGER;
    v_num NUMERIC;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AFB_A', 'Fund book A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'afb-user@example.test'), (v_viewer, 'afb-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_book, 'AFB_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Fund book fund', v_a);

    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', CURRENT_DATE - 60);

    -- A book nobody has set keeps investments and cash, and nothing else.
    v_json := public.accounting_admin_book(v_book);
    IF (SELECT string_agg((p ->> 'part') || '=' || (p ->> 'keptBy'), ',') FROM jsonb_array_elements(v_json -> 'parts') p)
       IS DISTINCT FROM 'INVESTMENTS=OURS,CASH=OURS,CAPITAL=OFF,FEES=OFF,ALLOCATION=OFF,CARRY=OFF' THEN
        RAISE EXCEPTION 'default parts are wrong: %', v_json -> 'parts';
    END IF;
    IF v_json ->> 'clearingAccount' IS DISTINCT FROM '1195' THEN RAISE EXCEPTION 'no clearing account: %', v_json ->> 'clearingAccount'; END IF;

    -- Refused: a viewer, the investment book handed away, an unknown part.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_book(%L, %L::JSONB, CURRENT_DATE - 60)', v_book, '{"CAPITAL":"ADMINISTRATOR"}')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer set the fund book'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_book(%L, %L::JSONB, CURRENT_DATE - 60)', v_book, '{"INVESTMENTS":"ADMINISTRATOR"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'the investment book was handed to the administrator'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_book(%L, %L::JSONB, CURRENT_DATE - 60)', v_book, '{"TAX":"OURS"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown part was set'; END IF;

    -- The administrator-fed setting: every part but investments is the administrator's.
    v_json := public.accounting_set_fund_book(v_book, '{"CASH":"ADMINISTRATOR","CAPITAL":"ADMINISTRATOR","FEES":"ADMINISTRATOR","ALLOCATION":"ADMINISTRATOR","CARRY":"ADMINISTRATOR"}', CURRENT_DATE - 60, 'Administrator-fed');
    IF (v_json ->> 'changed')::INTEGER <> 5 THEN RAISE EXCEPTION 'five parts should change: %', v_json; END IF;
    -- Setting the same again writes nothing.
    v_json := public.accounting_set_fund_book(v_book, '{"CASH":"ADMINISTRATOR","FEES":"ADMINISTRATOR"}', CURRENT_DATE - 60);
    IF (v_json ->> 'changed')::INTEGER <> 0 THEN RAISE EXCEPTION 'an unchanged setting wrote rows: %', v_json; END IF;
    -- Our own cash movements now go to clearing on this book.
    IF accounting.role_account(v_a, v_book, 'CASH') IS DISTINCT FROM '1195' THEN RAISE EXCEPTION 'cash does not go to clearing: %', accounting.role_account(v_a, v_book, 'CASH'); END IF;
    IF pg_temp.refused(format('UPDATE accounting.fund_parts SET kept_by = %L WHERE book_id = %L', 'OFF', v_book)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'fund_parts was updated in place'; END IF;

    -- A file: a capital call, a management fee accrual, interest received (cash against our receivable), and a mark the administrator booked on its own investment accounts.
    v_entries := jsonb_build_array(
        jsonb_build_object('ref', 'JE-1', 'date', CURRENT_DATE - 30, 'description', 'Capital call 1', 'lines', '[{"account":"Cash - operating","amount":1000000},{"account":"Partners capital","amount":-1000000}]'::JSONB),
        jsonb_build_object('ref', 'JE-2', 'date', CURRENT_DATE - 20, 'description', 'Management fee', 'lines', '[{"account":"Mgmt fee expense","amount":5000},{"account":"Mgmt fee payable","amount":-5000}]'::JSONB),
        jsonb_build_object('ref', 'JE-3', 'date', CURRENT_DATE - 10, 'description', 'Interest received', 'lines', '[{"account":"Cash - operating","amount":12000},{"account":"Interest receivable","amount":-12000}]'::JSONB),
        jsonb_build_object('ref', 'JE-4', 'date', CURRENT_DATE - 5, 'description', 'Month-end marks', 'lines', '[{"account":"Unrealized","amount":7000},{"account":"Unrealized P&L","amount":-7000}]'::JSONB));

    -- With no mapping the load is refused whole and names every account.
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"gl-november.csv"}', v_entries);
    IF (v_json ->> 'loaded')::BOOLEAN OR jsonb_array_length(v_json -> 'unmapped') <> 7 THEN RAISE EXCEPTION 'an unmapped file was not refused whole: %', v_json; END IF;
    IF EXISTS (SELECT 1 FROM accounting.admin_entries WHERE book_id = v_book) OR EXISTS (SELECT 1 FROM accounting.admin_loads WHERE book_id = v_book) THEN RAISE EXCEPTION 'a refused load wrote rows'; END IF;

    IF pg_temp.refused(format('SELECT public.accounting_map_admin_account(%L, %L, %L)', v_book, 'Cash - operating', '1')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an account was mapped to a heading'; END IF;
    PERFORM public.accounting_map_admin_account(v_book, 'Cash - operating', '1000');
    PERFORM public.accounting_map_admin_account(v_book, 'Partners capital', '3100');
    PERFORM public.accounting_map_admin_account(v_book, 'Mgmt fee expense', '5200');
    PERFORM public.accounting_map_admin_account(v_book, 'Mgmt fee payable', '2300');
    PERFORM public.accounting_map_admin_account(v_book, 'Interest receivable', '1100');
    PERFORM public.accounting_map_admin_account(v_book, 'Unrealized', '1300');
    PERFORM public.accounting_map_admin_account(v_book, 'Unrealized P&L', '4600');

    -- Out of balance, a repeated reference and a day before the books start are refused, and named.
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"bad.csv"}', jsonb_build_array(
        jsonb_build_object('ref', 'B-1', 'date', CURRENT_DATE - 3, 'lines', '[{"account":"Cash - operating","amount":10},{"account":"Partners capital","amount":-9}]'::JSONB),
        jsonb_build_object('ref', 'B-1', 'date', CURRENT_DATE - 3, 'lines', '[{"account":"Cash - operating","amount":1},{"account":"Partners capital","amount":-1}]'::JSONB),
        jsonb_build_object('ref', 'B-2', 'date', CURRENT_DATE - 300, 'lines', '[{"account":"Cash - operating","amount":1},{"account":"Partners capital","amount":-1}]'::JSONB)));
    IF (v_json ->> 'loaded')::BOOLEAN OR (v_json ->> 'problemCount')::INTEGER <> 3 THEN RAISE EXCEPTION 'bad journals were not all refused: %', v_json; END IF;

    -- A check writes nothing and says what would post and what would be kept beside ours.
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"gl-november.csv"}', v_entries, TRUE);
    IF (v_json ->> 'loaded')::BOOLEAN OR (v_json ->> 'posts')::NUMERIC <> 1017000 OR (v_json ->> 'keptBeside')::NUMERIC <> 7000 OR (v_json ->> 'problemCount')::INTEGER <> 0 THEN RAISE EXCEPTION 'the check is wrong: %', v_json; END IF;
    IF EXISTS (SELECT 1 FROM accounting.admin_entries WHERE book_id = v_book) THEN RAISE EXCEPTION 'a check wrote rows'; END IF;

    v_json := public.accounting_load_admin_entries(v_book, '{"name":"gl-november.csv"}', v_entries);
    IF NOT (v_json ->> 'loaded')::BOOLEAN OR (v_json ->> 'new')::INTEGER <> 4 THEN RAISE EXCEPTION 'the file did not load: %', v_json; END IF;

    -- What reaches the engine: three events (the mark is wholly on accounts kept here), each balanced, with the interest's other side in clearing.
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_book AND source_kind = 'ADMIN_ENTRY' AND superseded_at IS NULL AND status = 'ACTIVE';
    IF v_n <> 3 THEN RAISE EXCEPTION 'expected three events, found %', v_n; END IF;
    IF EXISTS (
        SELECT 1 FROM accounting.events e WHERE e.book_id = v_book AND e.source_kind = 'ADMIN_ENTRY'
          AND (SELECT SUM((l ->> 'amount')::NUMERIC) FROM jsonb_array_elements(e.detail -> 'lines') l) <> 0
    ) THEN RAISE EXCEPTION 'an administrator event does not balance'; END IF;
    SELECT detail -> 'lines' INTO v_json FROM accounting.events WHERE book_id = v_book AND event_key = 'adm:JE-3' AND superseded_at IS NULL;
    IF v_json IS DISTINCT FROM '[{"role":"1000","amount":12000.00},{"role":"ADMIN_CLEARING","amount":-12000.00}]'::JSONB THEN RAISE EXCEPTION 'interest received posts wrongly: %', v_json; END IF;

    -- The administrator's side: its balance on each of our accounts, posted or not.
    v_json := public.accounting_admin_book(v_book);
    IF (v_json ->> 'entryCount')::INTEGER <> 4 OR jsonb_array_length(v_json -> 'loads') <> 1 OR jsonb_array_length(v_json -> 'accountMap') <> 7 THEN RAISE EXCEPTION 'the administrator book reads wrongly: %', v_json - 'accounts' - 'entries'; END IF;
    SELECT SUM((a ->> 'adminBalance')::NUMERIC) INTO v_num FROM jsonb_array_elements(v_json -> 'accounts') a;
    IF v_num <> 0 THEN RAISE EXCEPTION 'the administrator''s balances do not add to zero: %', v_num; END IF;
    SELECT SUM((a ->> 'adminBalance')::NUMERIC) INTO v_num FROM jsonb_array_elements(v_json -> 'accounts') a WHERE a ->> 'type' IN ('ASSET', 'LIABILITY');
    IF v_num <> 1002000 THEN RAISE EXCEPTION 'the administrator''s net assets should be 1,002,000: %', v_num; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'accounts') a WHERE a ->> 'account' = '1100' AND a ->> 'keptBy' = 'OURS' AND (a ->> 'adminBalance')::NUMERIC = -12000) THEN RAISE EXCEPTION 'the receivable is not held as the administrator''s side'; END IF;
    -- To a day before the mark, the mark is not in it.
    v_json := public.accounting_admin_book(v_book, CURRENT_DATE - 6);
    IF (v_json ->> 'entryCount')::INTEGER <> 3 THEN RAISE EXCEPTION 'the day cut is wrong: %', v_json ->> 'entryCount'; END IF;

    -- The same file again writes nothing.
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"gl-november.csv"}', v_entries);
    IF (v_json ->> 'same')::INTEGER <> 4 OR (v_json ->> 'new')::INTEGER <> 0 OR (v_json ->> 'changed')::INTEGER <> 0 THEN RAISE EXCEPTION 'a repeated file wrote something: %', v_json; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_book AND source_kind = 'ADMIN_ENTRY';
    IF v_n <> 3 THEN RAISE EXCEPTION 'a repeated file wrote events: %', v_n; END IF;

    -- A corrected journal is a new version; the one before it is kept.
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"gl-november-v2.csv"}', jsonb_build_array(
        jsonb_build_object('ref', 'JE-2', 'date', CURRENT_DATE - 20, 'description', 'Management fee', 'lines', '[{"account":"Mgmt fee expense","amount":5500},{"account":"Mgmt fee payable","amount":-5500}]'::JSONB)));
    IF (v_json ->> 'changed')::INTEGER <> 1 THEN RAISE EXCEPTION 'a corrected journal was not a change: %', v_json; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.admin_entries WHERE book_id = v_book AND entry_ref = 'JE-2';
    IF v_n <> 2 THEN RAISE EXCEPTION 'the earlier version was not kept: %', v_n; END IF;
    SELECT version INTO v_n FROM accounting.events WHERE book_id = v_book AND event_key = 'adm:JE-2' AND superseded_at IS NULL;
    IF v_n <> 2 THEN RAISE EXCEPTION 'the event was not restated: %', v_n; END IF;
    IF pg_temp.refused(format('DELETE FROM accounting.admin_entries WHERE book_id = %L', v_book)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an administrator entry was deleted'; END IF;

    -- A line on a part that is off holds the load.
    PERFORM public.accounting_set_fund_book(v_book, '{"CARRY":"OFF"}', CURRENT_DATE - 60);
    PERFORM public.accounting_map_admin_account(v_book, 'Carry accrual', '2350');
    v_json := public.accounting_load_admin_entries(v_book, '{"name":"carry.csv"}', jsonb_build_array(
        jsonb_build_object('ref', 'JE-9', 'date', CURRENT_DATE - 2, 'lines', '[{"account":"Mgmt fee expense","amount":10},{"account":"Carry accrual","amount":-10}]'::JSONB)));
    IF (v_json ->> 'loaded')::BOOLEAN OR (v_json ->> 'problemCount')::INTEGER <> 1 THEN RAISE EXCEPTION 'a line on a part that is off was loaded: %', v_json; END IF;

    -- Back to our own cash: the book's cash role returns to the cash account.
    PERFORM public.accounting_set_fund_book(v_book, '{"CASH":"OURS"}', CURRENT_DATE - 60);
    IF accounting.role_account(v_a, v_book, 'CASH') IS DISTINCT FROM '1000' THEN RAISE EXCEPTION 'cash did not return: %', accounting.role_account(v_a, v_book, 'CASH'); END IF;

    -- A viewer reads but cannot load or map.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_load_admin_entries(%L, %L::JSONB, %L::JSONB)', v_book, '{}', v_entries)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer loaded a file'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_map_admin_account(%L, %L, %L)', v_book, 'x', '1000')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer mapped an account'; END IF;
END;
$$;
ROLLBACK;
