-- Accounting: fees and carry. Run by scripts/db-tests/accounting-fees-and-carry.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110180000_accounting_fees_and_carry.sql.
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
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AFC_A', 'Fees A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'afc-user@example.test'), (v_viewer, 'afc-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'AFC_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- Terms: a viewer is refused, bad rates are refused, a catch-up that never catches up is refused.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_carry_terms(%L, %L::JSONB)', v_fund, '{"carryRate":0.2}')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer set carry terms'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format('SELECT public.accounting_set_carry_terms(%L, %L::JSONB)', v_fund, '{"carryRate":20}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a carry rate of 2000%% was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_carry_terms(%L, %L::JSONB)', v_fund, '{"carryRate":0.2,"preferredRate":0.08,"catchUpShare":0.1}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a catch-up below the carry rate was taken'; END IF;
    PERFORM public.accounting_set_carry_terms(v_fund, '{"carryRate":0.15,"preferredRate":0.08}');
    PERFORM public.accounting_set_carry_terms(v_fund, '{"carryRate":0.2,"preferredRate":0.08,"compounding":"SIMPLE","catchUpShare":1}');
    v_json := public.accounting_fees_and_carry(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    IF (v_json #>> '{terms,carryRate}')::NUMERIC <> 0.2 OR v_json #>> '{terms,compounding}' <> 'SIMPLE' OR v_json ->> 'feesKeptBy' <> 'OFF' THEN RAISE EXCEPTION 'the terms read wrongly: %', v_json; END IF;
    IF (SELECT r ->> 'account' FROM jsonb_array_elements(v_json -> 'ledger') r WHERE r ->> 'role' = 'CARRY_PAYABLE') IS DISTINCT FROM '2350' THEN RAISE EXCEPTION 'carry payable is not mapped: %', v_json -> 'ledger'; END IF;
    IF pg_temp.refused(format('UPDATE accounting.carry_terms SET carry_rate = 0.5 WHERE book_id = %L', v_fund)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'carry terms were changed in place'; END IF;

    -- Accruals: refused while the part is not kept here.
    v_post := format('SELECT public.accounting_post_fund_accrual(%L, %%L, CURRENT_DATE - 30, CURRENT_DATE - 1, %%s)', v_fund);
    IF pg_temp.refused(format(v_post, 'MANAGEMENT_FEE', 100)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a fee was booked with fees off'; END IF;
    PERFORM public.accounting_set_fund_book(v_fund, '{"FEES":"OURS","CARRY":"OURS"}', CURRENT_DATE - 90);
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format(v_post, 'MANAGEMENT_FEE', 100)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer booked a fee'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format(v_post, 'BONUS', 100)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown accrual was taken'; END IF;
    IF pg_temp.refused(format(v_post, 'MANAGEMENT_FEE', -5)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a negative fee was taken'; END IF;
    IF pg_temp.refused(format(v_post, 'CARRY', 0)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an empty accrual was booked'; END IF;

    v_json := public.accounting_post_fund_accrual(v_fund, 'MANAGEMENT_FEE', CURRENT_DATE - 30, CURRENT_DATE - 1, 1500.004);
    IF NOT (v_json ->> 'changed')::BOOLEAN OR (v_json ->> 'version')::INTEGER <> 1 THEN RAISE EXCEPTION 'the fee did not book: %', v_json; END IF;
    v_json := public.accounting_post_fund_accrual(v_fund, 'MANAGEMENT_FEE', CURRENT_DATE - 30, CURRENT_DATE - 1, 1500);
    IF (v_json ->> 'changed')::BOOLEAN THEN RAISE EXCEPTION 'the same fee was booked twice: %', v_json; END IF;
    -- Carry rises, then falls: a negative change is a new version that turns the lines round.
    PERFORM public.accounting_post_fund_accrual(v_fund, 'CARRY', CURRENT_DATE - 30, CURRENT_DATE - 1, 900);
    v_json := public.accounting_post_fund_accrual(v_fund, 'CARRY', CURRENT_DATE - 30, CURRENT_DATE - 1, -250);
    IF (v_json ->> 'version')::INTEGER <> 2 THEN RAISE EXCEPTION 'a changed carry accrual was not a new version: %', v_json; END IF;
    IF (SELECT detail -> 'lines' FROM accounting.events WHERE book_id = v_fund AND event_key = 'accrual:carry:' || (CURRENT_DATE - 1)::TEXT AND superseded_at IS NULL)
       IS DISTINCT FROM '[{"role":"CARRY_EXPENSE","amount":-250},{"role":"CARRY_PAYABLE","amount":250}]'::JSONB THEN RAISE EXCEPTION 'a fall in carry did not turn the lines round'; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_fund AND source_kind = 'FUND_ACCRUAL' AND superseded_at IS NULL AND status = 'ACTIVE' AND type_code = 'MANUAL';
    IF v_n <> 2 THEN RAISE EXCEPTION 'expected two live accrual events, found %', v_n; END IF;

    v_json := public.accounting_fees_and_carry(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    IF jsonb_array_length(v_json -> 'accruals') <> 2 OR v_json ->> 'carryKeptBy' <> 'OURS'
       OR (SELECT (r ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'accruals') r WHERE r ->> 'kind' = 'CARRY') <> -250
       OR (SELECT (r ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'accruals') r WHERE r ->> 'kind' = 'MANAGEMENT_FEE') <> 1500 THEN RAISE EXCEPTION 'the accruals read wrongly: %', v_json -> 'accruals'; END IF;
    IF jsonb_array_length(public.accounting_fees_and_carry(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 10) -> 'accruals') <> 0 THEN RAISE EXCEPTION 'accruals after the day were read'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_fees_and_carry(%L, %L, CURRENT_DATE - 30, CURRENT_DATE)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the fees'; END IF;
END;
$$;
ROLLBACK;
