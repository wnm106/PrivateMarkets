-- Rights for saved views, population filters and view scopes. Run by
-- scripts/db-tests/view-design-rights.ts inside a transaction that is rolled
-- back. See supabase/migrations/20270709100000_view_design_rights.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    PERFORM set_config('tenancy.identity', '', TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_designer UUID := gen_random_uuid();
    v_viewer_role UUID;
    v_designer_role UUID;
    v_domain TEXT;
    v_view UUID;
    v_filter UUID;
BEGIN
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types ORDER BY domain_code LIMIT 1;
    IF v_domain IS NULL THEN RAISE EXCEPTION 'metadata_register.domain_types is empty; apply the seed first'; END IF;
    SELECT id INTO v_viewer_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'VIEWER';
    SELECT id INTO v_designer_role FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'VIEW_DESIGNER';
    IF v_viewer_role IS NULL OR v_designer_role IS NULL THEN RAISE EXCEPTION 'VIEWER or VIEW_DESIGNER shared role is missing'; END IF;

    -- The catalog and the shared roles: Client Administrator and Configuration
    -- Administrator keep the design rights; View Designer gains them; Viewer does not.
    IF (SELECT count(*) FROM tenancy.permissions WHERE permission_code IN ('view.manage', 'view_scope.manage') AND area IS NOT NULL AND label IS NOT NULL) <> 2 THEN
        RAISE EXCEPTION 'view.manage and view_scope.manage are missing their catalog labels';
    END IF;
    IF (SELECT profile_kind FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'VIEW_DESIGNER') <> 'PROFILE' THEN
        RAISE EXCEPTION 'View Designer is not a shared PROFILE role';
    END IF;
    IF EXISTS (
        SELECT 1 FROM tenancy.roles r
        WHERE r.client_id IS NULL AND r.role_code IN ('CLIENT_ADMIN', 'CONFIG_ADMIN')
          AND (SELECT count(*) FROM tenancy.role_permissions rp JOIN tenancy.permissions p ON p.id = rp.permission_id
               WHERE rp.role_id = r.id AND p.permission_code IN ('view.manage', 'view_scope.manage')) <> 2
    ) THEN RAISE EXCEPTION 'Client Administrator or Configuration Admin lacks a view design right'; END IF;
    IF (SELECT count(*) FROM tenancy.role_permissions rp JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = v_designer_role AND p.permission_code IN ('entity.read', 'view.manage', 'view_scope.manage')) <> 3 THEN
        RAISE EXCEPTION 'View Designer lacks entity.read, view.manage or view_scope.manage';
    END IF;
    IF EXISTS (
        SELECT 1 FROM tenancy.role_permissions rp JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = v_viewer_role AND p.permission_code IN ('view.manage', 'view_scope.manage')
    ) THEN RAISE EXCEPTION 'Viewer holds a view design right'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'VDR_A', 'View design rights A');
    INSERT INTO auth.users (id, email) VALUES (v_viewer, 'vdr-viewer@example.test'), (v_designer, 'vdr-designer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_viewer, 'View designer test viewer', TRUE), (v_designer, 'View designer test designer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_viewer, TRUE), (v_a, v_designer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_viewer, v_viewer_role), (v_a, v_designer, v_designer_role);

    -- One saved view and one filter exist before the caller's writes are tried.
    INSERT INTO public.entity_views (client_id, domain_code, view_name, columns)
    VALUES (v_a, v_domain, 'Existing view', '[{"field":"entity_name"}]'::JSONB) RETURNING id INTO v_view;
    INSERT INTO public.population_filters (client_id, domain_code, filter_name, conditions)
    VALUES (v_a, v_domain, 'Existing filter', '[{"attributeCode":"X","operator":"equals","value":"1"}]'::JSONB) RETURNING id INTO v_filter;

    PERFORM set_config('test.vdr_client', v_a::TEXT, TRUE);
    PERFORM set_config('test.vdr_viewer', v_viewer::TEXT, TRUE);
    PERFORM set_config('test.vdr_designer', v_designer::TEXT, TRUE);
    PERFORM set_config('test.vdr_view', v_view::TEXT, TRUE);
    PERFORM set_config('test.vdr_filter', v_filter::TEXT, TRUE);
    PERFORM set_config('test.vdr_domain', v_domain, TRUE);
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
    v_a UUID := current_setting('test.vdr_client')::UUID;
    v_viewer UUID := current_setting('test.vdr_viewer')::UUID;
    v_designer UUID := current_setting('test.vdr_designer')::UUID;
    v_domain TEXT := current_setting('test.vdr_domain');
    v_view UUID := current_setting('test.vdr_view')::UUID;
    v_filter UUID := current_setting('test.vdr_filter')::UUID;
    v_n INT;
    v_failed BOOLEAN;
    v_new UUID;
BEGIN

    -- A Viewer can read the shared views and filters, but cannot create, change or delete them.
    PERFORM set_config('request.jwt.claim.sub', v_viewer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    SELECT count(*) INTO v_n FROM public.entity_views WHERE client_id = v_a;
    IF v_n <> 1 THEN RAISE EXCEPTION 'Viewer cannot read the client''s view'; END IF;
    SELECT count(*) INTO v_n FROM public.population_filters WHERE client_id = v_a;
    IF v_n <> 1 THEN RAISE EXCEPTION 'Viewer cannot read the client''s filter'; END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO public.entity_views (client_id, domain_code, view_name, columns) VALUES (v_a, v_domain, 'Viewer view', '[]'::JSONB);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'Viewer created a view'; END IF;
    WITH changed AS (UPDATE public.entity_views SET view_name = 'Viewer edit' WHERE id = v_view RETURNING id)
    SELECT count(*) INTO v_n FROM changed;
    IF v_n <> 0 THEN RAISE EXCEPTION 'Viewer changed a view'; END IF;
    WITH removed AS (DELETE FROM public.entity_views WHERE id = v_view RETURNING id)
    SELECT count(*) INTO v_n FROM removed;
    IF v_n <> 0 THEN RAISE EXCEPTION 'Viewer deleted a view'; END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO public.population_filters (client_id, domain_code, filter_name, conditions) VALUES (v_a, v_domain, 'Viewer filter', '[]'::JSONB);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'Viewer created a filter'; END IF;
    WITH changed AS (UPDATE public.population_filters SET filter_name = 'Viewer edit' WHERE id = v_filter RETURNING id)
    SELECT count(*) INTO v_n FROM changed;
    IF v_n <> 0 THEN RAISE EXCEPTION 'Viewer changed a filter'; END IF;
    IF tenancy.can_manage_view_scopes(v_a) THEN RAISE EXCEPTION 'Viewer can manage view scopes'; END IF;

    -- A View Designer can create, change and delete views, filters and view scopes.
    PERFORM set_config('request.jwt.claim.sub', v_designer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_designer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    INSERT INTO public.entity_views (client_id, domain_code, view_name, columns)
    VALUES (v_a, v_domain, 'Designer view', '[{"field":"entity_name"}]'::JSONB) RETURNING id INTO v_new;
    WITH changed AS (UPDATE public.entity_views SET description = 'Designed by the test' WHERE id = v_new RETURNING id)
    SELECT count(*) INTO v_n FROM changed;
    IF v_n <> 1 THEN RAISE EXCEPTION 'View Designer could not change its view'; END IF;
    WITH removed AS (DELETE FROM public.entity_views WHERE id = v_new RETURNING id)
    SELECT count(*) INTO v_n FROM removed;
    IF v_n <> 1 THEN RAISE EXCEPTION 'View Designer could not delete its view'; END IF;
    INSERT INTO public.population_filters (client_id, domain_code, filter_name, conditions)
    VALUES (v_a, v_domain, 'Designer filter', '[{"attributeCode":"X","operator":"equals","value":"1"}]'::JSONB) RETURNING id INTO v_new;
    WITH changed AS (UPDATE public.population_filters SET description = 'Designed by the test' WHERE id = v_new RETURNING id)
    SELECT count(*) INTO v_n FROM changed;
    IF v_n <> 1 THEN RAISE EXCEPTION 'View Designer could not change its filter'; END IF;
    IF NOT tenancy.can_manage_view_scopes(v_a) THEN RAISE EXCEPTION 'View Designer cannot manage view scopes'; END IF;
    INSERT INTO public.view_scopes (client_id, scope_code, scope_name) VALUES (v_a, 'DESIGNER_SCOPE', 'Designer scope') RETURNING id INTO v_new;
    WITH changed AS (UPDATE public.view_scopes SET scope_name = 'Designer scope changed' WHERE id = v_new RETURNING id)
    SELECT count(*) INTO v_n FROM changed;
    IF v_n <> 1 THEN RAISE EXCEPTION 'View Designer could not change a view scope'; END IF;
    WITH removed AS (DELETE FROM public.view_scopes WHERE id = v_new RETURNING id)
    SELECT count(*) INTO v_n FROM removed;
    IF v_n <> 1 THEN RAISE EXCEPTION 'View Designer could not delete a view scope'; END IF;

    -- Certifying a population still belongs to a platform tenant admin.
    v_failed := FALSE;
    BEGIN
        UPDATE public.population_filters SET certified_at = NOW() WHERE id = v_filter;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'View Designer certified a population'; END IF;
END $$;
ROLLBACK;
