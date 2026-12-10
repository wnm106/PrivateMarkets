-- Accounting: owner allocations. Run by scripts/db-tests/accounting-owner-allocations.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110190000_accounting_owner_allocations.sql.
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
    v_keep TEXT;
    v_lines TEXT := '[{"interest":"lp1","cause":"4000 Interest income","amount":60.004},{"interest":"GP","cause":"4000 Interest income","amount":-60},{"interest":"LP1","cause":"x","amount":0}]';
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AOA_A', 'Alloc A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'aoa-user@example.test'), (v_viewer, 'aoa-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'AOA_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"A","name":"Class A"}');
    PERFORM public.accounting_set_interest(v_fund, '{"code":"LP1","ownerName":"Investor one","classCode":"A"}');
    PERFORM public.accounting_set_interest(v_fund, '{"code":"GP","ownerName":"General partner","classCode":"A","ownerKind":"GENERAL_PARTNER"}');

    -- Nothing kept yet: the open stretch is the whole period.
    v_json := public.accounting_owner_allocations(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE);
    IF v_json ->> 'keptThrough' IS NOT NULL OR (v_json ->> 'openFrom')::DATE <> CURRENT_DATE - 60 OR jsonb_array_length(v_json -> 'kept') <> 0 OR v_json -> 'openFigures' IS NULL THEN RAISE EXCEPTION 'an empty fund reads wrongly: %', v_json; END IF;

    -- Keeping waits for the lock, needs the right to manage, known interests and lines that add to the ledger's result.
    v_keep := format('SELECT public.accounting_keep_owner_allocation(%L, %L, %%s, %%s, %%L::JSONB)', v_fund, 'GAAP');
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', v_lines)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an allocation was kept on an unlocked period'; END IF;
    PERFORM pg_temp.act_as_worker();
    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_fund, 'GAAP', CURRENT_DATE - 11);
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', v_lines)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer kept an allocation'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', '[{"interest":"LP1","cause":"4000","amount":60}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an allocation that does not add to the result was kept'; END IF;
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', '[{"interest":"LP1","cause":"4000","amount":60},{"interest":"NOBODY","cause":"4000","amount":-60}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown interest was taken'; END IF;
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', '[{"interest":"LP1","amount":60},{"interest":"GP","amount":-60}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a line with no class of income was taken'; END IF;
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', '[{"interest":"LP1","cause":"x","amount":0}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an empty allocation was kept'; END IF;

    v_json := public.accounting_keep_owner_allocation(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 31, v_lines::JSONB);
    IF NOT (v_json ->> 'changed')::BOOLEAN OR (v_json ->> 'version')::INTEGER <> 1 THEN RAISE EXCEPTION 'the allocation was not kept: %', v_json; END IF;
    v_json := public.accounting_keep_owner_allocation(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 31, v_lines::JSONB);
    IF (v_json ->> 'changed')::BOOLEAN THEN RAISE EXCEPTION 'the same allocation was kept twice: %', v_json; END IF;
    IF (SELECT lines FROM accounting.owner_allocations WHERE book_id = v_fund AND superseded_at IS NULL)
       IS DISTINCT FROM '[{"interest":"LP1","cause":"4000 Interest income","amount":60.00},{"interest":"GP","cause":"4000 Interest income","amount":-60.00}]'::JSONB THEN RAISE EXCEPTION 'the lines were not tidied'; END IF;

    -- The next period starts the day after, with no gap; the newest alone can be kept again or taken back.
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 29', 'CURRENT_DATE - 11', v_lines)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a period was kept with a gap'; END IF;
    PERFORM public.accounting_keep_owner_allocation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 11, '[{"interest":"LP1","cause":"4000","amount":5},{"interest":"GP","cause":"4000","amount":-5}]');
    IF pg_temp.refused(format(v_keep, 'CURRENT_DATE - 60', 'CURRENT_DATE - 31', '[{"interest":"LP1","cause":"4000","amount":1},{"interest":"GP","cause":"4000","amount":-1}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an earlier period was changed under a later one'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_cancel_owner_allocation(%L, %L, CURRENT_DATE - 31, %L)', v_fund, 'GAAP', 'wrong')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an earlier period was taken back under a later one'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_cancel_owner_allocation(%L, %L, CURRENT_DATE - 11, %L)', v_fund, 'GAAP', ' ')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an allocation was taken back with no reason'; END IF;
    v_json := public.accounting_keep_owner_allocation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 11, '[{"interest":"LP1","cause":"4000","amount":7},{"interest":"GP","cause":"4000","amount":-7}]');
    IF (v_json ->> 'version')::INTEGER <> 2 THEN RAISE EXCEPTION 'a changed allocation was not a new version: %', v_json; END IF;

    v_json := public.accounting_owner_allocations(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE);
    IF (v_json ->> 'keptThrough')::DATE <> CURRENT_DATE - 11 OR (v_json ->> 'openFrom')::DATE <> CURRENT_DATE - 10 OR jsonb_array_length(v_json -> 'kept') <> 2
       OR v_json #>> '{kept,0,by}' <> 'Controller' OR (v_json ->> 'lockedThrough')::DATE <> CURRENT_DATE - 11 THEN RAISE EXCEPTION 'the kept periods read wrongly: %', v_json; END IF;
    v_json := public.accounting_owner_allocations(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 11);
    IF v_json -> 'openFigures' <> 'null'::JSONB THEN RAISE EXCEPTION 'a fully kept period still has an open stretch: %', v_json; END IF;
    IF jsonb_array_length(public.accounting_owner_allocations(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 20) -> 'kept') <> 1 THEN RAISE EXCEPTION 'a period kept after the day was read'; END IF;

    PERFORM public.accounting_cancel_owner_allocation(v_fund, 'GAAP', CURRENT_DATE - 11, 'Result restated');
    SELECT COUNT(*) INTO v_n FROM accounting.owner_allocations WHERE book_id = v_fund AND superseded_at IS NULL AND status = 'ACTIVE';
    IF v_n <> 1 THEN RAISE EXCEPTION 'expected one kept period after taking one back, found %', v_n; END IF;
    IF pg_temp.refused(format('UPDATE accounting.owner_allocations SET total = 1 WHERE book_id = %L', v_fund)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an allocation was changed in place'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_owner_allocations(%L, %L, CURRENT_DATE - 30, CURRENT_DATE)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the allocations'; END IF;
END;
$$;
ROLLBACK;
