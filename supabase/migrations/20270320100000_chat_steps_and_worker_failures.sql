-- Kept records of what the assistant did and of requests the web Worker could not finish.
--
-- ops.chat_steps: one row per tool step of an assistant turn, written when the step
-- starts and updated when it ends. A turn that stops midway (the Worker ran out of
-- memory, say) still leaves the steps it ran, which the turn's chat_messages row,
-- written only when the turn finishes, does not.
--
-- ops.worker_failures: one row per request the web Worker did not finish cleanly
-- (exceeded memory or CPU, threw, was cancelled), as Cloudflare reports it to the
-- tail Worker (workers/tail-log). Cloudflare keeps its own logs for days; these stay.

CREATE TABLE IF NOT EXISTS ops.chat_steps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    turn_id UUID NOT NULL,
    conversation_id UUID,
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE SET NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    step INTEGER NOT NULL CHECK (step > 0),
    tool TEXT NOT NULL,
    args JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL CHECK (status IN ('running', 'done', 'error', 'held')),
    error TEXT,
    result_chars INTEGER CHECK (result_chars IS NULL OR result_chars >= 0),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    UNIQUE (turn_id, step)
);

CREATE INDEX IF NOT EXISTS idx_chat_steps_user_started ON ops.chat_steps (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_steps_client_started ON ops.chat_steps (client_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_steps_conversation ON ops.chat_steps (conversation_id) WHERE conversation_id IS NOT NULL;

COMMENT ON TABLE ops.chat_steps IS
    'One row per tool step of an assistant turn, written as it starts and updated as it ends, so a turn that stops midway keeps its steps.';

ALTER TABLE ops.chat_steps ENABLE ROW LEVEL SECURITY;

-- Read like model-call audits: inside the clients the session can see.
DROP POLICY IF EXISTS chat_steps_read ON ops.chat_steps;
CREATE POLICY chat_steps_read ON ops.chat_steps
    FOR SELECT USING (ops.agent_call_visible(client_id));

GRANT SELECT ON ops.chat_steps TO authenticated;

-- Starts (p_status 'running') or ends a step. A signed-in caller is recorded as themselves,
-- on a client their session can see, and can only end their own steps.
CREATE OR REPLACE FUNCTION public.record_chat_step(
    p_turn_id UUID,
    p_conversation_id UUID,
    p_client_id UUID,
    p_step INTEGER,
    p_tool TEXT,
    p_args JSONB,
    p_status TEXT,
    p_error TEXT DEFAULT NULL,
    p_result_chars INTEGER DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_service BOOLEAN := ops.is_service_role();
    v_user UUID := auth.uid();
    v_client UUID := p_client_id;
    v_status TEXT := CASE WHEN p_status IN ('running', 'done', 'error', 'held') THEN p_status ELSE 'error' END;
    v_id UUID;
BEGIN
    IF NOT v_service AND v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in before recording a chat step';
    END IF;
    IF p_turn_id IS NULL OR p_step IS NULL OR p_step < 1 THEN
        RAISE EXCEPTION 'A chat step needs its turn and a step number';
    END IF;
    IF NOT v_service THEN
        IF v_client IS NULL THEN
            SELECT c INTO v_client FROM tenancy.current_client_ids() AS c LIMIT 1;
        ELSIF v_client NOT IN (SELECT tenancy.current_client_ids()) THEN
            RAISE EXCEPTION 'That client is not available in this session';
        END IF;
    END IF;

    INSERT INTO ops.chat_steps AS s (
        turn_id, conversation_id, client_id, user_id, step, tool, args, status, error, result_chars, finished_at
    ) VALUES (
        p_turn_id,
        p_conversation_id,
        v_client,
        v_user,
        p_step,
        left(COALESCE(NULLIF(btrim(p_tool), ''), 'unknown'), 200),
        COALESCE(p_args, '{}'::jsonb),
        v_status,
        NULLIF(left(COALESCE(p_error, ''), 2000), ''),
        CASE WHEN p_result_chars IS NULL OR p_result_chars < 0 THEN NULL ELSE p_result_chars END,
        CASE WHEN v_status = 'running' THEN NULL ELSE NOW() END
    )
    ON CONFLICT (turn_id, step) DO UPDATE
        SET status = EXCLUDED.status,
            error = COALESCE(EXCLUDED.error, s.error),
            result_chars = COALESCE(EXCLUDED.result_chars, s.result_chars),
            finished_at = EXCLUDED.finished_at
        WHERE v_service OR s.user_id = v_user
    RETURNING s.id INTO v_id;

    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.record_chat_step IS
    'Starts or ends one tool step of an assistant turn in ops.chat_steps. A signed-in caller is recorded as themselves and ends only their own steps.';

REVOKE ALL ON FUNCTION public.record_chat_step(UUID, UUID, UUID, INTEGER, TEXT, JSONB, TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_chat_step(UUID, UUID, UUID, INTEGER, TEXT, JSONB, TEXT, TEXT, INTEGER) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS ops.worker_failures (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at TIMESTAMPTZ NOT NULL,
    script TEXT NOT NULL,
    outcome TEXT NOT NULL,
    method TEXT,
    path TEXT,
    status INTEGER,
    wall_ms INTEGER,
    cpu_ms INTEGER,
    ray_id TEXT,
    version_id TEXT,
    exceptions JSONB NOT NULL DEFAULT '[]'::jsonb,
    logs JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_worker_failures_occurred ON ops.worker_failures (occurred_at DESC);

COMMENT ON TABLE ops.worker_failures IS
    'One row per request the web Worker did not finish cleanly, as Cloudflare reported it to the tail Worker. Kept after Cloudflare drops its logs.';

ALTER TABLE ops.worker_failures ENABLE ROW LEVEL SECURITY;

-- Request paths and logs span every client, so only tenant admins read them.
DROP POLICY IF EXISTS worker_failures_read ON ops.worker_failures;
CREATE POLICY worker_failures_read ON ops.worker_failures
    FOR SELECT USING (tenancy.is_tenant_admin());

GRANT SELECT ON ops.worker_failures TO authenticated;

-- Written only by the tail Worker, with the service role.
CREATE OR REPLACE FUNCTION public.record_worker_failure(p_event JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF NOT ops.is_service_role() THEN
        RAISE EXCEPTION 'Only the tail Worker records Worker failures';
    END IF;
    INSERT INTO ops.worker_failures (
        occurred_at, script, outcome, method, path, status, wall_ms, cpu_ms, ray_id, version_id, exceptions, logs
    ) VALUES (
        COALESCE((p_event->>'occurredAt')::timestamptz, NOW()),
        left(COALESCE(NULLIF(p_event->>'script', ''), 'unknown'), 200),
        left(COALESCE(NULLIF(p_event->>'outcome', ''), 'unknown'), 60),
        left(p_event->>'method', 16),
        left(p_event->>'path', 2000),
        (p_event->>'status')::integer,
        (p_event->>'wallMs')::integer,
        (p_event->>'cpuMs')::integer,
        left(p_event->>'rayId', 64),
        left(p_event->>'versionId', 64),
        CASE WHEN jsonb_typeof(p_event->'exceptions') = 'array' THEN p_event->'exceptions' ELSE '[]'::jsonb END,
        CASE WHEN jsonb_typeof(p_event->'logs') = 'array' THEN p_event->'logs' ELSE '[]'::jsonb END
    )
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.record_worker_failure IS
    'Appends one Worker failure reported by the tail Worker. Service role only.';

REVOKE ALL ON FUNCTION public.record_worker_failure(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_worker_failure(JSONB) TO service_role;
