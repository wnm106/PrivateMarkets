-- A client's own brief personas and focus areas (docs/BRIEF_CONFIG.md).
--
-- The platform ships five personas and eight focus areas, defined in code
-- (packages/graphql/src/lib/brief-personas.ts and brief-focus.ts). A client
-- changes them with rows here, one per code:
--   * a row with a new code adds a persona or area for that client;
--   * a row with a shipped code replaces the shipped one, whole, for that client;
--   * a hidden row removes a persona or area from that client. A hidden row
--     needs no content.
-- packages/graphql/src/lib/brief-config.ts reads the rows over the shipped
-- set. Nothing here names a client, and a client with no rows gets exactly the
-- shipped set.
--
-- A person's own persona choice still comes first (ops.brief_persona_for),
-- then their role's default, then the client's. A choice of a persona the
-- client hid is passed over.
--
-- job_run_assistant_collect also returns the client's rows, as 'briefConfig'.

CREATE TABLE IF NOT EXISTS ops.brief_personas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    persona_code VARCHAR(32) NOT NULL CHECK (persona_code ~ '^[A-Z][A-Z0-9_]{1,31}$'),
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    name TEXT CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 80),
    audience TEXT CHECK (audience IS NULL OR char_length(audience) BETWEEN 1 AND 400),
    description TEXT CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 800),
    voice TEXT CHECK (voice IS NULL OR char_length(voice) BETWEEN 1 AND 1500),
    window_days INTEGER CHECK (window_days IS NULL OR window_days IN (1, 7, 30)),
    domains TEXT[],
    themes JSONB CHECK (themes IS NULL OR jsonb_typeof(themes) = 'array'),
    focus JSONB CHECK (focus IS NULL OR jsonb_typeof(focus) = 'array'),
    display_order INTEGER NOT NULL DEFAULT 0,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_id, persona_code),
    CONSTRAINT brief_personas_complete CHECK (
        is_hidden OR (name IS NOT NULL AND audience IS NOT NULL AND description IS NOT NULL AND voice IS NOT NULL
                      AND window_days IS NOT NULL AND domains IS NOT NULL AND themes IS NOT NULL AND focus IS NOT NULL)
    )
);

ALTER TABLE ops.brief_personas ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE ops.brief_personas IS
    'A client''s own brief personas. A shipped code replaces the shipped persona for that client; a hidden row removes it. Read over the shipped set by brief-config.ts.';
COMMENT ON COLUMN ops.brief_personas.themes IS 'The themes the brief is organized around, most important first: [{label, domains, ask}].';
COMMENT ON COLUMN ops.brief_personas.focus IS 'The focus areas on by default, and which are always a card: [{area, pinned}].';

CREATE TABLE IF NOT EXISTS ops.brief_focus_areas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    area_code VARCHAR(32) NOT NULL CHECK (area_code ~ '^[A-Z][A-Z0-9_]{1,31}$'),
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    name TEXT CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 80),
    description TEXT CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 800),
    surface_tabs TEXT[],
    sections TEXT[],
    domains TEXT[],
    min_change_pct NUMERIC CHECK (min_change_pct IS NULL OR min_change_pct BETWEEN 0 AND 100),
    min_change_points NUMERIC CHECK (min_change_points IS NULL OR min_change_points BETWEEN 0 AND 100),
    compare TEXT[] CHECK (compare IS NULL OR compare <@ ARRAY['WINDOW', 'QUARTER', 'YEAR']::TEXT[]),
    passes TEXT[] CHECK (passes IS NULL OR passes <@ ARRAY['BORROWER_FINANCIALS']::TEXT[]),
    display_order INTEGER NOT NULL DEFAULT 0,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_id, area_code),
    CONSTRAINT brief_focus_areas_complete CHECK (
        is_hidden OR (name IS NOT NULL AND description IS NOT NULL AND surface_tabs IS NOT NULL AND sections IS NOT NULL
                      AND domains IS NOT NULL AND min_change_pct IS NOT NULL AND min_change_points IS NOT NULL
                      AND compare IS NOT NULL AND passes IS NOT NULL)
    )
);

ALTER TABLE ops.brief_focus_areas ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE ops.brief_focus_areas IS
    'A client''s own brief focus areas. A shipped code replaces the shipped area for that client; a hidden row removes it. Read over the shipped set by brief-config.ts.';
COMMENT ON COLUMN ops.brief_focus_areas.passes IS 'Extra evidence the worker gathers when the area is on. BORROWER_FINANCIALS: new borrower financials, quarter over quarter and year over year.';

-- A client's rows, in the shape brief-config.ts reads.
CREATE OR REPLACE FUNCTION ops.brief_config_rows(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT jsonb_build_object(
        'personas', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'code', p.persona_code,
                'hidden', p.is_hidden,
                'name', p.name,
                'audience', p.audience,
                'description', p.description,
                'voice', p.voice,
                'windowDays', p.window_days,
                'domains', to_jsonb(p.domains),
                'themes', p.themes,
                'focus', p.focus,
                'displayOrder', p.display_order
            ) ORDER BY p.display_order, p.persona_code)
            FROM ops.brief_personas AS p
            WHERE p.client_id = p_client_id
        ), '[]'::jsonb),
        'focusAreas', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'code', a.area_code,
                'hidden', a.is_hidden,
                'name', a.name,
                'description', a.description,
                'surfaceTabs', to_jsonb(a.surface_tabs),
                'sections', to_jsonb(a.sections),
                'domains', to_jsonb(a.domains),
                'minChangePct', a.min_change_pct,
                'minChangePoints', a.min_change_points,
                'compare', to_jsonb(a.compare),
                'passes', to_jsonb(a.passes),
                'displayOrder', a.display_order
            ) ORDER BY a.display_order, a.area_code)
            FROM ops.brief_focus_areas AS a
            WHERE a.client_id = p_client_id
        ), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION ops.brief_config_rows(UUID) FROM PUBLIC, anon, authenticated;

-- The caller's client's rows, for the Assistant page.
CREATE OR REPLACE FUNCTION public.assistant_brief_config()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT ops.brief_config_rows(ops.assistant_client());
$$;

REVOKE ALL ON FUNCTION public.assistant_brief_config() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_brief_config() TO authenticated;

-- As in 20261129090000, passing over a persona the client hid.
CREATE OR REPLACE FUNCTION ops.brief_persona_for(p_user_id UUID, p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    WITH hidden AS (
        SELECT h.persona_code FROM ops.brief_personas AS h
        WHERE h.client_id = p_client_id AND h.is_hidden
    )
    SELECT COALESCE(
        (SELECT jsonb_build_object('persona', s.brief_persona, 'source', 'PERSON')
         FROM ops.assistant_settings AS s
         WHERE s.user_id = p_user_id AND s.client_id = p_client_id AND s.brief_persona IS NOT NULL
           AND s.brief_persona NOT IN (SELECT persona_code FROM hidden)),
        (SELECT jsonb_build_object('persona', d.persona, 'source', 'ROLE', 'role', r.role_name)
         FROM ops.brief_persona_defaults AS d
         JOIN tenancy.user_roles AS ur ON ur.role_id = d.role_id AND ur.client_id = d.client_id
         JOIN tenancy.roles AS r ON r.id = d.role_id
         WHERE d.client_id = p_client_id AND ur.user_id = p_user_id
           AND d.persona NOT IN (SELECT persona_code FROM hidden)
         ORDER BY r.role_name, d.persona
         LIMIT 1),
        (SELECT jsonb_build_object('persona', d.persona, 'source', 'CLIENT')
         FROM ops.brief_persona_defaults AS d
         WHERE d.client_id = p_client_id AND d.role_id IS NULL
           AND d.persona NOT IN (SELECT persona_code FROM hidden)),
        jsonb_build_object('persona', 'EXECUTIVE', 'source', 'DEFAULT')
    );
$$;

REVOKE ALL ON FUNCTION ops.brief_persona_for(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- As in 20261129100000, plus the client's brief configuration.
CREATE OR REPLACE FUNCTION public.job_run_assistant_collect(
    p_user_id UUID,
    p_client_id UUID,
    p_delivery TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, public, pg_temp
AS $$
DECLARE
    v_delivery TEXT := upper(btrim(COALESCE(p_delivery, '')));
    v_events JSONB;
    v_more BOOLEAN;
    v_follows JSONB;
    v_settings ops.assistant_settings;
    v_last TIMESTAMPTZ;
BEGIN
    IF v_delivery NOT IN ('DIGEST', 'IMMEDIATE') THEN
        RAISE EXCEPTION 'Delivery must be DIGEST or IMMEDIATE' USING ERRCODE = '22023';
    END IF;
    PERFORM ops.assume_user(p_user_id, p_client_id);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', picked.id,
        'kind', picked.kind,
        'summary', picked.summary,
        'occurredAt', picked.occurred_at,
        'subjectType', picked.subject_type,
        'subjectId', picked.subject_id,
        'subjectCode', picked.subject_code,
        'href', picked.payload ->> 'href'
    ) ORDER BY picked.occurred_at, picked.id), '[]'::jsonb)
    INTO v_events
    FROM (
        SELECT e.id, e.kind, e.summary, e.occurred_at, e.subject_type, e.subject_id, e.subject_code, e.payload
        FROM ops.assistant_pending(p_user_id, p_client_id, v_delivery) AS e
        ORDER BY e.occurred_at, e.id
        LIMIT 40
    ) AS picked;

    SELECT EXISTS (
        SELECT 1
        FROM ops.assistant_pending(p_user_id, p_client_id, v_delivery)
        OFFSET 40
    ) INTO v_more;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', f.id,
        'subjectType', f.subject_type,
        'subjectId', f.subject_id,
        'subjectCode', f.subject_code,
        'label', f.label,
        'delivery', f.delivery
    ) ORDER BY f.created_at, f.id), '[]'::jsonb)
    INTO v_follows
    FROM ops.assistant_follows AS f
    WHERE f.user_id = p_user_id AND f.client_id = p_client_id;

    SELECT * INTO v_settings FROM ops.assistant_settings WHERE user_id = p_user_id AND client_id = p_client_id;
    IF v_settings.briefing_conversation_id IS NOT NULL THEN
        SELECT max(m.created_at) INTO v_last
        FROM public.chat_messages AS m
        WHERE m.conversation_id = v_settings.briefing_conversation_id AND m.role = 'model';
    END IF;

    RETURN jsonb_build_object(
        'events', v_events,
        'truncated', COALESCE(v_more, FALSE),
        'follows', v_follows,
        'persona', ops.brief_persona_for(p_user_id, p_client_id) ->> 'persona',
        'windowDays', v_settings.brief_window_days,
        'lastBriefAt', v_last,
        'focus', ops.brief_focus_rows(p_user_id, p_client_id),
        'briefConfig', ops.brief_config_rows(p_client_id)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
