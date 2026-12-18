-- Kept answers warmed in the background, a token per question, and answers worked out in
-- the app (supabase/migrations/20270630100000_kept_warm.sql), and the warm list chosen per
-- client (20270640100000_kept_warm_per_client.sql).
-- Run by scripts/db-tests/kept-warm.ts against a database built from supabase/migrations
-- and the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a person's ask is noted once, with dates relative to today, and the warm job's own
-- asks are not; the warm job works an answer out again as its asker after their client's
-- data changed (once the changes have been still 30 s), and leaves another client's alone;
-- changes still settling wait; an asker whose access changed is skipped; a compliance result
-- moves the Operations token but not Data quality's; an app answer is kept only by the
-- service role and only for the same access; the warm job's door is the service role's.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT END, TRUE);
END $$;

CREATE FUNCTION pg_temp.ask(p_user UUID, p_domain TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v JSONB;
BEGIN
    PERFORM pg_temp.sign_in(p_user);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v := public.data_quality_dashboard_kept(p_domain, CURRENT_DATE - 7, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    RETURN v;
END $$;

-- The warm job as the worker runs it: no one signed in, changes already still.
CREATE FUNCTION pg_temp.warm() RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v JSONB;
BEGIN
    PERFORM pg_temp.sign_in(NULL);
    UPDATE kept.source_changes SET at = at - interval '1 minute';
    v := public.job_run_kept_warm(20000, 50);
    RETURN v;
END $$;

CREATE FUNCTION pg_temp.mark() RETURNS VOID
LANGUAGE sql AS $$ UPDATE kept.answers SET result = result || '{"kept_marker": true}'::jsonb $$;

CREATE FUNCTION pg_temp.marked(p_prefix TEXT) RETURNS BOOLEAN
LANGUAGE sql AS $$ SELECT bool_and(result ? 'kept_marker') FROM kept.answers WHERE cache_key LIKE p_prefix || '%' $$;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user_a UUID := gen_random_uuid();
    v_user_b UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_domain TEXT;
    v_args JSONB;
    v_out JSONB;
    v_key_a TEXT;
    v_key_b TEXT;
    v_dq TEXT;
    v_ops TEXT;
    v_e UUID;
    v_rule UUID;
    v_version UUID;
    v_run UUID;
    v_app JSONB;
    v_admin UUID := gen_random_uuid();
    v_list JSONB;
BEGIN
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE client_id IS NULL ORDER BY domain_code LIMIT 1;
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'KW_A', 'Warm A'), (v_b, 'KW_B', 'Warm B');
    INSERT INTO auth.users (id, email) VALUES (v_user_a, 'kw-a@example.test'), (v_user_b, 'kw-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user_a, 'A', TRUE), (v_user_b, 'B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user_a, TRUE), (v_b, v_user_b, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'KW_READER', 'Reader') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'KW_READER', 'Reader') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM tenancy.permissions p CROSS JOIN (VALUES (v_role_a), (v_role_b)) AS r(id) WHERE p.permission_code = 'entity.read';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_user_a, v_role_a), (v_b, v_user_b, v_role_b);
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    SELECT v_a, v_domain, 'KW-A-' || i, 'Warm A ' || i FROM generate_series(1, 3) i;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_b, v_domain, 'KW-B-1', 'Warm B 1');
    DELETE FROM kept.answers;
    DELETE FROM kept.asks;

    -- 1. An ask is noted once, with its dates relative to today.
    PERFORM pg_temp.ask(v_user_a, v_domain);
    PERFORM pg_temp.ask(v_user_a, v_domain);
    PERFORM pg_temp.ask(v_user_b, v_domain);
    IF (SELECT count(*) FROM kept.asks WHERE question = 'DATA_QUALITY_DASHBOARD') <> 2 THEN
        RAISE EXCEPTION 'expected one ask per person, found %', (SELECT count(*) FROM kept.asks);
    END IF;
    SELECT args INTO v_args FROM kept.asks WHERE user_id = v_user_a;
    IF v_args ->> 'p_from_date' <> '@today-7' OR v_args ->> 'p_to_date' <> '@today' OR v_args ->> 'p_domain_code' <> v_domain OR v_args ? 'p_mine' THEN
        RAISE EXCEPTION 'the ask was not noted as asked: %', v_args;
    END IF;
    RAISE NOTICE 'ok: a person''s ask is noted once, dates relative to today';

    -- 2. The first warm reads the kept answers (nothing to work out) and notes no asks.
    v_out := pg_temp.warm();
    IF (v_out ->> 'warmed')::int <> 2 OR (v_out ->> 'failed')::int <> 0 THEN RAISE EXCEPTION 'first warm: %', v_out; END IF;
    IF (SELECT count(*) FROM kept.asks) <> 2 THEN RAISE EXCEPTION 'the warm job noted its own asks'; END IF;
    IF EXISTS (SELECT 1 FROM kept.asks WHERE warmed_token IS NULL) THEN RAISE EXCEPTION 'an ask was not marked warmed'; END IF;
    v_out := pg_temp.warm();
    IF (v_out ->> 'fresh')::int <> 2 OR (v_out ->> 'warmed')::int <> 0 THEN RAISE EXCEPTION 'with nothing changed the warm job worked again: %', v_out; END IF;
    RAISE NOTICE 'ok: with nothing changed the warm job does nothing';

    -- 3. A's data changes: the warm job works A's answer out again as A, B's stays.
    PERFORM pg_temp.mark();
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_a, v_domain, 'KW-A-4', 'Warm A 4');
    -- Still settling: nothing yet.
    PERFORM pg_temp.sign_in(NULL);
    v_out := public.job_run_kept_warm(20000, 50);
    IF (v_out ->> 'settling')::int < 1 OR (v_out ->> 'warmed')::int <> 0 THEN RAISE EXCEPTION 'a change still settling was warmed: %', v_out; END IF;
    v_out := pg_temp.warm();
    IF (v_out ->> 'warmed')::int <> 1 THEN RAISE EXCEPTION 'expected A''s answer warmed: %', v_out; END IF;
    -- The warmed answer is A's own: A's next ask is the kept answer, and it is not marked.
    IF pg_temp.ask(v_user_a, v_domain) ? 'kept_marker' THEN RAISE EXCEPTION 'A still reads the old answer after warming'; END IF;
    IF NOT (pg_temp.ask(v_user_b, v_domain) ? 'kept_marker') THEN RAISE EXCEPTION 'B''s answer was worked out again by a change in A'; END IF;
    IF (SELECT count(*) FROM kept.answers WHERE cache_key LIKE 'data_quality_dashboard:%') <> 2 THEN
        RAISE EXCEPTION 'warming made answers under another key (% kept)', (SELECT count(*) FROM kept.answers);
    END IF;
    RAISE NOTICE 'ok: the warm job works the changed client''s answer out again, as its asker';

    -- 4. A day later the same ask is warmed for the new day.
    UPDATE kept.asks SET warmed_at = warmed_at - interval '1 day';
    v_out := pg_temp.warm();
    IF (v_out ->> 'warmed')::int <> 2 THEN RAISE EXCEPTION 'a new day did not warm: %', v_out; END IF;
    RAISE NOTICE 'ok: a new day warms again';

    -- 5. An asker whose access changed is skipped.
    DELETE FROM tenancy.user_roles WHERE user_id = v_user_b;
    UPDATE kept.asks SET warmed_token = NULL;
    v_out := pg_temp.warm();
    IF (v_out ->> 'accessChanged')::int <> 1 THEN RAISE EXCEPTION 'an asker whose access changed was warmed: %', v_out; END IF;
    RAISE NOTICE 'ok: an asker whose access changed is skipped';

    -- 6. A compliance result moves the Operations token, not Data quality's.
    PERFORM pg_temp.sign_in(v_user_a);
    v_dq := kept.question_token('DATA_QUALITY_DASHBOARD');
    v_ops := kept.question_token('OPERATIONS_BOOK');
    SELECT id INTO v_e FROM entity_instances.master_entities WHERE client_id = v_a ORDER BY entity_code LIMIT 1;
    SELECT v.rule_id, v.id INTO v_rule, v_version FROM compliance.rule_versions v ORDER BY v.id LIMIT 1;
    IF v_rule IS NULL THEN
        RAISE NOTICE 'skip: no compliance rule in this database';
    ELSE
        INSERT INTO compliance.rule_evaluation_runs (rule_id, rule_version_id, as_of_date) VALUES (v_rule, v_version, CURRENT_DATE) RETURNING id INTO v_run;
        INSERT INTO compliance.rule_evaluation_results (run_id, rule_id, rule_version_id, anchor_entity_id, as_of_date, knowledge_date, status)
        VALUES (v_run, v_rule, v_version, v_e, CURRENT_DATE, now(), 'PASS');
        IF kept.question_token('OPERATIONS_BOOK') IS NOT DISTINCT FROM v_ops THEN RAISE EXCEPTION 'a compliance result did not move the Operations token'; END IF;
        IF kept.question_token('DATA_QUALITY_DASHBOARD') IS DISTINCT FROM v_dq THEN RAISE EXCEPTION 'a compliance result moved the Data quality token'; END IF;
        RAISE NOTICE 'ok: a token follows only what its question reads';
    END IF;

    -- 7. App answers: kept by the service role only, read back under the same access only.
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_app := public.kept_app_answer('OPERATIONS_BOOK', '{"asOf": "2026-12-31"}');
    BEGIN
        PERFORM public.kept_app_keep(v_app ->> 'key', v_app ->> 'token', '{"planted": true}');
        RAISE EXCEPTION 'a signed-in caller could keep an app answer';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    EXECUTE 'RESET ROLE';
    IF v_app ->> 'key' IS NULL OR v_app -> 'result' <> 'null'::jsonb THEN RAISE EXCEPTION 'unexpected first app answer: %', v_app; END IF;
    PERFORM public.kept_app_keep(v_app ->> 'key', v_app ->> 'token', '{"book": 1}');
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_key_a := public.kept_app_answer('OPERATIONS_BOOK', '{"asOf": "2026-12-31"}') ->> 'result';
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.sign_in(v_user_b);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_b, v_user_b, v_role_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_key_b := public.kept_app_answer('OPERATIONS_BOOK', '{"asOf": "2026-12-31"}') ->> 'result';
    EXECUTE 'RESET ROLE';
    IF v_key_a IS DISTINCT FROM '{"book": 1}' THEN RAISE EXCEPTION 'the kept app answer was not read back: %', v_key_a; END IF;
    IF v_key_b IS NOT NULL THEN RAISE EXCEPTION 'another client read A''s app answer'; END IF;
    IF public.kept_app_answer('DATA_QUALITY_DASHBOARD', '{}') ->> 'key' IS NOT NULL THEN RAISE EXCEPTION 'a database question was offered as an app answer'; END IF;
    RAISE NOTICE 'ok: app answers are kept by the app server only, per access';

    -- 8. The page's tokens: one per question named, for the caller only.
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_app := public.kept_tokens(ARRAY['OPERATIONS_BOOK', 'NOT_A_QUESTION']);
    EXECUTE 'RESET ROLE';
    IF v_app ->> 'OPERATIONS_BOOK' IS DISTINCT FROM kept.question_token('OPERATIONS_BOOK') OR v_app ? 'NOT_A_QUESTION' THEN
        RAISE EXCEPTION 'kept_tokens gave %', v_app;
    END IF;
    PERFORM pg_temp.sign_in(NULL);
    IF public.kept_tokens(ARRAY['OPERATIONS_BOOK']) <> '{}'::jsonb THEN RAISE EXCEPTION 'kept_tokens answered no one'; END IF;
    RAISE NOTICE 'ok: a page reads its tokens, and only signed in';

    -- 9. Only the service role runs the warm job.
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
        PERFORM public.job_run_kept_warm(1000, 1);
        RAISE EXCEPTION 'a signed-in caller could run the warm job';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: only the service role runs the warm job';

    -- 10. Every question names a function that exists, and every warmed one has one.
    IF EXISTS (SELECT 1 FROM kept.questions WHERE warm AND answered_by IS NULL) THEN
        RAISE EXCEPTION 'a warmed question has no function to call';
    END IF;
    RAISE NOTICE 'ok: every warmed question has its function';

    -- 11. A client that turns a page off is not warmed for it; the other client still is.
    PERFORM pg_temp.sign_in(NULL);
    INSERT INTO kept.client_warm (client_id, question, warm) VALUES (v_a, 'DATA_QUALITY_DASHBOARD', FALSE);
    UPDATE kept.asks SET warmed_token = NULL, warm_note = NULL;
    v_out := pg_temp.warm();
    IF (v_out ->> 'notForClient')::int <> 1 OR (v_out ->> 'warmed')::int <> 1 THEN RAISE EXCEPTION 'client A''s choice was not followed: %', v_out; END IF;
    IF (SELECT warm_note FROM kept.asks WHERE user_id = v_user_a) IS DISTINCT FROM 'not kept ready for this client'
       OR (SELECT warmed_token FROM kept.asks WHERE user_id = v_user_a) IS NOT NULL THEN
        RAISE EXCEPTION 'A''s ask was warmed although A keeps the page off';
    END IF;
    RAISE NOTICE 'ok: a client that turns a page off is not warmed for it';

    -- 12. With the shared default off, only the client that turns the page on is warmed.
    UPDATE kept.questions SET warm = FALSE WHERE code = 'DATA_QUALITY_DASHBOARD';
    DELETE FROM kept.client_warm;
    INSERT INTO kept.client_warm (client_id, question, warm) VALUES (v_b, 'DATA_QUALITY_DASHBOARD', TRUE);
    UPDATE kept.asks SET warmed_token = NULL, warm_note = NULL;
    v_out := pg_temp.warm();
    IF (v_out ->> 'notForClient')::int <> 1 OR (v_out ->> 'warmed')::int <> 1
       OR (SELECT warmed_token FROM kept.asks WHERE user_id = v_user_b) IS NULL THEN
        RAISE EXCEPTION 'client B''s own choice was not followed: %', v_out;
    END IF;
    -- Turning A on again warms A at the next run, though nothing it reads changed.
    INSERT INTO kept.client_warm (client_id, question, warm) VALUES (v_a, 'DATA_QUALITY_DASHBOARD', TRUE);
    v_out := pg_temp.warm();
    IF (v_out ->> 'warmed')::int <> 1 OR (SELECT warmed_token FROM kept.asks WHERE user_id = v_user_a) IS NULL THEN
        RAISE EXCEPTION 'turning the page on for A did not warm it: %', v_out;
    END IF;
    RAISE NOTICE 'ok: each client''s own choice wins over the shared default';

    -- 13. Tenant admins choose; a client's members read their own client's list only.
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'kw-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active, is_tenant_admin) VALUES (v_admin, 'Admin', TRUE, TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, is_tenant_admin = TRUE;
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_list := public.client_warm_list(v_a);
    BEGIN
        PERFORM public.client_warm_list(v_b);
        RAISE EXCEPTION 'a member of A read B''s list';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        PERFORM public.set_client_warm(v_a, 'DATA_QUALITY_DASHBOARD', FALSE);
        RAISE EXCEPTION 'a client member changed the warm list';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    EXECUTE 'RESET ROLE';
    IF jsonb_array_length(v_list) <> (SELECT count(*) FROM kept.questions)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) r
                      WHERE r ->> 'question' = 'DATA_QUALITY_DASHBOARD' AND (r ->> 'clientWarm')::boolean AND (r ->> 'warm')::boolean
                        AND NOT (r ->> 'sharedWarm')::boolean AND (r ->> 'askedLastWeek')::int = 1) THEN
        RAISE EXCEPTION 'unexpected list: %', v_list;
    END IF;
    -- A tenant admin acts with a second factor.
    PERFORM pg_temp.sign_in(v_admin);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.set_client_warm(v_a, 'DATA_QUALITY_DASHBOARD', NULL);
    BEGIN
        PERFORM public.set_client_warm(v_a, 'OPERATIONS_BOOK', TRUE);
        RAISE EXCEPTION 'an app answer was turned on for background warming';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    EXECUTE 'RESET ROLE';
    IF EXISTS (SELECT 1 FROM kept.client_warm WHERE client_id = v_a) THEN RAISE EXCEPTION 'Follow shared did not clear A''s choice'; END IF;
    RAISE NOTICE 'ok: tenant admins choose, members read their own client''s list';
END $$;
ROLLBACK;
