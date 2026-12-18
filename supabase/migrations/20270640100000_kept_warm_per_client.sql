-- Kept answers: which pages are kept ready is chosen per client, in data.
--
-- 20270630100000 kept a shared list (kept.questions.warm) that the warm job followed for
-- every client alike. Now:
--   kept.questions.warm   the shared default only, set in supabase/seed/kept_questions.sql;
--   kept.client_warm      a client's own choice per question (on or off), which wins over
--                         the default for that client's people;
--   kept.warm_on()        whether a question is warmed for a set of clients;
--   kept.questions.operation
--                         the GraphQL operation that asks it, so the browser learns which
--                         reads have copies from the database (public.kept_operations), not
--                         from a list in the app.
-- The warm job asks kept.warm_on() for each ask under the asker's own clients, so a client
-- that turns a page off is not warmed for it, and one that turns it on is, whatever the
-- shared default says.
--
-- Tenant admins choose (public.set_client_warm); the client's members can read the list
-- (public.client_warm_list), shown under Client Management > Kept ready.

-- ---------------------------------------------------------------------------
-- 1. Questions: the operation that asks each, and a plain description
-- ---------------------------------------------------------------------------

ALTER TABLE kept.questions ADD COLUMN IF NOT EXISTS operation text;
ALTER TABLE kept.questions ADD COLUMN IF NOT EXISTS shown_on text;
COMMENT ON COLUMN kept.questions.warm IS
    'Shared default: kept ready in the background for clients that have made no choice of their own (kept.client_warm).';
COMMENT ON COLUMN kept.questions.operation IS
    'The GraphQL operation whose whole answer this question keeps, for browser copies (public.kept_operations). NULL: kept only on the server.';
COMMENT ON COLUMN kept.questions.shown_on IS
    'Where people see this answer, in the words of the screen.';

-- ---------------------------------------------------------------------------
-- 2. A client's own choices
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS kept.client_warm (
    client_id  uuid NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    question   text NOT NULL REFERENCES kept.questions(code) ON DELETE CASCADE ON UPDATE CASCADE,
    warm       boolean NOT NULL,
    chosen_by  uuid,
    chosen_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (client_id, question)
);
COMMENT ON TABLE kept.client_warm IS
    'A client''s choice of which kept answers are kept ready in the background for its people. No row: the question''s shared default (kept.questions.warm).';
ALTER TABLE kept.client_warm ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kept.client_warm FROM PUBLIC, anon, authenticated;

-- Whether a question is warmed for a person in these clients: a client's own choice wins
-- (on if any of their clients turned it on, else off if one turned it off), else the default.
CREATE OR REPLACE FUNCTION kept.warm_on(p_clients uuid[], p_question text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (SELECT bool_or(c.warm) FROM kept.client_warm c
         WHERE c.question = p_question AND c.client_id = ANY (COALESCE(p_clients, '{}'))),
        (SELECT q.warm FROM kept.questions q WHERE q.code = p_question),
        FALSE);
$$;
REVOKE ALL ON FUNCTION kept.warm_on(uuid[], text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Reading and choosing
-- ---------------------------------------------------------------------------

-- Every kept question with the shared default, the client's choice and what is in force.
CREATE OR REPLACE FUNCTION public.client_warm_list(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501';
    END IF;
    IF NOT tenancy.is_tenant_admin()
       AND NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids() c WHERE c = p_client_id) THEN
        RAISE EXCEPTION 'You cannot see this client''s settings' USING ERRCODE = '42501';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'question', q.code,
            'label', q.label,
            'shownOn', q.shown_on,
            'note', q.note,
            'canWarm', q.answered_by IS NOT NULL,
            'sharedWarm', q.warm,
            'clientWarm', c.warm,
            'warm', q.answered_by IS NOT NULL AND COALESCE(c.warm, q.warm),
            'chosenAt', c.chosen_at,
            'askedLastWeek', (SELECT count(*) FROM kept.asks a
                              JOIN tenancy.client_users cu ON cu.user_id = a.user_id AND cu.client_id = p_client_id AND cu.is_active
                              WHERE a.question = q.code)
        ) ORDER BY q.label)
        FROM kept.questions q
        LEFT JOIN kept.client_warm c ON c.client_id = p_client_id AND c.question = q.code
    ), '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION public.client_warm_list(uuid) IS
    'The kept answers and, for this client, whether each is kept ready in the background: the shared default, the client''s own choice and what is in force. Tenant admins and the client''s members.';
REVOKE ALL ON FUNCTION public.client_warm_list(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_warm_list(uuid) TO authenticated, service_role;

-- Sets a client's choice for one question; NULL goes back to the shared default.
CREATE OR REPLACE FUNCTION public.set_client_warm(p_client_id uuid, p_question text, p_warm boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_question kept.questions%ROWTYPE;
BEGIN
    IF NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'Only a tenant admin can choose what is kept ready for a client' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM tenancy.clients c WHERE c.id = p_client_id) THEN
        RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_question FROM kept.questions q WHERE q.code = p_question;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No kept answer %', p_question USING ERRCODE = 'P0002';
    END IF;
    IF p_warm AND v_question.answered_by IS NULL THEN
        RAISE EXCEPTION '% is worked out in the app, so it is kept when opened but cannot be kept ready in the background yet', v_question.label
            USING ERRCODE = '22023';
    END IF;

    IF p_warm IS NULL THEN
        DELETE FROM kept.client_warm c WHERE c.client_id = p_client_id AND c.question = p_question;
    ELSE
        INSERT INTO kept.client_warm (client_id, question, warm, chosen_by, chosen_at)
        VALUES (p_client_id, p_question, p_warm, auth.uid(), now())
        ON CONFLICT (client_id, question) DO UPDATE
            SET warm = EXCLUDED.warm, chosen_by = EXCLUDED.chosen_by, chosen_at = EXCLUDED.chosen_at;
    END IF;
END;
$$;
COMMENT ON FUNCTION public.set_client_warm(uuid, text, boolean) IS
    'Tenant-admin-only. Turns keeping one answer ready in the background on or off for a client; NULL follows the shared default.';
REVOKE ALL ON FUNCTION public.set_client_warm(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_client_warm(uuid, text, boolean) TO authenticated, service_role;

-- Which GraphQL operations have browser copies, and the question each is.
CREATE OR REPLACE FUNCTION public.kept_operations()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT CASE WHEN auth.uid() IS NULL THEN '{}'::jsonb ELSE COALESCE(
        (SELECT jsonb_object_agg(q.operation, q.code) FROM kept.questions q WHERE q.operation IS NOT NULL),
        '{}'::jsonb) END;
$$;
COMMENT ON FUNCTION public.kept_operations() IS
    'GraphQL operation name -> kept question, for the browser''s copies of kept answers (apps/web/lib/kept-copies.ts).';
REVOKE ALL ON FUNCTION public.kept_operations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kept_operations() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The warm job follows each client's choices
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION kept.warm(p_budget_ms integer DEFAULT 20000, p_limit integer DEFAULT 12)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_started timestamptz := clock_timestamp();
    v_max_age integer := COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 600);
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
BEGIN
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
        IF v_warmed >= p_limit OR clock_timestamp() - v_started > make_interval(secs => p_budget_ms / 1000.0) THEN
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
                    AND v_ask.last_seen > clock_timestamp() - interval '1 hour') THEN
            v_fresh := v_fresh + 1;
            CONTINUE;
        END IF;

        v_at := clock_timestamp();
        BEGIN
            PERFORM kept.replay(v_ask.answered_by, v_ask.args);
            UPDATE kept.asks a SET warmed_token = v_token, warmed_at = clock_timestamp(),
                warm_ms = (extract(epoch FROM clock_timestamp() - v_at) * 1000)::integer, warm_note = NULL
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash;
            v_warmed := v_warmed + 1;
        EXCEPTION WHEN OTHERS THEN
            -- Marked warmed under this token so a failing ask is not retried every minute.
            UPDATE kept.asks a SET warmed_token = v_token, warmed_at = clock_timestamp(), warm_note = left(SQLERRM, 300)
            WHERE a.question = v_ask.question AND a.access_key = v_ask.access_key AND a.args_hash = v_ask.args_hash;
            v_failed := v_failed + 1;
        END;
    END LOOP;

    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claim.role', '', TRUE);
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('kept.warming', '', TRUE);
    RETURN jsonb_build_object('warmed', v_warmed, 'fresh', v_fresh, 'settling', v_settling,
        'accessChanged', v_changed, 'notForClient', v_off, 'failed', v_failed, 'left', v_left,
        'ms', (extract(epoch FROM clock_timestamp() - v_started) * 1000)::integer);
END;
$$;
COMMENT ON FUNCTION kept.warm(integer, integer) IS
    'Keeps the kept answers people asked for in the last 7 days ready, where the asker''s client keeps that page ready (kept.warm_on: the client''s choice, else the shared default): works each one out again as its asker, under the access they asked with, when its question''s token moved (and the client''s changes have been still 30 s), the day changed, or it nears the age ceiling while in use. Newest asks first, within p_budget_ms and p_limit computations.';
REVOKE ALL ON FUNCTION kept.warm(integer, integer) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
