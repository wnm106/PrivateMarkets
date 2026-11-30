-- Record surfaces: the surface an entity type's records open on, per client.
--
-- A record's address (/deals/<id>) showed the record's own page. A client can now name a
-- surface for an entity type: a button label and the surface's address, with {id} where the
-- record's id goes. The record's address then opens that surface, and the record stays one
-- click away (?view=record).
--
-- A row with client_id NULL is the default for every client. A client's own row replaces it;
-- a client's row with no address keeps that client's records on the record page even when a
-- default exists. Which row applies to the caller is decided in one place,
-- public.record_surfaces_effective().
--
-- Rows are written by platform staff, and by a client's administrators (role.manage) for
-- their own client.
--
-- Safe to run again.

CREATE TABLE IF NOT EXISTS public.record_surfaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain_code VARCHAR(50) NOT NULL,
    surface_name VARCHAR(40),
    surface_url VARCHAR(300),
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT record_surfaces_one_per_type UNIQUE NULLS NOT DISTINCT (client_id, domain_code),
    -- Either a named surface, or (for a client only) "open on the record".
    CONSTRAINT record_surfaces_named CHECK (
        (surface_url IS NULL AND surface_name IS NULL AND client_id IS NOT NULL)
        OR (surface_url IS NOT NULL AND btrim(coalesce(surface_name, '')) <> '')
    ),
    -- A page of this app that names the record: never another site.
    CONSTRAINT record_surfaces_address CHECK (
        surface_url IS NULL
        OR (surface_url ~ '^/[^/]' AND surface_url !~ '[[:space:]\\#]' AND position('{id}' IN surface_url) > 0)
    )
);

COMMENT ON TABLE public.record_surfaces IS
    'The surface an entity type''s records open on. client_id NULL is the default; a client''s row replaces it, and one with no surface_url keeps that client on the record page.';
COMMENT ON COLUMN public.record_surfaces.surface_url IS
    'Address in this app with {id} where the record''s id goes, such as /deals/{id}/allocation.';

ALTER TABLE public.record_surfaces ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION tenancy.can_manage_record_surfaces(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN tenancy.is_tenant_admin()
             AND tenancy.active_impersonation_client_id() IS NULL THEN TRUE
        WHEN p_client_id IS NULL THEN FALSE
        ELSE tenancy.has_permission(p_client_id, 'role.manage')
             AND p_client_id IN (SELECT tenancy.current_client_ids())
    END;
$$;
COMMENT ON FUNCTION tenancy.can_manage_record_surfaces(UUID) IS
    'Platform staff outside support mode may set any record surface, the default included; otherwise role.manage in a current client, for that client only.';
REVOKE ALL ON FUNCTION tenancy.can_manage_record_surfaces(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.can_manage_record_surfaces(UUID) TO authenticated;

DROP POLICY IF EXISTS record_surfaces_select ON public.record_surfaces;
CREATE POLICY record_surfaces_select ON public.record_surfaces
    FOR SELECT TO authenticated
    USING (tenancy.schema_row_visible(client_id));

DROP POLICY IF EXISTS record_surfaces_insert ON public.record_surfaces;
CREATE POLICY record_surfaces_insert ON public.record_surfaces
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.can_manage_record_surfaces(client_id));

DROP POLICY IF EXISTS record_surfaces_update ON public.record_surfaces;
CREATE POLICY record_surfaces_update ON public.record_surfaces
    FOR UPDATE TO authenticated
    USING (tenancy.can_manage_record_surfaces(client_id))
    WITH CHECK (tenancy.can_manage_record_surfaces(client_id));

DROP POLICY IF EXISTS record_surfaces_delete ON public.record_surfaces;
CREATE POLICY record_surfaces_delete ON public.record_surfaces
    FOR DELETE TO authenticated
    USING (tenancy.can_manage_record_surfaces(client_id));

REVOKE ALL ON public.record_surfaces FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.record_surfaces TO authenticated;
GRANT ALL ON public.record_surfaces TO service_role;

-- The surfaces that apply to the caller: for the one client they work in (the simulated
-- client, or their only membership) its own row, else the default. Someone in several
-- clients, or in none, gets the defaults. Row-level security still applies.
CREATE OR REPLACE FUNCTION public.record_surfaces_effective()
RETURNS TABLE (domain_code TEXT, surface_name TEXT, surface_url TEXT)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, tenancy, pg_temp
AS $$
    WITH working AS (
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(c.id))[1] END AS client_id
        FROM tenancy.current_client_ids() AS c(id)
    ),
    applied AS (
        SELECT DISTINCT ON (r.domain_code) r.domain_code, r.surface_name, r.surface_url
        FROM public.record_surfaces AS r
        CROSS JOIN working AS w
        WHERE r.client_id IS NULL OR r.client_id = w.client_id
        ORDER BY r.domain_code, r.client_id NULLS LAST
    )
    SELECT a.domain_code::TEXT, a.surface_name::TEXT, a.surface_url::TEXT
    FROM applied AS a
    WHERE a.surface_url IS NOT NULL;
$$;
COMMENT ON FUNCTION public.record_surfaces_effective() IS
    'For each entity type, the surface the caller''s records open on. Types that open on the record are left out.';
REVOKE ALL ON FUNCTION public.record_surfaces_effective() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_surfaces_effective() TO authenticated;
