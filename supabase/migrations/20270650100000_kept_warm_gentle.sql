-- The warm job yields to people (Bill, Dec 18: timeouts on the hosted database).
--
-- Supabase's read of the load showed the warm job (job_run_kept_warm, ~104 s over 58 runs)
-- running beside slow live calls to deal_capacity_observations and data_quality_dashboard.
-- kept.warm now:
--   * runs one at a time (an advisory lock; a run still going lets the next minute pass),
--   * stops for the minute while any signed-in request has been running over 2 s,
--   * works out at most one heavy answer per run (one that took over 5 s, or failed),
--   * refreshes an unchanged answer before the 10-minute ceiling only when it was asked for in
--     the last 15 minutes (was the last hour), so an idle page is not recomputed all hour.
-- What it warms, and for which clients, is unchanged (20270640100000).

CREATE OR REPLACE FUNCTION kept.warm(p_budget_ms integer DEFAULT 20000, p_limit integer DEFAULT 12)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_started timestamptz := clock_timestamp();
    v_max_age integer := COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 86400);
    v_ask record;
    v_token text;
    v_clients uuid[];
    v_at timestamptz;
    v_warmed integer := 0;
    v_fresh integer := 0;
    v_settling integer := 0;
    v_changed integer := 0;
    v_failed integer := 0;
    v_off integer := 0;
    v_left integer := 0;
    v_busy integer := 0;
    v_stop text;
BEGIN
    -- One run at a time: a run still going when the next minute fires lets that one pass.
    IF NOT pg_try_advisory_xact_lock(hashtext('kept.warm')) THEN
        RETURN jsonb_build_object('skipped', 'a run is still going');
    END IF;
    DELETE FROM kept.asks a WHERE a.last_seen < clock_timestamp() - interval '7 days';
    PERFORM set_config('kept.warming', 'on', TRUE);

    FOR v_ask IN
        SELECT a.*, q.answered_by
        FROM kept.asks a JOIN kept.questions q ON q.code = a.question
        WHERE q.answered_by IS NOT NULL
          -- Cheap first cut: a question no client keeps ready and no default turns on is skipped.
          AND (q.warm OR EXISTS (SELECT 1 FROM kept.client_warm c WHERE c.question = q.code AND c.warm))
        ORDER BY a.last_seen DESC
    LOOP
        IF v_stop IS NOT NULL OR v_warmed >= p_limit OR clock_timestamp() - v_started > make_interval(secs => p_budget_ms / 1000.0) THEN
            v_left := v_left + 1;
            CONTINUE;
        END IF;

        -- Become the asker, as their own sign-in would: no job client, no headers.
        PERFORM set_config('request.jwt.claim.sub', v_ask.user_id::text, TRUE);
        PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
        PERFORM set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
            'sub', v_ask.user_id, 'role', 'authenticated', 'aal', v_ask.aal, 'session_id', v_ask.session_id))::text, TRUE);
        PERFORM set_config('request.headers', '', TRUE);
        PERFORM set_config('app.job_client_id', '', TRUE);

        -- Only under the access they asked with: a role or grant change since then is a
        -- different key, kept only when they ask again.
        IF md5(kept.caller_key(v_ask.per_user)) IS DISTINCT FROM v_ask.access_key THEN
            UPDATE kept.asks a SET warm_note = 'access changed since asked'
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash;
            v_changed := v_changed + 1;
            CONTINUE;
        END IF;

        -- Only where the asker's client keeps this page ready.
        v_clients := (tenancy.caller_identity()).client_ids;
        IF NOT kept.warm_on(v_clients, v_ask.question) THEN
            UPDATE kept.asks a SET warm_note = 'not kept ready for this client'
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash
              AND a.warm_note IS DISTINCT FROM 'not kept ready for this client';
            v_off := v_off + 1;
            CONTINUE;
        END IF;

        -- An import writes many statements: wait until the client's changes have been still for 30 s.
        SELECT max(s.at) INTO v_at FROM kept.source_changes s WHERE s.client_id = ANY (v_clients) OR s.client_id IS NULL;
        IF v_at > clock_timestamp() - interval '30 seconds' THEN
            v_settling := v_settling + 1;
            CONTINUE;
        END IF;

        v_token := kept.question_token(v_ask.question);
        IF v_ask.warmed_token IS NOT DISTINCT FROM v_token
           AND v_ask.warmed_at::date = CURRENT_DATE
           AND v_ask.warm_note IS DISTINCT FROM 'not kept ready for this client'
           AND NOT (v_ask.warmed_at < clock_timestamp() - make_interval(secs => GREATEST(v_max_age - 120, 60))
                    AND v_ask.last_seen > clock_timestamp() - interval '15 minutes') THEN
            v_fresh := v_fresh + 1;
            CONTINUE;
        END IF;

        -- Live people first: while a signed-in request has been running for over 2 s, the
        -- database is busy for someone; leave the rest of this run for a quieter minute.
        SELECT count(*) INTO v_busy FROM pg_stat_activity s
        WHERE s.usename = 'authenticator' AND s.state = 'active' AND s.pid <> pg_backend_pid()
          AND s.query_start < clock_timestamp() - interval '2 seconds';
        IF v_busy > 0 THEN
            v_stop := 'busy';
            v_left := v_left + 1;
            CONTINUE;
        END IF;

        v_at := clock_timestamp();
        BEGIN
            PERFORM kept.replay(v_ask.answered_by, v_ask.args);
            UPDATE kept.asks a SET warmed_token = v_token, warmed_at = clock_timestamp(),
                warm_ms = (extract(epoch FROM clock_timestamp() - v_at) * 1000)::integer, warm_note = NULL
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash;
            v_warmed := v_warmed + 1;
            -- One heavy answer per run: after one that took over 5 s, the rest wait a minute.
            IF clock_timestamp() - v_at > interval '5 seconds' THEN
                v_stop := 'heavy';
            END IF;
        EXCEPTION WHEN OTHERS THEN
            -- Marked warmed under this token so a failing ask is not retried every minute.
            UPDATE kept.asks a SET warmed_token = v_token, warmed_at = clock_timestamp(), warm_note = left(SQLERRM, 300)
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash;
            v_failed := v_failed + 1;
            -- A failure (a time limit, most often) is heavy too.
            v_stop := 'failed';
        END;
    END LOOP;

    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claim.role', '', TRUE);
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('kept.warming', '', TRUE);
    RETURN jsonb_build_object('warmed', v_warmed, 'fresh', v_fresh, 'settling', v_settling,
        'accessChanged', v_changed, 'notForClient', v_off, 'failed', v_failed, 'left', v_left, 'stopped', v_stop,
        'ms', (extract(epoch FROM clock_timestamp() - v_started) * 1000)::integer);
END;
$$;
COMMENT ON FUNCTION kept.warm(integer, integer) IS
    'Keeps the kept answers people asked for in the last 7 days ready, where the asker''s client keeps that page ready (kept.warm_on: the client''s choice, else the shared default): works each one out again as its asker, under the access they asked with, when its question''s token moved (and the client''s changes have been still 30 s), the day changed, or it nears the age ceiling while in use (seen in the last 15 minutes). Newest asks first, within p_budget_ms and p_limit computations. Gentle on the database: one run at a time, stops while a signed-in request has run over 2 s, and after one answer that took over 5 s or failed.';
REVOKE ALL ON FUNCTION kept.warm(integer, integer) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
