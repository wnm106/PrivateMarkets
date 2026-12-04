-- The ledger views: amortization stretches, lot detail and relief methods written with a
-- run; the transaction listing (accounting_transactions); the client's setup with headings
-- and policies newest first (accounting_setup); setting a policy (accounting_set_policy);
-- and who may do each. Run by scripts/db-tests/accounting-ledger.ts, which puts the shared
-- setup in first, and the migration too when the database does not have it yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261206100000_accounting_ledger.sql.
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
    v_entries JSONB := '[]'::JSONB;
    v_day DATE;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'LDG_A', 'Ledger A'), (v_b, 'LDG_B', 'Ledger B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'ldg-admin@example.test'), (v_outsider, 'ldg-outsider@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_outsider, 'Outsider', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_b, v_outsider, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'LDG_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Ledger test fund', v_a),
        (v_pos, 'LDG_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Ledger test position', v_a);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    -- A run: an opening lot at a discount, 50 a day accreted, a sale of 600,000 face on 10 February.
    v_entries := jsonb_build_array(
        jsonb_build_object('key', 'open', 'accountingDate', '2025-12-31', 'kind', 'ENGINE', 'eventId', 'open', 'description', 'Opening',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', 980000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'OPENING'),
                jsonb_build_object('account', '3000', 'role', 'OPENING_BALANCE', 'amount', -980000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'OPENING'))),
        jsonb_build_object('key', 'cf:sell', 'accountingDate', '2026-02-10', 'kind', 'ENGINE', 'eventId', 'cf:sell', 'description', 'Sale',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 600000, 'positionId', v_pos, 'cause', 'SALE'),
                jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', -588000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'SALE'),
                jsonb_build_object('account', '1210', 'role', 'INVESTMENT_AMORTIZATION', 'amount', -1230, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'SALE'),
                jsonb_build_object('account', '4500', 'role', 'REALIZED_GAIN', 'amount', -10770, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'REALIZED_GAIN'))));
    FOR v_day IN SELECT generate_series(DATE '2026-01-01', DATE '2026-02-28', INTERVAL '1 day')::DATE LOOP
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('key', 'accrual:' || v_day, 'accountingDate', v_day, 'kind', 'ACCRUAL',
            'description', 'Daily accrual, all positions', 'lines', jsonb_build_array(
                jsonb_build_object('account', '1210', 'role', 'INVESTMENT_AMORTIZATION', 'amount', 50, 'positionId', v_pos, 'cause', 'AMORTIZATION'),
                jsonb_build_object('account', '4050', 'role', 'AMORTIZATION_INCOME', 'amount', -50, 'positionId', v_pos, 'cause', 'AMORTIZATION'))));
    END LOOP;

    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'eventCount', 2,
        'entries', v_entries,
        'lots', jsonb_build_array(jsonb_build_object('id', 'L1', 'positionId', v_pos, 'openedBy', 'open', 'tradeDate', '2025-12-31',
                                                     'originalFace', 1000000, 'originalCost', 980000, 'face', 400000, 'cost', 392000, 'amortized', 1720,
                                                     'amortization', jsonb_build_object('method', 'EFFECTIVE_INTEREST', 'maturity', '2027-01-01', 'yield', 0.1021))),
        'reliefs', jsonb_build_array(jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:sell', 'date', '2026-02-10', 'face', 600000,
                                                        'cost', 588000, 'amortization', 1230, 'proceeds', 600000, 'gain', 10770, 'method', 'FIFO', 'holdingDays', 41)),
        'faceMoves', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'open', 'date', '2025-12-31', 'face', 1000000, 'cost', 980000, 'cause', 'OPENING'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:sell', 'date', '2026-02-10', 'face', -600000, 'cost', -588000, 'cause', 'SALE')),
        'amortization', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-01-01', 'endsOn', '2026-02-01', 'days', 31, 'face', 1000000,
                               'carryingStart', 980000, 'carryingEnd', 981550, 'amount', 1550, 'method', 'EFFECTIVE_INTEREST', 'yield', 0.1021, 'couponRate', 0.1, 'maturity', '2027-01-01'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-02-01', 'endsOn', '2026-02-10', 'days', 9, 'face', 1000000,
                               'carryingStart', 981550, 'carryingEnd', 982000, 'amount', 450, 'method', 'EFFECTIVE_INTEREST', 'yield', 0.1021, 'couponRate', 0.1, 'maturity', '2027-01-01'))
    ));
    IF (SELECT amortized FROM accounting.lots WHERE book_id = v_book) <> 1720
       OR (SELECT amortization_method FROM accounting.lots WHERE book_id = v_book) <> 'EFFECTIVE_INTEREST' THEN RAISE EXCEPTION 'lot amortization not written'; END IF;
    IF (SELECT method || ':' || holding_days || ':' || amortization FROM accounting.lot_reliefs WHERE book_id = v_book) <> 'FIFO:41:1230.00' THEN RAISE EXCEPTION 'relief detail not written'; END IF;
    IF (SELECT SUM(cost) FROM accounting.face_moves WHERE book_id = v_book) <> 392000 THEN RAISE EXCEPTION 'face move cost not written'; END IF;
    IF (SELECT COUNT(*) FROM accounting.amortization_segments WHERE book_id = v_book) <> 2 THEN RAISE EXCEPTION 'amortization stretches not written'; END IF;

    -- The book and activity reads carry the lot and relief detail and the stretches.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    IF (v_json -> 'lots' -> 0 ->> 'amortized')::NUMERIC <> 1720 OR v_json -> 'lots' -> 0 -> 'amortization' ->> 'maturity' <> '2027-01-01'
       OR v_json -> 'reliefs' -> 0 ->> 'method' <> 'FIFO' THEN RAISE EXCEPTION 'book lots and reliefs: %', v_json -> 'lots'; END IF;
    v_json := public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'amortization') <> 2 OR (v_json -> 'faceMoves' -> 1 ->> 'cost')::NUMERIC <> -588000 THEN RAISE EXCEPTION 'activity amortization: %', v_json -> 'amortization'; END IF;

    -- The transaction listing: the sale by role, accretion by month, the relief.
    v_json := public.accounting_transactions(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    IF jsonb_array_length(v_json -> 'entries') <> 1 OR (v_json -> 'entries' -> 0 -> 'byRole' ->> 'CASH')::NUMERIC <> 600000
       OR (v_json -> 'entries' -> 0 -> 'byRole' ->> 'INVESTMENT_AMORTIZATION')::NUMERIC <> -1230 THEN RAISE EXCEPTION 'transactions: %', v_json -> 'entries'; END IF;
    IF (SELECT (a ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'accruals') a WHERE a ->> 'role' = 'AMORTIZATION_INCOME') <> -1400
       OR (SELECT (a ->> 'days')::INT FROM jsonb_array_elements(v_json -> 'accruals') a WHERE a ->> 'role' = 'AMORTIZATION_INCOME') <> 28 THEN RAISE EXCEPTION 'accruals by month: %', v_json -> 'accruals'; END IF;
    IF jsonb_array_length(v_json -> 'reliefs') <> 1 THEN RAISE EXCEPTION 'reliefs in the period: %', v_json -> 'reliefs'; END IF;

    -- The setup: headings, and a policy set from the page, newest first.
    v_json := public.accounting_setup();
    IF (v_json ->> 'clientId')::UUID <> v_a OR NOT (v_json ->> 'canManage')::BOOLEAN THEN RAISE EXCEPTION 'setup client: %', v_json ->> 'clientId'; END IF;
    IF NOT ((v_json -> 'setup' -> 'accounts') @> '[{"code": "12", "isHeader": true}]'::JSONB) THEN RAISE EXCEPTION 'chart headings: %', v_json -> 'setup' -> 'accounts'; END IF;
    PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'lowest_tax');
    PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'LIFO', v_book, NULL, DATE '2026-02-01');
    v_json := public.accounting_setup();
    -- The client's own policy is a row; the book's is an election on the book (20261213140000).
    IF NOT ((v_json -> 'setup' -> 'policies') @> '[{"key": "LOT_RELIEF", "value": "LOWEST_TAX", "validFrom": "1900-01-01"}]'::JSONB)
       OR (v_json -> 'setup' -> 'policies') @> '[{"value": "LIFO"}]'::JSONB THEN RAISE EXCEPTION 'policies: %', v_json -> 'setup' -> 'policies'; END IF;
    IF NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values eav
        JOIN metadata_register.attribute_register a ON a.id = eav.attribute_id AND a.attribute_code = 'ACCT_GAAP_LOT_RELIEF'
        WHERE eav.entity_id = v_book AND eav.system_to = golden_master.open_system_to()
          AND eav.golden_value = 'LIFO' AND eav.valid_from = DATE '2026-02-01') THEN
        RAISE EXCEPTION 'the book''s election was not written on the book';
    END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'COIN_TOSS');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a policy took a choice it does not have'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'DAY_COUNT', 'ACT_360');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a policy that does not exist was set'; END IF;

    -- Another client reads none of it and sets nothing on it.
    PERFORM pg_temp.act_as(v_outsider);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_transactions(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider read another client''s transactions'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'FIFO', v_book);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider set a policy on another client''s book'; END IF;
    v_json := public.accounting_setup();
    IF (v_json ->> 'clientId')::UUID = v_a OR (v_json -> 'setup' -> 'policies') @> '[{"value": "LIFO"}]'::JSONB THEN RAISE EXCEPTION 'an outsider read another client''s setup'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_setup(v_a);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider named another client''s setup'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'FIFO');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a member without accounting.manage set a client policy'; END IF;
END;
$$;
ROLLBACK;
