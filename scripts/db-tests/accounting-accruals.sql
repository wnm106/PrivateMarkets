-- Accruals, the position roll-forward and the facility reads: face moves and accrual
-- segments written with a run, daily accrual entries read in aggregate on the book,
-- accounting_rollforward, accounting_activity and accounting_kept_positions, and who
-- may read them. Run by scripts/db-tests/accounting-accruals.ts, which puts the
-- shared setup in first, and the migration too when the database does not have it
-- yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261205100000_accounting_accruals.sql.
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
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACR_A', 'Accruals A'), (v_b, 'ACR_B', 'Accruals B');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'acr-admin@example.test'), (v_outsider, 'acr-outsider@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_outsider, 'Outsider', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE), (v_b, v_outsider, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);

    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    SELECT domain_code INTO v_pos_domain FROM metadata_register.domain_types WHERE domain_code = 'POSITION';
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'ACR_TEST_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Accruals test fund', v_a),
        (v_pos, 'ACR_TEST_POS_' || left(v_pos::TEXT, 8), COALESCE(v_pos_domain, v_book_domain), 'Accruals test position', v_a);

    -- GAAP is engine ready now.
    PERFORM pg_temp.act_as(v_admin);
    PERFORM public.accounting_set_coverage(v_book, 'GAAP', 'SHADOW', DATE '2026-01-01');
    IF NOT (public.accounting_bases() @> '[{"code": "GAAP", "engineReady": true}]'::JSONB) THEN RAISE EXCEPTION 'GAAP is not engine ready: %', public.accounting_bases(); END IF;

    -- A run: the opening at cost, 1,000 a day accrued from 1 January to 28 February, a mark in January,
    -- interest received in February.
    v_entries := v_entries || jsonb_build_array(
        jsonb_build_object('key', 'open', 'accountingDate', '2025-12-31', 'kind', 'ENGINE', 'eventId', 'open', 'description', 'Opening',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1200', 'role', 'INVESTMENT_COST', 'amount', 980000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'OPENING'),
                jsonb_build_object('account', '3000', 'role', 'OPENING_BALANCE', 'amount', -980000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'OPENING'))),
        jsonb_build_object('key', 'mark:jan', 'accountingDate', '2026-01-31', 'kind', 'ENGINE', 'eventId', 'mark:jan', 'description', 'Mark',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1300', 'role', 'UNREALIZED_APPRECIATION', 'amount', 20000, 'positionId', v_pos, 'cause', 'UNREALIZED'),
                jsonb_build_object('account', '4600', 'role', 'UNREALIZED_GAIN', 'amount', -20000, 'positionId', v_pos, 'cause', 'UNREALIZED'))),
        jsonb_build_object('key', 'cf:int', 'accountingDate', '2026-02-05', 'kind', 'ENGINE', 'eventId', 'cf:int', 'description', 'Interest received',
            'lines', jsonb_build_array(
                jsonb_build_object('account', '1000', 'role', 'CASH', 'amount', 30000, 'positionId', v_pos, 'cause', 'INTEREST_RECEIVED'),
                jsonb_build_object('account', '1100', 'role', 'INTEREST_RECEIVABLE', 'amount', -30000, 'positionId', v_pos, 'cause', 'INTEREST_RECEIVED'))));
    FOR v_day IN SELECT generate_series(DATE '2026-01-01', DATE '2026-02-28', INTERVAL '1 day')::DATE LOOP
        v_entries := v_entries || jsonb_build_array(jsonb_build_object('key', 'accrual:' || v_day, 'accountingDate', v_day, 'kind', 'ACCRUAL',
            'description', 'Daily accrual, all positions', 'lines', jsonb_build_array(
                jsonb_build_object('account', '1100', 'role', 'INTEREST_RECEIVABLE', 'amount', 1000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'INTEREST_INCOME'),
                jsonb_build_object('account', '4000', 'role', 'INTEREST_INCOME', 'amount', -1000, 'positionId', v_pos, 'lotId', 'L1', 'cause', 'INTEREST_INCOME'))));
    END LOOP;

    PERFORM pg_temp.act_as_worker();
    PERFORM public.accounting_write_run(v_book, 'GAAP', NULL, jsonb_build_object(
        'eventCount', 3,
        'entries', v_entries,
        'lots', jsonb_build_array(jsonb_build_object('id', 'L1', 'positionId', v_pos, 'openedBy', 'open', 'tradeDate', '2025-12-31',
                                                     'originalFace', 1000000, 'originalCost', 980000, 'face', 1000000, 'cost', 980000)),
        'faceMoves', jsonb_build_array(jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'eventId', 'open', 'date', '2025-12-31', 'face', 1000000, 'cause', 'OPENING')),
        'segments', jsonb_build_array(
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-01-01', 'endsOn', '2026-02-01', 'days', 31, 'face', 1000000,
                               'kind', 'FIXED', 'allInRate', 0.36, 'pikRate', 0, 'dayCount', 'ACT_360', 'yearFraction', 0.086111111,
                               'cash', 31000, 'pik', 0, 'termsFrom', 'POSITION', 'termLabel', '36% fixed'),
            jsonb_build_object('lotId', 'L1', 'positionId', v_pos, 'startsOn', '2026-02-01', 'endsOn', '2026-03-01', 'days', 28, 'face', 1000000,
                               'kind', 'FIXED', 'allInRate', 0.36, 'pikRate', 0, 'dayCount', 'ACT_360', 'yearFraction', 0.077777778,
                               'cash', 28000, 'pik', 0, 'termsFrom', 'POSITION', 'termLabel', '36% fixed'))
    ));
    IF (SELECT COUNT(*) FROM accounting.face_moves WHERE book_id = v_book) <> 1 THEN RAISE EXCEPTION 'face moves not written'; END IF;
    IF (SELECT COUNT(*) FROM accounting.accrual_segments WHERE book_id = v_book) <> 2 THEN RAISE EXCEPTION 'segments not written'; END IF;

    -- The book read takes a day's accrual as one line per account, counting its positions.
    PERFORM pg_temp.act_as(v_admin);
    v_json := public.accounting_book(v_book, 'GAAP', DATE '2026-02-01', DATE '2026-02-28');
    IF (SELECT COUNT(*) FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'kind' = 'ACCRUAL') <> 56
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'kind' = 'ACCRUAL' AND ((l ->> 'positions')::INT <> 1 OR l ->> 'positionId' IS NOT NULL)) THEN
        RAISE EXCEPTION 'accrual lines on the book: %', v_json -> 'lines';
    END IF;

    -- The roll-forward for February: opening to 31 January, movements by cause in February.
    v_json := public.accounting_rollforward('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book);
    IF (SELECT SUM((o ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_json -> 'opening') o WHERE o ->> 'account' = '1100') <> 31000 THEN RAISE EXCEPTION 'opening receivable: %', v_json -> 'opening'; END IF;
    IF (SELECT SUM((o ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_json -> 'opening') o WHERE o ->> 'account' = '1300') <> 20000 THEN RAISE EXCEPTION 'opening unrealized: %', v_json -> 'opening'; END IF;
    IF (SELECT (m ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'moves') m WHERE m ->> 'account' = '1100' AND m ->> 'cause' = 'INTEREST_INCOME') <> 28000 THEN RAISE EXCEPTION 'accrued in February: %', v_json -> 'moves'; END IF;
    IF (SELECT (m ->> 'amount')::NUMERIC FROM jsonb_array_elements(v_json -> 'moves') m WHERE m ->> 'account' = '1100' AND m ->> 'cause' = 'INTEREST_RECEIVED') <> -30000 THEN RAISE EXCEPTION 'received in February: %', v_json -> 'moves'; END IF;
    IF (v_json -> 'faceOpening' -> 0 ->> 'face')::NUMERIC <> 1000000 OR jsonb_array_length(v_json -> 'faceMoves') <> 0 THEN RAISE EXCEPTION 'face: %', v_json; END IF;
    IF NOT ((v_json -> 'books' -> 0 ->> 'canManage')::BOOLEAN) OR jsonb_array_length(v_json -> 'setup' -> 'accounts') < 5 THEN RAISE EXCEPTION 'books and setup: %', v_json -> 'books'; END IF;

    -- Given the position alone, the same roll-forward across the books that keep it.
    IF (SELECT jsonb_array_length(r -> 'moves') FROM (SELECT public.accounting_rollforward('GAAP', DATE '2026-02-01', DATE '2026-02-28', NULL, ARRAY[v_pos]) AS r) x)
       <> jsonb_array_length(v_json -> 'moves') THEN
        RAISE EXCEPTION 'the roll-forward by position differs from the book''s';
    END IF;

    -- Activity: the position's lines (the daily accruals too, for a few positions), segments, lots.
    v_json := public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'segments') <> 1 OR jsonb_array_length(v_json -> 'lots') <> 1 OR jsonb_array_length(v_json -> 'lines') <> 58 THEN
        RAISE EXCEPTION 'activity: % segments, % lots, % lines', jsonb_array_length(v_json -> 'segments'), jsonb_array_length(v_json -> 'lots'), jsonb_array_length(v_json -> 'lines');
    END IF;
    -- What the position's lines added up to before the first day: its trial balance brought forward.
    IF (SELECT string_agg((b ->> 'account') || ':' || trim_scale((b ->> 'amount')::NUMERIC)::TEXT, ',' ORDER BY b ->> 'account') FROM jsonb_array_elements(v_json -> 'broughtForward') b
        WHERE (b ->> 'positionId')::UUID = v_pos AND (b ->> 'bookId')::UUID = v_book)
       IS DISTINCT FROM '1100:31000,1200:980000,1300:20000,3000:-980000,4000:-31000,4600:-20000' THEN
        RAISE EXCEPTION 'brought forward: %', v_json -> 'broughtForward';
    END IF;
    IF jsonb_array_length(v_json -> 'accrualDays') <> 0 THEN RAISE EXCEPTION 'accrual days for one position: %', v_json -> 'accrualDays'; END IF;
    -- More than five positions: the daily accruals come added up by day and account instead of line by line.
    v_json := public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book, ARRAY[v_pos] || ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 5)));
    IF jsonb_array_length(v_json -> 'lines') <> 2 OR jsonb_array_length(v_json -> 'accrualDays') <> 56
       OR (SELECT SUM((a ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_json -> 'accrualDays') a WHERE a ->> 'account' = '4000') <> -28000
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'accrualDays') a WHERE (a ->> 'positions')::INT <> 1) THEN
        RAISE EXCEPTION 'accrual days for six positions: % lines, % days', jsonb_array_length(v_json -> 'lines'), jsonb_array_length(v_json -> 'accrualDays');
    END IF;
    IF NOT (public.accounting_kept_positions('GAAP') @> jsonb_build_array(jsonb_build_object('bookId', v_book, 'basis', 'GAAP', 'positionId', v_pos))) THEN
        RAISE EXCEPTION 'kept positions: %', public.accounting_kept_positions('GAAP');
    END IF;

    -- Another client sees none of it.
    PERFORM pg_temp.act_as(v_outsider);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_rollforward('GAAP', DATE '2026-02-01', DATE '2026-02-28', v_book);
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an outsider read another client''s roll-forward'; END IF;
    v_json := public.accounting_rollforward('GAAP', DATE '2026-02-01', DATE '2026-02-28', NULL, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'moves') <> 0 OR jsonb_array_length(v_json -> 'books') <> 0 THEN RAISE EXCEPTION 'an outsider read a position''s roll-forward: %', v_json; END IF;
    v_json := public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', NULL, ARRAY[v_pos]);
    IF jsonb_array_length(v_json -> 'lines') <> 0 OR jsonb_array_length(v_json -> 'segments') <> 0 OR jsonb_array_length(v_json -> 'broughtForward') <> 0 THEN RAISE EXCEPTION 'an outsider read a position''s activity'; END IF;
    IF public.accounting_kept_positions() @> jsonb_build_array(jsonb_build_object('positionId', v_pos)) THEN RAISE EXCEPTION 'an outsider sees kept positions'; END IF;

    -- Too many positions at once is refused.
    PERFORM pg_temp.act_as(v_admin);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_activity('GAAP', DATE '2026-02-01', DATE '2026-02-28', NULL, ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 201)));
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '201 positions were read at once'; END IF;
END;
$$;
ROLLBACK;
