-- Home as a grid of widgets (docs/HOME_WIDGETS.md).
--
-- A person's home is an ordered list of widgets. Each widget has a kind, a size (S, M or L) and an
-- optional view scope of its own: a widget with no scope follows the scope picked in the top bar, and
-- a pinned one always reads its own (a scope id, ALL for every record, or MY_FOLLOWS).
--
-- Where the widgets come from, first match wins:
--   1. The person's own list (ops.home_layouts.widgets), kept per client like the rest of the layout.
--   2. The template an administrator set for one of the person's role profiles in the client
--      (ops.home_widget_templates). With several, the profile listed first (roles.sort_order) wins.
--   3. The app's built-in default for what the person may do.
-- A person who resets their home goes back to 2, or 3 when no template applies.
--
-- Templates are set by whoever holds role.manage in the client, the same right that sets a role's
-- default view scope. Changing a template does not touch anyone who arranged their own home.

ALTER TABLE ops.home_layouts ADD COLUMN IF NOT EXISTS widgets JSONB;
COMMENT ON COLUMN ops.home_layouts.widgets IS
    'The person''s own widgets, in order: [{id, widget, size, scope}]. NULL uses their role profile''s template, else the built-in default.';

CREATE TABLE IF NOT EXISTS ops.home_widget_templates (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES tenancy.roles(id) ON DELETE CASCADE,
    widgets JSONB NOT NULL,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, role_id),
    CONSTRAINT home_widget_templates_list CHECK (jsonb_typeof(widgets) = 'array' AND jsonb_array_length(widgets) <= 30)
);
CREATE INDEX IF NOT EXISTS idx_home_widget_templates_role ON ops.home_widget_templates(role_id);
ALTER TABLE ops.home_widget_templates ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE ops.home_widget_templates IS
    'The home widgets a client''s administrator set for one role profile. Reached only through the home_* functions.';

-- A widget list as sent by the page, checked and reduced to the four keys kept. Raises on anything
-- that is not one. The kinds are the app's to name: an unknown kind is kept and skipped by the page,
-- so a widget added later is not refused by an older database.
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
        v_out := v_out || jsonb_build_array(jsonb_build_object(
            'id', v_id, 'widget', v_item->>'widget', 'size', v_item->>'size', 'scope', v_scope));
    END LOOP;
    RETURN v_out;
END;
$$;

-- The template that applies to the caller in one client: from the first of their role profiles that
-- has one. NULL when none does.
CREATE OR REPLACE FUNCTION ops.home_template_for_caller(p_client UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object('role_id', r.id, 'role_name', r.role_name, 'widgets', t.widgets)
    FROM tenancy.user_roles AS ur
    JOIN tenancy.roles AS r ON r.id = ur.role_id
    JOIN ops.home_widget_templates AS t ON t.client_id = ur.client_id AND t.role_id = r.id
    WHERE ur.client_id = p_client
      AND ur.user_id = auth.uid()
      AND r.profile_kind = 'PROFILE'
    ORDER BY r.sort_order, r.role_name, r.id
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.home_layout_get()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_row ops.home_layouts;
    v_template JSONB;
BEGIN
    IF v_client IS NOT NULL THEN
        SELECT * INTO v_row FROM ops.home_layouts
        WHERE user_id = auth.uid() AND client_id = v_client;
        v_template := ops.home_template_for_caller(v_client);
    END IF;
    RETURN jsonb_build_object(
        'client_id', v_client,
        'can_save', v_client IS NOT NULL,
        'hidden_modules', to_jsonb(v_row.hidden_modules),
        'pinned_places', to_jsonb(v_row.pinned_places),
        'widgets', v_row.widgets,
        'template', v_template,
        'can_edit_templates', v_client IS NOT NULL AND tenancy.has_permission(v_client, 'role.manage'),
        'updated_at', v_row.updated_at
    );
END;
$$;

-- NULL returns the caller to their profile's template, else the built-in default. Pins are kept.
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
    RETURN public.home_layout_get();
END;
$$;

-- Every role profile a person in the caller's client can hold, with its template if one is set.
-- Only for someone who may set templates.
CREATE OR REPLACE FUNCTION public.home_widget_templates()
RETURNS SETOF JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
BEGIN
    IF v_client IS NULL OR NOT tenancy.has_permission(v_client, 'role.manage') THEN
        RAISE EXCEPTION 'Only someone who manages roles in this client can set home templates' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT jsonb_build_object(
        'role_id', r.id,
        'role_code', r.role_code,
        'role_name', r.role_name,
        'widgets', t.widgets,
        'updated_at', t.updated_at
    )
    FROM tenancy.roles AS r
    LEFT JOIN ops.home_widget_templates AS t ON t.client_id = v_client AND t.role_id = r.id
    WHERE r.profile_kind = 'PROFILE'
      AND (r.client_id IS NULL OR r.client_id = v_client)
    ORDER BY r.sort_order, r.role_name, r.id;
END;
$$;

-- Sets one profile's template in the caller's client. NULL removes it, so the profile opens on the
-- built-in default again.
CREATE OR REPLACE FUNCTION public.home_widget_template_save(p_role_id UUID, p_widgets JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_widgets JSONB := ops.home_widgets_clean(p_widgets);
    v_role tenancy.roles;
BEGIN
    IF v_client IS NULL OR NOT tenancy.has_permission(v_client, 'role.manage') THEN
        RAISE EXCEPTION 'Only someone who manages roles in this client can set home templates' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_role FROM tenancy.roles WHERE id = p_role_id;
    IF v_role.id IS NULL OR v_role.profile_kind <> 'PROFILE' OR (v_role.client_id IS NOT NULL AND v_role.client_id <> v_client) THEN
        RAISE EXCEPTION 'Choose a role profile of this client' USING ERRCODE = '22023';
    END IF;
    IF v_widgets IS NULL THEN
        DELETE FROM ops.home_widget_templates WHERE client_id = v_client AND role_id = p_role_id;
    ELSE
        INSERT INTO ops.home_widget_templates (client_id, role_id, widgets, updated_by)
        VALUES (v_client, p_role_id, v_widgets, auth.uid())
        ON CONFLICT (client_id, role_id) DO UPDATE
            SET widgets = EXCLUDED.widgets, updated_by = EXCLUDED.updated_by, updated_at = NOW();
    END IF;
    RETURN jsonb_build_object('role_id', v_role.id, 'role_code', v_role.role_code, 'role_name', v_role.role_name,
        'widgets', v_widgets, 'updated_at', CASE WHEN v_widgets IS NULL THEN NULL ELSE NOW() END);
END;
$$;

REVOKE ALL ON FUNCTION ops.home_widgets_clean(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.home_template_for_caller(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.home_widgets_save(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.home_widget_templates() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.home_widget_template_save(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.home_widgets_save(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.home_widget_templates() TO authenticated;
GRANT EXECUTE ON FUNCTION public.home_widget_template_save(UUID, JSONB) TO authenticated;

COMMENT ON FUNCTION public.home_widgets_save(JSONB) IS
    'Saves the caller''s home widgets for the one client in the session. NULL returns them to their role profile''s template, else the built-in default.';
COMMENT ON FUNCTION public.home_widget_template_save(UUID, JSONB) IS
    'Sets the home widgets a role profile opens with in the caller''s client (role.manage). NULL removes the template.';
