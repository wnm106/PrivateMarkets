-- Who a morning brief is written for (see packages/graphql/src/lib/brief-personas.ts).
--
-- A persona decides what the analyst looks for and how far back it looks.
-- The person chooses one on the Assistant page. Until they do, the default set
-- for one of their roles in the client applies, then the client's default,
-- then EXECUTIVE. Defaults are data: ops.brief_persona_defaults, one row per
-- client and role, or per client with no role.
--
-- job_run_assistant_collect now also returns the persona, the window in days,
-- and when the last brief was written, so the writer knows what "new" means.

ALTER TABLE ops.assistant_settings
    ADD COLUMN IF NOT EXISTS brief_persona VARCHAR(32),
    ADD COLUMN IF NOT EXISTS brief_window_days INTEGER;

ALTER TABLE ops.assistant_settings DROP CONSTRAINT IF EXISTS assistant_settings_brief_persona;
ALTER TABLE ops.assistant_settings ADD CONSTRAINT assistant_settings_brief_persona
    CHECK (brief_persona IS NULL OR brief_persona ~ '^[A-Z_]{2,32}$');
ALTER TABLE ops.assistant_settings DROP CONSTRAINT IF EXISTS assistant_settings_brief_window;
ALTER TABLE ops.assistant_settings ADD CONSTRAINT assistant_settings_brief_window
    CHECK (brief_window_days IS NULL OR brief_window_days IN (1, 7, 30));

COMMENT ON COLUMN ops.assistant_settings.brief_persona IS 'Who the brief is written for, chosen by the person. NULL: their role''s default, the client''s, or EXECUTIVE.';
COMMENT ON COLUMN ops.assistant_settings.brief_window_days IS 'How far back the brief looks for what changed: 1, 7 or 30 days. NULL: the persona''s default.';

CREATE TABLE IF NOT EXISTS ops.brief_persona_defaults (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    role_id UUID REFERENCES tenancy.roles(id) ON DELETE CASCADE,
    persona VARCHAR(32) NOT NULL CHECK (persona ~ '^[A-Z_]{2,32}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS brief_persona_defaults_role ON ops.brief_persona_defaults (client_id, role_id) WHERE role_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS brief_persona_defaults_client ON ops.brief_persona_defaults (client_id) WHERE role_id IS NULL;
ALTER TABLE ops.brief_persona_defaults ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE ops.brief_persona_defaults IS
    'The brief persona a role gets in a client until the person chooses their own. A row with no role is the client''s default.';

-- The persona that applies to a person, and where it came from.
CREATE OR REPLACE FUNCTION ops.brief_persona_for(p_user_id UUID, p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(
        (SELECT jsonb_build_object('persona', s.brief_persona, 'source', 'PERSON')
         FROM ops.assistant_settings AS s
         WHERE s.user_id = p_user_id AND s.client_id = p_client_id AND s.brief_persona IS NOT NULL),
        (SELECT jsonb_build_object('persona', d.persona, 'source', 'ROLE', 'role', r.role_name)
         FROM ops.brief_persona_defaults AS d
         JOIN tenancy.user_roles AS ur ON ur.role_id = d.role_id AND ur.client_id = d.client_id
         JOIN tenancy.roles AS r ON r.id = d.role_id
         WHERE d.client_id = p_client_id AND ur.user_id = p_user_id
         ORDER BY r.role_name, d.persona
         LIMIT 1),
        (SELECT jsonb_build_object('persona', d.persona, 'source', 'CLIENT')
         FROM ops.brief_persona_defaults AS d
         WHERE d.client_id = p_client_id AND d.role_id IS NULL),
        jsonb_build_object('persona', 'EXECUTIVE', 'source', 'DEFAULT')
    );
$$;

REVOKE ALL ON FUNCTION ops.brief_persona_for(UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.assistant_settings_get()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_client UUID := ops.assistant_client();
    v_row ops.assistant_settings;
    v_persona JSONB := ops.brief_persona_for(auth.uid(), v_client);
BEGIN
    SELECT * INTO v_row
    FROM ops.assistant_settings
    WHERE user_id = auth.uid() AND client_id = v_client;
    RETURN jsonb_build_object(
        'is_enabled', COALESCE(v_row.is_enabled, FALSE),
        'preset', COALESCE(v_row.preset, 'WEEKDAY_MORNING'),
        'timezone', COALESCE(v_row.timezone, 'UTC'),
        'morning_hour', COALESCE(v_row.morning_hour, 7),
        'next_delivery_at', v_row.next_delivery_at,
        'follow_count', (
            SELECT count(*) FROM ops.assistant_follows
            WHERE user_id = auth.uid() AND client_id = v_client
        ),
        'brief_persona', v_persona ->> 'persona',
        'brief_persona_source', v_persona ->> 'source',
        'brief_persona_role', v_persona ->> 'role',
        'brief_window_days', v_row.brief_window_days
    );
END;
$$;

-- The caller's own persona and window. NULL returns either to the default.
CREATE OR REPLACE FUNCTION public.assistant_brief_persona_save(p_persona TEXT, p_window_days INTEGER)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_client UUID := ops.assistant_client();
    v_persona TEXT := NULLIF(upper(btrim(COALESCE(p_persona, ''))), '');
BEGIN
    IF v_persona IS NOT NULL AND v_persona !~ '^[A-Z_]{2,32}$' THEN
        RAISE EXCEPTION 'That is not a brief persona' USING ERRCODE = '22023';
    END IF;
    IF p_window_days IS NOT NULL AND p_window_days NOT IN (1, 7, 30) THEN
        RAISE EXCEPTION 'A brief looks back 1, 7 or 30 days' USING ERRCODE = '22023';
    END IF;
    INSERT INTO ops.assistant_settings (user_id, client_id, brief_persona, brief_window_days)
    VALUES (auth.uid(), v_client, v_persona, p_window_days)
    ON CONFLICT (user_id, client_id) DO UPDATE
        SET brief_persona = EXCLUDED.brief_persona,
            brief_window_days = EXCLUDED.brief_window_days,
            updated_at = NOW();
    RETURN public.assistant_settings_get();
END;
$$;

REVOKE ALL ON FUNCTION public.assistant_brief_persona_save(TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_brief_persona_save(TEXT, INTEGER) TO authenticated;

-- As in 20261128160000, plus the persona, the window and the last brief.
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
        'lastBriefAt', v_last
    );
END;
$$;

REVOKE ALL ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
