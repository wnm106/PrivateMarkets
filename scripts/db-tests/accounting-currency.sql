-- Currencies and fees: the up-front and exit fee effects, the deferred fee income and foreign
-- exchange accounts and their rules, the exit fee attribute, the currency fields a run writes
-- (each line's currency and local amount, each lot's currency and redemption, each relief's
-- realized FX) and the activity and transaction reads return, and the lock that refuses a run
-- left waiting for an exchange rate. Run by scripts/db-tests/accounting-currency.ts, which puts
-- the shared setup in first, and the migration too when the database does not have it yet.
-- Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261208100000_accounting_currency_fees.sql.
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
    v_run JSONB;
    v_entry JSONB;
    v_failed BOOLEAN;
BEGIN
    -- The shared rows: fee effects, deferred fee income and the FX accounts, their rules, and the cash flow types.
    IF (SELECT effect FROM accounting.event_types WHERE client_id IS NULL AND code = 'UPFRONT_FEE') IS DISTINCT FROM 'UPFRONT_FEE'
       OR (SELECT effect FROM accounting.event_types WHERE client_id IS NULL AND code = 'EXIT_FEE') IS DISTINCT FROM 'EXIT_FEE'
       OR (SELECT effect FROM accounting.event_types WHERE client_id IS NULL AND code = 'OID') IS DISTINCT FROM 'UPFRONT_FEE'
       OR NOT (SELECT 'OID' = ANY (cashflow_types) AND 'ORIGINATION_FEE' = ANY (cashflow_types) FROM accounting.event_types WHERE client_id IS NULL AND code = 'OID')
       OR (SELECT 'OID' = ANY (cashflow_types) FROM accounting.event_types WHERE client_id IS NULL AND code = 'UPFRONT_FEE') THEN
        RAISE EXCEPTION 'fee event types not seeded';
    END IF;
    IF (SELECT account_code FROM accounting.account_map WHERE client_id IS NULL AND role_code = 'DEFERRED_FEE_INCOME') IS DISTINCT FROM '2150'
       OR (SELECT account_code FROM accounting.account_map WHERE client_id IS NULL AND role_code = 'FX_REALIZED_GAIN') IS DISTINCT FROM '4510'
       OR (SELECT account_code FROM accounting.account_map WHERE client_id IS NULL AND role_code = 'FX_UNREALIZED_GAIN') IS DISTINCT FROM '4610' THEN
        RAISE EXCEPTION 'deferred fee or FX roles not mapped';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'UPFRONT_FEE' AND basis_code = 'GAAP' AND role_code = 'DEFERRED_FEE_INCOME')
       OR NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'EXIT_FEE' AND basis_code IS NULL AND role_code = 'FEE_INCOME')
       -- OID defers on every basis: Cash takes it into cost too.
       OR NOT EXISTS (SELECT 1 FROM accounting.posting_rules WHERE client_id IS NULL AND event_type = 'OID' AND basis_code IS NULL AND role_code = 'DEFERRED_FEE_INCOME') THEN
        RAISE EXCEPTION 'fee posting rules not seeded';
    END IF;
    IF (SELECT COUNT(*) FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
        WHERE l.list_code = 'CASHFLOW_TYPE' AND v.value_code IN ('UPFRONT_FEE', 'EXIT_FEE')) <> 2 THEN
        RAISE EXCEPTION 'fee cash flow types not added';
    END IF;
    IF (SELECT data_type || ':' || domain_code FROM metadata_register.attribute_register WHERE attribute_code = 'CONTRACT_EXIT_FEE_RATE') IS DISTINCT FROM 'PERCENTAGE:INTEREST_CONTRACT' THEN
        RAISE EXCEPTION 'exit fee attribute not registered';
    END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CCY_A', 'Currency A');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'ccy-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'CCY_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Currency test fund', v_a),
        (v_pos, 'CCY_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Currency test euro loan', v_a);

    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');

    -- A run in a USD book: a EUR 1,000,000 loan bought at 1.10 with a EUR 10,000 up-front fee taken into
    -- cost, half repaid at 1.05: 25,000 of realized FX. A 2% exit fee: the lot accretes to EUR 1,020,000.
    v_run := jsonb_build_object(
        'eventCount', 3,
        'entries', jsonb_build_array(
            jsonb_build_object('key', 'cf:buy', 'accountingDate', '2026-01-10', 'kind', 'ENGINE', 'eventId', 'cf:buy', 'description', 'Purchase, with its up-front fee',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', 1089000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'PURCHASE', 'currency', 'EUR', 'localAmount', 990000),
                    jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', -1089000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'PURCHASE', 'currency', 'EUR', 'localAmount', -990000))),
            jsonb_build_object('key', 'cf:pay', 'accountingDate', '2026-02-10', 'kind', 'ENGINE', 'eventId', 'cf:pay', 'description', 'Paydown',
                'lines', jsonb_build_array(
                    jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 525000, 'positionId', v_pos, 'cause', 'PAYDOWN', 'currency', 'EUR', 'localAmount', 500000),
                    jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', -544500, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'PAYDOWN', 'currency', 'EUR', 'localAmount', -495000),
                    jsonb_build_object('account', '4500', 'role', 'REALIZED_GAIN', 'amount', -5250, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'REALIZED_GAIN', 'currency', 'EUR', 'localAmount', -5000),
                    jsonb_build_object('account', '4510', 'role', 'FX_REALIZED_GAIN', 'amount', 24750, 'positionId', v_pos, 'cause', 'FX_REALIZED', 'currency', 'USD', 'localAmount', 24750)))),
        'lots', jsonb_build_array(jsonb_build_object('id', 'L1', 'positionId', v_pos, 'openedBy', 'cf:buy', 'tradeDate', '2026-01-10', 'currency', 'EUR',
                                                     'originalFace', 1000000, 'originalCost', 990000, 'face', 500000, 'cost', 495000, 'amortized', 0,
                                                     'amortization', jsonb_build_object('method', 'EFFECTIVE_INTEREST', 'maturity', '2027-01-10', 'yield', 0.12, 'redemption', 1020000))),
        'reliefs', jsonb_build_array(jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:pay', 'date', '2026-02-10', 'face', 500000,
                                                        'cost', 495000, 'amortization', 0, 'proceeds', 500000, 'gain', 5000, 'method', 'FIFO', 'holdingDays', 31, 'fxGain', -24750)),
        'faceMoves', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:buy', 'date', '2026-01-10', 'face', 1000000, 'cost', 1000000, 'cause', 'PURCHASE', 'currency', 'EUR'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:fee', 'date', '2026-01-10', 'face', 0, 'cost', -10000, 'cause', 'FEE', 'currency', 'EUR'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'cf:pay', 'date', '2026-02-10', 'face', -500000, 'cost', -495000, 'cause', 'PAYDOWN', 'currency', 'EUR')),
        'amortization', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-01-10', 'endsOn', '2026-02-01', 'days', 22, 'face', 1000000,
                               'carryingStart', 990000, 'carryingEnd', 990700, 'amount', 700, 'method', 'EFFECTIVE_INTEREST', 'yield', 0.12, 'couponRate', 0.1,
                               'maturity', '2027-01-10', 'redemption', 1020000)));
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run);

    IF (SELECT COUNT(*) FROM accounting.journal_lines l JOIN accounting.journal_entries e ON e.id = l.entry_id
        WHERE e.book_id = v_book AND l.currency = 'EUR' AND l.local_amount IS NOT NULL) <> 5 THEN
        RAISE EXCEPTION 'line currencies not written';
    END IF;
    IF (SELECT local_amount FROM accounting.journal_lines l JOIN accounting.journal_entries e ON e.id = l.entry_id
        WHERE e.book_id = v_book AND e.entry_key = 'cf:pay' AND l.role_code = 'CASH') <> 500000 THEN
        RAISE EXCEPTION 'local amount not written';
    END IF;
    IF (SELECT currency || ':' || redemption FROM accounting.lots WHERE book_id = v_book) IS DISTINCT FROM 'EUR:1020000.00' THEN RAISE EXCEPTION 'lot currency or redemption not written'; END IF;
    IF (SELECT fx_gain FROM accounting.lot_reliefs WHERE book_id = v_book) <> -24750 THEN RAISE EXCEPTION 'relief FX not written'; END IF;
    IF (SELECT COUNT(*) FROM accounting.face_moves WHERE book_id = v_book AND cause = 'FEE' AND face = 0 AND cost = -10000 AND currency = 'EUR') <> 1 THEN
        RAISE EXCEPTION 'fee face move not written';
    END IF;
    IF (SELECT redemption FROM accounting.amortization_segments WHERE book_id = v_book) <> 1020000 THEN RAISE EXCEPTION 'segment redemption not written'; END IF;

    -- A face move cause that does not exist is refused, and the run with it.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run || jsonb_build_object('faceMoves', jsonb_build_array(
        jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'x', 'date', '2026-01-10', 'face', 0, 'cost', 0, 'cause', 'BAD'))));
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a face move cause that does not exist was taken'; END IF;

    -- The activity read returns each line in its own currency too, and the lot, relief and stretch detail.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_activity('GAAP', DATE '2026-01-01', DATE '2026-02-28', v_book, ARRAY[v_pos]);
    IF (SELECT COUNT(*) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'currency' = 'EUR' AND l ? 'localAmount') <> 5 THEN
        RAISE EXCEPTION 'activity lines: %', v_json -> 'lines';
    END IF;
    IF v_json -> 'lots' -> 0 ->> 'currency' <> 'EUR' OR (v_json -> 'lots' -> 0 -> 'amortization' ->> 'redemption')::NUMERIC <> 1020000
       OR (v_json -> 'reliefs' -> 0 ->> 'fxGain')::NUMERIC <> -24750 OR (v_json -> 'amortization' -> 0 ->> 'redemption')::NUMERIC <> 1020000
       OR (SELECT COUNT(*) FROM jsonb_array_elements(v_json -> 'faceMoves') m WHERE m ->> 'cause' = 'FEE' AND m ->> 'currency' = 'EUR') <> 1 THEN
        RAISE EXCEPTION 'activity lots, reliefs, stretches or face moves: %', v_json;
    END IF;

    -- The transaction listing gives each foreign entry's amounts in its own currency, and the relief's FX.
    v_json := public.accounting_transactions(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    v_entry := v_json -> 'entries' -> 0;
    IF (v_entry -> 'byRoleLocal' -> 'CASH' ->> 'amount')::NUMERIC <> 500000 OR v_entry -> 'byRoleLocal' -> 'CASH' ->> 'currency' <> 'EUR'
       OR NOT (v_entry -> 'currencies') ? 'EUR' OR NOT (v_entry -> 'currencies') ? 'USD' THEN
        RAISE EXCEPTION 'transaction local amounts: %', v_entry;
    END IF;
    IF (v_json -> 'reliefs' -> 0 ->> 'fxGain')::NUMERIC <> -24750 THEN RAISE EXCEPTION 'transaction reliefs: %', v_json -> 'reliefs'; END IF;

    -- A run that left a position waiting for an exchange rate cannot be locked.
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run || jsonb_build_object('flags', jsonb_build_array(
        jsonb_build_object('kind', 'NO_FX_RATE', 'positionId', v_pos, 'message', 'No EUR/USD rate on 2026-01-10.'))));
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_lock_day(v_book, 'GAAP', DATE '2026-01-15');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a day was locked with a position waiting for a rate'; END IF;

    -- Without the flag it locks.
    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, v_run);
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_lock_day(v_book, 'GAAP', DATE '2026-01-15');
    IF (v_json ->> 'postedEntries')::INT <> 1 THEN RAISE EXCEPTION 'lock: %', v_json; END IF;
END;
$$;
ROLLBACK;
