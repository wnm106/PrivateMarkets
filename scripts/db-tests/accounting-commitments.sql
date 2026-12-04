-- Commitments: the commitment effects on event types, the shared rows for the unfunded fee and
-- loan-funded interest, the commitment segments a run writes (replaced by the next run) and the
-- activity read returns, and who may read them. Run by scripts/db-tests/accounting-commitments.ts,
-- which puts the shared setup in first, and the migration too when the database does not have it yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261207100000_accounting_commitments.sql.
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
    v_outsider UUID := gen_random_uuid();
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_pos_domain TEXT;
    v_json JSONB;
    v_run JSONB;
    v_failed BOOLEAN;
BEGIN
    -- The shared rows: commitment effects, the fee receivable and commitment fee income, and the cash flow types.
    IF (SELECT effect FROM accounting.event_types WHERE client_id IS NULL AND code = 'COMMITMENT_INCREASE') IS DISTINCT FROM 'COMMITMENT_INCREASE'
       OR (SELECT effect FROM accounting.event_types WHERE client_id IS NULL AND code = 'LOAN_FUNDED_INTEREST') IS DISTINCT FROM 'BUY' THEN
        RAISE EXCEPTION 'commitment and loan-funded interest event types not seeded';
    END IF;
    IF (SELECT account_code FROM accounting.account_map WHERE client_id IS NULL AND role_code = 'FEE_RECEIVABLE') IS DISTINCT FROM '1120'
       OR NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'COMMITMENT_FEE_ACCRUAL' AND basis_code = 'GAAP' AND role_code = 'FEE_RECEIVABLE') THEN
        RAISE EXCEPTION 'fee receivable not mapped or not posted to';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
        WHERE l.list_code = 'CASHFLOW_TYPE' AND v.value_code IN ('COMMITMENT_FEE', 'LOAN_FUNDED_INTEREST', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE')) <> 4 THEN
        RAISE EXCEPTION 'cash flow types not added';
    END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO accounting.event_types (client_id, code, label, level, effect, cashflow_types) VALUES (NULL, 'CMT_BAD', 'Bad', 'POSITION', 'COMMITMENT', '{}');
    EXCEPTION WHEN check_violation THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an effect that does not exist was taken'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CMT_A', 'Commitments A'), (v_b, 'CMT_B', 'Commitments B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'cmt-admin@example.test'), (v_outsider, 'cmt-outsider@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_outsider, 'Outsider', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_b, v_outsider, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'CMT_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Commitment test fund', v_a),
        (v_pos, 'CMT_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Commitment test revolver', v_a);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    -- A run: 6,000,000 undrawn at 0.50%, 2,000,000 drawn on 16 January, the fee accrued on 1 January.
    v_run := jsonb_build_object(
        'eventCount', 1,
        'entries', jsonb_build_array(
            jsonb_build_object('key', 'accrual:2026-01-01', 'accountingDate', '2026-01-01', 'kind', 'ACCRUAL', 'description', 'Daily accrual',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1120', 'role', 'FEE_RECEIVABLE', 'amount', 83.33, 'positionId', v_pos, 'cause', 'COMMITMENT_FEE_INCOME'),
                    jsonb_build_object('account', '4110', 'role', 'COMMITMENT_FEE_INCOME', 'amount', -83.33, 'positionId', v_pos, 'cause', 'COMMITMENT_FEE_INCOME')))),
        'commitments', jsonb_build_array(
            jsonb_build_object('positionId', v_pos, 'revolving', TRUE, 'startsOn', '2026-01-01', 'endsOn', '2026-01-16', 'days', 15, 'commitment', 10000000,
                               'funded', 4000000, 'undrawn', 6000000, 'feeRate', 0.005, 'dayCount', 'ACT_360', 'yearFraction', 0.041666667, 'fee', 1250,
                               'contractId', NULL, 'termLabel', 'Unused fee', 'note', NULL),
            jsonb_build_object('positionId', v_pos, 'revolving', TRUE, 'startsOn', '2026-01-16', 'endsOn', '2026-02-01', 'days', 16, 'commitment', 10000000,
                               'funded', 6000000, 'undrawn', 4000000, 'feeRate', 0.005, 'dayCount', 'ACT_360', 'yearFraction', 0.044444444, 'fee', 888.89,
                               'termLabel', 'Unused fee')));
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run);
    IF (SELECT COUNT(*) FROM accounting.commitment_segments WHERE book_id = v_book) <> 2
       OR (SELECT SUM(fee) FROM accounting.commitment_segments WHERE book_id = v_book) <> 2138.89
       OR NOT (SELECT bool_and(revolving) FROM accounting.commitment_segments WHERE book_id = v_book) THEN
        RAISE EXCEPTION 'commitment segments not written';
    END IF;

    -- The next run replaces them.
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run || jsonb_build_object('commitments', jsonb_build_array(v_run -> 'commitments' -> 0)));
    IF (SELECT COUNT(*) FROM accounting.commitment_segments WHERE book_id = v_book) <> 1 THEN RAISE EXCEPTION 'commitment segments not replaced'; END IF;

    -- The activity read returns the stretches in the period.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_activity('GAAP', DATE '2026-01-01', DATE '2026-01-31', v_book, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'commitments') <> 1 OR (v_json -> 'commitments' -> 0 ->> 'undrawn')::NUMERIC <> 6000000
       OR (v_json -> 'commitments' -> 0 ->> 'feeRate')::NUMERIC <> 0.005 OR (v_json -> 'commitments' -> 0 ->> 'revolving')::BOOLEAN IS NOT TRUE THEN
        RAISE EXCEPTION 'activity commitments: %', v_json -> 'commitments';
    END IF;
    v_json := public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'commitments') <> 0 THEN RAISE EXCEPTION 'a stretch outside the period was read'; END IF;

    -- Another client reads none of it, and no one reads the table directly.
    PERFORM pg_temp.act_as(v_outsider);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_activity('GAAP', DATE '2026-01-01', DATE '2026-01-31', v_book, ARRAY[v_pos]);
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider read another client''s commitments'; END IF;
    IF has_table_privilege('authenticated', 'accounting.commitment_segments', 'SELECT') THEN RAISE EXCEPTION 'commitment segments are readable directly'; END IF;
END;
$$;
ROLLBACK;
