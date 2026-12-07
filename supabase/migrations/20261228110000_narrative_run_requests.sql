-- A narrative written from the page runs in the worker.
--
-- Until now Run on a record's Narrative tab drove the run from the browser: start, each section, finish,
-- review, one request at a time. Leaving the page stopped it part way. Now the page queues a
-- narrative.run job for the person, as a schedule does, and the worker writes the whole report
-- (packages/worker/src/narratives.ts). The page shows the report being written from the saved run, and
-- anyone who opens the record meanwhile sees it too.
--
--   * narrative_run_request queues the run. Anyone who can read the record may ask for one (as anyone
--     who can read it may schedule one). One run per narrative per record is in flight at a time: a
--     second request returns the one already queued or running.
--   * The job is written for the person who asked (requested_by), at the As Of date they chose. The
--     worker checks again that they belong to the client and can read the record before it starts.
--   * narrative_run_requests lists a record's narrative runs that are queued or running, and those
--     that finished in the last hour, so the page can say what is being written and what failed.
--   * One attempt: a run that fails part way has already spent model credits, so it is not retried.

CREATE OR REPLACE FUNCTION ops.narrative_request_json(r ops.job_runs)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', r.id,
        'narrativeId', r.payload ->> 'narrativeId',
        'entityId', r.payload ->> 'entityId',
        'asOfDate', r.payload ->> 'asOfDate',
        'scheduled', r.schedule_id IS NOT NULL,
        'status', r.status,
        'createdAt', r.created_at,
        'startedAt', r.started_at,
        'finishedAt', r.finished_at,
        'errorMessage', r.error_message,
        'narrativeRunId', r.result ->> 'runId',
        'requestedByLabel', (
            SELECT COALESCE(
                NULLIF((SELECT p.display_name FROM tenancy.profiles AS p WHERE p.id = u.id), ''),
                NULLIF(u.raw_user_meta_data ->> 'full_name', ''),
                NULLIF(u.raw_user_meta_data ->> 'name', ''),
                u.email
            )
            FROM auth.users u WHERE u.id = r.requested_by
        ),
        'mine', r.requested_by = auth.uid()
    );
$$;

CREATE OR REPLACE FUNCTION public.narrative_run_request(
    p_narrative_id UUID,
    p_entity_id UUID,
    p_as_of_date DATE
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, public, pg_temp
AS $$
DECLARE
    v_clients UUID[];
    v_client UUID;
    v_key TEXT;
    v_id UUID;
    v_row ops.job_runs;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to write a narrative' USING ERRCODE = '42501';
    END IF;
    IF p_narrative_id IS NULL OR p_entity_id IS NULL THEN
        RAISE EXCEPTION 'A narrative and a record are required' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(cid) INTO v_clients FROM tenancy.current_client_ids() AS cid;
    IF v_clients IS NULL OR cardinality(v_clients) = 0 THEN
        RAISE EXCEPTION 'Open the client you are working in first' USING ERRCODE = '42501';
    END IF;
    IF cardinality(v_clients) > 1 THEN
        RAISE EXCEPTION 'This session can see more than one client, so it cannot tell which one the narrative is for. Open the client you are working in first.'
            USING ERRCODE = '22023';
    END IF;
    v_client := v_clients[1];
    IF NOT tenancy.has_permission(v_client, 'entity.read') OR NOT tenancy.has_entity_access(p_entity_id, 'READ') THEN
        RAISE EXCEPTION 'You cannot see this record' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.narrative_templates WHERE id = p_narrative_id AND is_active) THEN
        RAISE EXCEPTION 'That narrative was not found or is switched off' USING ERRCODE = 'P0002';
    END IF;

    v_key := 'narrative-run:' || p_narrative_id::text || ':' || p_entity_id::text;
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key, requested_by)
    VALUES (
        v_client,
        'narrative.run',
        jsonb_build_object(
            'narrativeId', p_narrative_id,
            'entityId', p_entity_id,
            'asOfDate', to_char(COALESCE(p_as_of_date, CURRENT_DATE), 'YYYY-MM-DD'),
            'origin', 'APP'
        ),
        1,
        v_key,
        auth.uid()
    )
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
    RETURNING id INTO v_id;

    -- Null when this narrative is already being written for this record: return that run.
    IF v_id IS NULL THEN
        SELECT * INTO v_row FROM ops.job_runs WHERE dedupe_key = v_key AND status IN ('QUEUED', 'RUNNING');
    ELSE
        SELECT * INTO v_row FROM ops.job_runs WHERE id = v_id;
    END IF;
    RETURN ops.narrative_request_json(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.narrative_run_requests(p_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, public, pg_temp
AS $$
BEGIN
    IF p_entity_id IS NULL OR NOT tenancy.has_entity_access(p_entity_id, 'READ') THEN
        RETURN '[]'::jsonb;
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(ops.narrative_request_json(r) ORDER BY r.created_at DESC)
        FROM ops.job_runs AS r
        WHERE r.job_type = 'narrative.run'
          AND r.client_id IN (SELECT tenancy.current_client_ids())
          AND r.payload ->> 'entityId' = p_entity_id::text
          AND (r.status IN ('QUEUED', 'RUNNING') OR r.finished_at > now() - interval '1 hour')
    ), '[]'::jsonb);
END;
$$;

-- Finds a record's recent narrative jobs without reading every job the client has run.
CREATE INDEX IF NOT EXISTS job_runs_narrative_entity
    ON ops.job_runs ((payload ->> 'entityId'), created_at DESC)
    WHERE job_type = 'narrative.run';

REVOKE ALL ON FUNCTION ops.narrative_request_json(ops.job_runs) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.narrative_run_request(UUID, UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.narrative_run_requests(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.narrative_run_request(UUID, UUID, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.narrative_run_requests(UUID) TO authenticated, service_role;
