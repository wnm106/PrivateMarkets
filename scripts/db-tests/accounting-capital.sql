-- Accounting: a fund's owners. Run by scripts/db-tests/accounting-capital.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110160000_accounting_capital.sql.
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
    v_other UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
    v_key TEXT;
    v_n INTEGER;
    v_call TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACP_A', 'Capital A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'acp-user@example.test'), (v_viewer, 'acp-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_fund, 'ACP_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a),
        (v_other, 'ACP_O_' || left(v_other::TEXT, 8), v_domain, 'Other fund', v_a);

    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_other, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- Classes: a viewer is refused, bad terms are refused, a class is saved and changed.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_class(%L, %L::JSONB)', v_fund, '{"code":"A","name":"Class A"}')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer saved a class'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_class(%L, %L::JSONB)', v_fund, '{"code":"A","name":"Class A","feeRate":2}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a fee rate of 200%% was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_class(%L, %L::JSONB)', v_fund, '{"code":"A","name":"Class A","carry":"SOME"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown carry term was taken'; END IF;
    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"a","name":"Class A","feeRate":0.0175,"feeBase":"COMMITMENT","carry":"PAYS"}');
    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"A","name":"Class A","feeRate":0.02}');
    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"GP","name":"General partner","carry":"NONE"}');

    -- Interests: need a class the book has; a side letter rate is kept only with the override.
    IF pg_temp.refused(format('SELECT public.accounting_set_interest(%L, %L::JSONB)', v_fund, '{"code":"LP1","ownerName":"Pension","classCode":"Z"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an interest in a missing class was saved'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_interest(%L, %L::JSONB)', v_fund, jsonb_build_object('code', 'LP1', 'ownerName', 'Itself', 'classCode', 'A', 'ownerId', v_fund))) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a fund owned itself'; END IF;
    PERFORM public.accounting_set_interest(v_fund, '{"code":"LP1","ownerName":"Pension","classCode":"A"}');
    PERFORM public.accounting_set_interest(v_fund, jsonb_build_object('code', 'LP2', 'ownerName', 'Feeder', 'ownerKind', 'FEEDER', 'classCode', 'A', 'ownerId', v_other, 'feeOverride', TRUE, 'feeRate', 0.015));
    PERFORM public.accounting_set_interest(v_fund, '{"code":"GP1","ownerName":"The GP","ownerKind":"GENERAL_PARTNER","classCode":"GP","feeRate":0.5}');
    IF pg_temp.refused(format('SELECT public.accounting_set_fund_class(%L, %L::JSONB)', v_fund, '{"code":"GP","name":"General partner","status":"ENDED"}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a class with interests was ended'; END IF;
    IF pg_temp.refused(format('UPDATE accounting.interests SET owner_name = %L WHERE book_id = %L', 'X', v_fund)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'an interest was changed in place'; END IF;

    v_json := public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    IF jsonb_array_length(v_json -> 'classes') <> 2 OR (v_json #>> '{classes,0,feeRate}')::NUMERIC <> 0.02 OR v_json #>> '{classes,1,feeRate}' IS NOT NULL THEN RAISE EXCEPTION 'the classes read wrongly: %', v_json -> 'classes'; END IF;
    IF jsonb_array_length(v_json -> 'interests') <> 3 OR v_json ->> 'keptBy' <> 'OFF' THEN RAISE EXCEPTION 'the interests read wrongly: %', v_json; END IF;
    IF (SELECT i ->> 'feeRate' FROM jsonb_array_elements(v_json -> 'interests') i WHERE i ->> 'code' = 'GP1') IS NOT NULL THEN RAISE EXCEPTION 'a fee rate with no override was kept'; END IF;
    IF (SELECT r ->> 'account' FROM jsonb_array_elements(v_json -> 'ledger') r WHERE r ->> 'role' = 'CONTRIBUTED_CAPITAL') IS DISTINCT FROM '3100' THEN RAISE EXCEPTION 'contributed capital is not mapped: %', v_json -> 'ledger'; END IF;

    -- Events: refusals.
    v_call := format('SELECT public.accounting_post_capital_event(%L, %%L, CURRENT_DATE - 20, %%L::JSONB)', v_fund);
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format(v_call, 'CALL', '[{"interest":"LP1","amount":100}]')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer recorded a call'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format(v_call, 'GIFT', '[{"interest":"LP1","amount":100}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown kind was taken'; END IF;
    IF pg_temp.refused(format(v_call, 'CALL', '[{"interest":"NOPE","amount":100}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a call on a missing interest was taken'; END IF;
    IF pg_temp.refused(format(v_call, 'CALL', '[{"interest":"LP1","amount":-100}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a negative call was taken'; END IF;
    IF pg_temp.refused(format(v_call, 'CALL', '[]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an empty call was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_capital_event(%L, %L, CURRENT_DATE + 1, %L::JSONB)', v_fund, 'CALL', '[{"interest":"LP1","amount":100}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a call after today was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_capital_event(%L, %L, CURRENT_DATE, NULL, %L::JSONB)', v_fund, 'TRANSFER', '{"from":"LP1","to":"LP1","fraction":0.5}')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a transfer to itself was taken'; END IF;

    -- Capital not kept here: the event is a record only and books nothing.
    PERFORM public.accounting_post_capital_event(v_fund, 'COMMITMENT', CURRENT_DATE - 60, '[{"interest":"LP1","amount":600},{"interest":"lp2","amount":380},{"interest":"GP1","amount":20}]');
    v_json := public.accounting_post_capital_event(v_fund, 'CALL', CURRENT_DATE - 40, '[{"interest":"LP1","amount":60},{"interest":"LP2","amount":38},{"interest":"GP1","amount":2}]', '{"note":"First call"}', 'call-1');
    IF (v_json ->> 'posts')::BOOLEAN THEN RAISE EXCEPTION 'a call booked the ledger with capital off: %', v_json; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_fund AND source_kind = 'CAPITAL';
    IF v_n <> 0 THEN RAISE EXCEPTION 'a ledger event was written with capital off'; END IF;

    -- Capital kept here: a call books a receivable and capital; the same again writes nothing; a change is a new version.
    PERFORM public.accounting_set_fund_book(v_fund, '{"CAPITAL":"OURS"}', CURRENT_DATE - 90);
    v_json := public.accounting_post_capital_event(v_fund, 'CALL', CURRENT_DATE - 30, '[{"interest":"LP1","amount":120},{"interest":"LP2","amount":76},{"interest":"GP1","amount":4}]', '{"note":"Second call"}', 'call-2');
    IF NOT (v_json ->> 'posts')::BOOLEAN OR (v_json ->> 'version')::INTEGER <> 1 THEN RAISE EXCEPTION 'the call did not book: %', v_json; END IF;
    v_json := public.accounting_post_capital_event(v_fund, 'CALL', CURRENT_DATE - 30, '[{"interest":"LP1","amount":120},{"interest":"LP2","amount":76},{"interest":"GP1","amount":4}]', '{"note":"Second call"}', 'call-2');
    IF (v_json ->> 'changed')::BOOLEAN THEN RAISE EXCEPTION 'the same call was recorded twice: %', v_json; END IF;
    v_json := public.accounting_post_capital_event(v_fund, 'CALL', CURRENT_DATE - 30, '[{"interest":"LP1","amount":60},{"interest":"LP2","amount":38},{"interest":"GP1","amount":2}]', '{"note":"Second call"}', 'call-2');
    IF (v_json ->> 'version')::INTEGER <> 2 THEN RAISE EXCEPTION 'a changed call was not a new version: %', v_json; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_capital_event(%L, %L, CURRENT_DATE, %L::JSONB, %L::JSONB, %L)', v_fund, 'RECEIPT', '[{"interest":"LP1","amount":1}]', '{}', 'call-2')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a key changed kind'; END IF;
    SELECT COUNT(*), MAX(detail #>> '{lines,0,role}') INTO v_n, v_key FROM accounting.events WHERE book_id = v_fund AND source_kind = 'CAPITAL' AND superseded_at IS NULL AND status = 'ACTIVE' AND type_code = 'MANUAL';
    IF v_n <> 1 OR v_key <> 'CALL_RECEIVABLE' THEN RAISE EXCEPTION 'expected one live ledger event for the call, found % (%)', v_n, v_key; END IF;
    IF (SELECT amount FROM accounting.events WHERE book_id = v_fund AND event_key = 'capital:call-2' AND superseded_at IS NULL) <> 100 THEN RAISE EXCEPTION 'the ledger event does not carry the changed amount'; END IF;
    IF (SELECT SUM((l ->> 'amount')::NUMERIC) FROM accounting.events e, jsonb_array_elements(e.detail -> 'lines') l WHERE e.book_id = v_fund AND e.event_key = 'capital:call-2' AND e.superseded_at IS NULL) <> 0 THEN RAISE EXCEPTION 'the ledger event does not balance'; END IF;

    PERFORM public.accounting_post_capital_event(v_fund, 'RECEIPT', CURRENT_DATE - 25, '[{"interest":"LP1","amount":60}]', '{}', 'rec-1');
    PERFORM public.accounting_post_capital_event(v_fund, 'DISTRIBUTION', CURRENT_DATE - 10, '[{"interest":"LP1","amount":6},{"interest":"LP2","amount":3.8},{"interest":"GP1","amount":0.2}]', '{"recallable":true}', 'dist-1');
    PERFORM public.accounting_post_capital_event(v_fund, 'PAYMENT', CURRENT_DATE - 9, '[{"interest":"LP1","amount":6}]', '{}', 'pay-1');
    PERFORM public.accounting_post_capital_event(v_fund, 'TRANSFER', CURRENT_DATE - 5, NULL, '{"from":"lp2","to":"LP1","fraction":0.5}', 'tr-1');
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_fund AND source_kind = 'CAPITAL' AND superseded_at IS NULL AND status = 'ACTIVE';
    IF v_n <> 4 THEN RAISE EXCEPTION 'expected four live ledger events (call, receipt, distribution, payment), found %', v_n; END IF;

    -- The read lists every live event to the day, in order, and leaves later ones out.
    v_json := public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    IF jsonb_array_length(v_json -> 'events') <> 7 OR v_json #>> '{events,0,kind}' <> 'COMMITMENT' OR v_json #>> '{events,6,detail,from}' <> 'LP2' OR v_json ->> 'keptBy' <> 'OURS' THEN RAISE EXCEPTION 'the events read wrongly: %', v_json -> 'events'; END IF;
    IF jsonb_array_length(public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 60, CURRENT_DATE - 35) -> 'events') <> 2 THEN RAISE EXCEPTION 'events after the day were read'; END IF;
    PERFORM pg_temp.act_as(v_viewer);
    IF (public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE) ->> 'canManage')::BOOLEAN THEN RAISE EXCEPTION 'a viewer can manage capital'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_cancel_capital_event(%L, %L, %L)', v_fund, 'dist-1', 'Wrong')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer cancelled an event'; END IF;
    PERFORM pg_temp.act_as(v_user);

    -- Cancelling needs a reason, keeps every version and takes the ledger event out.
    IF pg_temp.refused(format('SELECT public.accounting_cancel_capital_event(%L, %L, %L)', v_fund, 'dist-1', ' ')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an event was cancelled with no reason'; END IF;
    PERFORM public.accounting_cancel_capital_event(v_fund, 'pay-1', 'Paid from the wrong account');
    IF pg_temp.refused(format('SELECT public.accounting_cancel_capital_event(%L, %L, %L)', v_fund, 'pay-1', 'Again')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an event was cancelled twice'; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.capital_events WHERE book_id = v_fund AND event_key = 'pay-1';
    IF v_n <> 2 THEN RAISE EXCEPTION 'a cancelled event lost its first version'; END IF;
    IF (SELECT status FROM accounting.events WHERE book_id = v_fund AND event_key = 'capital:pay-1' AND superseded_at IS NULL) <> 'CANCELLED' THEN RAISE EXCEPTION 'the ledger event of a cancelled payment is still live'; END IF;
    IF (SELECT e ->> 'status' FROM jsonb_array_elements(public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE) -> 'events') e WHERE e ->> 'key' = 'pay-1') <> 'CANCELLED' THEN RAISE EXCEPTION 'the cancelled event does not read as cancelled'; END IF;

    -- An investor close books its events together: equalisation must add to zero, and one refused event takes the close with it.
    PERFORM public.accounting_set_interest(v_fund, '{"code":"LP3","ownerName":"Later LP","classCode":"A"}');
    IF pg_temp.refused(format('SELECT public.accounting_post_capital_event(%L, %L, CURRENT_DATE - 2, %L::JSONB)', v_fund, 'EQUALISATION', '[{"interest":"LP3","amount":5},{"interest":"LP1","amount":-4}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'equalisation that does not add to zero was taken'; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.capital_events WHERE book_id = v_fund;
    IF pg_temp.refused(format('SELECT public.accounting_post_investor_close(%L, CURRENT_DATE - 2, %L::JSONB)', v_fund,
        '[{"kind":"COMMITMENT","lines":[{"interest":"LP3","amount":100}]},{"kind":"CALL","lines":[{"interest":"NOPE","amount":10}]}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a close with a bad event was booked'; END IF;
    IF (SELECT COUNT(*) FROM accounting.capital_events WHERE book_id = v_fund) <> v_n THEN RAISE EXCEPTION 'a refused close left events behind'; END IF;
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_post_investor_close(%L, CURRENT_DATE - 2, %L::JSONB)', v_fund, '[{"kind":"COMMITMENT","lines":[{"interest":"LP3","amount":100}]}]')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer booked a close'; END IF;
    PERFORM pg_temp.act_as(v_user);
    v_json := public.accounting_post_investor_close(v_fund, CURRENT_DATE - 2,
        '[{"kind":"COMMITMENT","lines":[{"interest":"LP3","amount":100}]},{"kind":"CALL","lines":[{"interest":"LP3","amount":18}],"detail":{"purpose":"Rebalancing"}},{"kind":"DISTRIBUTION","lines":[{"interest":"LP1","amount":18}],"detail":{"recallable":true}},{"kind":"EQUALISATION","lines":[{"interest":"LP3","amount":1.25},{"interest":"LP1","amount":-1.25}]}]',
        '{"rate":0.08}', 'close-2');
    IF jsonb_array_length(v_json -> 'events') <> 4 THEN RAISE EXCEPTION 'the close did not book four events: %', v_json; END IF;
    IF (SELECT COUNT(*) FROM accounting.capital_events WHERE book_id = v_fund AND superseded_at IS NULL AND detail ->> 'closeKey' = 'close-2') <> 4 THEN RAISE EXCEPTION 'the close''s events do not carry its key'; END IF;
    IF (SELECT detail -> 'lines' FROM accounting.events WHERE book_id = v_fund AND event_key = 'capital:close-2:4' AND superseded_at IS NULL)
       IS DISTINCT FROM '[{"role":"CALL_RECEIVABLE","amount":1.25},{"role":"DISTRIBUTION_PAYABLE","amount":-1.25}]'::JSONB THEN RAISE EXCEPTION 'equalisation did not book a receivable and a payable'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_investor_close(%L, CURRENT_DATE - 2, %L::JSONB, %L::JSONB, %L)', v_fund, '[{"kind":"COMMITMENT","lines":[{"interest":"LP3","amount":100}]}]', '{}', 'close-2')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a close was booked twice'; END IF;

    -- Another client's user sees nothing of it.
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_capital(%L, %L, CURRENT_DATE - 30, CURRENT_DATE)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the owners'; END IF;
END;
$$;
ROLLBACK;
