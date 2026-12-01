-- A background job runs in its own client, whatever the person behind it has open.
-- Run by scripts/db-tests/job-client.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261201190000_jobs_run_in_their_own_client.sql.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_c UUID := gen_random_uuid();
    v_two UUID := gen_random_uuid();    -- a member of A and B
    v_admin UUID := gen_random_uuid();  -- a tenant admin, member of A, in support mode for C
    v_role_a UUID;
    v_role_b UUID;
    v_ids UUID[];
    v_failed BOOLEAN;
    v_text TEXT;
    v_json JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES
        (v_a, 'JC_A', 'Client A'), (v_b, 'JC_B', 'Client B'), (v_c, 'JC_C', 'Client C');
    INSERT INTO auth.users (id, email) VALUES (v_two, 'jc-two@example.test'), (v_admin, 'jc-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_two, 'Two clients', TRUE), (v_admin, 'Support admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_admin;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_two, TRUE), (v_b, v_two, TRUE), (v_a, v_admin, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'JC_READER', 'Reader') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'JC_READER', 'Reader') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM tenancy.permissions p CROSS JOIN (VALUES (v_role_a), (v_role_b)) AS r(id) WHERE p.permission_code = 'entity.read';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_two, v_role_a), (v_b, v_two, v_role_b), (v_a, v_admin, v_role_a);
    INSERT INTO tenancy.impersonation_sessions (admin_user_id, client_id, reason) VALUES (v_admin, v_c, 'db test');

    -- A person in two clients owns a job in each, and each reads only its own client.
    PERFORM ops.assume_user(v_two, v_a);
    SELECT array_agg(id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN RAISE EXCEPTION 'a job in A should see only A, saw %', v_ids; END IF;
    v_json := tenancy.surface_caller();
    IF (v_json ->> 'clientId')::UUID IS DISTINCT FROM v_a THEN RAISE EXCEPTION 'surface_caller in a job in A should be A, got %', v_json; END IF;
    PERFORM ops.assume_user(v_two, v_b);
    SELECT array_agg(id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF v_ids IS DISTINCT FROM ARRAY[v_b] THEN RAISE EXCEPTION 'a job in B should see only B, saw %', v_ids; END IF;
    v_text := public.workflow_worker_member(v_two, v_a, 'entity.read');
    IF v_text IS NOT NULL THEN RAISE EXCEPTION 'a workflow step in A for a person in two clients was refused: %', v_text; END IF;
    RAISE NOTICE 'ok: a person in two clients owns jobs in each';

    -- Not a member: refused.
    v_failed := FALSE;
    BEGIN PERFORM ops.assume_user(v_two, v_c);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a job ran in a client its owner is not in'; END IF;
    RAISE NOTICE 'ok: a job in a client the owner is not in is refused';

    -- A support session for C no longer stops the admin's own client's jobs.
    PERFORM ops.assume_user(v_admin, v_a);
    SELECT array_agg(id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF v_ids IS DISTINCT FROM ARRAY[v_a] THEN RAISE EXCEPTION 'the admin''s job in A should see only A, saw %', v_ids; END IF;
    IF tenancy.active_impersonation_client_id() IS NOT NULL THEN RAISE EXCEPTION 'a support session for C counted in a job for A'; END IF;
    IF tenancy.has_permission(v_c, 'entity.read') THEN RAISE EXCEPTION 'a job for A held permissions in C'; END IF;
    v_json := public.workflow_worker_person(v_admin, v_a, ARRAY['entity.read']);
    IF v_json ? 'problem' THEN RAISE EXCEPTION 'the admin''s workflow step in A was refused: %', v_json; END IF;
    RAISE NOTICE 'ok: support mode elsewhere does not stop a job in the admin''s own client';

    -- A job in the client being supported still runs, while the session lasts.
    PERFORM ops.assume_user(v_admin, v_c);
    SELECT array_agg(id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF v_ids IS DISTINCT FROM ARRAY[v_c] THEN RAISE EXCEPTION 'the admin''s job in C should see only C, saw %', v_ids; END IF;
    UPDATE tenancy.impersonation_sessions SET ended_at = NOW() WHERE admin_user_id = v_admin;
    v_failed := FALSE;
    BEGIN PERFORM ops.assume_user(v_admin, v_c);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a job ran in a supported client after support mode ended'; END IF;
    UPDATE tenancy.impersonation_sessions SET ended_at = NULL WHERE admin_user_id = v_admin;
    RAISE NOTICE 'ok: support mode counts for a job only in its own client, and only while it lasts';

    -- Interactive sessions ignore the pin, even when it is set.
    PERFORM set_config('app.job_client_id', v_a::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.sub', v_two::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_two, 'role', 'authenticated')::TEXT, TRUE);
    IF tenancy.job_client_id() IS NOT NULL THEN RAISE EXCEPTION 'the pin applied outside a server session'; END IF;
    SELECT array_agg(id ORDER BY id) INTO v_ids FROM tenancy.current_client_ids() AS id;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_a, v_b]) AS x) THEN
        RAISE EXCEPTION 'an interactive session in two clients should see both, saw %', v_ids;
    END IF;
    PERFORM set_config('request.jwt.claim.sub', v_admin::TEXT, TRUE);
    -- On screen a tenant admin needs a session with MFA.
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    IF tenancy.active_impersonation_client_id() IS DISTINCT FROM v_c THEN RAISE EXCEPTION 'support mode stopped working on screen'; END IF;
    RAISE NOTICE 'ok: interactive sessions are unchanged';
END;
$$;
ROLLBACK;
