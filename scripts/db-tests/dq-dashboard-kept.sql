-- The Data quality dashboard kept for a minute per caller scope
-- (supabase/migrations/20270101130000_dq_dashboard_minute_cache.sql).
-- Run by scripts/db-tests/dq-dashboard-kept.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a kept answer equals the live one; a caller in another client never gets
-- another client's kept answer; a second ask within the minute reads the kept answer;
-- a past Knowledge date and a keep of 0 seconds are answered live.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT END, TRUE);
END $$;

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

    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_kept := public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    v_live := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'the kept answer differs from the live one for A'; END IF;
    RAISE NOTICE 'ok: a kept answer equals the live one';

    PERFORM pg_temp.sign_in(v_user_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_kept := public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    v_live := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF v_kept IS DISTINCT FROM v_live THEN RAISE EXCEPTION 'B was given an answer that is not B''s own: %', v_kept -> 'summary'; END IF;
    IF (SELECT count(*) FROM data_quality.dashboard_kept) <> 2 THEN RAISE EXCEPTION 'A and B should each have their own kept answer'; END IF;
    RAISE NOTICE 'ok: a caller in another client gets its own answer';

    -- Within the minute, the kept answer is read: a changed row there is what comes back.
    UPDATE data_quality.dashboard_kept SET result = result || '{"kept_marker": true}'::jsonb;
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_kept := public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF NOT COALESCE((v_kept ->> 'kept_marker')::boolean, false) THEN RAISE EXCEPTION 'a second ask within the minute did not read the kept answer'; END IF;
    RAISE NOTICE 'ok: a second ask within the minute reads the kept answer';

    -- Older than the keep: asked again.
    UPDATE data_quality.dashboard_kept SET computed_at = clock_timestamp() - interval '2 minutes';
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_kept := public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF v_kept ? 'kept_marker' THEN RAISE EXCEPTION 'an answer older than the keep was used'; END IF;
    RAISE NOTICE 'ok: an answer older than a minute is worked out again';

    -- A past Knowledge date, and a keep of 0, are answered live and kept nowhere.
    SELECT count(*) INTO v_rows FROM data_quality.dashboard_kept;
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.data_quality_dashboard_kept(v_domain, CURRENT_DATE, CURRENT_DATE, now() - interval '1 day', NULL, ARRAY[]::text[], false);
    PERFORM set_config('data_quality.dashboard_keep_seconds', '0', TRUE);
    PERFORM public.data_quality_dashboard_kept(NULL, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    EXECUTE 'RESET ROLE';
    IF (SELECT count(*) FROM data_quality.dashboard_kept) <> v_rows THEN RAISE EXCEPTION 'a live-only ask was kept'; END IF;
    RAISE NOTICE 'ok: a past Knowledge date and a keep of 0 are answered live';

    -- Nobody but the function reads the kept answers.
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
        PERFORM 1 FROM data_quality.dashboard_kept;
        RAISE EXCEPTION 'a signed-in caller could read data_quality.dashboard_kept';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: the kept answers are not readable directly';
END $$;
ROLLBACK;
