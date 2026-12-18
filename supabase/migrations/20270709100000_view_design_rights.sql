-- Rights for designing saved views, population filters and view scopes.
--
-- Before this migration any member of a client could create, change or delete
-- its saved views and population filters (docs/SECURITY_REVAMP.md F1), and
-- only role.manage (essentially Client Admin) could define view scopes. Now:
--
--   view.manage        create, change and delete saved views and population
--                      filters (entity_views, population_filters).
--   view_scope.manage  define the client's view scopes and their role defaults;
--                      role.manage still works as before.
--
-- Shared profiles: Client Administrator and Configuration Admin get both; a
-- new View Designer profile gets entity.read, view.manage and view_scope.manage.
-- Certifying a population stays with a platform tenant admin (the trigger on
-- public.population_filters).
--
-- Reads stay open to every member of the client, so everyone can still open a
-- shared view or see the scopes in the top bar.

-- guard: data-migration the rights catalog is checked by policies and functions, so it ships with them.

INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('view.manage',       'Create, change and delete saved views and population filters'),
    ('view_scope.manage', 'Define the client''s view scopes and their role defaults')
ON CONFLICT (permission_code) DO NOTHING;

UPDATE tenancy.permissions p
SET area = v.area, label = v.label, sort_order = v.sort_order
FROM (VALUES
    ('view.manage',       'Workspace setup', 'Design views and filters', 930),
    ('view_scope.manage', 'Workspace setup', 'Manage view scopes',       940)
) AS v(code, area, label, sort_order)
WHERE p.permission_code = v.code;

-- A shared job profile for people whose job is building views, filters and scopes.
INSERT INTO tenancy.roles (client_id, role_code, role_name, description, is_system_role, profile_kind, sort_order)
VALUES (NULL, 'VIEW_DESIGNER', 'View Designer',
        'Designs saved views, population filters and view scopes: reads records, builds and saves views and filters, and defines view scopes.',
        TRUE, 'PROFILE', 25)
ON CONFLICT (role_code) WHERE client_id IS NULL DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
    ('CLIENT_ADMIN', 'view.manage'), ('CLIENT_ADMIN', 'view_scope.manage'),
    ('CONFIG_ADMIN', 'view.manage'), ('CONFIG_ADMIN', 'view_scope.manage'),
    ('VIEW_DESIGNER', 'entity.read'), ('VIEW_DESIGNER', 'view.manage'), ('VIEW_DESIGNER', 'view_scope.manage')
) AS g(role_code, permission_code)
JOIN tenancy.roles r ON r.role_code = g.role_code AND r.client_id IS NULL
JOIN tenancy.permissions p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;

-- View scopes: view_scope.manage, or role.manage as before, or platform staff.
CREATE OR REPLACE FUNCTION tenancy.can_manage_view_scopes(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.is_tenant_admin()
        OR tenancy.has_permission(p_client_id, 'view_scope.manage')
        OR tenancy.has_permission(p_client_id, 'role.manage');
$$;
COMMENT ON FUNCTION tenancy.can_manage_view_scopes(UUID) IS
    'Whether the caller may define a client''s view scopes and its roles'' defaults: view_scope.manage or role.manage in that client, or platform staff.';

-- Saved views: writes need view.manage. Reads remain open to client members.
DROP POLICY IF EXISTS entity_views_insert ON public.entity_views;
CREATE POLICY entity_views_insert ON public.entity_views
    FOR INSERT TO authenticated
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));
DROP POLICY IF EXISTS entity_views_update ON public.entity_views;
CREATE POLICY entity_views_update ON public.entity_views
    FOR UPDATE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'))
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));
DROP POLICY IF EXISTS entity_views_delete ON public.entity_views;
CREATE POLICY entity_views_delete ON public.entity_views
    FOR DELETE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));

-- Population filters: writes need view.manage. Reads and the certification
-- trigger stay as they are (certification is still tenant-admin only).
DROP POLICY IF EXISTS population_filters_insert ON public.population_filters;
CREATE POLICY population_filters_insert ON public.population_filters
    FOR INSERT TO authenticated
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));
DROP POLICY IF EXISTS population_filters_update ON public.population_filters;
CREATE POLICY population_filters_update ON public.population_filters
    FOR UPDATE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'))
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));
DROP POLICY IF EXISTS population_filters_delete ON public.population_filters;
CREATE POLICY population_filters_delete ON public.population_filters
    FOR DELETE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.has_permission(client_id, 'view.manage'));
