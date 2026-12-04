-- Rate adjustments, true-ups, restatements and facility policies: the adjustment, principal method
-- and prepayment lists and attributes, the segment pay date / payment end / adjustment columns, the
-- true-ups and restatement a run writes, accounting_activity's trueUps, accounting_restated, and a
-- policy set for a facility (AMORTIZATION_RECAST among them). Run by
-- scripts/db-tests/accounting-adjustments.ts, which puts the shared setup in first, and the migration
-- too when the database does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261210110000_accounting_adjustments_methods.sql.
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
    v_b UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_sec UUID := gen_random_uuid();
    v_other_sec UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_pos_domain TEXT;
    v_sec_domain TEXT;
    v_first JSONB := '[]'::JSONB;
    v_second JSONB := '[]'::JSONB;
    v_segments JSONB;
    v_true_ups JSONB;
    v_day DATE;
    v_json JSONB;
    v_failed BOOLEAN;
BEGIN
    -- The lists, the new contract kind and the attributes.
    IF (SELECT string_agg(l.list_code || ':' || n, ',' ORDER BY l.list_code COLLATE "C") FROM (
            SELECT l.list_code, COUNT(v.*) AS n FROM metadata_register.reference_lists l
            JOIN metadata_register.reference_list_values v ON v.list_id = l.id
            WHERE l.list_code IN ('ADJUSTMENT_REASON', 'ADJUSTMENT_APPLIES_TO', 'ADJUSTMENT_PAYS', 'PRINCIPAL_METHOD', 'PREPAYMENT_APPLICATION')
            GROUP BY l.list_code) l)
       IS DISTINCT FROM 'ADJUSTMENT_APPLIES_TO:2,ADJUSTMENT_PAYS:2,ADJUSTMENT_REASON:4,PREPAYMENT_APPLICATION:3,PRINCIPAL_METHOD:5' THEN
        RAISE EXCEPTION 'adjustment and principal lists not added';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
                   WHERE l.list_code = 'CONTRACT_KIND' AND v.value_code = 'ADJUSTMENT') THEN
        RAISE EXCEPTION 'the ADJUSTMENT contract kind not added';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.attribute_register a
        JOIN metadata_register.template_attribute_assignments ta ON ta.attribute_id = a.id
        JOIN metadata_register.domain_templates t ON t.id = ta.template_id AND t.template_code = 'INTEREST_CONTRACT_STANDARD'
        WHERE a.attribute_code IN ('CONTRACT_ADJUSTMENT_REASON', 'CONTRACT_ADJUSTMENT_APPLIES_TO', 'CONTRACT_ADJUSTMENT_PAYS',
                                   'CONTRACT_AMORTIZATION_METHOD', 'CONTRACT_AMORTIZATION_RATE', 'CONTRACT_PREPAYMENT_APPLICATION')
          AND a.domain_code = 'INTEREST_CONTRACT') <> 6 THEN
        RAISE EXCEPTION 'adjustment and principal attributes not registered on the contract template';
    END IF;
    IF (SELECT reference_list_code FROM metadata_register.attribute_register WHERE attribute_code = 'CONTRACT_AMORTIZATION_METHOD') IS DISTINCT FROM 'PRINCIPAL_METHOD' THEN
        RAISE EXCEPTION 'principal method not on its list';
    END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ADJ_A', 'Adjustments A'), (v_b, 'ADJ_B', 'Adjustments B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'adj-admin@example.test'), (v_other, 'adj-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_b, v_other, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role), (v_b, v_other, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    SELECT domain_code INTO v_sec_domain FROM metadata_register.domain_types WHERE domain_code = 'SECURITY';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'ADJ_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Adjustments test fund', v_a),
        (v_pos, 'ADJ_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Adjustments test position', v_a),
        (v_sec, 'ADJ_TEST_SEC_' || left(v_sec::TEXT, 8), COALESCE(v_sec_domain, v_book_domain), 'Adjustments test loan', v_a),
        (v_other_sec, 'ADJ_TEST_SEC_' || left(v_other_sec::TEXT, 8), COALESCE(v_sec_domain, v_book_domain), 'Another client''s loan', v_b);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_record_events(v_book, jsonb_build_array(
        jsonb_build_object('key', 'open:x', 'typeCode', 'OPENING', 'positionId', v_pos, 'effectiveDate', '2025-12-31', 'settleDate', '2025-12-31',
                           'amount', 1000000, 'currency', 'USD', 'detail', '{}'::JSONB, 'sourceKind', 'POSITION_OPENING', 'sourceId', v_pos, 'sourceLabel', 'Held on file')),
        ARRAY[]::TEXT[]);

    -- The first run: 100 a day of interest through February. A covenant step-up from 1 February adds
    -- 25 a day in a segment of its own; February's interest is short by what was not received.
    FOR v_day IN SELECT generate_series(DATE '2026-01-01', DATE '2026-02-28', INTERVAL '1 day')::DATE LOOP
        v_first := v_first || jsonb_build_array(jsonb_build_object('key', 'accrual:' || v_day, 'accountingDate', v_day, 'kind', 'ACCRUAL',
            'description', 'Daily accrual, all positions', 'lines', jsonb_build_array(
                jsonb_build_object('account', '1100', 'role', 'INTEREST_RECEIVABLE', 'amount', 100, 'positionId', v_pos, 'cause', 'INTEREST'),
                jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', -100, 'positionId', v_pos, 'cause', 'INTEREST'))));
        v_second := v_second || jsonb_build_array(jsonb_build_object('key', 'accrual:' || v_day, 'accountingDate', v_day, 'kind', 'ACCRUAL',
            'description', 'Daily accrual, all positions', 'lines', jsonb_build_array(
                jsonb_build_object('account', '1100', 'role', 'INTEREST_RECEIVABLE', 'amount', CASE WHEN v_day >= DATE '2026-02-01' THEN 80 ELSE 100 END, 'positionId', v_pos, 'cause', 'INTEREST'),
                jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', CASE WHEN v_day >= DATE '2026-02-01' THEN -80 ELSE -100 END, 'positionId', v_pos, 'cause', 'INTEREST'))));
    END LOOP;
    v_segments := jsonb_build_array(
        jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-01-01', 'endsOn', '2026-02-01', 'days', 31, 'face', 1000000,
                           'kind', 'FIXED', 'allInRate', 0.036, 'dayCount', 'ACT_360', 'yearFraction', 0.0861111, 'cash', 3100, 'pik', 0,
                           'termLabel', 'Contract', 'payDate', '2026-02-02', 'paymentEnd', '2026-02-01'),
        jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-02-01', 'endsOn', '2026-03-01', 'days', 28, 'face', 1000000,
                           'kind', 'FIXED', 'allInRate', 0.045, 'dayCount', 'ACT_360', 'yearFraction', 0.0777778, 'cash', 3500, 'pik', 0,
                           'termLabel', 'Contract + Covenant step-up', 'payDate', '2026-03-02', 'paymentEnd', '2026-03-01',
                           'adjustment', jsonb_build_object('rate', 0.009, 'cash', 700, 'pik', 0, 'appliesTo', 'ALL', 'onDemand', FALSE,
                                                            'label', 'Covenant step-up', 'contractIds', '[]'::JSONB)));
    v_true_ups := jsonb_build_array(
        jsonb_build_object('positionId', v_pos, 'from', '2026-01-01', 'paymentEnd', '2026-02-01', 'payDate', '2026-02-02',
                           'accrued', 3100, 'received', 3100, 'difference', 0, 'status', 'SETTLED', 'receivedOn', '2026-02-02'),
        jsonb_build_object('positionId', v_pos, 'from', '2026-02-01', 'paymentEnd', '2026-03-01', 'payDate', '2026-03-02',
                           'accrued', 3500, 'received', 3000, 'difference', -500, 'status', 'SHORT', 'receivedOn', '2026-03-02'));
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'eventCount', 1, 'entries', v_first, 'segments', v_segments, 'trueUps', v_true_ups));

    IF (SELECT string_agg(pay_date || '/' || payment_end, ',' ORDER BY starts_on) FROM accounting.accrual_segments WHERE book_id = v_book)
       IS DISTINCT FROM '2026-02-02/2026-02-01,2026-03-02/2026-03-01' THEN
        RAISE EXCEPTION 'segment pay dates not written: %', (SELECT string_agg(pay_date || '/' || payment_end, ',') FROM accounting.accrual_segments WHERE book_id = v_book);
    END IF;
    IF (SELECT adjustment ->> 'label' FROM accounting.accrual_segments WHERE book_id = v_book AND starts_on = DATE '2026-02-01') IS DISTINCT FROM 'Covenant step-up'
       OR (SELECT adjustment FROM accounting.accrual_segments WHERE book_id = v_book AND starts_on = DATE '2026-01-01') IS NOT NULL THEN
        RAISE EXCEPTION 'segment adjustment not written';
    END IF;
    IF (SELECT jsonb_array_length(true_ups) FROM accounting.runs WHERE book_id = v_book) <> 2 THEN RAISE EXCEPTION 'true-ups not written'; END IF;
    IF (SELECT restated FROM accounting.runs WHERE book_id = v_book) <> '{}'::JSONB THEN RAISE EXCEPTION 'a first run restated something'; END IF;

    -- A paydown recorded after that run and dated 1 February; the second run accrues 80 a day from then.
    PERFORM public.accounting_record_events(v_book, jsonb_build_array(
        jsonb_build_object('key', 'cf:paydown', 'typeCode', 'PAYDOWN', 'positionId', v_pos, 'effectiveDate', '2026-02-01', 'settleDate', '2026-02-01',
                           'amount', 200000, 'currency', 'USD', 'detail', '{}'::JSONB, 'sourceKind', 'CASHFLOW', 'sourceId', NULL, 'sourceLabel', 'Backdated paydown')),
        ARRAY[]::TEXT[]);
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'eventCount', 2, 'entries', v_second, 'segments', v_segments,
        'trueUps', jsonb_build_array(v_true_ups -> 0, (v_true_ups -> 1) || jsonb_build_object('accrued', 2800, 'difference', 200, 'status', 'OWED_BACK'))));

    v_json := (SELECT restated FROM accounting.runs WHERE book_id = v_book ORDER BY finished_at DESC LIMIT 1);
    IF (v_json ->> 'pnl')::NUMERIC <> -560 OR (v_json ->> 'dayCount')::INT <> 28
       OR v_json -> 'days' -> 0 ->> 'date' <> '2026-02-01' OR (v_json -> 'days' -> 0 ->> 'before')::NUMERIC <> 100 OR (v_json -> 'days' -> 0 ->> 'after')::NUMERIC <> 80 THEN
        RAISE EXCEPTION 'restated days: %', v_json;
    END IF;
    IF jsonb_array_length(v_json -> 'events') <> 1 OR v_json -> 'events' -> 0 ->> 'typeCode' <> 'PAYDOWN'
       OR v_json -> 'events' -> 0 ->> 'change' <> 'NEW' OR v_json -> 'events' -> 0 ->> 'label' <> 'Backdated paydown' THEN
        RAISE EXCEPTION 'restated events: %', v_json -> 'events';
    END IF;

    -- The reads: the latest restatement, and each segment's fields and the latest true-ups in the activity.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_restated(v_book, 'GAAP');
    IF (v_json -> 'restated' ->> 'pnl')::NUMERIC <> -560 OR v_json ->> 'runId' IS NULL THEN RAISE EXCEPTION 'accounting_restated: %', v_json; END IF;
    v_json := public.accounting_activity('GAAP', DATE '2026-01-01', DATE '2026-02-28', v_book, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'trueUps') <> 2
       OR NOT ((v_json -> 'trueUps') @> jsonb_build_array(jsonb_build_object('status', 'OWED_BACK', 'difference', 200, 'bookId', v_book))) THEN
        RAISE EXCEPTION 'activity true-ups: %', v_json -> 'trueUps';
    END IF;
    IF NOT ((v_json -> 'segments') @> '[{"payDate": "2026-03-02", "paymentEnd": "2026-03-01"}]'::JSONB)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'segments') s WHERE s -> 'adjustment' ->> 'label' = 'Covenant step-up') THEN
        RAISE EXCEPTION 'activity segments: %', v_json -> 'segments';
    END IF;

    -- A policy for the facility, retrospective catch-up among the choices.
    PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_RECAST', 'retrospective', NULL, NULL, NULL, NULL, v_sec);
    PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_METHOD', 'STRAIGHT_LINE', NULL, NULL, DATE '2026-02-01', NULL, v_sec);
    IF (SELECT string_agg(policy_key || '=' || value, ',' ORDER BY policy_key) FROM accounting.policies WHERE security_id = v_sec AND client_id = v_a)
       IS DISTINCT FROM 'AMORTIZATION_METHOD=STRAIGHT_LINE,AMORTIZATION_RECAST=RETROSPECTIVE' THEN
        RAISE EXCEPTION 'facility policies not written';
    END IF;
    v_json := public.accounting_setup();
    IF NOT ((v_json -> 'setup' -> 'policies') @> jsonb_build_array(jsonb_build_object('key', 'AMORTIZATION_RECAST', 'value', 'RETROSPECTIVE', 'securityId', v_sec)))
       OR v_json -> 'names' ->> v_sec::TEXT <> 'Adjustments test loan' THEN
        RAISE EXCEPTION 'setup facility policy: %', v_json -> 'setup' -> 'policies';
    END IF;
    IF (SELECT COUNT(*) FROM jsonb_array_elements(accounting.setup_for(v_a) -> 'policies') p WHERE (p ->> 'securityId')::UUID = v_sec) <> 2 THEN
        RAISE EXCEPTION 'setup_for leaves out the facility policies';
    END IF;

    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_RECAST', 'SOMETIMES', NULL, NULL, NULL, NULL, v_sec);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a recast that is not a choice was taken'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_RECAST', 'PROSPECTIVE', NULL, v_pos, NULL, NULL, v_sec);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a policy for a facility and a position at once was taken'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_RECAST', 'PROSPECTIVE', NULL, NULL, NULL, v_a, v_other_sec);
    EXCEPTION WHEN invalid_parameter_value OR insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a policy for another client''s facility was taken'; END IF;

    -- Another client's user cannot read the restatement.
    PERFORM pg_temp.act_as(v_other);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_restated(v_book, 'GAAP');
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client read the restatement'; END IF;
END;
$$;
ROLLBACK;
