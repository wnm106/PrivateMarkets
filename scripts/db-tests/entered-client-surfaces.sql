-- The client a session entered decides its surfaces, its catalog and its names
-- (supabase/migrations/20270330100000_entered_client_sets_surfaces.sql).
-- Run by scripts/db-tests/entered-client-surfaces.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
--
-- A tenant admin and a plain user, each a member of a full-catalog client and of a
-- curated client that has one surface:
--   * entered in the curated client, surface_caller names that client, the catalog is
--     restricted to its grants, and names are read as that client's;
--   * entered in the full-catalog client, the catalog is open;
--   * with no entered client (server code), the admin keeps the whole catalog.
BEGIN;

DO $$
DECLARE
    v_full UUID := gen_random_uuid();
    v_curated UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_who UUID;
    v_session_full UUID;
    v_session_curated UUID;
    v_caller JSONB;
    v_scope JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name, curated_modules) VALUES
        (v_full, 'EC_FULL', 'Entered client full', FALSE),
        (v_curated, 'EC_CURATED', 'Entered client curated', TRUE);
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'ec-admin@example.test'), (v_user, 'ec-user@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE), (v_user, 'User', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_admin;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_full, v_admin, TRUE), (v_curated, v_admin, TRUE), (v_full, v_user, TRUE), (v_curated, v_user, TRUE);
    INSERT INTO tenancy.client_module_grants (client_id, kind, code) VALUES (v_curated, 'surface', 'ec-only');

    FOREACH v_who IN ARRAY ARRAY[v_admin, v_user] LOOP
        v_session_full := gen_random_uuid();
        v_session_curated := gen_random_uuid();
        INSERT INTO tenancy.session_clients (session_id, user_id, client_id) VALUES
            (v_session_full, v_who, v_full), (v_session_curated, v_who, v_curated);

        -- Entered the curated client.
        PERFORM set_config('request.jwt.claim.sub', v_who::TEXT, TRUE);
        PERFORM set_config('request.jwt.claims', jsonb_build_object(
            'sub', v_who, 'role', 'authenticated', 'aal', 'aal2', 'session_id', v_session_curated)::TEXT, TRUE);
        v_caller := tenancy.surface_caller();
        v_scope := tenancy.module_scope();
        IF v_caller ->> 'clientCode' IS DISTINCT FROM 'EC_CURATED' THEN
            RAISE EXCEPTION 'Entered curated client: surface_caller named %, expected EC_CURATED', v_caller ->> 'clientCode';
        END IF;
        IF NOT tenancy.catalog_restricted() OR v_scope -> 'surfaces' IS DISTINCT FROM '["ec-only"]'::jsonb THEN
            RAISE EXCEPTION 'Entered curated client: the catalog was not restricted to its grants (%)', v_scope;
        END IF;
        IF tenancy.presentation_client_id() IS DISTINCT FROM v_curated THEN
            RAISE EXCEPTION 'Entered curated client: names were not read as that client''s';
        END IF;

        -- Entered the full-catalog client.
        PERFORM set_config('request.jwt.claims', jsonb_build_object(
            'sub', v_who, 'role', 'authenticated', 'aal', 'aal2', 'session_id', v_session_full)::TEXT, TRUE);
        IF tenancy.surface_caller() ->> 'clientCode' IS DISTINCT FROM 'EC_FULL' THEN
            RAISE EXCEPTION 'Entered full client: surface_caller named %', tenancy.surface_caller() ->> 'clientCode';
        END IF;
        IF tenancy.catalog_restricted() THEN
            RAISE EXCEPTION 'Entered full client: the catalog was restricted';
        END IF;
    END LOOP;

    -- The admin with no session id (server code) keeps the whole catalog and shared names.
    PERFORM set_config('request.jwt.claim.sub', v_admin::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    IF tenancy.catalog_restricted() OR tenancy.presentation_client_id() IS NOT NULL THEN
        RAISE EXCEPTION 'Admin outside any client: expected the whole catalog and shared names';
    END IF;

    RAISE NOTICE 'Entered client surfaces: every check passed.';
END $$;

ROLLBACK;
