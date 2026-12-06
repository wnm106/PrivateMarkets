-- Heavy work cannot take the database down (docs/SCALING.md 2.1).
--
-- Limits are data, per client and per kind of work, so none names a client:
--   tenancy.clients.max_heavy_runs   how many heavy runs one client may have running (default 1)
--   ops.job_type_settings.weight     how heavy a kind of job is (1 unless listed; loads and scans 3)
--   ops.worker_settings.heavy_budget the summed weight of heavy runs the database takes at once (default 6)
--
-- A run is heavy when its job type weighs more than 1. job_claim already claims
-- one run per serial key under one lock; it now also leaves a heavy run queued
-- while its client is at max_heavy_runs, or while starting it would take the
-- running heavy weight past heavy_budget. Nothing fails: the run waits its turn.
-- Light runs are not limited. When no heavy run is running, the next one may
-- start whatever it weighs, so a weight above the budget cannot stall the queue.

ALTER TABLE tenancy.clients
    ADD COLUMN IF NOT EXISTS max_heavy_runs INTEGER NOT NULL DEFAULT 1
        CONSTRAINT clients_max_heavy_runs_check CHECK (max_heavy_runs BETWEEN 1 AND 20);

COMMENT ON COLUMN tenancy.clients.max_heavy_runs IS
    'How many heavy jobs (job type weight above 1) this client may have running at once. Others wait in the queue (docs/SCALING.md 2.1).';

CREATE TABLE IF NOT EXISTS ops.job_type_settings (
    job_type    VARCHAR(100) PRIMARY KEY,
    weight      INTEGER NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
    description TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE ops.job_type_settings IS
    'How heavy each kind of job is. A job type not listed weighs 1, which is light and never waits for the heavy limits (docs/SCALING.md 2.1).';

CREATE TABLE IF NOT EXISTS ops.worker_settings (
    id           BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    heavy_budget INTEGER NOT NULL DEFAULT 6 CHECK (heavy_budget BETWEEN 1 AND 1000),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE ops.worker_settings IS
    'One row: the summed weight of heavy jobs this database runs at once (docs/SCALING.md 2.1).';

ALTER TABLE ops.job_type_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.worker_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ops.job_type_settings, ops.worker_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ops.job_type_settings, ops.worker_settings TO service_role;

-- The platform's own settings, the same in every database.
INSERT INTO ops.worker_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

INSERT INTO ops.job_type_settings (job_type, weight, description) VALUES
    ('load.stage',   3, 'Stages a large file into a load batch'),
    ('load.promote', 3, 'Promotes a staged load batch into values'),
    ('loader.run',   3, 'Runs a data loader'),
    ('dq.scan',      3, 'Scans every record against the data quality rules'),
    ('stale.scan',   3, 'Scans every value for stale data')
ON CONFLICT (job_type) DO NOTHING;

CREATE OR REPLACE FUNCTION public.job_claim(
    p_worker TEXT,
    p_limit INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 300,
    p_job_types TEXT[] DEFAULT NULL
) RETURNS SETOF JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_limit INTEGER := GREATEST(COALESCE(p_limit, 5), 1);
    v_budget INTEGER;
    v_used INTEGER;
    v_client_running JSONB;
    v_ids UUID[] := '{}';
    v_run RECORD;
    v_running INTEGER;
BEGIN
    IF NULLIF(btrim(COALESCE(p_worker, '')), '') IS NULL THEN
        RAISE EXCEPTION 'A worker name is required' USING ERRCODE = '22023';
    END IF;

    -- One claim at a time: two workers must not each start a run of the same key,
    -- or each start the heavy run that fills the budget.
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

    -- The heavy runs alive now: their summed weight, and how many each client has.
    SELECT COALESCE((SELECT heavy_budget FROM ops.worker_settings LIMIT 1), 6) INTO v_budget;
    WITH live AS (
        SELECT r.client_id, s.weight
        FROM ops.job_runs AS r
        JOIN ops.job_type_settings AS s ON s.job_type = r.job_type AND s.weight > 1
        WHERE r.status = 'RUNNING'
          AND r.lease_expires_at >= NOW()
    )
    SELECT COALESCE((SELECT SUM(weight) FROM live), 0)::INTEGER,
           COALESCE((SELECT jsonb_object_agg(client_id, runs)
                       FROM (SELECT client_id, COUNT(*) AS runs FROM live WHERE client_id IS NOT NULL GROUP BY client_id) per),
                    '{}'::jsonb)
      INTO v_used, v_client_running;

    -- Claim in queue order, skipping a heavy run that would pass a limit.
    FOR v_run IN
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
        )
        SELECT f.id, r.client_id, COALESCE(s.weight, 1) AS weight, c.max_heavy_runs
        FROM firsts AS f
        JOIN ops.job_runs AS r ON r.id = f.id
        LEFT JOIN ops.job_type_settings AS s ON s.job_type = r.job_type
        LEFT JOIN tenancy.clients AS c ON c.id = r.client_id
        ORDER BY f.priority, f.run_after, f.created_at
    LOOP
        EXIT WHEN cardinality(v_ids) >= v_limit;
        IF v_run.weight > 1 THEN
            IF v_used > 0 AND v_used + v_run.weight > v_budget THEN
                CONTINUE;
            END IF;
            IF v_run.client_id IS NOT NULL THEN
                v_running := COALESCE((v_client_running ->> v_run.client_id::text)::INTEGER, 0);
                IF v_running >= COALESCE(v_run.max_heavy_runs, 1) THEN
                    CONTINUE;
                END IF;
                v_client_running := v_client_running || jsonb_build_object(v_run.client_id::text, v_running + 1);
            END IF;
            v_used := v_used + v_run.weight;
        END IF;
        v_ids := v_ids || v_run.id;
    END LOOP;

    RETURN QUERY
    WITH picked AS (
        SELECT r.id
        FROM ops.job_runs AS r
        WHERE r.id = ANY (v_ids)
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
