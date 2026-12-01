-- What a person's brief pays attention to (packages/graphql/src/lib/brief-focus.ts).
--
-- A persona turns focus areas on by default. A person's own choices are rows
-- here: an area on or off, pinned (always a card), and the change that counts
-- as material. No row for an area: the persona's default.
--
-- job_run_assistant_collect also returns the rows, as 'focus'.

CREATE TABLE IF NOT EXISTS ops.brief_focus (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    area_code VARCHAR(32) NOT NULL CHECK (area_code ~ '^[A-Z_]{2,32}$'),
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
    min_change_pct NUMERIC CHECK (min_change_pct IS NULL OR min_change_pct BETWEEN 0 AND 100),
    min_change_points NUMERIC CHECK (min_change_points IS NULL OR min_change_points BETWEEN 0 AND 100),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, client_id, area_code)
);

ALTER TABLE ops.brief_focus ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE ops.brief_focus IS
    'A person''s choices for what their brief pays attention to: a focus area on or off, pinned, and the change that counts as material. Missing areas follow the persona.';

CREATE OR REPLACE FUNCTION ops.brief_focus_rows(p_user_id UUID, p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'areaCode', f.area_code,
        'enabled', f.is_enabled,
        'pinned', f.is_pinned,
        'minChangePct', f.min_change_pct,
        'minChangePoints', f.min_change_points
    ) ORDER BY f.area_code), '[]'::jsonb)
    FROM ops.brief_focus AS f
    WHERE f.user_id = p_user_id AND f.client_id = p_client_id;
$$;

REVOKE ALL ON FUNCTION ops.brief_focus_rows(UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.assistant_brief_focus_list()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT ops.brief_focus_rows(auth.uid(), ops.assistant_client());
$$;

-- Replaces the caller's choices. An empty list returns every area to the persona's default.
CREATE OR REPLACE FUNCTION public.assistant_brief_focus_save(p_areas JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_client UUID := ops.assistant_client();
    v_item JSONB;
BEGIN
    IF p_areas IS NOT NULL AND jsonb_typeof(p_areas) <> 'array' THEN
        RAISE EXCEPTION 'Focus areas are a list' USING ERRCODE = '22023';
    END IF;
    DELETE FROM ops.brief_focus WHERE user_id = auth.uid() AND client_id = v_client;
    FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_areas, '[]'::jsonb)) LOOP
        IF COALESCE(v_item ->> 'areaCode', '') !~ '^[A-Z_]{2,32}$' THEN
            RAISE EXCEPTION 'That is not a focus area' USING ERRCODE = '22023';
        END IF;
        INSERT INTO ops.brief_focus (user_id, client_id, area_code, is_enabled, is_pinned, min_change_pct, min_change_points)
        VALUES (
            auth.uid(), v_client, v_item ->> 'areaCode',
            COALESCE((v_item ->> 'enabled')::boolean, TRUE),
            COALESCE((v_item ->> 'pinned')::boolean, FALSE),
            NULLIF(v_item ->> 'minChangePct', '')::numeric,
            NULLIF(v_item ->> 'minChangePoints', '')::numeric
        )
        ON CONFLICT (user_id, client_id, area_code) DO UPDATE
            SET is_enabled = EXCLUDED.is_enabled,
                is_pinned = EXCLUDED.is_pinned,
                min_change_pct = EXCLUDED.min_change_pct,
                min_change_points = EXCLUDED.min_change_points,
                updated_at = NOW();
    END LOOP;
    RETURN ops.brief_focus_rows(auth.uid(), v_client);
END;
$$;

REVOKE ALL ON FUNCTION public.assistant_brief_focus_list() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistant_brief_focus_save(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_brief_focus_list() TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_brief_focus_save(JSONB) TO authenticated;

-- As in 20261129090000, plus the person's focus rows.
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
        'focus', ops.brief_focus_rows(p_user_id, p_client_id)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
