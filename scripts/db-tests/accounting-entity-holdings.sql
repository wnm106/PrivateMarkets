-- Accounting: holdings between entities and the pickup. Run by scripts/db-tests/accounting-entity-holdings.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110150000_accounting_entity_holdings.sql.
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
    v_feeder UUID := gen_random_uuid();
    v_master UUID := gen_random_uuid();
    v_blocker UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
    v_held JSONB;
    v_lines JSONB := '[{"role":"AFFILIATE_INVESTMENT","amount":250},{"role":"EQUITY_IN_EARNINGS","amount":-250}]';
    v_n INTEGER;
    v_pick TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AEH_A', 'Holdings A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'aeh-user@example.test'), (v_viewer, 'aeh-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_feeder, 'AEH_F_' || left(v_feeder::TEXT, 8), v_domain, 'Feeder', v_a),
        (v_master, 'AEH_M_' || left(v_master::TEXT, 8), v_domain, 'Master', v_a),
        (v_blocker, 'AEH_B_' || left(v_blocker::TEXT, 8), v_domain, 'Blocker', v_a);

    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_feeder, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_master, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_blocker, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- Refused: a viewer, itself, a method that is not one, a share past the whole.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.4, CURRENT_DATE - 90)', v_feeder, v_master, 'PASS_THROUGH')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer set a holding'; END IF;
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.4, CURRENT_DATE - 90)', v_feeder, v_feeder, 'PASS_THROUGH')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an entity held itself'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.4, CURRENT_DATE - 90)', v_feeder, v_master, 'MAGIC')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an unknown method was taken'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 1.2, CURRENT_DATE - 90)', v_feeder, v_master, 'PASS_THROUGH')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a share over the whole was taken'; END IF;

    -- Feeder holds 40% of the master by equity pickup; the master holds the blocker whole.
    PERFORM public.accounting_set_holding(v_feeder, v_master, 'EQUITY_PICKUP', 0.4, CURRENT_DATE - 90);
    PERFORM public.accounting_set_holding(v_master, v_blocker, 'FAIR_VALUE', 1, CURRENT_DATE - 90);
    -- A loop, direct or through another, is refused; so is taking the master past wholly held.
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.1, CURRENT_DATE - 90)', v_master, v_feeder, 'COST')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a direct loop was saved'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.1, CURRENT_DATE - 90)', v_blocker, v_feeder, 'COST')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a loop through another entity was saved'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_set_holding(%L, %L, %L, 0.7, CURRENT_DATE - 90)', v_blocker, v_master, 'COST')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'the master was held past the whole'; END IF;
    IF pg_temp.refused(format('UPDATE accounting.holdings SET share = 1 WHERE holder_book_id = %L', v_feeder)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a holding was changed in place'; END IF;

    -- The master's ledger for the period: 1,000 of capital in, 625 of interest earned, 25 of fees.
    PERFORM pg_temp.act_as_worker();
    WITH e AS (
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, entry_key, accounting_date, kind, status, description)
        VALUES (v_a, v_master, 'GAAP', 'aeh-1', CURRENT_DATE - 20, 'MANUAL', 'COMPUTED', 'Test activity') RETURNING id
    )
    INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, amount, cause)
    SELECT e.id, x.n, x.account, x.amount, 'MANUAL' FROM e, (VALUES (1, '1000', 1600.00), (2, '3100', -1000.00), (3, '4000', -625.00), (4, '5200', 25.00)) x(n, account, amount);
    PERFORM pg_temp.act_as(v_user);

    v_json := public.accounting_structure(v_feeder, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10);
    v_held := v_json -> 'holds' -> 0;
    IF jsonb_array_length(v_json -> 'holds') <> 1 OR v_held ->> 'method' <> 'EQUITY_PICKUP' OR (v_held ->> 'share')::NUMERIC <> 0.4 THEN RAISE EXCEPTION 'the feeder''s holding reads wrongly: %', v_held; END IF;
    IF (v_held #>> '{figures,closingNetAssets}')::NUMERIC <> 1600 OR (v_held #>> '{figures,openingNetAssets}')::NUMERIC <> 0 OR (v_held #>> '{figures,capital}')::NUMERIC <> 1000 THEN RAISE EXCEPTION 'the master''s figures are wrong: %', v_held -> 'figures'; END IF;
    IF (SELECT SUM((r ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_held #> '{figures,result}') r) <> 600 THEN RAISE EXCEPTION 'the master''s result is wrong: %', v_held #> '{figures,result}'; END IF;
    IF v_json ->> 'investmentAccount' IS DISTINCT FROM '1250' THEN RAISE EXCEPTION 'no investment account: %', v_json ->> 'investmentAccount'; END IF;
    -- From the master: who holds it, and what it holds.
    v_json := public.accounting_structure(v_master, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10);
    IF jsonb_array_length(v_json -> 'heldBy') <> 1 OR v_json #>> '{heldBy,0,holderId}' <> v_feeder::TEXT OR v_json #>> '{holds,0,investeeId}' <> v_blocker::TEXT THEN RAISE EXCEPTION 'the master''s structure reads wrongly: %', v_json; END IF;

    -- A pickup waits for the investee's lock, must balance, and must name mapped roles or posting accounts.
    v_pick := format('SELECT public.accounting_post_pickup(%L, %L, %L, CURRENT_DATE - 30, CURRENT_DATE - 10, %L, %%L::JSONB)', v_feeder, v_master, 'GAAP', 'EQUITY_PICKUP');
    IF pg_temp.refused(format(v_pick, v_lines)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a pickup was booked from an unlocked investee'; END IF;
    PERFORM pg_temp.act_as_worker();
    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_master, 'GAAP', CURRENT_DATE - 10);
    PERFORM pg_temp.act_as(v_user);
    IF pg_temp.refused(format(v_pick, '[{"role":"AFFILIATE_INVESTMENT","amount":250},{"role":"EQUITY_IN_EARNINGS","amount":-249}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a pickup out of balance was booked'; END IF;
    IF pg_temp.refused(format(v_pick, '[{"role":"AFFILIATE_INVESTMENT","amount":250},{"role":"NOT_A_ROLE","amount":-250}]')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a pickup to an unknown role was booked'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_pickup(%L, %L, %L, CURRENT_DATE - 30, CURRENT_DATE - 10, %L, %L::JSONB)', v_feeder, v_master, 'GAAP', 'PASS_THROUGH', v_lines)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a pickup by another method than the holding''s was booked'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_post_pickup(%L, %L, %L, CURRENT_DATE - 30, CURRENT_DATE - 10, %L, %L::JSONB)', v_feeder, v_blocker, 'GAAP', 'EQUITY_PICKUP', v_lines)) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a pickup was booked from an entity not held'; END IF;
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format(v_pick, v_lines)) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer booked a pickup'; END IF;
    PERFORM pg_temp.act_as(v_user);

    v_json := public.accounting_post_pickup(v_feeder, v_master, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10, 'EQUITY_PICKUP', v_lines);
    IF NOT (v_json ->> 'changed')::BOOLEAN OR (v_json ->> 'version')::INTEGER <> 1 THEN RAISE EXCEPTION 'the pickup was not booked: %', v_json; END IF;
    -- The same again writes nothing; other lines are a new version.
    v_json := public.accounting_post_pickup(v_feeder, v_master, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10, 'EQUITY_PICKUP', v_lines);
    IF (v_json ->> 'changed')::BOOLEAN THEN RAISE EXCEPTION 'the same pickup was booked twice: %', v_json; END IF;
    v_json := public.accounting_post_pickup(v_feeder, v_master, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10, 'EQUITY_PICKUP', '[{"role":"AFFILIATE_INVESTMENT","amount":240},{"role":"EQUITY_IN_EARNINGS","amount":-240}]');
    IF (v_json ->> 'version')::INTEGER <> 2 THEN RAISE EXCEPTION 'a changed pickup was not a new version: %', v_json; END IF;
    SELECT COUNT(*) INTO v_n FROM accounting.events WHERE book_id = v_feeder AND source_kind = 'PICKUP' AND superseded_at IS NULL AND status = 'ACTIVE' AND type_code = 'MANUAL';
    IF v_n <> 1 THEN RAISE EXCEPTION 'expected one live pickup event, found %', v_n; END IF;

    -- The structure now shows it: carried, and listed; nothing was carried before the period.
    v_held := public.accounting_structure(v_feeder, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10) -> 'holds' -> 0;
    IF (v_held ->> 'carrying')::NUMERIC <> 240 OR (v_held ->> 'carryingBefore')::NUMERIC <> 0 OR jsonb_array_length(v_held -> 'pickups') <> 1 THEN RAISE EXCEPTION 'the booked pickup reads wrongly: %', v_held - 'figures'; END IF;
    v_held := public.accounting_structure(v_feeder, 'GAAP', CURRENT_DATE - 5, CURRENT_DATE) -> 'holds' -> 0;
    IF (v_held ->> 'carryingBefore')::NUMERIC <> 240 THEN RAISE EXCEPTION 'the next period does not start from what was carried: %', v_held ->> 'carryingBefore'; END IF;

    -- Ending a holding takes it out of the structure and frees the loop.
    PERFORM public.accounting_set_holding(v_feeder, v_master, 'ENDED', 0, CURRENT_DATE);
    IF jsonb_array_length(public.accounting_structure(v_feeder, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10) -> 'holds') <> 0 THEN RAISE EXCEPTION 'an ended holding is still listed'; END IF;
    PERFORM public.accounting_set_holding(v_blocker, v_feeder, 'COST', 0.1, CURRENT_DATE);
END;
$$;
ROLLBACK;
