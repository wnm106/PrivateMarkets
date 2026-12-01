-- View scopes: which records a person's lists show by default.
--
-- A direct lending manager works the direct lending book, an ABF manager the
-- asset-based finance book, and operations sees everything. A view scope is a
-- named set of certified population filters, one per entity type:
--
--   DIRECT_LENDING   DEAL -> "Direct lending deals"   FUND -> "Direct lending funds"
--
-- A list of an entity type the scope covers shows only the records its
-- population selects; a type the scope leaves out is not narrowed.
--
-- Who gets which scope is data:
--   * view_scope_role_defaults: a role's default. A row with no scope means the
--     role sees every record (operations). A person whose roles default to
--     several scopes sees the records of any of them; one role defaulting to
--     every record wins.
--   * view_scope_choices: the person's own pick in the top bar, which overrides
--     their roles' defaults. A row with no scope is "Every record".
--
-- This is a lens, not a barrier. A person may always pick "Every record", and
-- row security is unchanged: tenancy.entity_grants keeps a record from people
-- who must not see it. A scope narrows lists and pickers only. It never
-- changes what is computed: compliance, capacity and fund totals read every
-- record as before.
--
-- Matching is not re-implemented. A scope's populations are population_filters
-- rows, matched by compliance.entity_matches_condition_set. The API joins the
-- populations of the person's scopes for an entity type and narrows the list:
-- the record list through public.entity_master_matching below, the grid
-- through its alsoPopulations sets.
--
-- Only a certified population may join a scope. Certifying is for a tenant
-- admin, and changing a population's conditions withdraws its certification;
-- until it is certified again, the scope does not narrow that entity type, and
-- the top bar says so.
--
-- Named "view scope" to keep it apart from the provisional scope (p_scope) of
-- docs/PROVISIONAL_RECORDS.md, which is a different thing.

CREATE TABLE IF NOT EXISTS public.view_scopes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    scope_code VARCHAR(80) NOT NULL,
    scope_name VARCHAR(200) NOT NULL,
    description TEXT,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT view_scopes_code_shape CHECK (scope_code ~ '^[A-Z][A-Z0-9_]*$'),
    CONSTRAINT view_scopes_name_not_blank CHECK (btrim(scope_name) <> ''),
    CONSTRAINT uq_view_scopes_code UNIQUE (client_id, scope_code)
);
COMMENT ON TABLE public.view_scopes IS
    'A named lens over the records a person''s lists show: one certified population per entity type (view_scope_populations).';

CREATE TABLE IF NOT EXISTS public.view_scope_populations (
    scope_id UUID NOT NULL REFERENCES public.view_scopes(id) ON DELETE CASCADE,
    domain_code VARCHAR(50) NOT NULL REFERENCES metadata_register.domain_types(domain_code) ON DELETE CASCADE,
    -- A population in use cannot be deleted; take it out of the scope first.
    filter_id UUID NOT NULL REFERENCES public.population_filters(id) ON DELETE RESTRICT,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (scope_id, domain_code)
);
CREATE INDEX IF NOT EXISTS idx_view_scope_populations_filter ON public.view_scope_populations (filter_id);
COMMENT ON TABLE public.view_scope_populations IS
    'The population a view scope narrows one entity type to. One per entity type; the filter must be certified when it is added.';

CREATE TABLE IF NOT EXISTS public.view_scope_role_defaults (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES tenancy.roles(id) ON DELETE CASCADE,
    -- NULL: the role sees every record.
    scope_id UUID REFERENCES public.view_scopes(id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_view_scope_role_defaults_scope ON public.view_scope_role_defaults (scope_id);
COMMENT ON TABLE public.view_scope_role_defaults IS
    'The view scope a role opens with in a client. No scope means every record. A role with no row adds nothing.';

CREATE TABLE IF NOT EXISTS public.view_scope_choices (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    -- NULL: the person chose every record.
    scope_id UUID REFERENCES public.view_scopes(id) ON DELETE CASCADE,
    chosen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, user_id)
);
COMMENT ON TABLE public.view_scope_choices IS
    'A person''s own pick of view scope in a client, over their roles'' defaults. No scope means every record; no row means the roles'' defaults.';

-- Who may define scopes and set role defaults: whoever manages the client's
-- roles, and platform staff.
CREATE OR REPLACE FUNCTION tenancy.can_manage_view_scopes(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.is_tenant_admin() OR tenancy.has_permission(p_client_id, 'role.manage');
$$;
COMMENT ON FUNCTION tenancy.can_manage_view_scopes(UUID) IS
    'Whether the caller may define a client''s view scopes and its roles'' defaults: role.manage in that client, or platform staff.';

-- A population joins a scope of its own client, for its own entity type, and
-- only when it is certified. The row takes the scope's client.
CREATE OR REPLACE FUNCTION public.view_scope_populations_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_scope_client UUID;
    v_filter RECORD;
BEGIN
    SELECT client_id INTO v_scope_client FROM public.view_scopes WHERE id = NEW.scope_id;
    IF v_scope_client IS NULL THEN
        RAISE EXCEPTION 'The view scope was not found.' USING ERRCODE = '23503';
    END IF;
    SELECT client_id, domain_code, certified_at, filter_name INTO v_filter
    FROM public.population_filters WHERE id = NEW.filter_id;
    IF v_filter.client_id IS NULL THEN
        RAISE EXCEPTION 'The population was not found.' USING ERRCODE = '23503';
    END IF;
    IF v_filter.client_id <> v_scope_client THEN
        RAISE EXCEPTION 'The population belongs to another client.' USING ERRCODE = '22023';
    END IF;
    IF v_filter.domain_code <> NEW.domain_code THEN
        RAISE EXCEPTION 'The population "%" is for %, not %.', v_filter.filter_name, v_filter.domain_code, NEW.domain_code USING ERRCODE = '22023';
    END IF;
    IF v_filter.certified_at IS NULL
       AND (TG_OP = 'INSERT' OR NEW.filter_id IS DISTINCT FROM OLD.filter_id) THEN
        RAISE EXCEPTION 'Only a certified population can join a view scope. Certify "%" first.', v_filter.filter_name USING ERRCODE = '22023';
    END IF;
    NEW.client_id := v_scope_client;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_view_scope_populations_check ON public.view_scope_populations;
CREATE TRIGGER trg_view_scope_populations_check
    BEFORE INSERT OR UPDATE ON public.view_scope_populations
    FOR EACH ROW EXECUTE FUNCTION public.view_scope_populations_check();

-- A default names a role the client may use (a shared role or its own) and a
-- scope of the same client.
CREATE OR REPLACE FUNCTION public.view_scope_role_defaults_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_role_client UUID;
    v_found BOOLEAN;
BEGIN
    SELECT TRUE, client_id INTO v_found, v_role_client FROM tenancy.roles WHERE id = NEW.role_id;
    IF NOT COALESCE(v_found, FALSE) THEN
        RAISE EXCEPTION 'The role was not found.' USING ERRCODE = '23503';
    END IF;
    IF v_role_client IS NOT NULL AND v_role_client <> NEW.client_id THEN
        RAISE EXCEPTION 'The role belongs to another client.' USING ERRCODE = '22023';
    END IF;
    IF NEW.scope_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.view_scopes s WHERE s.id = NEW.scope_id AND s.client_id = NEW.client_id
    ) THEN
        RAISE EXCEPTION 'The view scope belongs to another client.' USING ERRCODE = '22023';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_view_scope_role_defaults_check ON public.view_scope_role_defaults;
CREATE TRIGGER trg_view_scope_role_defaults_check
    BEFORE INSERT OR UPDATE ON public.view_scope_role_defaults
    FOR EACH ROW EXECUTE FUNCTION public.view_scope_role_defaults_check();

-- A person's choice is their own, in a client they work in, of a scope of
-- that client.
CREATE OR REPLACE FUNCTION public.view_scope_choices_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.scope_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.view_scopes s WHERE s.id = NEW.scope_id AND s.client_id = NEW.client_id AND s.is_active
    ) THEN
        RAISE EXCEPTION 'The view scope is not one of this client''s.' USING ERRCODE = '22023';
    END IF;
    NEW.chosen_at := now();
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_view_scope_choices_check ON public.view_scope_choices;
CREATE TRIGGER trg_view_scope_choices_check
    BEFORE INSERT OR UPDATE ON public.view_scope_choices
    FOR EACH ROW EXECUTE FUNCTION public.view_scope_choices_check();

CREATE OR REPLACE FUNCTION public.view_scopes_touch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_view_scopes_touch ON public.view_scopes;
CREATE TRIGGER trg_view_scopes_touch
    BEFORE UPDATE ON public.view_scopes
    FOR EACH ROW EXECUTE FUNCTION public.view_scopes_touch();

-- Row security. Everyone in a client reads its scopes and defaults (the top
-- bar lists them); only scope managers write them. A choice is read and
-- written by its own person; a scope manager may also read them.
ALTER TABLE public.view_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.view_scope_populations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.view_scope_role_defaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.view_scope_choices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS view_scopes_select ON public.view_scopes;
CREATE POLICY view_scopes_select ON public.view_scopes FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()));
DROP POLICY IF EXISTS view_scopes_insert ON public.view_scopes;
CREATE POLICY view_scopes_insert ON public.view_scopes FOR INSERT TO authenticated
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id));
DROP POLICY IF EXISTS view_scopes_update ON public.view_scopes;
CREATE POLICY view_scopes_update ON public.view_scopes FOR UPDATE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id))
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id));
DROP POLICY IF EXISTS view_scopes_delete ON public.view_scopes;
CREATE POLICY view_scopes_delete ON public.view_scopes FOR DELETE TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id));

DROP POLICY IF EXISTS view_scope_populations_select ON public.view_scope_populations;
CREATE POLICY view_scope_populations_select ON public.view_scope_populations FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()));
DROP POLICY IF EXISTS view_scope_populations_write ON public.view_scope_populations;
CREATE POLICY view_scope_populations_write ON public.view_scope_populations FOR ALL TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id))
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id));

DROP POLICY IF EXISTS view_scope_role_defaults_select ON public.view_scope_role_defaults;
CREATE POLICY view_scope_role_defaults_select ON public.view_scope_role_defaults FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()));
DROP POLICY IF EXISTS view_scope_role_defaults_write ON public.view_scope_role_defaults;
CREATE POLICY view_scope_role_defaults_write ON public.view_scope_role_defaults FOR ALL TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id))
    WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND tenancy.can_manage_view_scopes(client_id));

DROP POLICY IF EXISTS view_scope_choices_select ON public.view_scope_choices;
CREATE POLICY view_scope_choices_select ON public.view_scope_choices FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids())
           AND (user_id = auth.uid() OR tenancy.can_manage_view_scopes(client_id)));
DROP POLICY IF EXISTS view_scope_choices_write ON public.view_scope_choices;
CREATE POLICY view_scope_choices_write ON public.view_scope_choices FOR ALL TO authenticated
    USING (user_id = auth.uid() AND client_id IN (SELECT tenancy.current_client_ids()))
    WITH CHECK (user_id = auth.uid() AND client_id IN (SELECT tenancy.current_client_ids()));

REVOKE ALL ON public.view_scopes, public.view_scope_populations, public.view_scope_role_defaults, public.view_scope_choices FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.view_scopes, public.view_scope_populations, public.view_scope_role_defaults, public.view_scope_choices TO authenticated;
GRANT ALL ON public.view_scopes, public.view_scope_populations, public.view_scope_role_defaults, public.view_scope_choices TO service_role;

-- The caller's view scope in the client they work in: the client staff are
-- simulating, else the caller's one client.
--   source  CHOICE (their own pick), ROLE (their roles' defaults) or NONE
--   everyRecord  true when nothing narrows their lists
--   scopes  the scopes in force, each with its populations by entity type,
--           whether each is certified, and its conditions as the builder saved them
-- A session in several clients gets NONE. Unlike presentation_client_id, staff
-- who are a member of one client get that client's scope: a scope is a lens
-- they chose or were given there, and they can always pick every record.
CREATE OR REPLACE FUNCTION public.view_scope_for_caller()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_client UUID := tenancy.active_impersonation_client_id();
    v_user UUID := auth.uid();
    v_choice RECORD;
    v_source TEXT := 'NONE';
    v_ids UUID[] := ARRAY[]::UUID[];
    v_every BOOLEAN := FALSE;
BEGIN
    IF v_client IS NULL AND v_user IS NOT NULL THEN
        SELECT CASE WHEN count(*) = 1 THEN (array_agg(c))[1] END INTO v_client
        FROM tenancy.current_client_ids() AS c;
    END IF;
    IF v_client IS NULL OR v_user IS NULL THEN
        RETURN jsonb_build_object('clientId', v_client, 'source', 'NONE', 'everyRecord', TRUE, 'scopes', '[]'::jsonb);
    END IF;

    SELECT c.scope_id, TRUE AS found INTO v_choice
    FROM public.view_scope_choices c
    WHERE c.client_id = v_client AND c.user_id = v_user;

    IF COALESCE(v_choice.found, FALSE) THEN
        v_source := 'CHOICE';
        IF v_choice.scope_id IS NULL THEN
            v_every := TRUE;
        ELSE
            v_ids := ARRAY[v_choice.scope_id];
        END IF;
    ELSE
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
        RETURN jsonb_build_object('clientId', v_client, 'source', v_source, 'everyRecord', TRUE, 'scopes', '[]'::jsonb);
    END IF;

    RETURN jsonb_build_object(
        'clientId', v_client,
        'source', v_source,
        'everyRecord', FALSE,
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
COMMENT ON FUNCTION public.view_scope_for_caller() IS
    'The view scope narrowing the caller''s lists in the client they work in: their own pick, else their roles'' defaults. Read under the caller''s own row security.';

-- Condition rows as the builder saves them, already in rule_conditions'' names
-- (packages/graphql/src/lib/condition-rows.ts populationRows), as the rows the
-- matcher reads. The same reading reporting.grid and preview_population do.
CREATE OR REPLACE FUNCTION compliance.condition_rows_from_json(p_conditions JSONB)
RETURNS compliance.rule_conditions[]
LANGUAGE sql
IMMUTABLE
SET search_path = compliance, pg_temp
AS $$
    SELECT COALESCE(array_agg(
        jsonb_populate_record(NULL::compliance.rule_conditions,
            jsonb_build_object('applies_to', 'BASE', 'condition_group', 1, 'condition_order', 1,
                               'logic_operator', 'AND', 'attribute_dimension', '{}'::jsonb, 'compare_dimension', '{}'::jsonb)
            || jsonb_strip_nulls(c) || jsonb_build_object('applies_to', 'BASE'))
        ORDER BY ordinality), ARRAY[]::compliance.rule_conditions[])
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_conditions) = 'array' THEN p_conditions ELSE '[]'::jsonb END)
         WITH ORDINALITY AS t(c, ordinality)
    WHERE NULLIF(c ->> 'attribute_code', '') IS NOT NULL;
$$;
COMMENT ON FUNCTION compliance.condition_rows_from_json(JSONB) IS
    'Population condition rows (rule_conditions names, as JSON) as the BASE rule_conditions the matcher reads.';

-- The record list (public.entity_master, under the caller's own row security)
-- narrowed to the records a set of conditions selects, as of the given dates.
-- The API calls it for a list a view scope narrows, and filters, orders and
-- pages the result exactly as it does entity_master.
CREATE OR REPLACE FUNCTION public.entity_master_matching(
    p_domain_code TEXT,
    p_conditions JSONB,
    p_as_of_date DATE DEFAULT NULL,
    p_knowledge_date TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF public.entity_master
LANGUAGE plpgsql
STABLE
SET search_path = public, compliance, pg_temp
AS $$
DECLARE
    v_conditions compliance.rule_conditions[] := compliance.condition_rows_from_json(p_conditions);
    v_as_of DATE := COALESCE(p_as_of_date, current_date);
    v_know TIMESTAMPTZ := COALESCE(p_knowledge_date, now());
BEGIN
    IF cardinality(v_conditions) = 0 THEN
        RAISE EXCEPTION 'entity_master_matching needs at least one condition.' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
        SELECT em.*
        FROM public.entity_master em
        WHERE em.domain_code = p_domain_code
          AND compliance.entity_matches_condition_set(em.entity_id, v_conditions, 'BASE', v_as_of, v_know, 'GOLDEN');
END;
$$;
COMMENT ON FUNCTION public.entity_master_matching(TEXT, JSONB, DATE, TIMESTAMPTZ) IS
    'The record list of an entity type narrowed to the records a set of population conditions selects, with the evaluator''s own matcher. Read under the caller''s row security.';

REVOKE ALL ON FUNCTION public.view_scope_for_caller() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.view_scope_for_caller() TO authenticated, service_role;
REVOKE ALL ON FUNCTION compliance.condition_rows_from_json(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.condition_rows_from_json(JSONB) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.entity_master_matching(TEXT, JSONB, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entity_master_matching(TEXT, JSONB, DATE, TIMESTAMPTZ) TO authenticated, service_role;
REVOKE ALL ON FUNCTION tenancy.can_manage_view_scopes(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.can_manage_view_scopes(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
