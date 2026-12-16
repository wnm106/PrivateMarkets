-- Bond coupon schedules and accrued interest on bond trades: the security and cash flow attributes
-- and their templates, the INTEREST_BOUGHT and INTEREST_SOLD effects, event_types.accrued_interest
-- and setup_for's accruedInterest, the seeded event types, posting rules and cash flow types, and a
-- trade's settleGiven and accruedInterest kept through accounting_record_events and returned by
-- accounting_run_inputs. Run by scripts/db-tests/accounting-bonds.ts, which puts the shared setup in
-- first, and the migration too when the database does not have it yet. Everything is rolled back;
-- any failed check raises. See supabase/migrations/20261212100000_accounting_bond_coupons.sql.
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
    v_admin UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_pos_domain TEXT;
    v_json JSONB;
    v_types JSONB;
    v_buy JSONB;
    v_failed BOOLEAN;
BEGIN
    -- 1. The attributes, on the security and cash flow templates.
    IF (SELECT COUNT(*) FROM metadata_register.attribute_register a
        JOIN metadata_register.template_attribute_assignments x ON x.attribute_id = a.id
        JOIN metadata_register.domain_templates t ON t.id = x.template_id AND t.template_code = 'SECURITY_STANDARD'
        WHERE a.domain_code = 'SECURITY' AND a.attribute_code IN ('INTEREST_ACCRUAL_DATE', 'FIRST_COUPON_DATE', 'PENULTIMATE_COUPON_DATE', 'COUPON_END_OF_MONTH')) <> 4 THEN
        RAISE EXCEPTION 'the coupon schedule attributes are not all on the security template';
    END IF;
    IF (SELECT data_type FROM metadata_register.attribute_register WHERE attribute_code = 'COUPON_END_OF_MONTH') <> 'BOOLEAN' THEN
        RAISE EXCEPTION 'End-of-Month Coupons is not a yes or no';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.attribute_register a
        JOIN metadata_register.template_attribute_assignments x ON x.attribute_id = a.id
        JOIN metadata_register.domain_templates t ON t.id = x.template_id AND t.template_code = 'STANDARD_CASHFLOW'
        WHERE a.domain_code = 'CASH_FLOW' AND a.attribute_code IN ('CASHFLOW_SETTLE_DATE', 'CASHFLOW_FACE_AMOUNT', 'CASHFLOW_ACCRUED_INTEREST')) <> 3 THEN
        RAISE EXCEPTION 'the trade attributes are not all on the cash flow template';
    END IF;

    -- 2. The seeded event types, rules and cash flow types.
    IF NOT EXISTS (SELECT 1 FROM accounting.event_types WHERE client_id IS NULL AND code = 'INTEREST_BOUGHT' AND effect = 'INTEREST_BOUGHT' AND NOT accrued_interest)
       OR NOT EXISTS (SELECT 1 FROM accounting.event_types WHERE client_id IS NULL AND code = 'INTEREST_SOLD' AND effect = 'INTEREST_SOLD') THEN
        RAISE EXCEPTION 'the accrued interest event types are not seeded';
    END IF;
    IF (SELECT array_agg(code ORDER BY code) FROM accounting.event_types WHERE client_id IS NULL AND accrued_interest) <> ARRAY['BUY', 'SELL'] THEN
        RAISE EXCEPTION 'accrued interest is carried by %, not Purchase and Sale', (SELECT array_agg(code ORDER BY code) FROM accounting.event_types WHERE client_id IS NULL AND accrued_interest);
    END IF;
    IF (SELECT COUNT(*) FROM accounting.posting_rules WHERE client_id IS NULL AND event_type IN ('INTEREST_BOUGHT', 'INTEREST_SOLD') AND COALESCE(basis_code, 'GAAP') = 'GAAP') <> 8 THEN
        RAISE EXCEPTION 'the accrued interest posting rules are not all seeded';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'INTEREST_BOUGHT' AND basis_code = 'GAAP' AND role_code = 'INTEREST_RECEIVABLE' AND side = 'DEBIT' AND amount_key = 'AMOUNT' AND cause = 'INTEREST_PURCHASED') THEN
        RAISE EXCEPTION 'GAAP does not take interest bought into the receivable';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
        WHERE l.list_code = 'CASHFLOW_TYPE' AND v.value_code IN ('PURCHASED_INTEREST', 'SOLD_INTEREST')) <> 2 THEN
        RAISE EXCEPTION 'the accrued interest cash flow types are not on the list';
    END IF;
    v_failed := FALSE;
    BEGIN INSERT INTO accounting.event_types (client_id, code, label, level, effect, cashflow_types) VALUES (NULL, 'BOND_TEST_BAD', 'Bad', 'POSITION', 'NO_SUCH_EFFECT', '{}');
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an unknown effect was allowed'; END IF;

    -- 3. A client, a book and a position; the setup says which types carry accrued interest.
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'BOND_A', 'Bond accounting A');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'bond-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'BOND_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Bond test fund', v_a),
        (v_pos, 'BOND_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Bond test position', v_a);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    PERFORM pg_temp.act_as_worker();
    v_types := accounting.setup_for(v_a) -> 'eventTypes';
    IF NOT (v_types @> '[{"code": "BUY", "accruedInterest": true}, {"code": "SELL", "accruedInterest": true}, {"code": "LOAN_FUNDED_INTEREST", "accruedInterest": false}, {"code": "INTEREST_BOUGHT", "effect": "INTEREST_BOUGHT"}]'::JSONB) THEN
        RAISE EXCEPTION 'setup event types: %', v_types;
    END IF;

    -- 4. A trade's own settle date and accrued interest go into its detail and come back with the run's events.
    v_json := public.accounting_record_events(v_book, jsonb_build_array(
        jsonb_build_object('key', 'cf:buy', 'typeCode', 'BUY', 'positionId', v_pos, 'effectiveDate', '2026-03-10', 'settleDate', '2026-03-16',
                           'amount', 990000, 'face', 1000000, 'currency', 'USD', 'detail', jsonb_build_object('settleGiven', TRUE, 'accruedInterest', 15166.67),
                           'sourceKind', 'POSITION_CASHFLOW', 'sourceId', 'buy'),
        jsonb_build_object('key', 'cf:int', 'typeCode', 'INTEREST', 'positionId', v_pos, 'effectiveDate', '2026-06-15', 'settleDate', '2026-06-15',
                           'amount', 30000, 'currency', 'USD', 'sourceKind', 'POSITION_CASHFLOW', 'sourceId', 'int')
    ), ARRAY['POSITION_CASHFLOW']);
    IF (v_json ->> 'inserted')::INT <> 2 THEN RAISE EXCEPTION 'record: %', v_json; END IF;
    v_json := public.accounting_run_inputs(v_book, 'GAAP');
    SELECT item INTO v_buy FROM jsonb_array_elements(v_json -> 'events') item WHERE item ->> 'id' = 'cf:buy';
    IF (v_buy ->> 'settleGiven')::BOOLEAN IS DISTINCT FROM TRUE OR (v_buy ->> 'accruedInterest')::NUMERIC <> 15166.67 OR v_buy ->> 'settleDate' <> '2026-03-16' THEN
        RAISE EXCEPTION 'the trade came back without its settle date or accrued interest: %', v_buy;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'events') item WHERE item ->> 'id' = 'cf:int' AND (item ->> 'settleGiven')::BOOLEAN = FALSE AND item -> 'accruedInterest' = 'null'::JSONB) THEN
        RAISE EXCEPTION 'an event with neither reads them wrongly: %', v_json -> 'events';
    END IF;
END;
$$;
ROLLBACK;
