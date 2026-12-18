-- Kept answers that follow their sources
-- (supabase/migrations/20270101140000_kept_answers_follow_sources.sql).
-- Run by scripts/db-tests/kept-answers.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a kept answer equals the live one; a caller in another client gets its own; a
-- second ask with nothing changed reads the kept answer; a write to a client's records (or
-- to a child row of them) makes that client's answer be worked out again and leaves another
-- client's alone; a write to shared data refreshes everyone's; pro forma's own quiet writes
-- change nothing; the age backstop, a past Knowledge date and kept.off are honoured; the
-- kept tables are not readable; every watched table has its triggers; the CLO book kept
-- equals the live one.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT END, TRUE);
END $$;

-- The dashboard as the signed-in user sees it, through the kept function.
CREATE FUNCTION pg_temp.ask(p_user UUID, p_domain TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v JSONB;
BEGIN
    PERFORM pg_temp.sign_in(p_user);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v := public.data_quality_dashboard_kept(p_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    RETURN v;
END $$;

CREATE FUNCTION pg_temp.mark() RETURNS VOID
LANGUAGE sql AS $$ UPDATE kept.answers SET result = result || '{"kept_marker": true}'::jsonb $$;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user_a UUID := gen_random_uuid();
    v_user_b UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_domain TEXT;
    v_live JSONB;
    v_kept JSONB;
    v_rows INTEGER;
    v_e1 UUID;
    v_e2 UUID;
    v_token TEXT;
    v_missing TEXT;
    v_clo UUID;
BEGIN
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE client_id IS NULL ORDER BY domain_code LIMIT 1;
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'DK_A', 'Kept A'), (v_b, 'DK_B', 'Kept B');
    INSERT INTO auth.users (id, email) VALUES (v_user_a, 'dk-a@example.test'), (v_user_b, 'dk-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user_a, 'A', TRUE), (v_user_b, 'B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user_a, TRUE), (v_b, v_user_b, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'DK_READER', 'Reader') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'DK_READER', 'Reader') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM tenancy.permissions p CROSS JOIN (VALUES (v_role_a), (v_role_b)) AS r(id) WHERE p.permission_code = 'entity.read';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_user_a, v_role_a), (v_b, v_user_b, v_role_b);
    -- Three records in A, one in B, so the two answers differ.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    SELECT v_a, v_domain, 'DK-A-' || i, 'Kept A ' || i FROM generate_series(1, 3) i;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_b, v_domain, 'DK-B-1', 'Kept B 1');

    -- 1. Kept equals live, per client.
    v_kept := pg_temp.ask(v_user_a, v_domain);
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_live := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'the kept answer differs from the live one for A'; END IF;
    RAISE NOTICE 'ok: a kept answer equals the live one';

    v_kept := pg_temp.ask(v_user_b, v_domain);
    PERFORM pg_temp.sign_in(v_user_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_live := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'B was given an answer that is not B''s own: %', v_kept -> 'summary'; END IF;
    IF (SELECT count(*) FROM kept.answers WHERE cache_key LIKE 'data_quality_dashboard:%') <> 2 THEN
        RAISE EXCEPTION 'A and B should each have their own kept answer';
    END IF;
    RAISE NOTICE 'ok: a caller in another client gets its own answer';

    -- 2. Nothing changed: the kept answer is read.
    PERFORM pg_temp.mark();
    IF NOT (pg_temp.ask(v_user_a, v_domain) ? 'kept_marker') THEN RAISE EXCEPTION 'a second ask with nothing changed did not read the kept answer'; END IF;
    RAISE NOTICE 'ok: with nothing changed the kept answer is read';

    -- 3. A write to A's records: A's answer is worked out again, B's is kept.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_a, v_domain, 'DK-A-4', 'Kept A 4') RETURNING id INTO v_e1;
    IF pg_temp.ask(v_user_a, v_domain) ? 'kept_marker' THEN RAISE EXCEPTION 'A''s answer was kept after A''s records changed'; END IF;
    IF NOT (pg_temp.ask(v_user_b, v_domain) ? 'kept_marker') THEN RAISE EXCEPTION 'B''s answer was dropped by a write to A'; END IF;
    RAISE NOTICE 'ok: a write to one client refreshes that client''s answers only';

    -- 4. A child row (a relationship between A's records) names A through its parent.
    SELECT id INTO v_e2 FROM entity_instances.master_entities WHERE client_id = v_a AND entity_code = 'DK-A-1';
    PERFORM pg_temp.mark();
    PERFORM pg_temp.sign_in(v_user_b);
    v_token := kept.source_token();
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_code, relationship_type, valid_from)
    SELECT v_e1, v_e2, rt.relationship_code, 'PARENT_CHILD', CURRENT_DATE FROM metadata_register.relationship_types rt ORDER BY rt.relationship_code LIMIT 1;
    IF kept.source_token() IS DISTINCT FROM v_token THEN RAISE EXCEPTION 'a relationship in A changed B''s token'; END IF;
    IF pg_temp.ask(v_user_a, v_domain) ? 'kept_marker' THEN RAISE EXCEPTION 'A''s answer was kept after a relationship in A changed'; END IF;
    RAISE NOTICE 'ok: a child row names its client through its parent';

    -- 5. Shared data changes everyone's answers.
    PERFORM pg_temp.mark();
    UPDATE metadata_register.domain_types SET description = description WHERE domain_code = v_domain AND client_id IS NULL;
    IF pg_temp.ask(v_user_b, v_domain) ? 'kept_marker' THEN RAISE EXCEPTION 'B''s answer was kept after shared data changed'; END IF;
    RAISE NOTICE 'ok: a write to shared data refreshes every client';

    -- 6. A statement that changes no rows, and a quiet write, change no token.
    PERFORM pg_temp.sign_in(v_user_a);
    v_token := kept.source_token();
    UPDATE entity_instances.master_entities SET entity_name = entity_name WHERE FALSE;
    PERFORM set_config('kept.quiet', 'on', TRUE);
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_a, v_domain, 'DK-A-Q', 'Quiet');
    PERFORM set_config('kept.quiet', '', TRUE);
    IF kept.source_token() IS DISTINCT FROM v_token THEN RAISE EXCEPTION 'an empty or quiet write changed the token'; END IF;
    -- Pro forma's cleanup removing an ephemeral position is quiet too.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name, metadata)
    VALUES (v_a, v_domain, 'DK-A-PF', 'Proforma', '{"proforma": true}'::jsonb) RETURNING id INTO v_e1;
    v_token := kept.source_token();
    SELECT COALESCE(max(id), 0) INTO v_rows FROM kept.source_changes;
    PERFORM compliance.cleanup_proforma(ARRAY[v_e1], ARRAY[]::uuid[]);
    IF EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE id = v_e1) THEN RAISE EXCEPTION 'cleanup_proforma did not remove the position'; END IF;
    IF kept.source_token() IS DISTINCT FROM v_token THEN
        RAISE EXCEPTION 'pro forma''s cleanup changed the token (written: %)',
            (SELECT string_agg(DISTINCT table_name, ', ') FROM kept.source_changes WHERE id > v_rows);
    END IF;
    SELECT string_agg(q.function_name, ', ') INTO v_missing FROM kept.quiet_writers q
    WHERE to_regproc(q.function_name) IS NULL AND NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname || '.' || p.proname = q.function_name);
    IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'kept.quiet_writers names functions that do not exist: %', v_missing; END IF;
    RAISE NOTICE 'ok: empty and quiet writes (pro forma''s own) change nothing';

    -- 7. Time alone does not move a token: clearing old changes keeps the newest per client
    --    and table, and an answer an hour old with nothing changed is still read.
    PERFORM pg_temp.sign_in(v_user_b);
    v_token := kept.source_token();
    UPDATE kept.source_changes SET at = at - interval '2 hours';
    PERFORM kept.keep('kept-test:cleanup', 'x', '{}');
    IF kept.source_token() IS DISTINCT FROM v_token THEN RAISE EXCEPTION 'clearing old changes moved the token'; END IF;
    IF NOT EXISTS (SELECT 1 FROM kept.source_changes) THEN RAISE EXCEPTION 'clearing old changes removed the newest'; END IF;
    PERFORM pg_temp.mark();
    UPDATE kept.answers SET computed_at = clock_timestamp() - interval '1 hour';
    IF NOT (pg_temp.ask(v_user_b, v_domain) ? 'kept_marker') THEN RAISE EXCEPTION 'an hour-old answer with nothing changed was worked out again'; END IF;
    RAISE NOTICE 'ok: with nothing changed, time alone does not rework an answer';

    -- 8. The age backstop: never past a day.
    PERFORM pg_temp.mark();
    UPDATE kept.answers SET computed_at = clock_timestamp() - interval '25 hours';
    IF pg_temp.ask(v_user_b, v_domain) ? 'kept_marker' THEN RAISE EXCEPTION 'an answer older than a day was used'; END IF;
    RAISE NOTICE 'ok: an answer older than a day is worked out again';

    -- 9. A past Knowledge date, and kept.off, are answered live and kept nowhere.
    SELECT count(*) INTO v_rows FROM kept.answers;
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, now() - interval '1 day', NULL, ARRAY[]::text[], false);
    PERFORM set_config('kept.off', 'on', TRUE);
    PERFORM public.data_quality_dashboard_kept(NULL, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    PERFORM set_config('kept.off', '', TRUE);
    EXECUTE 'RESET ROLE';
    IF (SELECT count(*) FROM kept.answers) <> v_rows THEN RAISE EXCEPTION 'a live-only ask was kept'; END IF;
    RAISE NOTICE 'ok: a past Knowledge date and kept.off are answered live';

    -- 10. Nobody reads the kept tables directly.
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
        PERFORM 1 FROM kept.answers;
        RAISE EXCEPTION 'a signed-in caller could read kept.answers';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: the kept tables are not readable directly';

    -- 11. Every watched table has its three triggers.
    SELECT string_agg(s.table_name, ', ') INTO v_missing
    FROM kept.source_tables s
    WHERE s.watched AND (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = s.table_name::regclass AND t.tgname LIKE 'kept_source_%') <> 3;
    IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'watched tables without their triggers: %', v_missing; END IF;
    RAISE NOTICE 'ok: every watched table has its triggers';

    -- 12. The CLO book kept equals the live one (where the seed has a CLO).
    PERFORM pg_temp.sign_in(NULL);
    SELECT t.parent_entity_id INTO v_clo FROM entity_instances.entity_relationships t
    WHERE t.relationship_code = 'FUND_CLO_TRANSACTION' AND t.system_to >= TIMESTAMP '9999-01-01' ORDER BY 1 LIMIT 1;
    IF v_clo IS NULL THEN
        RAISE NOTICE 'skip: no CLO in this database';
    ELSE
        SELECT jsonb_agg(to_jsonb(s)) INTO v_live FROM compliance.proforma_snapshot(v_clo, '[]'::jsonb, CURRENT_DATE, now(), NULL, NULL) s;
        SELECT jsonb_agg(to_jsonb(s)) INTO v_kept FROM compliance.proforma_snapshot_kept(v_clo, '[]'::jsonb, CURRENT_DATE, now(), NULL, NULL) s;
        IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'the kept CLO book differs from the live one'; END IF;
        SELECT jsonb_agg(to_jsonb(s)) INTO v_kept FROM compliance.proforma_snapshot_kept(v_clo, '[]'::jsonb, CURRENT_DATE, now(), NULL, NULL) s;
        IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'the CLO book read back from kept differs from the live one'; END IF;
        IF NOT EXISTS (SELECT 1 FROM kept.answers WHERE cache_key LIKE 'proforma_snapshot:%') THEN RAISE EXCEPTION 'the CLO book was not kept'; END IF;
        RAISE NOTICE 'ok: the CLO book kept equals the live one (% tests)', COALESCE(jsonb_array_length(v_live), 0);
    END IF;
END $$;
ROLLBACK;
