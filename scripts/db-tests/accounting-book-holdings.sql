-- Accounting: holdings between books. Run by scripts/db-tests/accounting-book-holdings.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110230000_accounting_book_holdings.sql.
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
    v_feeder UUID := gen_random_uuid();
    v_blocker UUID := gen_random_uuid();
    v_alone UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
    v_n INTEGER;
    v_post TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ABH_A', 'Holdings A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'abh-user@example.test'), (v_viewer, 'abh-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'ABH_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_feeder, 'ABH_FD_' || left(v_feeder::TEXT, 8), v_domain, 'Feeder', v_a), (v_blocker, 'ABH_BL_' || left(v_blocker::TEXT, 8), v_domain, 'Blocker', v_a), (v_alone, 'ABH_AL_' || left(v_alone::TEXT, 8), v_domain, 'Alone', v_a);
    PERFORM public.accounting_set_coverage(v_feeder, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_alone, 'GAAP', 'SHADOW', CURRENT_DATE - 90);


    -- No holdings yet between this client's books.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_book_holdings()) h WHERE h ->> 'holderId' IN (v_fund::TEXT, v_feeder::TEXT)) THEN RAISE EXCEPTION 'a holding reads before one is set'; END IF;
    PERFORM public.accounting_set_holding(v_feeder, v_fund, 'EQUITY_PICKUP', 0.4, CURRENT_DATE - 90);
    PERFORM public.accounting_set_holding(v_fund, v_blocker, 'FAIR_VALUE', 1, CURRENT_DATE - 90);
    v_json := public.accounting_book_holdings();
    SELECT COUNT(*) INTO v_n FROM jsonb_array_elements(v_json) h
    WHERE (h ->> 'holderId' = v_feeder::TEXT AND h ->> 'investeeId' = v_fund::TEXT AND h ->> 'method' = 'EQUITY_PICKUP' AND (h ->> 'share')::NUMERIC = 0.4)
       OR (h ->> 'holderId' = v_fund::TEXT AND h ->> 'investeeId' = v_blocker::TEXT);
    IF v_n <> 2 THEN RAISE EXCEPTION 'the holdings read wrongly: %', v_json; END IF;
    -- An ended holding is left out.
    PERFORM public.accounting_set_holding(v_fund, v_blocker, 'ENDED', 0, CURRENT_DATE);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_book_holdings()) h WHERE h ->> 'investeeId' = v_blocker::TEXT) THEN RAISE EXCEPTION 'an ended holding is still read'; END IF;
    -- A viewer of the client reads them; a stranger reads none of them.
    PERFORM pg_temp.act_as(v_viewer);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_book_holdings()) h WHERE h ->> 'holderId' = v_feeder::TEXT) THEN RAISE EXCEPTION 'a viewer cannot read the holdings'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_book_holdings()) h WHERE h ->> 'holderId' = v_feeder::TEXT) THEN RAISE EXCEPTION 'a stranger read the holdings'; END IF;
END;
$$;
ROLLBACK;
