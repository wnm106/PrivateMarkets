-- Record experiences are client data: a client's people design their own, see
-- only their own and the shared ones, and never write a shared one or another
-- client's. Run by scripts/db-tests/experience-client-scope.ts against a
-- database built from supabase/migrations. Everything is rolled back; any failed
-- check raises. See supabase/migrations/20261201150000_record_experiences_client_writes.sql.
BEGIN;
DO $$
DECLARE
    v_home UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_writer UUID := gen_random_uuid();
    v_reader UUID := gen_random_uuid();
    v_outsider UUID := gen_random_uuid();
    v_staff UUID := gen_random_uuid();
    v_role UUID;
    v_read_role UUID;
    v_other_role UUID;
    v_anchor TEXT;
    v_count INT;
    v_failed BOOLEAN;
BEGIN
    SELECT domain_code INTO v_anchor FROM metadata_register.domain_types WHERE client_id IS NULL AND is_active ORDER BY domain_code LIMIT 1;
    IF v_anchor IS NULL THEN RAISE EXCEPTION 'setup: no shared entity type'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES
        (v_home, 'XP_HOME', 'Experience home'),
        (v_other, 'XP_OTHER', 'Experience other');
    INSERT INTO auth.users (id, email) VALUES
        (v_writer, 'writer@example.test'), (v_reader, 'reader@example.test'),
        (v_outsider, 'outsider@example.test'), (v_staff, 'staff@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active, is_tenant_admin) VALUES
        (v_writer, 'Writer', TRUE, FALSE), (v_reader, 'Reader', TRUE, FALSE),
        (v_outsider, 'Outsider', TRUE, FALSE), (v_staff, 'Staff', TRUE, TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, is_tenant_admin = EXCLUDED.is_tenant_admin;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_home, v_writer, TRUE), (v_home, v_reader, TRUE), (v_other, v_outsider, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_home, 'XP_WRITER', 'Writer') RETURNING id INTO v_role;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_role, id FROM tenancy.permissions WHERE permission_code IN ('entity.read', 'entity.write');
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_home, 'XP_READER', 'Reader') RETURNING id INTO v_read_role;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_read_role, id FROM tenancy.permissions WHERE permission_code = 'entity.read';
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_other, 'XP_OTHER_WRITER', 'Writer') RETURNING id INTO v_other_role;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_other_role, id FROM tenancy.permissions WHERE permission_code IN ('entity.read', 'entity.write');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES
        (v_home, v_writer, v_role), (v_home, v_reader, v_read_role), (v_other, v_outsider, v_other_role);

    -- An entity type that belongs to the other client.
    INSERT INTO metadata_register.domain_types (domain_code, domain_name, client_id, is_active)
        VALUES ('XP_OTHER_TYPE', 'Other client type', v_other, TRUE);

    -- A writer of the home client.
    PERFORM set_config('request.jwt.claim.sub', v_writer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_writer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';

    INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, sections, client_id, is_default)
        VALUES ('XP_HOME_VIEW', 'Home view', v_anchor, '[{"key":"main","title":"Main","kind":"FORM","placement":"CANVAS"}]', v_home, TRUE);
    RAISE NOTICE 'ok: a client writer saves an experience for their client, as its default beside the shared one';

    v_failed := FALSE;
    BEGIN
        INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
            VALUES ('XP_HOME_VIEW_2', 'Second default', v_anchor, v_home);
        UPDATE public.record_experiences SET is_default = TRUE WHERE experience_code = 'XP_HOME_VIEW_2';
    EXCEPTION WHEN unique_violation THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client had two defaults for one entity type'; END IF;
    RAISE NOTICE 'ok: one default per entity type for each client';

    v_failed := FALSE;
    BEGIN
        INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
            VALUES ('XP_SHARED_BY_CLIENT', 'Shared by a client', v_anchor, NULL);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client writer saved a shared experience'; END IF;

    v_failed := FALSE;
    BEGIN
        INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
            VALUES ('XP_FOR_OTHER', 'For the other client', v_anchor, v_other);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client writer saved an experience for another client'; END IF;

    UPDATE public.record_experiences SET experience_name = 'Changed by a client' WHERE client_id IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 0 THEN RAISE EXCEPTION 'a client writer changed % shared experiences', v_count; END IF;
    RAISE NOTICE 'ok: a client writer cannot save a shared experience, another client''s, or change a shared one';

    v_failed := FALSE;
    BEGIN
        INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
            VALUES ('XP_ON_OTHER_TYPE', 'On another client''s type', 'XP_OTHER_TYPE', v_home);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an experience anchored on another client''s entity type'; END IF;
    RAISE NOTICE 'ok: an experience cannot open on another client''s entity type';

    -- A reader of the same client sees it but cannot change it.
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_reader::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_reader, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    IF NOT EXISTS (SELECT 1 FROM public.record_experiences WHERE experience_code = 'XP_HOME_VIEW') THEN RAISE EXCEPTION 'a reader of the client cannot see its experience'; END IF;
    UPDATE public.record_experiences SET experience_name = 'Changed by a reader' WHERE experience_code = 'XP_HOME_VIEW';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 0 THEN RAISE EXCEPTION 'a reader without entity.write changed an experience'; END IF;
    RAISE NOTICE 'ok: a reader sees the client''s experience and cannot change it';

    -- Someone in another client neither sees nor changes it.
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_outsider::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_outsider, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    IF EXISTS (SELECT 1 FROM public.record_experiences WHERE experience_code = 'XP_HOME_VIEW') THEN RAISE EXCEPTION 'another client saw the experience'; END IF;
    DELETE FROM public.record_experiences WHERE experience_code = 'XP_HOME_VIEW';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 0 THEN RAISE EXCEPTION 'another client deleted the experience'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.record_experiences WHERE client_id IS NULL) THEN RAISE EXCEPTION 'another client cannot see the shared experiences'; END IF;
    RAISE NOTICE 'ok: another client sees the shared experiences and not this one';

    -- Staff outside support mode save a shared one.
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_staff::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
        VALUES ('XP_SHARED_BY_STAFF', 'Shared by staff', v_anchor, NULL);
    RAISE NOTICE 'ok: staff save a shared experience';

    -- Staff simulating the other client write only that client's.
    EXECUTE 'RESET ROLE';
    INSERT INTO tenancy.impersonation_sessions (admin_user_id, client_id, expires_at) VALUES (v_staff, v_other, NOW() + INTERVAL '1 hour');
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_failed := FALSE;
    BEGIN
        INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
            VALUES ('XP_SHARED_WHILE_SIMULATING', 'Shared while simulating', v_anchor, NULL);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'staff simulating a client saved a shared experience'; END IF;
    INSERT INTO public.record_experiences (experience_code, experience_name, anchor_domain_code, client_id)
        VALUES ('XP_OTHER_VIEW', 'Other view', 'XP_OTHER_TYPE', v_other);
    RAISE NOTICE 'ok: staff simulating a client write that client''s experiences only';
    EXECUTE 'RESET ROLE';
END;
$$;
ROLLBACK;
