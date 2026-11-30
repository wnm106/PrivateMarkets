-- Record surfaces: who may set them, and which one applies to the caller.
-- Run by scripts/db-tests/record-surfaces.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261130180000_record_surfaces.sql.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_admin_a UUID := gen_random_uuid();
    v_reader_b UUID := gen_random_uuid();
    v_staff UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_failed BOOLEAN;
    v_got TEXT;
    v_n INTEGER;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'RS_A', 'Client A'), (v_b, 'RS_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES
        (v_admin_a, 'rs-a@example.test'), (v_reader_b, 'rs-b@example.test'), (v_staff, 'rs-staff@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_admin_a, 'Admin A', TRUE), (v_reader_b, 'Reader B', TRUE), (v_staff, 'Staff', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_staff;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin_a, TRUE), (v_b, v_reader_b, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'RS_ADMIN', 'Admin') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'RS_EDITOR', 'Editor') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT v_role_a, p.id FROM tenancy.permissions p WHERE p.permission_code IN ('role.manage', 'entity.read');
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT v_role_b, p.id FROM tenancy.permissions p WHERE p.permission_code IN ('entity.write', 'entity.read');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin_a, v_role_a), (v_b, v_reader_b, v_role_b);
    DELETE FROM public.record_surfaces;

    -- Platform staff set the default for every client.
    PERFORM set_config('request.jwt.claim.sub', v_staff::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    SET LOCAL ROLE authenticated;
    INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES
        (NULL, 'DEAL', 'Deal management', '/deals/{id}/allocation'),
        (NULL, 'FUND', 'Fund surface', '/funds/{id}/overview');
    RESET ROLE;
    RAISE NOTICE 'ok: platform staff set the default';

    -- An administrator of A sets A's own, and nothing else.
    PERFORM set_config('request.jwt.claim.sub', v_admin_a::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin_a, 'role', 'authenticated')::TEXT, TRUE);
    SET LOCAL ROLE authenticated;
    INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES
        (v_a, 'DEAL', 'Our deal view', '/experiences/OURS/{id}'),
        (v_a, 'FUND', NULL, NULL);
    v_failed := FALSE;
    BEGIN INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES (v_b, 'DEAL', 'x', '/x/{id}/y');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an administrator of A wrote a row for B'; END IF;
    v_failed := FALSE;
    BEGIN INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES (NULL, 'ISSUER', 'x', '/x/{id}/y');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client administrator wrote the default'; END IF;
    UPDATE public.record_surfaces SET surface_name = 'changed' WHERE client_id IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 0 THEN RAISE EXCEPTION 'a client administrator changed % default rows', v_n; END IF;

    -- A reads its own row over the default, and "the record page" removes the type.
    SELECT string_agg(domain_code || '=' || surface_name, ',' ORDER BY domain_code) INTO v_got FROM public.record_surfaces_effective();
    IF v_got IS DISTINCT FROM 'DEAL=Our deal view' THEN RAISE EXCEPTION 'client A got %', v_got; END IF;

    -- Addresses that leave the app or lose the record are refused.
    FOREACH v_got IN ARRAY ARRAY['https://example.com/{id}', '//example.com/{id}', '/\example.com/{id}', '/deals/allocation', '/deals/ {id}'] LOOP
        v_failed := FALSE;
        BEGIN INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES (v_a, 'ISSUER', 'x', v_got);
        EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
        IF NOT v_failed THEN RAISE EXCEPTION 'the address % was accepted', v_got; END IF;
    END LOOP;
    v_failed := FALSE;
    BEGIN INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES (v_a, 'ISSUER', ' ', '/x/{id}/y');
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a surface with no name was accepted'; END IF;
    RESET ROLE;
    RAISE NOTICE 'ok: a client administrator sets their own client only, and only addresses in the app';

    -- B has no row: it follows the default, cannot see A's, and an editor cannot set one.
    PERFORM set_config('request.jwt.claim.sub', v_reader_b::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_reader_b, 'role', 'authenticated')::TEXT, TRUE);
    SET LOCAL ROLE authenticated;
    SELECT string_agg(domain_code || '=' || surface_name, ',' ORDER BY domain_code) INTO v_got FROM public.record_surfaces_effective();
    IF v_got IS DISTINCT FROM 'DEAL=Deal management,FUND=Fund surface' THEN RAISE EXCEPTION 'client B got %', v_got; END IF;
    SELECT count(*) INTO v_n FROM public.record_surfaces WHERE client_id = v_a;
    IF v_n <> 0 THEN RAISE EXCEPTION 'client B read % rows of A', v_n; END IF;
    v_failed := FALSE;
    BEGIN INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url) VALUES (v_b, 'DEAL', 'x', '/x/{id}/y');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an editor without role.manage set a record surface'; END IF;
    RESET ROLE;
    RAISE NOTICE 'ok: a client without its own row follows the default, and an editor cannot change it';
END;
$$;
ROLLBACK;
