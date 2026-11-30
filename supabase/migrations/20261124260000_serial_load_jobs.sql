-- A large file is staged and promoted by the worker, one load at a time per client.
--
-- Staging a 30,000-row file took 14 minutes on the hosted database, well past
-- the 300 seconds a web request may run, and every client's nightly loads
-- write to the same tables. The Load data screen now queues a file of 5,000
-- rows or more as a job (load.stage, load.promote) and follows it.
--
-- serial_key: runs that share a key run one at a time, in the order they were
-- queued. A load is queued with 'load:' and its client, so a client's loads
-- run in turn and one client cannot fill the worker with its own. job_claim
-- takes no run whose key already has a live run, takes at most one per key,
-- and claims one caller at a time so two workers cannot start the same key
-- together. Runs without a key are claimed as before.

ALTER TABLE ops.job_runs
    ADD COLUMN IF NOT EXISTS serial_key TEXT;

COMMENT ON COLUMN ops.job_runs.serial_key IS
    'Runs that share it run one at a time, in queue order. A load is queued with load:<client>.';

CREATE INDEX IF NOT EXISTS job_runs_serial_running
    ON ops.job_runs (serial_key) WHERE serial_key IS NOT NULL AND status = 'RUNNING';

CREATE OR REPLACE FUNCTION public.job_claim(
    p_worker TEXT,
    p_limit INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 300,
    p_job_types TEXT[] DEFAULT NULL
) RETURNS SETOF JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
BEGIN
    IF NULLIF(btrim(COALESCE(p_worker, '')), '') IS NULL THEN
        RAISE EXCEPTION 'A worker name is required' USING ERRCODE = '22023';
    END IF;

    -- One claim at a time: two workers must not each start a run of the same key.
    -- A claim is a few index reads, so callers wait milliseconds.
    PERFORM pg_advisory_xact_lock(hashtext('ops.job_claim'));

    -- A worker died on the last allowed attempt.
    UPDATE ops.job_runs
       SET status = 'FAILED',
           finished_at = NOW(),
           updated_at = NOW(),
           locked_by = NULL,
           lease_expires_at = NULL,
           error_message = 'The worker stopped responding on the last attempt'
     WHERE status = 'RUNNING'
       AND lease_expires_at < NOW()
       AND attempts >= max_attempts;

    RETURN QUERY
    WITH ready AS (
        SELECT r.id, r.serial_key, r.priority, r.run_after, r.created_at
        FROM ops.job_runs AS r
        WHERE (
                (r.status = 'QUEUED' AND r.run_after <= NOW())
             OR (r.status = 'RUNNING' AND r.lease_expires_at < NOW())
              )
          AND (p_job_types IS NULL OR r.job_type = ANY (p_job_types))
          -- A key with a live run waits for it.
          AND (r.serial_key IS NULL OR NOT EXISTS (
                SELECT 1 FROM ops.job_runs AS o
                WHERE o.serial_key = r.serial_key
                  AND o.status = 'RUNNING'
                  AND o.lease_expires_at >= NOW()
                  AND o.id <> r.id
              ))
    ),
    -- The first ready run of each key; every run without a key.
    firsts AS (
        SELECT id, priority, run_after, created_at
        FROM (
            SELECT ready.*, row_number() OVER (PARTITION BY COALESCE(serial_key, id::text) ORDER BY created_at, id) AS place
            FROM ready
        ) ordered
        WHERE place = 1
    ),
    picked AS (
        SELECT r.id
        FROM ops.job_runs AS r
        JOIN firsts f ON f.id = r.id
        ORDER BY f.priority, f.run_after, f.created_at
        LIMIT GREATEST(COALESCE(p_limit, 5), 1)
        FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE ops.job_runs AS r
       SET status = 'RUNNING',
           attempts = r.attempts + 1,
           locked_by = p_worker,
           lease_expires_at = NOW() + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 300), 10)),
           started_at = NOW(),
           finished_at = NULL,
           updated_at = NOW()
      FROM picked
     WHERE r.id = picked.id
    RETURNING to_jsonb(r);
END;
$$;

REVOKE ALL ON FUNCTION public.job_claim(TEXT, INTEGER, INTEGER, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_claim(TEXT, INTEGER, INTEGER, TEXT[]) TO service_role;

-- Queue a client job that runs in turn with the others of its key. Server code only:
-- the route that calls it has checked the person may do what the job does, and the
-- worker checks again when it runs.
CREATE OR REPLACE FUNCTION public.job_enqueue_serial(
    p_client_id UUID,
    p_job_type TEXT,
    p_payload JSONB,
    p_serial_key TEXT,
    p_requested_by UUID,
    p_max_attempts INTEGER DEFAULT 1
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF p_client_id IS NULL THEN
        RAISE EXCEPTION 'A serial job belongs to a client' USING ERRCODE = '22023';
    END IF;
    IF NULLIF(btrim(COALESCE(p_serial_key, '')), '') IS NULL THEN
        RAISE EXCEPTION 'A serial job needs its key' USING ERRCODE = '22023';
    END IF;
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, serial_key, requested_by)
    VALUES (p_client_id, p_job_type, COALESCE(p_payload, '{}'::jsonb), GREATEST(1, LEAST(COALESCE(p_max_attempts, 1), 10)), p_serial_key, p_requested_by)
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.job_enqueue_serial(UUID, TEXT, JSONB, TEXT, UUID, INTEGER) IS
    'Queues a client job that runs one at a time with the others of p_serial_key. For server code that has already checked the person.';

REVOKE ALL ON FUNCTION public.job_enqueue_serial(UUID, TEXT, JSONB, TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_enqueue_serial(UUID, TEXT, JSONB, TEXT, UUID, INTEGER) TO service_role;

-- A client's runs of one serial key, for the screen that queued them: the runs
-- asked for by id, or else those still queued or running, newest first.
CREATE OR REPLACE FUNCTION public.job_runs_of_key(p_client_id UUID, p_serial_key TEXT, p_ids UUID[] DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', r.id, 'jobType', r.job_type, 'status', r.status, 'payload', r.payload, 'result', r.result,
        'errorMessage', r.error_message, 'createdAt', r.created_at, 'startedAt', r.started_at, 'finishedAt', r.finished_at,
        'ahead', (SELECT count(*) FROM ops.job_runs o WHERE o.serial_key = r.serial_key AND o.status IN ('QUEUED', 'RUNNING') AND o.created_at < r.created_at)
    ) ORDER BY r.created_at DESC), '[]'::jsonb)
    FROM ops.job_runs r
    WHERE r.client_id = p_client_id
      AND r.serial_key = p_serial_key
      AND (CASE WHEN p_ids IS NULL THEN r.status IN ('QUEUED', 'RUNNING') ELSE r.id = ANY (p_ids) END);
$$;

COMMENT ON FUNCTION public.job_runs_of_key(UUID, TEXT, UUID[]) IS
    'A client''s runs of one serial key, by id or still open, with how many of the key are ahead of each. For server code that has checked the caller.';

REVOKE ALL ON FUNCTION public.job_runs_of_key(UUID, TEXT, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_runs_of_key(UUID, TEXT, UUID[]) TO service_role;

NOTIFY pgrst, 'reload schema';
