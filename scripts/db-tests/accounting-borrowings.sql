-- Borrowings: the BORROWING effect and AMOUNT key, the borrowing event types, roles, accounts and
-- rules, the pay-day and first-out / last-out attributes, FACILITY_CONTRACT, the segments and sweep a
-- run writes, and what accounting_borrowings returns and to whom. Run by
-- scripts/db-tests/accounting-borrowings.ts, which puts the shared setup in first, and the migration
-- too when the database does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261209100000_accounting_borrowings.sql.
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
    v_fac UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_json JSONB;
    v_run JSONB;
    v_failed BOOLEAN;
BEGIN
    -- The shared rows.
    IF (SELECT COUNT(*) FROM accounting.event_types WHERE client_id IS NULL AND effect = 'BORROWING') <> 7
       OR NOT (SELECT 'FACILITY_DRAW' = ANY (cashflow_types) FROM accounting.event_types WHERE client_id IS NULL AND code = 'BORROWING_DRAW') THEN
        RAISE EXCEPTION 'borrowing event types not seeded';
    END IF;
    IF (SELECT string_agg(role_code || '=' || account_code, ',' ORDER BY role_code COLLATE "C") FROM accounting.account_map
        WHERE client_id IS NULL AND role_code IN ('BORROWINGS', 'BORROWING_INTEREST_PAYABLE', 'INTEREST_EXPENSE', 'UNUSED_FEE_EXPENSE'))
       IS DISTINCT FROM 'BORROWINGS=2200,BORROWING_INTEREST_PAYABLE=2210,INTEREST_EXPENSE=5100,UNUSED_FEE_EXPENSE=5110' THEN
        RAISE EXCEPTION 'borrowing roles not mapped';
    END IF;
    IF (SELECT is_control FROM accounting.accounts WHERE client_id IS NULL AND code = '2200') IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'borrowings is not a control account';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'BORROWING_INTEREST_ACCRUAL' AND basis_code = 'GAAP' AND role_code = 'BORROWING_INTEREST_PAYABLE' AND amount_key = 'AMOUNT')
       OR NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'BORROWING_DRAW' AND basis_code IS NULL AND role_code = 'BORROWINGS' AND side = 'CREDIT') THEN
        RAISE EXCEPTION 'borrowing rules not seeded';
    END IF;

    -- The attributes and the relationship.
    IF (SELECT string_agg(attribute_code || ':' || data_type || ':' || domain_code, ',' ORDER BY attribute_code COLLATE "C") FROM metadata_register.attribute_register
        WHERE attribute_code IN ('CONTRACT_INTEREST_PAYMENT_DAY', 'CONTRACT_PRINCIPAL_FREQUENCY', 'POSITION_AAL_PIECE', 'AAL_FIRST_OUT_SHARE'))
       IS DISTINCT FROM 'AAL_FIRST_OUT_SHARE:PERCENTAGE:SECURITY,CONTRACT_INTEREST_PAYMENT_DAY:INTEGER:INTEREST_CONTRACT,CONTRACT_PRINCIPAL_FREQUENCY:REFERENCE_LIST:INTEREST_CONTRACT,POSITION_AAL_PIECE:REFERENCE_LIST:POSITION' THEN
        RAISE EXCEPTION 'pay day or piece attributes not registered';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
        WHERE l.list_code = 'AAL_PIECE' AND v.value_code IN ('FIRST_OUT', 'LAST_OUT')) <> 2 THEN
        RAISE EXCEPTION 'piece list not added';
    END IF;
    IF (SELECT parent_domain_code || '>' || child_domain_code FROM metadata_register.relationship_types WHERE relationship_code = 'FACILITY_CONTRACT')
       IS DISTINCT FROM 'CREDIT_FACILITY>INTEREST_CONTRACT' THEN
        RAISE EXCEPTION 'facility contracts relationship not registered';
    END IF;

    -- A rule on an amount key that does not exist is still refused.
    v_failed := FALSE;
    BEGIN INSERT INTO accounting.posting_rules (client_id, event_type, basis_code, line_no, role_code, side, amount_key, cause)
          VALUES (NULL, 'BORROWING_DRAW', 'CASH', 9, 'CASH', 'DEBIT', 'NOT_A_KEY', 'X');
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an amount key that does not exist was taken'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'BOR_A', 'Borrowings A'), (v_b, 'BOR_B', 'Borrowings B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'bor-admin@example.test'), (v_other, 'bor-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_b, v_other, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role), (v_b, v_other, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'BOR_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Borrowings test fund', v_a),
        (v_fac, 'BOR_TEST_FAC_' || left(v_fac::TEXT, 8), 'CREDIT_FACILITY', 'Borrowings test facility', v_a);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    -- The events a run records for the facility: what was drawn at the start, and a draw.
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_record_events(v_book, jsonb_build_array(
        jsonb_build_object('key', 'openborrow:x', 'typeCode', 'BORROWING_OPENING', 'positionId', v_fac, 'effectiveDate', '2025-12-31', 'settleDate', '2025-12-31',
                           'amount', 100000000, 'currency', 'USD', 'detail', '{}'::JSONB, 'sourceKind', 'BORROWING_OPENING', 'sourceId', v_fac, 'sourceLabel', 'Drawn on file'),
        jsonb_build_object('key', 'fac:d1', 'typeCode', 'BORROWING_DRAW', 'positionId', v_fac, 'effectiveDate', '2026-01-15', 'settleDate', '2026-01-15',
                           'amount', 20000000, 'currency', 'USD', 'detail', '{}'::JSONB, 'sourceKind', 'FACILITY_DRAW', 'sourceId', NULL, 'sourceLabel', 'DRAW-01')),
        ARRAY['FACILITY_DRAW', 'BORROWING_OPENING']);

    -- A run with a month of interest on 100,000,000 then 120,000,000 at 6.5%, and its sweep.
    v_run := jsonb_build_object(
        'eventCount', 2,
        'entries', jsonb_build_array(
            jsonb_build_object('key', 'fac:d1', 'accountingDate', '2026-01-15', 'kind', 'ENGINE', 'eventId', 'fac:d1', 'description', 'Borrowed on a facility',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 20000000, 'positionId', v_fac, 'cause', 'BORROWED'),
                    jsonb_build_object('account', '2200', 'role', 'BORROWINGS', 'amount', -20000000, 'positionId', v_fac, 'cause', 'BORROWED')))),
        'borrowings', jsonb_build_array(
            jsonb_build_object('facilityId', v_fac, 'startsOn', '2026-01-01', 'endsOn', '2026-01-15', 'days', 14, 'drawn', 100000000, 'charged', 100000000,
                               'commitment', 150000000, 'undrawn', 50000000, 'index', 'TERM_SOFR_3M', 'indexRate', 0.0425, 'spread', 0.0225, 'allInRate', 0.065,
                               'dayCount', 'ACT_360', 'yearFraction', 0.0388888889, 'interest', 252777.78, 'feeRate', 0.005, 'fee', 972.22, 'termLabel', 'Facility pricing'),
            jsonb_build_object('facilityId', v_fac, 'startsOn', '2026-01-15', 'endsOn', '2026-02-01', 'days', 17, 'drawn', 120000000, 'charged', 120000000,
                               'commitment', 150000000, 'undrawn', 30000000, 'index', 'TERM_SOFR_3M', 'indexRate', 0.0425, 'spread', 0.0225, 'allInRate', 0.065,
                               'dayCount', 'ACT_360', 'yearFraction', 0.0472222222, 'interest', 368333.33, 'feeRate', 0.005, 'fee', 708.33, 'termLabel', 'Facility pricing')),
        'sweeps', jsonb_build_array(jsonb_build_object('facilityId', v_fac, 'from', '2026-01-01', 'collected', 5000000, 'repaid', 0, 'due', 5000000, 'pool', 'BOOK')));
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run);

    IF (SELECT COUNT(*) FROM accounting.borrowing_segments WHERE book_id = v_book AND facility_id = v_fac) <> 2 THEN RAISE EXCEPTION 'borrowing segments not written'; END IF;
    IF (SELECT SUM(interest) || ':' || SUM(fee) FROM accounting.borrowing_segments WHERE book_id = v_book) IS DISTINCT FROM '621111.11:1680.55' THEN
        RAISE EXCEPTION 'segment interest or fee: %', (SELECT SUM(interest) || ':' || SUM(fee) FROM accounting.borrowing_segments WHERE book_id = v_book);
    END IF;
    IF (SELECT sweeps -> 0 ->> 'due' FROM accounting.runs WHERE book_id = v_book ORDER BY finished_at DESC LIMIT 1) IS DISTINCT FROM '5000000' THEN
        RAISE EXCEPTION 'sweep not written';
    END IF;

    -- A second run replaces the segments.
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run || jsonb_build_object('borrowings', jsonb_build_array(v_run -> 'borrowings' -> 0)));
    IF (SELECT COUNT(*) FROM accounting.borrowing_segments WHERE book_id = v_book) <> 1 THEN RAISE EXCEPTION 'segments not replaced'; END IF;
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run);

    -- Nobody reads the table directly.
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM 1 FROM accounting.borrowing_segments LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'borrowing segments readable directly'; END IF;

    -- The read: the segments in the window, the latest sweep and the facility events.
    v_json := public.accounting_borrowings(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31');
    IF jsonb_array_length(v_json -> 'segments') <> 2 OR (v_json -> 'segments' -> 1 ->> 'charged')::NUMERIC <> 120000000
       OR (v_json -> 'sweeps' -> 0 ->> 'pool') <> 'BOOK'
       OR (SELECT COUNT(*) FROM jsonb_array_elements(v_json -> 'events') e WHERE e ->> 'facilityId' = v_fac::TEXT) <> 2 THEN
        RAISE EXCEPTION 'borrowings read: %', v_json;
    END IF;
    v_json := public.accounting_borrowings(v_book, 'GAAP', DATE '2026-01-20', DATE '2026-01-31');
    IF jsonb_array_length(v_json -> 'segments') <> 1 THEN RAISE EXCEPTION 'window not applied: %', v_json -> 'segments'; END IF;

    -- Another client's user cannot read it.
    PERFORM pg_temp.act_as(v_other);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_borrowings(v_book, 'GAAP', DATE '2026-01-01', DATE '2026-01-31');
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client read the borrowings'; END IF;
END;
$$;
ROLLBACK;
