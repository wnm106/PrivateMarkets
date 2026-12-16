-- Accounting: owner kinds and sell-down plans for the cap table. Run by scripts/db-tests/accounting-cap-table.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270510110000_accounting_cap_table.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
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
    v_b UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_outsider UUID := gen_random_uuid();
    v_holdco UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACT_A', 'Cap table A'), (v_b, 'ACT_B', 'Cap table B');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'act-user@example.test'), (v_viewer, 'act-viewer@example.test'), (v_outsider, 'act-outsider@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE), (v_outsider, 'Outsider', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE), (v_b, v_outsider, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_b, v_outsider, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_holdco, 'ACT_H_' || left(v_holdco::TEXT, 8), v_domain, 'Holdco', v_a);

    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_holdco, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_fund_class(v_holdco, '{"code":"ORD","name":"Ordinary","measure":"UNITS","carry":"NONE"}');

    -- 1. The new owner kinds are taken; an unknown one is still refused.
    PERFORM public.accounting_set_interest(v_holdco, '{"code":"FUND","ownerName":"Fund I","ownerKind":"AFFILIATE","classCode":"ORD"}');
    PERFORM public.accounting_set_interest(v_holdco, '{"code":"COINV","ownerName":"Co-invest LP","ownerKind":"CO_INVEST","classCode":"ORD"}');
    PERFORM public.accounting_set_interest(v_holdco, '{"code":"EMP","ownerName":"Employee plan","ownerKind":"EMPLOYEE","classCode":"ORD"}');
    PERFORM public.accounting_set_interest(v_holdco, '{"code":"SPON","ownerName":"Sponsor","ownerKind":"SPONSOR","classCode":"ORD"}');
    PERFORM public.accounting_set_interest(v_holdco, '{"code":"MGMT","ownerName":"Management","ownerKind":"MANAGEMENT","classCode":"ORD"}');
    IF pg_temp.refused(format('SELECT public.accounting_set_interest(%L, %L::JSONB)', v_holdco, '{"code":"X","ownerName":"X","ownerKind":"FRIEND","classCode":"ORD"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown owner kind was taken'; END IF;
    v_json := public.accounting_capital(v_holdco, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    IF jsonb_array_length(v_json -> 'interests') <> 5 OR NOT (v_json -> 'interests') @> '[{"code":"COINV","ownerKind":"CO_INVEST"}]' THEN RAISE EXCEPTION 'the new owner kinds read wrongly: %', v_json -> 'interests'; END IF;

    -- 2. A plan needs an interest the book has and a fraction from 0 to 1.
    IF pg_temp.refused(format('SELECT public.accounting_set_sell_down(%L, %L, 0.25)', v_holdco, 'NOPE')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a plan for a missing interest was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_sell_down(%L, %L, 1.5)', v_holdco, 'FUND')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a plan to sell 150%% was taken'; END IF;

    -- 3. A viewer reads the plans and cannot set one; another client cannot read them.
    PERFORM public.accounting_set_sell_down(v_holdco, 'fund', 0.25, CURRENT_DATE + 60, 'Co-invest LP', TRUE, 'Warehoused at signing');
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_sell_down(%L, %L, 0.1)', v_holdco, 'FUND')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer set a plan'; END IF;
    v_json := public.accounting_sell_downs(v_holdco);
    IF (v_json ->> 'canManage')::BOOLEAN OR jsonb_array_length(v_json -> 'plans') <> 1 THEN RAISE EXCEPTION 'a viewer read the plans wrongly: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_outsider);
    IF pg_temp.refused(format('SELECT public.accounting_sell_downs(%L)', v_holdco)) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'another client read the plans'; END IF;

    -- 4. The newest plan for an interest stands; a fraction of 0 ends it; rows are kept and cannot be changed.
    PERFORM pg_temp.act_as(v_user);
    v_json := public.accounting_sell_downs(v_holdco);
    IF NOT (v_json ->> 'canManage')::BOOLEAN OR (v_json #>> '{plans,0,fraction}')::NUMERIC <> 0.25 OR v_json #>> '{plans,0,toName}' <> 'Co-invest LP' OR NOT (v_json #>> '{plans,0,bridge}')::BOOLEAN
       OR v_json #>> '{plans,0,interest}' <> 'FUND' THEN RAISE EXCEPTION 'the plan read wrongly: %', v_json; END IF;
    PERFORM public.accounting_set_sell_down(v_holdco, 'FUND', 0.10, CURRENT_DATE + 30, 'Co-invest LP', TRUE);
    PERFORM public.accounting_set_sell_down(v_holdco, 'EMP', 0.5);
    v_json := public.accounting_sell_downs(v_holdco);
    IF jsonb_array_length(v_json -> 'plans') <> 2 OR NOT (v_json -> 'plans') @> '[{"interest":"FUND","fraction":0.10}]' THEN RAISE EXCEPTION 'the newest plan does not stand: %', v_json; END IF;
    PERFORM public.accounting_set_sell_down(v_holdco, 'FUND', 0);
    v_json := public.accounting_sell_downs(v_holdco);
    IF jsonb_array_length(v_json -> 'plans') <> 1 OR v_json #>> '{plans,0,interest}' <> 'EMP' THEN RAISE EXCEPTION 'a plan of 0 did not end it: %', v_json; END IF;
    IF (SELECT count(*) FROM accounting.sell_down_plans WHERE book_id = v_holdco) <> 4 THEN RAISE EXCEPTION 'plan rows were not kept'; END IF;
    IF pg_temp.refused(format('UPDATE accounting.sell_down_plans SET fraction = 0.9 WHERE book_id = %L', v_holdco)) IS NULL THEN RAISE EXCEPTION 'a plan was changed in place'; END IF;
    IF pg_temp.refused(format('DELETE FROM accounting.sell_down_plans WHERE book_id = %L', v_holdco)) IS NULL THEN RAISE EXCEPTION 'a plan was deleted'; END IF;
END;
$$;
ROLLBACK;
