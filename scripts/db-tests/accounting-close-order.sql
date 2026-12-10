-- Accounting: close order. Run by scripts/db-tests/accounting-close-order.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110200000_accounting_close_order.sql.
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
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACO_A', 'Order A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'aco-user@example.test'), (v_viewer, 'aco-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'ACO_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_feeder, 'ACO_FD_' || left(v_feeder::TEXT, 8), v_domain, 'Feeder', v_a), (v_blocker, 'ACO_BL_' || left(v_blocker::TEXT, 8), v_domain, 'Blocker', v_a), (v_alone, 'ACO_AL_' || left(v_alone::TEXT, 8), v_domain, 'Alone', v_a);
    PERFORM public.accounting_set_coverage(v_feeder, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_alone, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- A fund with no holdings is a family of one.
    v_json := public.accounting_close_order(v_fund, 'GAAP', CURRENT_DATE - 10);
    IF jsonb_array_length(v_json -> 'entities') <> 1 OR jsonb_array_length(v_json -> 'holdings') <> 0 OR v_json #>> '{entities,0,id}' <> v_fund::TEXT THEN RAISE EXCEPTION 'a fund alone reads wrongly: %', v_json; END IF;

    -- Feeder holds the fund, the fund holds the blocker: all three are one family from any of them; the fund alone is not in it.
    PERFORM public.accounting_set_holding(v_feeder, v_fund, 'EQUITY_PICKUP', 0.4, CURRENT_DATE - 90);
    PERFORM public.accounting_set_holding(v_fund, v_blocker, 'FAIR_VALUE', 1, CURRENT_DATE - 90);
    PERFORM pg_temp.act_as_worker();
    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_fund, 'GAAP', CURRENT_DATE - 10);
    PERFORM pg_temp.act_as(v_user);
    v_json := public.accounting_close_order(v_blocker, 'GAAP', CURRENT_DATE - 10);
    IF jsonb_array_length(v_json -> 'entities') <> 3 OR jsonb_array_length(v_json -> 'holdings') <> 2 THEN RAISE EXCEPTION 'the family reads wrongly from the bottom: %', v_json; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'entities') e WHERE e ->> 'id' = v_alone::TEXT) THEN RAISE EXCEPTION 'an unrelated book joined the family'; END IF;
    IF (SELECT (e ->> 'lockedThrough')::DATE FROM jsonb_array_elements(v_json -> 'entities') e WHERE e ->> 'id' = v_fund::TEXT) <> CURRENT_DATE - 10 THEN RAISE EXCEPTION 'the lock was not read'; END IF;
    IF (SELECT (e ->> 'keptHere')::BOOLEAN FROM jsonb_array_elements(v_json -> 'entities') e WHERE e ->> 'id' = v_blocker::TEXT) THEN RAISE EXCEPTION 'a book with no coverage reads as kept here'; END IF;
    IF (SELECT (h ->> 'pickedUp')::BOOLEAN FROM jsonb_array_elements(v_json -> 'holdings') h WHERE h ->> 'holderId' = v_feeder::TEXT) THEN RAISE EXCEPTION 'a pickup reads as booked before it is'; END IF;

    -- Booking the feeder's pickup for the period end shows on its holding, and only for that day.
    PERFORM public.accounting_post_pickup(v_feeder, v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10, 'EQUITY_PICKUP', '[{"role":"AFFILIATE_INVESTMENT","amount":250},{"role":"EQUITY_IN_EARNINGS","amount":-250}]');
    v_json := public.accounting_close_order(v_feeder, 'GAAP', CURRENT_DATE - 10);
    IF NOT (SELECT (h ->> 'pickedUp')::BOOLEAN FROM jsonb_array_elements(v_json -> 'holdings') h WHERE h ->> 'holderId' = v_feeder::TEXT) THEN RAISE EXCEPTION 'the booked pickup does not show'; END IF;
    v_json := public.accounting_close_order(v_feeder, 'GAAP', CURRENT_DATE - 5);
    IF (SELECT (h ->> 'pickedUp')::BOOLEAN FROM jsonb_array_elements(v_json -> 'holdings') h WHERE h ->> 'holderId' = v_feeder::TEXT) THEN RAISE EXCEPTION 'a pickup for another day counts for this one'; END IF;

    -- An ended holding leaves the family; a stranger reads nothing.
    PERFORM public.accounting_set_holding(v_fund, v_blocker, 'ENDED', 0, CURRENT_DATE);
    IF jsonb_array_length(public.accounting_close_order(v_fund, 'GAAP', CURRENT_DATE - 10) -> 'entities') <> 2 THEN RAISE EXCEPTION 'an ended holding still joins the family'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_close_order(%L, %L, CURRENT_DATE)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the close order'; END IF;
END;
$$;
ROLLBACK;
