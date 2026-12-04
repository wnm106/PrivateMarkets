-- The books as known at a time with nothing to show are answered, not asked for again.
--
-- accounting_request_known_run (20261213110000) answered READY when an as-known run was cached for the
-- minute, else queued the job and answered PENDING. When the engine kept no books for the book and
-- basis at that time, the job stores no run, so every later ask queued the job again and the page
-- asked forever (seen on hosted 2026-12-04: Halyard as known on 1 December, before its coverage was
-- set). Now:
--   * NONE, with the reason, when no coverage for the book and basis was set by then (no job), or
--     when the job for that minute finished without a run and said why.
--   * FAILED, with the error, when the job for that minute failed in the last ten minutes; after
--     that an ask tries again.
-- Otherwise as before. docs/INVESTMENT_ACCOUNTING.md, "The books and the entity model".

CREATE OR REPLACE FUNCTION public.accounting_request_known_run(p_book_id UUID, p_basis_code TEXT, p_knowledge TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_at TIMESTAMPTZ := date_trunc('minute', p_knowledge);
    v_run accounting.runs;
    v_key TEXT;
    v_job UUID;
    v_last RECORD;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF p_knowledge IS NULL OR p_knowledge >= now() THEN
        RETURN jsonb_build_object('status', 'LIVE');
    END IF;
    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'AS_KNOWN' AND knowledge_at = v_at
    ORDER BY finished_at DESC LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object('status', 'READY', 'runId', v_run.id, 'knowledgeAt', v_run.knowledge_at, 'finishedAt', v_run.finished_at);
    END IF;

    -- No coverage set by then: the engine kept no books for it, so there is nothing to work out.
    IF NOT EXISTS (
        SELECT 1 FROM accounting.coverage
        WHERE book_id = p_book_id AND basis_code = p_basis_code AND set_at <= v_at
    ) THEN
        RETURN jsonb_build_object('status', 'NONE', 'knowledgeAt', v_at,
                                  'reason', 'The engine did not keep this book on this basis at that time.');
    END IF;

    v_key := 'accounting-known:' || p_book_id::TEXT || ':' || p_basis_code || ':' || to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');

    -- The job for this minute already finished without a run, or failed a moment ago: say so.
    SELECT status, result, error_message, finished_at INTO v_last
    FROM ops.job_runs WHERE dedupe_key = v_key
    ORDER BY created_at DESC LIMIT 1;
    IF FOUND AND v_last.status = 'SUCCEEDED' AND v_last.result ->> 'runId' IS NULL AND v_last.result ? 'skipped' THEN
        RETURN jsonb_build_object('status', 'NONE', 'knowledgeAt', v_at, 'reason', v_last.result ->> 'skipped');
    END IF;
    IF FOUND AND v_last.status = 'FAILED' AND v_last.finished_at > now() - INTERVAL '10 minutes' THEN
        RETURN jsonb_build_object('status', 'FAILED', 'knowledgeAt', v_at,
                                  'reason', COALESCE(v_last.error_message, 'Working out the books failed.'));
    END IF;

    -- Anyone who can read the book may ask: the job works out what was on record then, and changes nothing live.
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, run_after, dedupe_key, requested_by)
    VALUES (v_client, 'accounting.as_known',
            jsonb_build_object('bookId', p_book_id, 'basis', p_basis_code, 'knowledge', v_at),
            2, NOW(), v_key, auth.uid())
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
    RETURNING id INTO v_job;
    IF v_job IS NULL THEN
        SELECT id INTO v_job FROM ops.job_runs WHERE dedupe_key = v_key AND status IN ('QUEUED', 'RUNNING');
    END IF;
    RETURN jsonb_build_object('status', 'PENDING', 'jobRunId', v_job, 'knowledgeAt', v_at);
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_request_known_run(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_request_known_run(UUID, TEXT, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
