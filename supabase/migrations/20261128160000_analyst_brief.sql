-- The morning brief is written by an analyst, topic by topic.
--
-- Until now a brief was a list of the events a person's follows produced, and
-- a morning with no events sent nothing. The brief is now written by a model
-- that reads each followed record as the person, so it needs:
--
--   job_run_assistant_collect  also returns what the person follows, so the
--                              writer knows the topics, not just the events.
--   job_run_assistant_commit   delivers a brief that names no events: a
--                              standing read on what the person follows. A
--                              brief that names events, all of which were
--                              already delivered, still sends nothing, as
--                              before.

CREATE OR REPLACE FUNCTION public.job_run_assistant_collect(
    p_user_id UUID,
    p_client_id UUID,
    p_delivery TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_delivery TEXT := upper(btrim(COALESCE(p_delivery, '')));
    v_events JSONB;
    v_more BOOLEAN;
    v_follows JSONB;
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

    RETURN jsonb_build_object('events', v_events, 'truncated', COALESCE(v_more, FALSE), 'follows', v_follows);
END;
$$;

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
    VALUES (v_conversation, 'model', left(v_content, 20000), 'assistant');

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

REVOKE ALL ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.job_run_assistant_commit(UUID, UUID, UUID[], TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_collect(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.job_run_assistant_commit(UUID, UUID, UUID[], TEXT, BOOLEAN) TO service_role;

COMMENT ON FUNCTION public.job_run_assistant_commit(UUID, UUID, UUID[], TEXT, BOOLEAN) IS
    'Writes a brief into the person''s briefing chat. A digest that names no events is a standing brief and is sent; one whose named events were all said already is not.';

NOTIFY pgrst, 'reload schema';
