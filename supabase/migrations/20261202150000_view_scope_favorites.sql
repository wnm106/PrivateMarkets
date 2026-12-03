-- View scopes: a person's favorite, and a pick that lasts one visit.
--
-- Before: a pick in the top bar was saved and held until it was changed, and
-- "My default" went back to the roles' defaults. Now:
--
--   * A person stars one scope (or Every record) as their favorite. It is
--     saved in view_scope_choices, the table that held the saved pick, and
--     holds until they unstar it.
--   * Picking another scope in the top bar changes their lists for this visit
--     only. The app holds the pick in memory and sends it with each request
--     (the X-View-Scope header); nothing is saved. A clean load of the app
--     starts again on the favorite.
--
-- The scope in force is therefore, in order:
--   PICK      this visit's pick (p_pick: a scope id, or ALL for every record)
--   FAVORITE  the person's starred favorite
--   ROLE      their roles' defaults (view_scope_role_defaults, unchanged)
--   NONE      every record
--
-- A pick that names no active scope of the client is ignored, as if no pick
-- were made. The answer also says what the favorite is, so the top bar can
-- show the star.

COMMENT ON TABLE public.view_scope_choices IS
    'A person''s favorite view scope in a client, starred in the top bar. No scope means every record; no row means no favorite (their roles'' defaults apply).';

DROP FUNCTION IF EXISTS public.view_scope_for_caller();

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
BEGIN
    IF v_client IS NULL AND v_user IS NOT NULL THEN
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(c))[1] END INTO v_client
        FROM tenancy.current_client_ids() AS c;
    END IF;
    IF v_client IS NULL OR v_user IS NULL THEN
        RETURN jsonb_build_object('clientId', v_client, 'source', 'NONE', 'everyRecord', TRUE,
                                  'favorite', NULL, 'scopes', '[]'::jsonb);
    END IF;

    SELECT c.scope_id, TRUE AS found INTO v_favorite
    FROM public.view_scope_choices c
    WHERE c.client_id = v_client AND c.user_id = v_user;
    IF COALESCE(v_favorite.found, FALSE) THEN
        v_favorite_json := jsonb_build_object('scopeId', v_favorite.scope_id, 'everyRecord', v_favorite.scope_id IS NULL);
    END IF;

    -- This visit's pick: ALL, or an active scope of this client.
    IF upper(btrim(COALESCE(p_pick, ''))) = 'ALL' THEN
        v_source := 'PICK';
        v_every := TRUE;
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
        IF v_favorite.scope_id IS NULL THEN
            v_every := TRUE;
        ELSE
            v_ids := ARRAY[v_favorite.scope_id];
        END IF;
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
    'The view scope narrowing the caller''s lists in the client they work in: this visit''s pick (p_pick: a scope id or ALL), else their favorite, else their roles'' defaults. Also returns the favorite. Read under the caller''s own row security.';

REVOKE ALL ON FUNCTION public.view_scope_for_caller(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.view_scope_for_caller(TEXT) TO authenticated, service_role;
