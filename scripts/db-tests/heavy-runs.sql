-- Heavy work waits its turn: per-client max_heavy_runs and the database's heavy_budget.
-- Run by scripts/db-tests/heavy-runs.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261214130000_heavy_work_limits.sql and docs/SCALING.md 2.1.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_claimed JSONB[];
    v_heavy_a INTEGER;
    v_heavy_b INTEGER;
    v_heavy_none INTEGER;
    v_light INTEGER;
BEGIN
    DELETE FROM ops.job_runs;
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'HR_A', 'Heavy A'), (v_b, 'HR_B', 'Heavy B');
    INSERT INTO ops.job_type_settings (job_type, weight) VALUES ('test.heavy', 3), ('test.light', 1);
    UPDATE ops.worker_settings SET heavy_budget = 6;

    -- In queue order: two heavy runs for A, two for B, one with no client, two light runs for A.
    INSERT INTO ops.job_runs (client_id, job_type, created_at) VALUES
        (v_a, 'test.heavy', NOW() - interval '7 minutes'),
        (v_a, 'test.heavy', NOW() - interval '6 minutes'),
        (v_b, 'test.heavy', NOW() - interval '5 minutes'),
        (v_b, 'test.heavy', NOW() - interval '4 minutes'),
        (NULL, 'test.heavy', NOW() - interval '3 minutes'),
        (v_a, 'test.light', NOW() - interval '2 minutes'),
        (v_a, 'test.unlisted', NOW() - interval '1 minute');

    SELECT array_agg(j) INTO v_claimed FROM public.job_claim('test', 20) AS j;
    SELECT COUNT(*) FILTER (WHERE j ->> 'job_type' = 'test.heavy' AND (j ->> 'client_id')::UUID = v_a),
           COUNT(*) FILTER (WHERE j ->> 'job_type' = 'test.heavy' AND (j ->> 'client_id')::UUID = v_b),
           COUNT(*) FILTER (WHERE j ->> 'job_type' = 'test.heavy' AND j ->> 'client_id' IS NULL),
           COUNT(*) FILTER (WHERE j ->> 'job_type' <> 'test.heavy')
      INTO v_heavy_a, v_heavy_b, v_heavy_none, v_light
      FROM unnest(v_claimed) AS j;
    IF (v_heavy_a, v_heavy_b, v_heavy_none, v_light) IS DISTINCT FROM (1, 1, 0, 2) THEN
        RAISE EXCEPTION 'first claim: expected 1 heavy for A, 1 for B, none without a client, 2 light; got %, %, %, %', v_heavy_a, v_heavy_b, v_heavy_none, v_light;
    END IF;
    RAISE NOTICE 'ok: one heavy run per client, the budget full at 6, light runs not held';

    -- Nothing changes while they run.
    IF EXISTS (SELECT 1 FROM public.job_claim('test', 20)) THEN RAISE EXCEPTION 'a heavy run started past the limits'; END IF;
    RAISE NOTICE 'ok: the rest wait in the queue, and none failed';
    IF EXISTS (SELECT 1 FROM ops.job_runs WHERE status = 'FAILED') THEN RAISE EXCEPTION 'a waiting run failed'; END IF;

    -- A client allowed two, with room in the budget.
    UPDATE tenancy.clients SET max_heavy_runs = 2 WHERE id = v_a;
    UPDATE ops.worker_settings SET heavy_budget = 100;
    SELECT array_agg(j) INTO v_claimed FROM public.job_claim('test', 20) AS j;
    SELECT COUNT(*) FILTER (WHERE (j ->> 'client_id')::UUID = v_a),
           COUNT(*) FILTER (WHERE (j ->> 'client_id')::UUID = v_b),
           COUNT(*) FILTER (WHERE j ->> 'client_id' IS NULL)
      INTO v_heavy_a, v_heavy_b, v_heavy_none
      FROM unnest(v_claimed) AS j;
    IF (v_heavy_a, v_heavy_b, v_heavy_none) IS DISTINCT FROM (1, 0, 1) THEN
        RAISE EXCEPTION 'second claim: expected A''s second heavy run and the one without a client, B still held; got %, %, %', v_heavy_a, v_heavy_b, v_heavy_none;
    END IF;
    RAISE NOTICE 'ok: max_heavy_runs is per client';

    -- An expired lease no longer holds its place.
    UPDATE ops.job_runs SET lease_expires_at = NOW() - interval '1 second' WHERE status = 'RUNNING' AND client_id = v_b;
    SELECT array_agg(j) INTO v_claimed FROM public.job_claim('test', 1) AS j;
    IF cardinality(v_claimed) IS DISTINCT FROM 1 OR (v_claimed[1] ->> 'client_id')::UUID IS DISTINCT FROM v_b THEN
        RAISE EXCEPTION 'a run whose worker stopped should be claimed again, got %', v_claimed;
    END IF;
    RAISE NOTICE 'ok: a dead worker''s heavy run does not count against its client';

    -- A run heavier than the whole budget still starts when nothing heavy is running.
    UPDATE ops.job_runs SET status = 'SUCCEEDED', finished_at = NOW() WHERE status = 'RUNNING';
    UPDATE ops.worker_settings SET heavy_budget = 2;
    SELECT array_agg(j) INTO v_claimed FROM public.job_claim('test', 20) AS j;
    IF cardinality(v_claimed) IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'a run heavier than the budget should start alone, claimed %', cardinality(v_claimed);
    END IF;
    RAISE NOTICE 'ok: a weight above the budget runs alone and cannot stall the queue';
END $$;
ROLLBACK;
