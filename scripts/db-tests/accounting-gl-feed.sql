-- Accounting: general ledger feed. Run by scripts/db-tests/accounting-gl-feed.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110240000_accounting_gl_feed.sql.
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
    v_ledger UUID;
    v_batch UUID;
    v_second UUID;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AGL_A', 'Feed A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'agl-user@example.test'), (v_viewer, 'agl-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES (v_fund, 'AGL_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a);
    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_feeder, 'AGL_FD_' || left(v_feeder::TEXT, 8), v_domain, 'Feeder', v_a), (v_blocker, 'AGL_BL_' || left(v_blocker::TEXT, 8), v_domain, 'Blocker', v_a), (v_alone, 'AGL_AL_' || left(v_alone::TEXT, 8), v_domain, 'Alone', v_a);
    PERFORM public.accounting_set_coverage(v_feeder, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_alone, 'GAAP', 'SHADOW', CURRENT_DATE - 90);


    -- Two locked days of journals and one day after the lock.
    PERFORM pg_temp.act_as_worker();
    WITH e AS (
        INSERT INTO accounting.journal_entries (client_id, book_id, basis_code, entry_key, accounting_date, kind, status, description)
        VALUES (v_a, v_fund, 'GAAP', 'agl-1', CURRENT_DATE - 30, 'MANUAL', 'COMPUTED', 'Funding'),
               (v_a, v_fund, 'GAAP', 'agl-2', CURRENT_DATE - 20, 'MANUAL', 'COMPUTED', 'Interest'),
               (v_a, v_fund, 'GAAP', 'agl-3', CURRENT_DATE - 20, 'MANUAL', 'COMPUTED', 'More interest'),
               (v_a, v_fund, 'GAAP', 'agl-4', CURRENT_DATE - 2, 'MANUAL', 'COMPUTED', 'After the lock') RETURNING id, entry_key
    )
    INSERT INTO accounting.journal_lines (entry_id, line_no, account_code, amount, cause)
    SELECT e.id, x.n, x.account, x.amount, 'MANUAL' FROM e JOIN (VALUES
        ('agl-1', 1, '1000', 1000.00), ('agl-1', 2, '3100', -1000.00),
        ('agl-2', 1, '1000', 600.00), ('agl-2', 2, '4000', -600.00),
        ('agl-3', 1, '1000', 25.00), ('agl-3', 2, '4000', -25.00),
        ('agl-4', 1, '1000', 77.00), ('agl-4', 2, '4000', -77.00)) x(key, n, account, amount) ON x.key = e.entry_key;
    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through) VALUES (v_a, v_fund, 'GAAP', CURRENT_DATE - 10);

    -- A viewer cannot set the feed up.
    PERFORM pg_temp.act_as(v_viewer);
    IF pg_temp.refused(format('SELECT public.accounting_set_external_ledger(%L, %L, %L)', v_fund, 'ERP', 'Client ERP')) IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'a viewer set a ledger up'; END IF;
    PERFORM pg_temp.act_as(v_user);
    v_ledger := (public.accounting_set_external_ledger(v_fund, 'erp main', 'Client ERP', 'summary') ->> 'id')::UUID;
    IF (SELECT code FROM accounting.external_ledgers WHERE id = v_ledger) <> 'ERP_MAIN' THEN RAISE EXCEPTION 'the ledger code was not tidied'; END IF;

    -- Nothing builds before the entity code and the mappings are there.
    IF pg_temp.refused(format('SELECT public.accounting_build_gl_batch(%L, %L, %L, CURRENT_DATE - 10)', v_fund, 'GAAP', v_ledger)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a batch built with no entity code'; END IF;
    PERFORM public.accounting_set_gl_entity(v_fund, v_ledger, 'LE-100');
    v_json := public.accounting_gl_feed(v_fund, 'GAAP');
    IF jsonb_array_length(v_json #> '{ledgers,0,waiting}') <> 3 OR (SELECT SUM((w ->> 'unmappedLines')::INT) FROM jsonb_array_elements(v_json #> '{ledgers,0,waiting}') w) <> 6 THEN RAISE EXCEPTION 'what is waiting reads wrongly: %', v_json #> '{ledgers,0,waiting}'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_build_gl_batch(%L, %L, %L, CURRENT_DATE - 10)', v_fund, 'GAAP', v_ledger)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a batch built with accounts not mapped'; END IF;

    -- With a chart loaded, a mapping can only point into it.
    PERFORM public.accounting_load_external_accounts(v_fund, v_ledger, '[{"code":"10100","name":"Bank"},{"code":"30000","name":"Equity"},{"code":"40000","name":"Revenue"},{"code":"40500","name":"Other revenue"}]');
    IF pg_temp.refused(format('SELECT public.accounting_set_gl_mapping(%L, %L, %L, %L, NULL)', v_fund, v_ledger, '1000', '99999')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a mapping pointed outside the chart'; END IF;
    PERFORM public.accounting_set_gl_mapping(v_fund, v_ledger, '1000', '10100', NULL);
    PERFORM public.accounting_set_gl_mapping(v_fund, v_ledger, '3100', '30000', NULL);
    PERFORM public.accounting_set_gl_mapping(v_fund, v_ledger, '4000', '40000', NULL);

    -- A batch carries locked days only, and sums by their account and day.
    IF pg_temp.refused(format('SELECT public.accounting_build_gl_batch(%L, %L, %L, CURRENT_DATE - 1)', v_fund, 'GAAP', v_ledger)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a batch took a day that is not locked'; END IF;
    v_json := public.accounting_build_gl_batch(v_fund, 'GAAP', v_ledger, CURRENT_DATE - 25);
    v_batch := (v_json ->> 'id')::UUID;
    IF (v_json ->> 'lines')::INT <> 2 OR (v_json ->> 'debits')::NUMERIC <> 1000 THEN RAISE EXCEPTION 'the first batch reads wrongly: %', v_json; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_build_gl_batch(%L, %L, %L, CURRENT_DATE - 25)', v_fund, 'GAAP', v_ledger)) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'the same days went into two batches'; END IF;

    -- A mapping changed from a later day leaves the batch built and applies to lines from that day.
    PERFORM public.accounting_set_gl_mapping(v_fund, v_ledger, '4000', '40500', CURRENT_DATE - 22);
    v_json := public.accounting_build_gl_batch(v_fund, 'GAAP', v_ledger, CURRENT_DATE - 10);
    v_second := (v_json ->> 'id')::UUID;
    v_json := public.accounting_gl_batch(v_second);
    IF jsonb_array_length(v_json -> 'lines') <> 2 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'lines') l WHERE l ->> 'theirAccount' = '40500' AND (l ->> 'amount')::NUMERIC = -625 AND (l ->> 'journalLines')::INT = 2) THEN RAISE EXCEPTION 'the second batch reads wrongly: %', v_json; END IF;
    IF (SELECT SUM((l ->> 'amount')::NUMERIC) FROM jsonb_array_elements(v_json -> 'lines') l) <> 0 THEN RAISE EXCEPTION 'a batch does not balance'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_gl_batch(v_batch) -> 'lines') l WHERE l ->> 'theirAccount' = '40500') THEN RAISE EXCEPTION 'a later mapping changed a batch already built'; END IF;
    v_json := public.accounting_gl_feed(v_fund, 'GAAP');
    IF (v_json #>> '{ledgers,0,sentThrough}')::DATE <> CURRENT_DATE - 10 OR jsonb_array_length(v_json #> '{ledgers,0,waiting}') <> 0 OR jsonb_array_length(v_json -> 'batches') <> 2 THEN RAISE EXCEPTION 'the feed reads wrongly after two batches: %', v_json; END IF;

    -- Standing: sent, then acknowledged; only the latest standing batch can be rejected, with a reason, and its days wait again.
    IF pg_temp.refused(format('SELECT public.accounting_mark_gl_batch(%L, %L)', v_batch, 'ACKNOWLEDGED')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a batch was acknowledged before it was sent'; END IF;
    PERFORM public.accounting_mark_gl_batch(v_batch, 'SENT');
    PERFORM public.accounting_mark_gl_batch(v_batch, 'ACKNOWLEDGED');
    IF pg_temp.refused(format('SELECT public.accounting_mark_gl_batch(%L, %L, %L)', v_batch, 'REJECTED', 'late')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'an acknowledged batch was rejected'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_mark_gl_batch(%L, %L)', v_second, 'REJECTED')) IS DISTINCT FROM '22023' THEN RAISE EXCEPTION 'a batch was rejected with no reason'; END IF;
    PERFORM public.accounting_mark_gl_batch(v_second, 'REJECTED', 'Wrong revenue account');
    v_json := public.accounting_gl_feed(v_fund, 'GAAP');
    IF (v_json #>> '{ledgers,0,sentThrough}')::DATE <> CURRENT_DATE - 25 OR jsonb_array_length(v_json #> '{ledgers,0,waiting}') <> 2 THEN RAISE EXCEPTION 'a rejected batch''s days do not wait again: %', v_json -> 'ledgers'; END IF;

    -- At the LINE grain every journal line goes out with our account and its entry.
    PERFORM public.accounting_set_external_ledger(v_fund, 'ERP_MAIN', 'Client ERP', 'LINE');
    v_second := (public.accounting_build_gl_batch(v_fund, 'GAAP', v_ledger, CURRENT_DATE - 10) ->> 'id')::UUID;
    v_json := public.accounting_gl_batch(v_second);
    IF jsonb_array_length(v_json -> 'lines') <> 4 OR v_json #>> '{lines,0,entry}' IS NULL OR v_json ->> 'entity' <> 'LE-100' THEN RAISE EXCEPTION 'a LINE batch reads wrongly: %', v_json; END IF;

    -- Mappings are never changed in place; a stranger reads nothing.
    IF pg_temp.refused(format('UPDATE accounting.gl_mappings SET their_account = %L WHERE ledger_id = %L', 'X', v_ledger)) IS NULL THEN RAISE EXCEPTION 'a mapping was changed in place'; END IF;
    PERFORM pg_temp.act_as(gen_random_uuid());
    IF pg_temp.refused(format('SELECT public.accounting_gl_feed(%L, %L)', v_fund, 'GAAP')) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read the feed'; END IF;
    IF pg_temp.refused(format('SELECT public.accounting_gl_batch(%L)', v_batch)) IS DISTINCT FROM 'P0002' THEN RAISE EXCEPTION 'a stranger read a batch'; END IF;
END;
$$;
ROLLBACK;
