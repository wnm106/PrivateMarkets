-- Accounting: the administrator's balances as loaded. Run by scripts/db-tests/accounting-admin-balances.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110210000_accounting_admin_balances.sql.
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
    v_fund UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
    v_n INTEGER;
    v_post TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AAB_A', 'Balances A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'aab-user@example.test'), (v_viewer, 'aab-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'AAB_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    PERFORM public.accounting_set_fund_book(v_fund, '{"CASH":"ADMINISTRATOR","CAPITAL":"ADMINISTRATOR","FEES":"ADMINISTRATOR"}', CURRENT_DATE - 60);
    PERFORM public.accounting_map_admin_account(v_fund, 'Cash - operating', '1000');
    PERFORM public.accounting_map_admin_account(v_fund, 'Partners capital', '3100');
    PERFORM public.accounting_map_admin_account(v_fund, 'Mgmt fee expense', '5200');

    -- Nothing loaded: no balances.
    v_json := public.accounting_admin_balances(v_fund, CURRENT_DATE);
    IF jsonb_array_length(v_json -> 'balances') <> 0 OR (v_json ->> 'laterJournals')::INTEGER <> 0 THEN RAISE EXCEPTION 'an empty book has balances: %', v_json; END IF;

    -- A first trial balance as one journal, then a second as its movement.
    v_json := public.accounting_load_admin_entries(v_fund, '{"name":"tb-1.csv"}', jsonb_build_array(
        jsonb_build_object('ref', 'TB ' || (CURRENT_DATE - 30)::TEXT, 'date', CURRENT_DATE - 30, 'lines', '[{"account":"Cash - operating","amount":1000000},{"account":"Partners capital","amount":-1000000}]'::JSONB)));
    IF NOT (v_json ->> 'loaded')::BOOLEAN THEN RAISE EXCEPTION 'the first trial balance did not load: %', v_json; END IF;
    v_json := public.accounting_load_admin_entries(v_fund, '{"name":"tb-2.csv"}', jsonb_build_array(
        jsonb_build_object('ref', 'TB ' || (CURRENT_DATE - 5)::TEXT, 'date', CURRENT_DATE - 5, 'lines', '[{"account":"Cash - operating","amount":-5000},{"account":"Mgmt fee expense","amount":5000}]'::JSONB)));
    IF NOT (v_json ->> 'loaded')::BOOLEAN THEN RAISE EXCEPTION 'the second trial balance did not load: %', v_json; END IF;

    v_json := public.accounting_admin_balances(v_fund, CURRENT_DATE);
    IF (SELECT (b ->> 'balance')::NUMERIC FROM jsonb_array_elements(v_json -> 'balances') b WHERE b ->> 'adminAccount' = 'Cash - operating') <> 995000
       OR jsonb_array_length(v_json -> 'balances') <> 3 THEN RAISE EXCEPTION 'the balances read wrongly: %', v_json; END IF;
    -- To an earlier day, with the later journal counted as later.
    v_json := public.accounting_admin_balances(v_fund, CURRENT_DATE - 10);
    IF (SELECT (b ->> 'balance')::NUMERIC FROM jsonb_array_elements(v_json -> 'balances') b WHERE b ->> 'adminAccount' = 'Cash - operating') <> 1000000
       OR (v_json ->> 'laterJournals')::INTEGER <> 1 THEN RAISE EXCEPTION 'the earlier day reads wrongly: %', v_json; END IF;
    -- Leaving a day's own journal out, so loading it again starts from what came before.
    v_json := public.accounting_admin_balances(v_fund, CURRENT_DATE - 5, 'TB ' || (CURRENT_DATE - 5)::TEXT);
    IF jsonb_array_length(v_json -> 'balances') <> 2 OR (SELECT (b ->> 'balance')::NUMERIC FROM jsonb_array_elements(v_json -> 'balances') b WHERE b ->> 'adminAccount' = 'Cash - operating') <> 1000000 THEN RAISE EXCEPTION 'the journal was not left out: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_viewer);
    IF jsonb_array_length(public.accounting_admin_balances(v_fund, CURRENT_DATE) -> 'balances') <> 3 THEN RAISE EXCEPTION 'a reader cannot read the balances'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_admin_balances(%L, CURRENT_DATE)', v_fund)) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the balances'; END IF;
END;
$$;
ROLLBACK;
