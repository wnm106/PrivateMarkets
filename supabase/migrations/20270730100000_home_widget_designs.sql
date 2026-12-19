-- Home widgets a person designs in words with the assistant (docs/HOME_WIDGETS.md, "Widgets you design").
--
-- A design is data: what the widget shows, how it looks, and where its figures come from (a data query,
-- a read-only tool on one of the client's assistant connections, a public website, or a note). The app
-- draws it; a design never holds code. The shape is checked by the app (checkWidgetSpec in
-- packages/graphql/src/lib/home-widget-designs.ts); the database keeps it to an object of bounded size.
--
-- Three kinds of row, by who owns them:
--   a person's own design      client_id and owner_id set; only they read and change it;
--   a client's template        client_id set, owner_id NULL; everyone in the client reads it, someone with
--                              role.manage changes it (Settings > Widgets, "Save as a template");
--   a shared built-in template client_id and owner_id NULL, with a code; written only by supabase/seed.
-- A home's widget list names a design by id (widget "custom", key "design").
--
-- A design that reads from outside Tapestrai carries the person's say-so in allowed_sources: the
-- connector tools and website hosts they allowed, who allowed them and when. The app reads an outside
-- source only while that say-so covers what the design names, so changing the address or the tool
-- needs a new one. The page and the assistant both ask before they send it.
--
-- home_size asks for a person's design to be put on their home at that size. Where a home's widgets
-- come from (own list, role template, built-in default for the person's role) is worked out by the page,
-- so the page adds it the next time Home opens, and saving a widget list that holds it clears the ask.

CREATE TABLE IF NOT EXISTS ops.home_widget_designs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    code TEXT,
    name TEXT NOT NULL,
    description TEXT,
    spec JSONB NOT NULL,
    allowed_sources JSONB NOT NULL DEFAULT '[]'::JSONB,
    allowed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    allowed_at TIMESTAMPTZ,
    home_size TEXT CHECK (home_size IN ('S', 'M', 'L')),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT home_widget_designs_spec CHECK (jsonb_typeof(spec) = 'object' AND length(spec::TEXT) <= 20000),
    CONSTRAINT home_widget_designs_sources CHECK (jsonb_typeof(allowed_sources) = 'array' AND jsonb_array_length(allowed_sources) <= 5),
    CONSTRAINT home_widget_designs_name CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    CONSTRAINT home_widget_designs_owner CHECK (owner_id IS NULL OR client_id IS NOT NULL),
    CONSTRAINT home_widget_designs_home_size CHECK (home_size IS NULL OR owner_id IS NOT NULL),
    CONSTRAINT home_widget_designs_shared_code CHECK (client_id IS NOT NULL OR code IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_home_widget_designs_shared_code ON ops.home_widget_designs(code) WHERE client_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_home_widget_designs_owner ON ops.home_widget_designs(client_id, owner_id);
ALTER TABLE ops.home_widget_designs ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE ops.home_widget_designs IS
    'Home widgets designed in words: a person''s own (owner_id), a client''s templates (client_id only) and shared built-in templates (neither, seeded). Reached only through the home_widget_design* functions.';

-- One row as the page and the assistant read it.
CREATE OR REPLACE FUNCTION ops.home_widget_design_json(p_row ops.home_widget_designs, p_client UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', p_row.id,
        'kind', CASE WHEN p_row.owner_id IS NOT NULL THEN 'MINE' WHEN p_row.client_id IS NOT NULL THEN 'CLIENT_TEMPLATE' ELSE 'SHARED_TEMPLATE' END,
        'code', p_row.code,
        'name', p_row.name,
        'description', p_row.description,
        'spec', p_row.spec,
        'allowed_sources', p_row.allowed_sources,
        'allowed_at', p_row.allowed_at,
        'home_size', p_row.home_size,
        'can_edit', CASE
            WHEN p_row.owner_id IS NOT NULL THEN p_row.owner_id = auth.uid()
            WHEN p_row.client_id IS NOT NULL THEN tenancy.has_permission(p_client, 'role.manage')
            ELSE FALSE END,
        'updated_at', p_row.updated_at
    );
$$;

-- Every design the caller may read in the one client of their session: their own, the client's
-- templates, then the shared ones. Empty with no single client.
CREATE OR REPLACE FUNCTION public.home_widget_designs()
RETURNS SETOF JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
BEGIN
    IF v_client IS NULL THEN
        RETURN;
    END IF;
    RETURN QUERY
    SELECT ops.home_widget_design_json(d, v_client)
    FROM ops.home_widget_designs AS d
    WHERE (d.client_id = v_client AND (d.owner_id IS NULL OR d.owner_id = auth.uid()))
       OR d.client_id IS NULL
    ORDER BY CASE WHEN d.owner_id IS NOT NULL THEN 0 WHEN d.client_id IS NOT NULL THEN 1 ELSE 2 END, lower(d.name), d.id;
END;
$$;

-- The say-so list as sent: at most five objects, each a connector tool or a website host.
CREATE OR REPLACE FUNCTION ops.home_widget_sources_clean(p_sources JSONB)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_item JSONB;
    v_out JSONB := '[]'::JSONB;
BEGIN
    IF p_sources IS NULL THEN
        RETURN NULL;
    END IF;
    IF jsonb_typeof(p_sources) <> 'array' OR jsonb_array_length(p_sources) > 5 THEN
        RAISE EXCEPTION 'Allowed sources must be a list of up to five' USING ERRCODE = '22023';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_sources) LOOP
        IF v_item->>'kind' = 'website' AND COALESCE(v_item->>'host', '') ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
            v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'website', 'host', v_item->>'host'));
        ELSIF v_item->>'kind' = 'connector' AND COALESCE(v_item->>'server', '') ~ '^[A-Z][A-Z0-9_]{1,39}$'
              AND length(COALESCE(v_item->>'tool', '')) BETWEEN 1 AND 120 THEN
            v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'connector', 'server', v_item->>'server', 'tool', v_item->>'tool'));
        ELSE
            RAISE EXCEPTION 'An allowed source is not valid' USING ERRCODE = '22023';
        END IF;
    END LOOP;
    RETURN v_out;
END;
$$;

-- Creates (p_id NULL) or changes one design. p_as_template makes a new design the client's template
-- (role.manage). p_allowed_sources NULL keeps the say-so already on the design; a list replaces it and
-- records the caller and the time. p_home_size asks for the caller's own design to go on their home
-- (NULL leaves the ask as it is). Shared templates are not changed here: copy one instead.
CREATE OR REPLACE FUNCTION public.home_widget_design_save(
    p_id UUID,
    p_name TEXT,
    p_description TEXT,
    p_spec JSONB,
    p_allowed_sources JSONB DEFAULT NULL,
    p_as_template BOOLEAN DEFAULT FALSE,
    p_home_size TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_sources JSONB := ops.home_widget_sources_clean(p_allowed_sources);
    v_row ops.home_widget_designs;
BEGIN
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'Choose one client before designing a widget. Widgets are kept per client.' USING ERRCODE = '22023';
    END IF;
    IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR length(p_spec::TEXT) > 20000 THEN
        RAISE EXCEPTION 'A widget design must be an object of up to 20,000 characters' USING ERRCODE = '22023';
    END IF;
    IF length(btrim(COALESCE(p_name, ''))) NOT BETWEEN 1 AND 60 THEN
        RAISE EXCEPTION 'Name the widget in up to 60 characters' USING ERRCODE = '22023';
    END IF;
    IF p_home_size IS NOT NULL AND (p_home_size NOT IN ('S', 'M', 'L') OR p_as_template) THEN
        RAISE EXCEPTION 'Only your own widget goes on your home, at S, M or L' USING ERRCODE = '22023';
    END IF;

    IF p_id IS NULL THEN
        IF p_as_template AND NOT tenancy.has_permission(v_client, 'role.manage') THEN
            RAISE EXCEPTION 'Only someone who manages roles in this client can save a widget template' USING ERRCODE = '42501';
        END IF;
        INSERT INTO ops.home_widget_designs (client_id, owner_id, name, description, spec, allowed_sources, allowed_by, allowed_at, home_size, created_by)
        VALUES (v_client, CASE WHEN p_as_template THEN NULL ELSE auth.uid() END, btrim(p_name), NULLIF(btrim(COALESCE(p_description, '')), ''), p_spec,
                COALESCE(v_sources, '[]'::JSONB),
                CASE WHEN v_sources IS NOT NULL AND jsonb_array_length(v_sources) > 0 THEN auth.uid() END,
                CASE WHEN v_sources IS NOT NULL AND jsonb_array_length(v_sources) > 0 THEN NOW() END,
                p_home_size,
                auth.uid())
        RETURNING * INTO v_row;
        RETURN ops.home_widget_design_json(v_row, v_client);
    END IF;

    SELECT * INTO v_row FROM ops.home_widget_designs WHERE id = p_id FOR UPDATE;
    IF v_row.id IS NULL OR v_row.client_id IS DISTINCT FROM v_client
       OR (v_row.owner_id IS NOT NULL AND v_row.owner_id <> auth.uid()) THEN
        RAISE EXCEPTION 'There is no widget of yours with that id. A built-in template is copied, not changed.' USING ERRCODE = '22023';
    END IF;
    IF v_row.owner_id IS NULL AND NOT tenancy.has_permission(v_client, 'role.manage') THEN
        RAISE EXCEPTION 'Only someone who manages roles in this client can change a widget template' USING ERRCODE = '42501';
    END IF;
    IF v_row.owner_id IS NULL AND p_home_size IS NOT NULL THEN
        RAISE EXCEPTION 'A template goes on a home as a copy of your own' USING ERRCODE = '22023';
    END IF;
    UPDATE ops.home_widget_designs
    SET name = btrim(p_name),
        description = NULLIF(btrim(COALESCE(p_description, '')), ''),
        spec = p_spec,
        allowed_sources = COALESCE(v_sources, allowed_sources),
        allowed_by = CASE WHEN v_sources IS NULL THEN allowed_by WHEN jsonb_array_length(v_sources) > 0 THEN auth.uid() END,
        allowed_at = CASE WHEN v_sources IS NULL THEN allowed_at WHEN jsonb_array_length(v_sources) > 0 THEN NOW() END,
        home_size = COALESCE(p_home_size, home_size),
        updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN ops.home_widget_design_json(v_row, v_client);
END;
$$;

-- Deletes one of the caller's designs, or a client template (role.manage). A home that still names it
-- skips it.
CREATE OR REPLACE FUNCTION public.home_widget_design_delete(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_row ops.home_widget_designs;
BEGIN
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'Choose one client first. Widgets are kept per client.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_row FROM ops.home_widget_designs WHERE id = p_id;
    IF v_row.id IS NULL OR v_row.client_id IS DISTINCT FROM v_client
       OR (v_row.owner_id IS NOT NULL AND v_row.owner_id <> auth.uid()) THEN
        RAISE EXCEPTION 'There is no widget of yours with that id' USING ERRCODE = '22023';
    END IF;
    IF v_row.owner_id IS NULL AND NOT tenancy.has_permission(v_client, 'role.manage') THEN
        RAISE EXCEPTION 'Only someone who manages roles in this client can delete a widget template' USING ERRCODE = '42501';
    END IF;
    DELETE FROM ops.home_widget_designs WHERE id = p_id;
    RETURN TRUE;
END;
$$;

-- A home's widget list keeps a fifth key, design, on a widget of kind "custom": the id of the design it draws.
CREATE OR REPLACE FUNCTION ops.home_widgets_clean(p_widgets JSONB)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_item JSONB;
    v_out JSONB := '[]'::JSONB;
    v_ids TEXT[] := ARRAY[]::TEXT[];
    v_id TEXT;
    v_scope TEXT;
    v_design TEXT;
BEGIN
    IF p_widgets IS NULL THEN
        RETURN NULL;
    END IF;
    IF jsonb_typeof(p_widgets) <> 'array' THEN
        RAISE EXCEPTION 'Widgets must be a list' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_widgets) > 30 THEN
        RAISE EXCEPTION 'Keep 30 widgets or fewer' USING ERRCODE = '22023';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_widgets) LOOP
        v_id := v_item->>'id';
        IF jsonb_typeof(v_item) <> 'object'
           OR v_id IS NULL OR v_id !~ '^[a-z0-9][a-z0-9-]{0,39}$'
           OR COALESCE(v_item->>'widget', '') !~ '^[a-z][a-z0-9-]{0,39}$'
           OR COALESCE(v_item->>'size', '') NOT IN ('S', 'M', 'L') THEN
            RAISE EXCEPTION 'A widget is not valid' USING ERRCODE = '22023';
        END IF;
        IF v_id = ANY(v_ids) THEN
            RAISE EXCEPTION 'Two widgets have the same id' USING ERRCODE = '22023';
        END IF;
        v_ids := v_ids || v_id;
        v_scope := NULLIF(v_item->>'scope', '');
        IF v_scope IS NOT NULL AND v_scope !~ '^[A-Za-z0-9_-]{1,64}$' THEN
            RAISE EXCEPTION 'A widget''s scope is not valid' USING ERRCODE = '22023';
        END IF;
        v_design := NULLIF(v_item->>'design', '');
        IF v_design IS NOT NULL AND v_design !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            RAISE EXCEPTION 'A widget''s design is not valid' USING ERRCODE = '22023';
        END IF;
        IF v_item->>'widget' = 'custom' AND v_design IS NULL THEN
            RAISE EXCEPTION 'A designed widget names its design' USING ERRCODE = '22023';
        END IF;
        v_out := v_out || jsonb_build_array(jsonb_build_object(
            'id', v_id, 'widget', v_item->>'widget', 'size', v_item->>'size', 'scope', v_scope,
            'design', CASE WHEN v_item->>'widget' = 'custom' THEN v_design END));
    END LOOP;
    RETURN v_out;
END;
$$;

-- Saving a person's widgets also clears the ask to put any of their designs it holds on their home.
CREATE OR REPLACE FUNCTION public.home_widgets_save(p_widgets JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_widgets JSONB := ops.home_widgets_clean(p_widgets);
BEGIN
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'Choose one client before changing your home page. Your layout is kept per client.'
            USING ERRCODE = '22023';
    END IF;
    INSERT INTO ops.home_layouts (user_id, client_id, widgets)
    VALUES (auth.uid(), v_client, v_widgets)
    ON CONFLICT (user_id, client_id) DO UPDATE
        SET widgets = EXCLUDED.widgets,
            updated_at = NOW();
    IF v_widgets IS NOT NULL THEN
        UPDATE ops.home_widget_designs AS d
        SET home_size = NULL
        WHERE d.client_id = v_client
          AND d.owner_id = auth.uid()
          AND d.home_size IS NOT NULL
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_widgets) AS w WHERE w->>'design' = d.id::TEXT);
    END IF;
    RETURN public.home_layout_get();
END;
$$;

REVOKE ALL ON FUNCTION ops.home_widget_design_json(ops.home_widget_designs, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.home_widget_sources_clean(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.home_widgets_clean(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.home_widget_designs() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.home_widget_design_save(UUID, TEXT, TEXT, JSONB, JSONB, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.home_widget_design_delete(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.home_widget_designs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.home_widget_design_save(UUID, TEXT, TEXT, JSONB, JSONB, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.home_widget_design_delete(UUID) TO authenticated;

COMMENT ON FUNCTION public.home_widget_designs() IS
    'The home widget designs the caller may read in their one client: their own, the client''s templates, the shared templates.';
COMMENT ON FUNCTION public.home_widget_design_save(UUID, TEXT, TEXT, JSONB, JSONB, BOOLEAN, TEXT) IS
    'Creates or changes one home widget design. A list in p_allowed_sources records the caller''s say-so for the outside sources it reads.';
