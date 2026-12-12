-- Accounting: consolidation figures. Run by scripts/db-tests/accounting-consolidation.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110220000_accounting_consolidation.sql.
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
    v_feeder UUID := gen_random_uuid();
    v_blocker UUID := gen_random_uuid();
    v_alone UUID := gen_random_uuid();
    v_domain TEXT;
    v_json JSONB;
    v_n INTEGER;
    v_post TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ACN_A', 'Consolidation A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'acn-user@example.test'), (v_viewer, 'acn-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'ACN_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_feeder, 'ACN_FD_' || left(v_feeder::TEXT, 8), v_domain, 'Feeder', v_a), (v_blocker, 'ACN_BL_' || left(v_blocker::TEXT, 8), v_domain, 'Blocker', v_a), (v_alone, 'ACN_AL_' || left(v_alone::TEXT, 8), v_domain, 'Alone', v_a);
    PERFORM public.accounting_set_coverage(v_feeder, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_alone, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    PERFORM public.accounting_set_coverage(v_blocker, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- A fund with no holdings reads as itself alone, with no balances yet.
    v_json := public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10);
    IF jsonb_array_length(v_json -> 'entities') <> 1 OR jsonb_array_length(v_json -> 'holdings') <> 0 OR jsonb_array_length(v_json #> '{entities,0,balances}') <> 0 THEN RAISE EXCEPTION 'a fund alone reads wrongly: %', v_json; END IF;

    -- Feeder holds the fund, the fund holds the blocker. From the fund, only what is under it is read.
    PERFORM public.accounting_set_holding(v_feeder, v_fund, 'EQUITY_PICKUP', 0.4, CURRENT_DATE - 90);
    PERFORM public.accounting_set_holding(v_fund, v_blocker, 'FAIR_VALUE', 0.8, CURRENT_DATE - 90);
    PERFORM pg_temp.act_as_worker();
    WITH e AS (
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, entry_key, accounting_date, kind, status, description)
        VALUES (v_a, v_blocker, 'GAAP', 'acn-1', CURRENT_DATE - 60, 'MANUAL', 'COMPUTED', 'Before the period'),
               (v_a, v_blocker, 'GAAP', 'acn-2', CURRENT_DATE - 20, 'MANUAL', 'COMPUTED', 'In the period'),
               (v_a, v_blocker, 'GAAP', 'acn-3', CURRENT_DATE - 2, 'MANUAL', 'COMPUTED', 'After the end day') RETURNING id, entry_key
    )
    INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, amount, cause)
    SELECT e.id, x.n, x.account, x.amount, 'MANUAL' FROM e JOIN (VALUES
        ('acn-1', 1, '1000', 1000.00), ('acn-1', 2, '3100', -1000.00),
        ('acn-2', 1, '1000', 600.00), ('acn-2', 2, '4000', -625.00), ('acn-2', 3, '5200', 25.00),
        ('acn-3', 1, '1000', 77.00), ('acn-3', 2, '4000', -77.00)) x(key, n, account, amount) ON x.key = e.entry_key;
    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_blocker, 'GAAP', CURRENT_DATE - 10);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_post_pickup(v_fund, v_blocker, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10, 'FAIR_VALUE', '[{"role":"AFFILIATE_INVESTMENT","amount":480},{"role":"AFFILIATE_UNREALIZED","amount":-480}]');

    v_json := public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10);
    IF jsonb_array_length(v_json -> 'entities') <> 2 OR jsonb_array_length(v_json -> 'holdings') <> 1 THEN RAISE EXCEPTION 'the family under the fund reads wrongly: %', v_json; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'entities') e WHERE e ->> 'id' IN (v_feeder::TEXT, v_alone::TEXT)) THEN RAISE EXCEPTION 'a holder above the fund, or an unrelated book, was read'; END IF;
    -- The blocker's balances: cash 1,600 at the end day with 600 in the period; the entry after the end day is left out.
    SELECT COUNT(*) INTO v_n FROM jsonb_array_elements(v_json -> 'entities') e, jsonb_array_elements(e -> 'balances') b
    WHERE e ->> 'id' = v_blocker::TEXT AND ((b ->> 'account' = '1000' AND (b ->> 'closing')::NUMERIC = 1600 AND (b ->> 'movement')::NUMERIC = 600)
       OR (b ->> 'account' = '3100' AND (b ->> 'closing')::NUMERIC = -1000 AND (b ->> 'movement')::NUMERIC = 0)
       OR (b ->> 'account' = '4000' AND (b ->> 'closing')::NUMERIC = -625 AND (b ->> 'movement')::NUMERIC = -625 AND b ->> 'type' = 'INCOME'));
    IF v_n <> 3 THEN RAISE EXCEPTION 'the blocker''s balances read wrongly: %', v_json; END IF;
    -- What the fund booked for the blocker, by account: the carrying amount on the affiliated-investment account.
    SELECT COUNT(*) INTO v_n FROM jsonb_array_elements(v_json #> '{holdings,0,booked}') k
    WHERE (k ->> 'role' = 'AFFILIATE_INVESTMENT' AND k ->> 'account' = accounting.role_account(v_a, v_fund, 'AFFILIATE_INVESTMENT') AND (k ->> 'closing')::NUMERIC = 480 AND (k ->> 'movement')::NUMERIC = 480)
       OR (k ->> 'role' = 'AFFILIATE_UNREALIZED' AND (k ->> 'closing')::NUMERIC = -480);
    IF v_n <> 2 OR (v_json #>> '{holdings,0,share}')::NUMERIC <> 0.8 THEN RAISE EXCEPTION 'the booked pickup reads wrongly: %', v_json -> 'holdings'; END IF;
    -- A period after the pickup: it is in the closing figure and not in the movement.
    v_json := public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 5, CURRENT_DATE);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json #> '{holdings,0,booked}') k WHERE k ->> 'role' = 'AFFILIATE_INVESTMENT' AND (k ->> 'closing')::NUMERIC = 480 AND (k ->> 'movement')::NUMERIC = 0) THEN RAISE EXCEPTION 'an earlier pickup counts as this period''s movement'; END IF;

    -- A viewer of the client reads it; a stranger reads nothing.
    PERFORM pg_temp.act_as(v_viewer);
    IF jsonb_array_length(public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE - 10) -> 'entities') <> 2 THEN RAISE EXCEPTION 'a viewer cannot read the consolidation'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_consolidation(%L, %L, CURRENT_DATE - 30, CURRENT_DATE)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the consolidation'; END IF;
END;
$$;
ROLLBACK;
