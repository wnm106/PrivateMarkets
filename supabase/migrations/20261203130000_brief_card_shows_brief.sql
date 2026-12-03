-- The home brief card shows the person's latest brief, not their latest alert.
--
-- The morning brief and the immediate alerts ("A workflow needs you") are both
-- written into the person's briefing chat by job_run_assistant_commit, and
-- home_brief showed whichever note was newest. An alert written a second after
-- a brief buried it, so a brief that was written looked as if it never came.
--
-- A brief (a digest, p_advance) is now saved with model 'assistant-brief';
-- alerts keep 'assistant'. home_brief shows the newest brief, and falls back to
-- the newest note when no brief has been saved since this change.

CREATE OR REPLACE FUNCTION public.job_run_assistant_commit(
    p_user_id UUID,
    p_client_id UUID,
    p_event_ids UUID[],
    p_content TEXT,
    p_advance BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, public, pg_temp
AS $$
DECLARE
    v_content TEXT := btrim(COALESCE(p_content, ''));
    v_named INTEGER := COALESCE(cardinality(p_event_ids), 0);
    v_ids UUID[];
    v_conversation UUID;
    v_count INTEGER;
BEGIN
    IF v_content = '' THEN
        RAISE EXCEPTION 'A briefing needs text' USING ERRCODE = '22023';
    END IF;
    PERFORM ops.assume_user(p_user_id, p_client_id);

    SELECT array_agg(e.id ORDER BY e.occurred_at, e.id)
    INTO v_ids
    FROM ops.assistant_pending(p_user_id, p_client_id, CASE WHEN COALESCE(p_advance, FALSE) THEN 'DIGEST' ELSE 'IMMEDIATE' END) AS e
    WHERE e.id = ANY (COALESCE(p_event_ids, ARRAY[]::UUID[]));

    v_count := COALESCE(cardinality(v_ids), 0);
    -- Events were named and every one was already said: nothing new to send.
    -- A digest that names none is a standing brief, and is sent.
    IF v_count = 0 AND (v_named > 0 OR NOT COALESCE(p_advance, FALSE)) THEN
        IF COALESCE(p_advance, FALSE) THEN
            PERFORM public.job_run_assistant_advance(p_user_id, p_client_id);
        END IF;
        RETURN jsonb_build_object('delivered', FALSE, 'events', 0, 'conversationId', NULL);
    END IF;

    IF v_count > 0 THEN
        INSERT INTO ops.assistant_receipts (user_id, event_id)
        SELECT p_user_id, event_id FROM unnest(v_ids) AS event_id
        ON CONFLICT DO NOTHING;
    END IF;

    SELECT briefing_conversation_id INTO v_conversation
    FROM ops.assistant_settings
    WHERE user_id = p_user_id AND client_id = p_client_id;

    IF v_conversation IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.chat_conversations
        WHERE id = v_conversation AND created_by = p_user_id
    ) THEN
        INSERT INTO public.chat_conversations (created_by, title, tool_context, page_context)
        VALUES (p_user_id, 'Briefing', 'general', 'assistant')
        RETURNING id INTO v_conversation;
    END IF;

    INSERT INTO ops.assistant_settings (user_id, client_id, briefing_conversation_id)
    VALUES (p_user_id, p_client_id, v_conversation)
    ON CONFLICT (user_id, client_id) DO UPDATE
        SET briefing_conversation_id = EXCLUDED.briefing_conversation_id,
            updated_at = NOW();

    INSERT INTO public.chat_messages (conversation_id, role, content, model)
    VALUES (v_conversation, 'model', left(v_content, 20000),
            CASE WHEN COALESCE(p_advance, FALSE) THEN 'assistant-brief' ELSE 'assistant' END);

    IF COALESCE(p_advance, FALSE) THEN
        PERFORM public.job_run_assistant_advance(p_user_id, p_client_id);
    END IF;

    RETURN jsonb_build_object(
        'delivered', TRUE,
        'events', v_count,
        'conversationId', v_conversation
    );
END;
$$;

-- The caller's assistant settings and their latest brief: the newest note saved
-- as a brief, or the newest note of any kind when none has been.
CREATE OR REPLACE FUNCTION public.home_brief()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, public, pg_temp
AS $$
DECLARE
    v_client UUID := ops.home_client();
    v_settings ops.assistant_settings;
    v_content TEXT;
    v_delivered_at TIMESTAMPTZ;
BEGIN
    IF v_client IS NULL THEN
        RETURN jsonb_build_object('available', FALSE);
    END IF;
    SELECT * INTO v_settings FROM ops.assistant_settings
    WHERE user_id = auth.uid() AND client_id = v_client;

    IF v_settings.briefing_conversation_id IS NOT NULL THEN
        SELECT m.content, m.created_at INTO v_content, v_delivered_at
        FROM public.chat_messages AS m
        JOIN public.chat_conversations AS c ON c.id = m.conversation_id
        WHERE m.conversation_id = v_settings.briefing_conversation_id
          AND c.created_by = auth.uid()
          AND m.role = 'model'
        ORDER BY (m.model = 'assistant-brief') DESC, m.created_at DESC
        LIMIT 1;
    END IF;

    RETURN jsonb_build_object(
        'available', TRUE,
        'enabled', COALESCE(v_settings.is_enabled, FALSE),
        'preset', COALESCE(v_settings.preset, 'WEEKDAY_MORNING'),
        'next_delivery_at', v_settings.next_delivery_at,
        'conversation_id', v_settings.briefing_conversation_id,
        'content', v_content,
        'delivered_at', v_delivered_at,
        'follow_count', (
            SELECT count(*) FROM ops.assistant_follows
            WHERE user_id = auth.uid() AND client_id = v_client
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.job_run_assistant_commit(UUID, UUID, UUID[], TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_commit(UUID, UUID, UUID[], TEXT, BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION public.home_brief() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.home_brief() TO authenticated;

COMMENT ON FUNCTION public.home_brief() IS
    'The caller''s assistant settings and their latest brief for the one client in the session. Alerts written after a brief do not replace it.';

NOTIFY pgrst, 'reload schema';
