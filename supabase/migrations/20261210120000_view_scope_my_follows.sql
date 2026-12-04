-- View scopes: My Follows, a scope every person has without anyone defining it.
--
-- A defined scope narrows each entity type to a certified population. My
-- Follows narrows each entity type to the records the person follows
-- (ops.assistant_follows), worked out again on every request, so following or
-- unfollowing a record changes the lists at once:
--
--   * a record they follow;
--   * a record under one they follow "with the records under it"
--     (include_children), reached the way the digest and the universe reach
--     it: ops.responsibility_lineage walking down (a fund's positions);
--   * only records they may read, in the client they work in.
--
-- A type they follow no record of is not narrowed, as a defined scope leaves
-- alone a type it has no population for. Following feeds or kinds of change
-- narrows nothing.
--
-- It is picked like any scope: this visit's pick is MY_FOLLOWS (the
-- X-View-Scope header), and a person can star it as their favorite
-- (view_scope_choices.system_scope). Role defaults still name defined scopes
-- only.
--
-- The answer of view_scope_for_caller carries it as one scope with id
-- MY_FOLLOWS and "system": true, whose populations list the followed record
-- ids of each entity type ("entityIds") in place of conditions. The API
-- narrows a record list to those ids with public.entity_master_among, and a
-- grid with a key filter on entity_id (docs/VIEW_SCOPES.md).
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- The favorite can be a system scope
-- ---------------------------------------------------------------------------

ALTER TABLE public.view_scope_choices ADD COLUMN IF NOT EXISTS system_scope VARCHAR(20);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'view_scope_choices_system_scope') THEN
        ALTER TABLE public.view_scope_choices
            ADD CONSTRAINT view_scope_choices_system_scope
            CHECK (system_scope IS NULL OR (system_scope IN ('MY_FOLLOWS') AND scope_id IS NULL));
    END IF;
END $$;

COMMENT ON COLUMN public.view_scope_choices.system_scope IS
    'A favorite that is a scope the app provides rather than one a client defines: MY_FOLLOWS (the records the person follows). Set only with no scope_id.';
COMMENT ON TABLE public.view_scope_choices IS
    'A person''s favorite view scope in a client, starred in the top bar: a scope (scope_id), a system scope (system_scope), or every record (neither). No row means no favorite (their roles'' defaults apply).';

-- ---------------------------------------------------------------------------
-- The records a person follows
-- ---------------------------------------------------------------------------

-- The records the caller follows in a client, and the records under each one
-- followed with the records under it, that the caller may read. Each with its
-- entity type.
--
-- The records are gathered first and checked for access after. Checked in one
-- query, the planner ran has_entity_access over every record of the client
-- (about 8s signed in on 2026-12-03); gathered first, the check is one
-- client-wide read when no entity grants exist (tenancy.readable_entity_ids),
-- and a check per gathered record when they do.
CREATE OR REPLACE FUNCTION public.followed_entity_ids(p_client_id UUID)
RETURNS TABLE (entity_id UUID, domain_code TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ops, tenancy, entity_instances, pg_temp
AS $$
DECLARE
    v_ids UUID[];
    v_domains TEXT[];
BEGIN
    IF auth.uid() IS NULL OR p_client_id IS NULL OR NOT (p_client_id IN (SELECT tenancy.current_client_ids())) THEN
        RETURN;
    END IF;

    WITH roots AS (
        SELECT me.id, me.domain_code::text AS domain_code, f.include_children
        FROM ops.assistant_follows AS f
        JOIN entity_instances.master_entities AS me ON me.id = f.subject_id AND me.client_id = f.client_id
        WHERE f.user_id = auth.uid()
          AND f.client_id = p_client_id
          AND f.subject_type = 'ENTITY'
    ),
    starts AS (
        SELECT array_agg(r.id) AS ids, array_agg(r.domain_code) AS domains
        FROM roots AS r
        WHERE r.include_children
    ),
    reached AS (
        SELECT r.id FROM roots AS r
        UNION
        SELECT l.entity_id
        FROM starts AS s
        CROSS JOIN LATERAL ops.responsibility_lineage(s.ids, s.domains, TRUE) AS l
        WHERE s.ids IS NOT NULL
    )
    SELECT array_agg(me.id), array_agg(me.domain_code::text)
      INTO v_ids, v_domains
    FROM reached AS x
    JOIN entity_instances.master_entities AS me ON me.id = x.id
    WHERE me.client_id = p_client_id;

    IF v_ids IS NULL THEN
        RETURN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM tenancy.entity_grants) THEN
        RETURN QUERY
            SELECT u.id, u.dom
            FROM unnest(v_ids, v_domains) AS u (id, dom)
            WHERE u.id IN (SELECT tenancy.readable_entity_ids());
    ELSE
        RETURN QUERY
            SELECT u.id, u.dom
            FROM unnest(v_ids, v_domains) AS u (id, dom)
            WHERE tenancy.has_entity_access(u.id, 'READ');
    END IF;
END;
$$;
COMMENT ON FUNCTION public.followed_entity_ids(UUID) IS
    'The records the caller follows in a client, with the records under those followed with the records under them, that the caller may read. What the My Follows view scope narrows lists to.';

-- The record list of an entity type kept to the records named. Read under the
-- caller's own row security, filtered, ordered and paged by the API as it does
-- entity_master. The ids travel in the request body, not the URL.
CREATE OR REPLACE FUNCTION public.entity_master_among(p_domain_code TEXT, p_entity_ids UUID[])
RETURNS SETOF public.entity_master
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT em.*
    FROM public.entity_master AS em
    WHERE em.domain_code = p_domain_code
      AND em.entity_id = ANY (COALESCE(p_entity_ids, ARRAY[]::UUID[]));
$$;
COMMENT ON FUNCTION public.entity_master_among(TEXT, UUID[]) IS
    'The record list of an entity type kept to the records named, under the caller''s row security. How the My Follows view scope narrows a list.';

-- ---------------------------------------------------------------------------
-- The caller's scope, with My Follows
-- ---------------------------------------------------------------------------

-- As in 20261202150000_view_scope_favorites.sql, with My Follows as a pick
-- (p_pick MY_FOLLOWS) and as a favorite (system_scope). The order is unchanged:
-- this visit's pick, else the favorite, else the roles' defaults, else every
-- record. The favorite now also says its systemScope.
CREATE OR REPLACE FUNCTION public.view_scope_for_caller(p_pick TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_client UUID := tenancy.active_impersonation_client_id();
    v_user UUID := auth.uid();
    v_favorite RECORD;
    v_favorite_json JSONB := NULL;
    v_pick UUID := NULL;
    v_source TEXT := 'NONE';
    v_ids UUID[] := ARRAY[]::UUID[];
    v_every BOOLEAN := FALSE;
    v_follows BOOLEAN := FALSE;
BEGIN
    IF v_client IS NULL AND v_user IS NOT NULL THEN
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(c))[1] END INTO v_client
        FROM tenancy.current_client_ids() AS c;
    END IF;
    IF v_client IS NULL OR v_user IS NULL THEN
        RETURN jsonb_build_object('clientId', v_client, 'source', 'NONE', 'everyRecord', TRUE,
                                  'favorite', NULL, 'scopes', '[]'::jsonb);
    END IF;

    SELECT c.scope_id, c.system_scope, TRUE AS found INTO v_favorite
    FROM public.view_scope_choices c
    WHERE c.client_id = v_client AND c.user_id = v_user;
    IF COALESCE(v_favorite.found, FALSE) THEN
        v_favorite_json := jsonb_build_object(
            'scopeId', v_favorite.scope_id,
            'systemScope', v_favorite.system_scope,
            'everyRecord', v_favorite.scope_id IS NULL AND v_favorite.system_scope IS NULL);
    END IF;

    -- This visit's pick: ALL, MY_FOLLOWS, or an active scope of this client.
    IF upper(btrim(COALESCE(p_pick, ''))) = 'ALL' THEN
        v_source := 'PICK';
        v_every := TRUE;
    ELSIF upper(btrim(COALESCE(p_pick, ''))) = 'MY_FOLLOWS' THEN
        v_source := 'PICK';
        v_follows := TRUE;
    ELSIF p_pick ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        SELECT s.id INTO v_pick
        FROM public.view_scopes s
        WHERE s.id = p_pick::uuid AND s.client_id = v_client AND s.is_active;
        IF v_pick IS NOT NULL THEN
            v_source := 'PICK';
            v_ids := ARRAY[v_pick];
        END IF;
    END IF;

    IF v_source = 'NONE' AND COALESCE(v_favorite.found, FALSE) THEN
        v_source := 'FAVORITE';
        IF v_favorite.system_scope = 'MY_FOLLOWS' THEN
            v_follows := TRUE;
        ELSIF v_favorite.scope_id IS NULL THEN
            v_every := TRUE;
        ELSE
            v_ids := ARRAY[v_favorite.scope_id];
        END IF;
    END IF;

    IF v_follows THEN
        RETURN jsonb_build_object(
            'clientId', v_client,
            'source', v_source,
            'everyRecord', FALSE,
            'favorite', v_favorite_json,
            'scopes', jsonb_build_array(jsonb_build_object(
                'id', 'MY_FOLLOWS',
                'scopeCode', 'MY_FOLLOWS',
                'scopeName', 'My Follows',
                'system', TRUE,
                'populations', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'domainCode', f.domain_code,
                        'filterId', '',
                        'filterName', 'Records you follow',
                        'populationCode', NULL,
                        'certified', TRUE,
                        'conditions', '[]'::jsonb,
                        'entityIds', f.ids
                    ) ORDER BY f.domain_code)
                    FROM (
                        SELECT x.domain_code, jsonb_agg(x.entity_id ORDER BY x.entity_id) AS ids
                        FROM public.followed_entity_ids(v_client) AS x
                        GROUP BY x.domain_code
                    ) AS f
                ), '[]'::jsonb)
            ))
        );
    END IF;

    IF v_source = 'NONE' THEN
        SELECT bool_or(d.scope_id IS NULL), COALESCE(array_agg(DISTINCT d.scope_id) FILTER (WHERE d.scope_id IS NOT NULL), ARRAY[]::UUID[])
          INTO v_every, v_ids
        FROM public.view_scope_role_defaults d
        JOIN tenancy.user_roles ur ON ur.role_id = d.role_id AND ur.client_id = d.client_id
        WHERE d.client_id = v_client AND ur.user_id = v_user;
        IF v_every IS NOT NULL THEN
            v_source := 'ROLE';
        END IF;
        v_every := COALESCE(v_every, FALSE);
    END IF;

    IF v_every OR cardinality(v_ids) = 0 THEN
        RETURN jsonb_build_object('clientId', v_client, 'source', v_source, 'everyRecord', TRUE,
                                  'favorite', v_favorite_json, 'scopes', '[]'::jsonb);
    END IF;

    RETURN jsonb_build_object(
        'clientId', v_client,
        'source', v_source,
        'everyRecord', FALSE,
        'favorite', v_favorite_json,
        'scopes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', s.id,
                'scopeCode', s.scope_code,
                'scopeName', s.scope_name,
                'populations', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'domainCode', p.domain_code,
                        'filterId', f.id,
                        'filterName', f.filter_name,
                        'populationCode', f.population_code,
                        'certified', f.certified_at IS NOT NULL,
                        'conditions', f.conditions
                    ) ORDER BY p.domain_code)
                    FROM public.view_scope_populations p
                    JOIN public.population_filters f ON f.id = p.filter_id
                    WHERE p.scope_id = s.id
                ), '[]'::jsonb)
            ) ORDER BY s.display_order, s.scope_name)
            FROM public.view_scopes s
            WHERE s.id = ANY (v_ids) AND s.is_active
        ), '[]'::jsonb)
    );
END;
$$;
COMMENT ON FUNCTION public.view_scope_for_caller(TEXT) IS
    'The view scope narrowing the caller''s lists in the client they work in: this visit''s pick (p_pick: a scope id, ALL or MY_FOLLOWS), else their favorite, else their roles'' defaults. My Follows lists the followed record ids of each entity type. Also returns the favorite. Read under the caller''s own row security.';

REVOKE ALL ON FUNCTION public.followed_entity_ids(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.followed_entity_ids(UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.entity_master_among(TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entity_master_among(TEXT, UUID[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.view_scope_for_caller(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.view_scope_for_caller(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
