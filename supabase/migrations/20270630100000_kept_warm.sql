-- Kept answers warmed in the background, with a token per question, and kept for the
-- slow pages (docs/PERFORMANCE_TESTS.md, "Kept answers" and "Warming").
--
-- Why: 20270101140000 keeps an answer until anything it could read changes, so a repeat
-- visit is a lookup. But the first person after any change still waits for the whole
-- computation (Data quality ~2.6 s, a CLO ~1.7 s, Deal allocation ~5 s on hosted), and any
-- write anywhere in a client moves the one token every answer follows, so a note on a deal
-- drops the Data quality dashboard too. Operations and Fund rec (8-10 s) are not kept at
-- all: they are worked out in the app from many reads, not in one function.
--
-- What changes:
--
--   kept.questions       one row per kept question: the function that answers it (the warm
--                        job calls it), what it reads (schemas or tables, '-schema.table'
--                        leaves one out), whether it is kept per person, and whether it is
--                        warmed. A question answered in the app has no function.
--   kept.question_token  the token over only what a question reads. kept.source_token()
--                        stays the token over everything but tables kept out of it.
--   compliance.rule_evaluation_results is now watched (through the record it scores), so a
--                        page that shows compliance results can be kept. It is kept out of
--                        the default token, so the existing answers do not move on every run.
--   kept.asks            who asked which question with which arguments: the person, their
--                        access (as kept.caller_key), and when. A human ask is noted (at most
--                        every ten minutes per ask); the warm job's own asks are not.
--   kept.warm()          for each ask seen in the last 7 days, newest first: become the asker,
--                        check their access is still what it was, and work the answer out
--                        again if its token moved (and has been still for 30 s), the day
--                        changed, or it is about to pass the 10-minute ceiling while someone
--                        is using it (seen in the last hour). Within a time budget; one
--                        failure does not stop the rest. public.job_run_kept_warm() is the
--                        worker's door (job type kept.warm, every minute from a platform
--                        schedule, supabase/seed/kept_warm.sql).
--   compliance.deal_capacity_observations_kept   new: Deal allocation's capacity calls, kept.
--   public.kept_app_answer / kept_app_keep       an answer worked out in the app (Operations
--                        book, Fund rec board) kept the same way. Anyone may look one up
--                        under their own access; only the service role (the app server) may
--                        keep one, so a browser cannot plant an answer for others.
--
-- The Data quality dashboard, the CLO book / Pro forma and shape facts now follow their
-- question's token and note their asks.
--
-- Pro forma and capacity write ephemeral positions and score them, which writes results.
-- Those functions are added to kept.quiet_writers so their writes move no token.
--
-- Safety: as in 20270101140000. The kept schema is not exposed; its tables have row
-- security on with no policies. The warm job runs as each asker only to work out an answer
-- under that asker's own access key, and skips the ask when the access it works out is not
-- the one recorded.

-- ---------------------------------------------------------------------------
-- 1. Questions, and a token per question
-- ---------------------------------------------------------------------------

ALTER TABLE kept.source_tables ADD COLUMN IF NOT EXISTS in_default_token boolean NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN kept.source_tables.in_default_token IS
    'False: writes here move only the tokens of questions that list this table in their reads, not kept.source_token().';

CREATE TABLE IF NOT EXISTS kept.questions (
    code        text PRIMARY KEY,
    label       text NOT NULL,
    answered_by regprocedure,
    reads       text[],
    per_user    boolean NOT NULL DEFAULT FALSE,
    warm        boolean NOT NULL DEFAULT TRUE,
    note        text
);
COMMENT ON TABLE kept.questions IS
    'Each kept question: the function that answers it (NULL: answered in the app, not warmed), the schemas or tables it reads (''-schema.table'' leaves one out; NULL: the default token), whether it is kept per person, and whether the warm job keeps it ready.';

ALTER TABLE kept.questions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kept.questions FROM PUBLIC, anon, authenticated;

-- The default token now leaves out tables kept out of it.
CREATE OR REPLACE FUNCTION kept.source_token()
RETURNS text
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_clients uuid[] := (tenancy.caller_identity()).client_ids;
    v_out text[] := ARRAY(SELECT t.table_name FROM kept.source_tables t WHERE NOT t.in_default_token);
    v_token text;
BEGIN
    IF COALESCE(cardinality(v_clients), 0) = 0 THEN
        -- No signed-in clients (a job or the service role): every change counts.
        SELECT count(*) || '.' || COALESCE(max(s.id), 0) INTO v_token
        FROM kept.source_changes s WHERE s.table_name <> ALL (v_out);
    ELSE
        SELECT count(*) || '.' || COALESCE(max(s.id), 0) INTO v_token
        FROM kept.source_changes s
        WHERE (s.client_id = ANY (v_clients) OR s.client_id IS NULL) AND s.table_name <> ALL (v_out);
    END IF;
    RETURN v_token;
END;
$$;

-- The token over only what a question reads. A question with no reads, or not listed,
-- follows the default token.
CREATE OR REPLACE FUNCTION kept.question_token(p_question text)
RETURNS text
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_reads text[];
    v_clients uuid[];
    v_token text;
BEGIN
    SELECT q.reads INTO v_reads FROM kept.questions q WHERE q.code = p_question;
    IF v_reads IS NULL THEN
        RETURN kept.source_token();
    END IF;
    v_clients := (tenancy.caller_identity()).client_ids;
    SELECT count(*) || '.' || COALESCE(max(s.id), 0) INTO v_token
    FROM kept.source_changes s
    WHERE (COALESCE(cardinality(v_clients), 0) = 0 OR s.client_id = ANY (v_clients) OR s.client_id IS NULL)
      AND (s.table_name = ANY (v_reads) OR split_part(s.table_name, '.', 1) = ANY (v_reads))
      AND NOT ('-' || s.table_name = ANY (v_reads));
    RETURN p_question || ':' || v_token;
END;
$$;

REVOKE ALL ON FUNCTION kept.source_token(), kept.question_token(text) FROM PUBLIC, anon, authenticated;

-- While the warm job asks, an answer within two minutes of the age ceiling counts as
-- missing, so the job works it out again before it lapses for the next person.
CREATE OR REPLACE FUNCTION kept.answer(p_key text, p_token text)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT a.result FROM kept.answers a
    WHERE a.cache_key = p_key AND a.token = p_token
      AND a.computed_at > clock_timestamp() - make_interval(secs =>
          COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 600)
          - CASE WHEN current_setting('kept.warming', TRUE) = 'on' THEN 120 ELSE 0 END);
$$;

REVOKE ALL ON FUNCTION kept.answer(text, text) FROM PUBLIC, anon, authenticated;

-- Compliance results are read by pages now kept (Operations). Watched through the record
-- they score; out of the default token.
SELECT kept.watch('compliance.rule_evaluation_results', 'entity_instances.master_entities', 'anchor_entity_id');
UPDATE kept.source_tables SET in_default_token = FALSE WHERE table_name = 'compliance.rule_evaluation_results';

-- Pro forma and capacity score ephemeral positions: none of their writes is a change.
INSERT INTO kept.quiet_writers (function_name, note) VALUES
    ('compliance.proforma_snapshot', 'Scores ephemeral pro forma positions and removes them; its result rows are its own.'),
    ('compliance.proforma_snapshot_alone', 'Scores ephemeral pro forma positions alone and removes them.'),
    ('compliance.deal_capacity_observations', 'Scores ephemeral capacity probes and removes them.')
ON CONFLICT (function_name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Who asked what
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS kept.asks (
    question     text NOT NULL REFERENCES kept.questions (code) ON DELETE CASCADE,
    args         jsonb NOT NULL,
    args_hash    text GENERATED ALWAYS AS (md5(args::text)) STORED,
    access_key   text NOT NULL,
    per_user     boolean NOT NULL,
    user_id      uuid NOT NULL,
    aal          text,
    session_id   text,
    first_seen   timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_seen    timestamptz NOT NULL DEFAULT clock_timestamp(),
    warmed_token text,
    warmed_at    timestamptz,
    warm_ms      integer,
    warm_note    text,
    PRIMARY KEY (question, access_key, args_hash)
);
CREATE INDEX IF NOT EXISTS asks_last_seen ON kept.asks (last_seen DESC);
COMMENT ON TABLE kept.asks IS
    'Who asked a kept question with which arguments: one row per question, access and arguments, with the person last seen asking it (and their sign-in level and session, so the warm job can work out the same access). Dates in args are kept relative to the day asked (@today, @today-30). The warm job keeps the asks of the last 7 days ready; older rows are removed.';

ALTER TABLE kept.asks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kept.asks FROM PUBLIC, anon, authenticated;

-- A date as the warm job should replay it: relative to the day it was asked.
CREATE OR REPLACE FUNCTION kept.ask_date(p_date date)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT CASE WHEN p_date IS NULL THEN NULL
                WHEN p_date = CURRENT_DATE THEN '@today'
                ELSE '@today' || CASE WHEN p_date > CURRENT_DATE THEN '+' ELSE '' END || (p_date - CURRENT_DATE)::text END;
$$;

-- Notes that the signed-in person asked a question with these arguments (no nulls: a
-- missing argument takes its default when replayed). Not the warm job's own asks, and
-- not a job's or the service role's.
CREATE OR REPLACE FUNCTION kept.note_ask(p_question text, p_args jsonb, p_per_user boolean DEFAULT FALSE)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user uuid := auth.uid();
    v_claims jsonb := NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb;
BEGIN
    IF v_user IS NULL OR current_setting('kept.warming', TRUE) = 'on' OR current_setting('kept.off', TRUE) = 'on'
       OR NULLIF(current_setting('app.job_client_id', TRUE), '') IS NOT NULL THEN
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM kept.questions q WHERE q.code = p_question) THEN
        RETURN;
    END IF;
    INSERT INTO kept.asks AS a (question, args, access_key, per_user, user_id, aal, session_id)
    VALUES (p_question, jsonb_strip_nulls(COALESCE(p_args, '{}'::jsonb)), md5(kept.caller_key(p_per_user)), p_per_user,
            v_user, v_claims ->> 'aal', v_claims ->> 'session_id')
    ON CONFLICT (question, access_key, args_hash) DO UPDATE
        SET last_seen = clock_timestamp(), user_id = EXCLUDED.user_id, aal = EXCLUDED.aal, session_id = EXCLUDED.session_id
        WHERE a.last_seen < clock_timestamp() - interval '10 minutes';
END;
$$;

REVOKE ALL ON FUNCTION kept.ask_date(date), kept.note_ask(text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The kept functions follow their question's token and note their asks
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.data_quality_dashboard_kept(
    p_domain_code text DEFAULT NULL,
    p_from_date date DEFAULT NULL,
    p_to_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL,
    p_entity_id uuid DEFAULT NULL,
    p_sections text[] DEFAULT NULL,
    p_mine boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = public, data_quality, tenancy, pg_temp
SET statement_timeout = '30s'
AS $$
DECLARE
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now()) THEN
        RETURN public.data_quality_dashboard(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_sections, p_mine);
    END IF;

    PERFORM kept.note_ask('DATA_QUALITY_DASHBOARD', jsonb_build_object(
        'p_domain_code', NULLIF(btrim(p_domain_code), ''),
        'p_from_date', kept.ask_date(p_from_date),
        'p_to_date', kept.ask_date(p_to_date),
        'p_entity_id', p_entity_id,
        'p_sections', p_sections::text,
        'p_mine', NULLIF(COALESCE(p_mine, FALSE), FALSE)), COALESCE(p_mine, FALSE));

    -- The token first: an answer worked out after it can only be newer than it says.
    v_token := kept.question_token('DATA_QUALITY_DASHBOARD');
    v_key := 'data_quality_dashboard:' || md5(concat_ws(E'\x1f',
        COALESCE(NULLIF(btrim(p_domain_code), ''), '*'),
        COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1)::text,
        COALESCE(p_to_date, CURRENT_DATE)::text,
        COALESCE(p_entity_id::text, '*'),
        COALESCE(array_to_string(ARRAY(SELECT s FROM unnest(p_sections) s ORDER BY s), ','), '<all>'),
        COALESCE(p_mine, FALSE)::text,
        CURRENT_DATE::text,
        kept.caller_key(COALESCE(p_mine, FALSE))));

    v_result := kept.answer(v_key, v_token);
    IF v_result IS NOT NULL THEN
        RETURN v_result;
    END IF;

    v_result := public.data_quality_dashboard(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_sections, p_mine);
    PERFORM kept.keep(v_key, v_token, v_result);
    RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION compliance.proforma_snapshot_kept(
    p_anchor_entity_id uuid,
    p_legs jsonb DEFAULT '[]'::jsonb,
    p_as_of_date date DEFAULT CURRENT_DATE,
    p_knowledge_date timestamptz DEFAULT now(),
    p_source_scope character varying DEFAULT NULL,
    p_rule_codes text[] DEFAULT NULL
)
RETURNS TABLE(rule_code character varying, rule_name character varying, group_by_value text, limit_direction character varying, numerator_value numeric, denominator_value numeric, computed_value numeric, soft_limit_value numeric, hard_limit_value numeric, status character varying, result_unit character varying, error_message text)
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    -- The app passes its own clock as Knowledge; within a minute of now counts as now.
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now() - interval '1 minute') THEN
        RETURN QUERY SELECT * FROM compliance.proforma_snapshot(p_anchor_entity_id, p_legs, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes);
        RETURN;
    END IF;

    -- A book as it stands (a CLO page) is worth warming; a hypothetical trade is not.
    IF COALESCE(jsonb_array_length(p_legs), 0) = 0 THEN
        PERFORM kept.note_ask('PROFORMA_SNAPSHOT', jsonb_build_object(
            'p_anchor_entity_id', p_anchor_entity_id,
            'p_as_of_date', kept.ask_date(p_as_of_date),
            'p_source_scope', p_source_scope,
            'p_rule_codes', p_rule_codes::text));
    END IF;

    v_token := kept.question_token('PROFORMA_SNAPSHOT');
    v_key := 'proforma_snapshot:' || md5(concat_ws(E'\x1f',
        p_anchor_entity_id::text,
        COALESCE(p_legs, '[]'::jsonb)::text,
        COALESCE(p_as_of_date, CURRENT_DATE)::text,
        COALESCE(p_source_scope, '*'),
        COALESCE(array_to_string(ARRAY(SELECT c FROM unnest(p_rule_codes) c ORDER BY c), ','), '<all>'),
        CURRENT_DATE::text,
        kept.caller_key(FALSE)));

    v_result := kept.answer(v_key, v_token);
    IF v_result IS NULL THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_result
        FROM compliance.proforma_snapshot(p_anchor_entity_id, p_legs, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes) s;
        -- A failed test is not kept: the next ask tries again.
        IF NOT jsonb_path_exists(v_result, '$[*] ? (@.status == "ERROR")') THEN
            PERFORM kept.keep(v_key, v_token, v_result);
        END IF;
    END IF;

    RETURN QUERY
    SELECT x.rule_code, x.rule_name, x.group_by_value, x.limit_direction, x.numerator_value, x.denominator_value,
           x.computed_value, x.soft_limit_value, x.hard_limit_value, x.status, x.result_unit, x.error_message
    FROM jsonb_to_recordset(v_result) AS x(rule_code character varying, rule_name character varying, group_by_value text,
        limit_direction character varying, numerator_value numeric, denominator_value numeric, computed_value numeric,
        soft_limit_value numeric, hard_limit_value numeric, status character varying, result_unit character varying, error_message text);
END;
$$;

CREATE OR REPLACE FUNCTION public.shape_facts(
    p_entity_id uuid,
    p_domain_code text,
    p_as_of_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_as_of date := COALESCE(p_as_of_date, CURRENT_DATE);
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    IF p_entity_id IS NULL OR p_domain_code IS NULL THEN
        RETURN '{}'::jsonb;
    END IF;
    -- A past Knowledge date is answered live: what was known then does not change.
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now() - interval '1 minute') THEN
        RETURN golden_master.mask_restricted(
            metadata_register.shape_facts_live(p_entity_id, p_domain_code, v_as_of, COALESCE(p_knowledge_date, now())));
    END IF;

    v_token := kept.question_token('SHAPE_FACTS');
    v_key := 'shape_facts:' || md5(concat_ws(E'\x1f',
        p_entity_id::text, p_domain_code, v_as_of::text, CURRENT_DATE::text, kept.caller_key(FALSE)));
    v_result := kept.answer(v_key, v_token);
    IF v_result IS NULL THEN
        v_result := metadata_register.shape_facts_live(p_entity_id, p_domain_code, v_as_of, now());
        PERFORM kept.keep(v_key, v_token, v_result);
    END IF;
    RETURN golden_master.mask_restricted(v_result);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Deal allocation's capacity calls, kept
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.deal_capacity_observations_kept(
    p_fund_ids uuid[],
    p_legs jsonb,
    p_as_of_date date,
    p_knowledge_date timestamptz DEFAULT now(),
    p_deal_code character varying DEFAULT NULL,
    p_rule_codes text[] DEFAULT NULL,
    p_all_groups boolean DEFAULT false
)
RETURNS TABLE(fund_id uuid, rule_code character varying, rule_name character varying, group_value text, group_label text, limit_direction character varying, result_unit character varying, base_numerator numeric, base_denominator numeric, base_value numeric, base_status character varying, base_soft_limit numeric, base_hard_limit numeric, probe_numerator numeric, probe_denominator numeric, probe_value numeric, probe_status character varying, probe_soft_limit numeric, probe_hard_limit numeric, probe_rank integer, contributions jsonb, rank_sensitive boolean, error_message text)
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now() - interval '1 minute') THEN
        RETURN QUERY SELECT * FROM compliance.deal_capacity_observations(p_fund_ids, p_legs, p_as_of_date, p_knowledge_date, p_deal_code, p_rule_codes, p_all_groups);
        RETURN;
    END IF;

    -- Only the board's first read (every fund, no rule named) is worth warming; the rank
    -- walks' probes follow from it.
    IF p_rule_codes IS NULL AND NOT COALESCE(p_all_groups, FALSE) THEN
        PERFORM kept.note_ask('DEAL_CAPACITY', jsonb_build_object(
            'p_fund_ids', p_fund_ids::text,
            'p_legs', p_legs::text,
            'p_as_of_date', kept.ask_date(p_as_of_date),
            'p_deal_code', p_deal_code));
    END IF;

    v_token := kept.question_token('DEAL_CAPACITY');
    v_key := 'deal_capacity:' || md5(concat_ws(E'\x1f',
        ARRAY(SELECT f FROM unnest(p_fund_ids) f ORDER BY f)::text,
        COALESCE(p_legs, '[]'::jsonb)::text,
        COALESCE(p_as_of_date, CURRENT_DATE)::text,
        COALESCE(p_deal_code, '*'),
        COALESCE(array_to_string(ARRAY(SELECT c FROM unnest(p_rule_codes) c ORDER BY c), ','), '<all>'),
        COALESCE(p_all_groups, FALSE)::text,
        CURRENT_DATE::text,
        kept.caller_key(FALSE)));

    v_result := kept.answer(v_key, v_token);
    IF v_result IS NULL THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(s)), '[]'::jsonb) INTO v_result
        FROM compliance.deal_capacity_observations(p_fund_ids, p_legs, p_as_of_date, p_knowledge_date, p_deal_code, p_rule_codes, p_all_groups) s;
        IF NOT jsonb_path_exists(v_result, '$[*] ? (@.error_message != null)') THEN
            PERFORM kept.keep(v_key, v_token, v_result);
        END IF;
    END IF;

    RETURN QUERY
    SELECT x.fund_id, x.rule_code, x.rule_name, x.group_value, x.group_label, x.limit_direction, x.result_unit,
           x.base_numerator, x.base_denominator, x.base_value, x.base_status, x.base_soft_limit, x.base_hard_limit,
           x.probe_numerator, x.probe_denominator, x.probe_value, x.probe_status, x.probe_soft_limit, x.probe_hard_limit,
           x.probe_rank, x.contributions, x.rank_sensitive, x.error_message
    FROM jsonb_to_recordset(v_result) AS x(fund_id uuid, rule_code character varying, rule_name character varying, group_value text,
        group_label text, limit_direction character varying, result_unit character varying, base_numerator numeric,
        base_denominator numeric, base_value numeric, base_status character varying, base_soft_limit numeric, base_hard_limit numeric,
        probe_numerator numeric, probe_denominator numeric, probe_value numeric, probe_status character varying,
        probe_soft_limit numeric, probe_hard_limit numeric, probe_rank integer, contributions jsonb, rank_sensitive boolean,
        error_message text);
END;
$$;

COMMENT ON FUNCTION compliance.deal_capacity_observations_kept(uuid[], jsonb, date, timestamptz, character varying, text[], boolean) IS
    'deal_capacity_observations() kept per question and caller until anything it could read changes (kept.question_token DEAL_CAPACITY), at most 10 minutes. A Knowledge date more than a minute past is answered live; an answer with an error is not kept.';

REVOKE ALL ON FUNCTION compliance.deal_capacity_observations_kept(uuid[], jsonb, date, timestamptz, character varying, text[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.deal_capacity_observations_kept(uuid[], jsonb, date, timestamptz, character varying, text[], boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Answers worked out in the app
-- ---------------------------------------------------------------------------

-- The kept answer for an app question under the caller's own access, with the key and
-- token to keep a fresh one under. The token is read first, so an answer worked out after
-- this call is at least as new as it says.
CREATE OR REPLACE FUNCTION public.kept_app_answer(p_question text, p_args jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_question kept.questions;
    v_token text;
    v_key text;
BEGIN
    SELECT * INTO v_question FROM kept.questions q WHERE q.code = p_question AND q.answered_by IS NULL;
    IF v_question.code IS NULL OR current_setting('kept.off', TRUE) = 'on' OR auth.uid() IS NULL THEN
        RETURN jsonb_build_object('key', NULL, 'token', NULL, 'result', NULL);
    END IF;
    v_token := kept.question_token(p_question);
    v_key := 'app:' || p_question || ':' || md5(concat_ws(E'\x1f',
        COALESCE(p_args, '{}'::jsonb)::text, CURRENT_DATE::text, kept.caller_key(v_question.per_user)));
    RETURN jsonb_build_object('key', v_key, 'token', v_token, 'result', kept.answer(v_key, v_token));
END;
$$;

COMMENT ON FUNCTION public.kept_app_answer(text, jsonb) IS
    'For a question answered in the app (kept.questions with no function): the answer kept under the caller''s access and these arguments, if its token has not moved, with the key and token to keep a new one under (public.kept_app_keep, app server only).';

CREATE OR REPLACE FUNCTION public.kept_app_keep(p_key text, p_token text, p_result jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF p_key IS NULL OR p_key NOT LIKE 'app:%' OR p_token IS NULL OR p_result IS NULL THEN
        RETURN;
    END IF;
    PERFORM kept.keep(p_key, p_token, p_result);
END;
$$;

COMMENT ON FUNCTION public.kept_app_keep(text, text, jsonb) IS
    'Keeps an app-worked answer under the key and token public.kept_app_answer gave. Service role only: the app server works the answer out, never the browser.';

REVOKE ALL ON FUNCTION public.kept_app_answer(text, jsonb), public.kept_app_keep(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kept_app_answer(text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kept_app_keep(text, text, jsonb) TO service_role;

-- The caller's token for each question named, for a page's browser copies: a copy read
-- under a token is still good while the token is the same (at most ten minutes, as here).
CREATE OR REPLACE FUNCTION public.kept_tokens(p_questions text[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_out jsonb := '{}'::jsonb;
    v_code text;
BEGIN
    IF auth.uid() IS NULL OR current_setting('kept.off', TRUE) = 'on' THEN
        RETURN v_out;
    END IF;
    FOR v_code IN SELECT q.code FROM kept.questions q WHERE q.code = ANY (p_questions[1:20]) LOOP
        v_out := v_out || jsonb_build_object(v_code, kept.question_token(v_code));
    END LOOP;
    RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.kept_tokens(text[]) IS
    'The caller''s token for each kept question named, so a page can tell whether its browser copy of an answer is still good.';

REVOKE ALL ON FUNCTION public.kept_tokens(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kept_tokens(text[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The questions
-- ---------------------------------------------------------------------------

-- Code-bound like kept.quiet_writers: each row names a function defined here.
INSERT INTO kept.questions (code, label, answered_by, reads, per_user, warm, note) VALUES
    ('DATA_QUALITY_DASHBOARD', 'Data quality dashboard', 'public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'data_quality', 'tenancy.entity_grants'], FALSE, TRUE,
     'Rules and values; not compliance.'),
    ('PROFORMA_SNAPSHOT', 'CLO book and Pro forma scores', 'compliance.proforma_snapshot_kept(uuid, jsonb, date, timestamptz, character varying, text[])',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', '-compliance.rule_evaluation_results', 'tenancy.entity_grants'], FALSE, TRUE,
     'Scores live; stored results are not read.'),
    ('DEAL_CAPACITY', 'Deal allocation capacity', 'compliance.deal_capacity_observations_kept(uuid[], jsonb, date, timestamptz, character varying, text[], boolean)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', '-compliance.rule_evaluation_results', 'tenancy.entity_grants'], FALSE, TRUE,
     'Scores live; stored results are not read.'),
    ('SHAPE_FACTS', 'Record shape facts', 'public.shape_facts(uuid, text, date, timestamptz)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'tenancy.entity_grants'], FALSE, FALSE,
     'Counts of what a record holds. One per record and cheap: kept, not warmed.'),
    ('OPERATIONS_BOOK', 'Operations book', NULL,
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', 'tenancy.entity_grants'], FALSE, FALSE,
     'Worked out in the app (operationsBook); reads stored compliance results.'),
    ('FUND_REC_BOARD', 'Fund reconciliation board', NULL,
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', 'tenancy.entity_grants'], TRUE, FALSE,
     'Worked out in the app (fundRecBoard); names the reader in sign-off rules, so kept per person.')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, answered_by = EXCLUDED.answered_by, reads = EXCLUDED.reads,
    per_user = EXCLUDED.per_user, warm = EXCLUDED.warm, note = EXCLUDED.note;

-- ---------------------------------------------------------------------------
-- 7. The warm job
-- ---------------------------------------------------------------------------

-- Works a question's answer out as the person who asked it, by calling its function with
-- the arguments they gave (dates moved to today), so the answer lands in kept.answers.
CREATE OR REPLACE FUNCTION kept.replay(p_function regprocedure, p_args jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
DECLARE
    v_proc pg_proc;
    v_parts text[] := '{}';
    v_name text;
    v_type oid;
    v_value text;
    i integer;
BEGIN
    SELECT * INTO v_proc FROM pg_proc p WHERE p.oid = p_function;
    FOR i IN 1 .. v_proc.pronargs LOOP
        v_name := v_proc.proargnames[i];
        v_type := v_proc.proargtypes[i - 1];
        CONTINUE WHEN v_name IS NULL OR NOT (p_args ? v_name) OR jsonb_typeof(p_args -> v_name) = 'null';
        v_value := p_args ->> v_name;
        IF v_value ~ '^@today([+-][0-9]+)?$' THEN
            v_value := (CURRENT_DATE + COALESCE(NULLIF(substr(v_value, 7), '')::integer, 0))::text;
        END IF;
        v_parts := v_parts || format('%I => %L::%s', v_name, v_value, format_type(v_type, NULL));
    END LOOP;
    EXECUTE format('SELECT count(*) FROM %s(%s)', p_function::regproc, array_to_string(v_parts, ', '));
END;
$$;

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
    v_left integer := 0;
BEGIN
    DELETE FROM kept.asks a WHERE a.last_seen < clock_timestamp() - interval '7 days';
    PERFORM set_config('kept.warming', 'on', TRUE);

    FOR v_ask IN
        SELECT a.*, q.answered_by
        FROM kept.asks a JOIN kept.questions q ON q.code = a.question
        WHERE q.warm AND q.answered_by IS NOT NULL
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

        -- An import writes many statements: wait until the client's changes have been still for 30 s.
        v_clients := (tenancy.caller_identity()).client_ids;
        SELECT max(s.at) INTO v_at FROM kept.source_changes s WHERE s.client_id = ANY (v_clients) OR s.client_id IS NULL;
        IF v_at > clock_timestamp() - interval '30 seconds' THEN
            v_settling := v_settling + 1;
            CONTINUE;
        END IF;

        v_token := kept.question_token(v_ask.question);
        IF v_ask.warmed_token IS NOT DISTINCT FROM v_token
           AND v_ask.warmed_at::date = CURRENT_DATE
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
        'accessChanged', v_changed, 'failed', v_failed, 'left', v_left,
        'ms', (extract(epoch FROM clock_timestamp() - v_started) * 1000)::integer);
END;
$$;

COMMENT ON FUNCTION kept.warm(integer, integer) IS
    'Keeps the kept answers people asked for in the last 7 days ready: works each one out again as its asker, under the access they asked with, when its question''s token moved (and the client''s changes have been still 30 s), the day changed, or it nears the age ceiling while in use. Newest asks first, within p_budget_ms and p_limit computations.';

REVOKE ALL ON FUNCTION kept.replay(regprocedure, jsonb), kept.warm(integer, integer) FROM PUBLIC, anon, authenticated;

-- The worker's door (job type kept.warm).
CREATE OR REPLACE FUNCTION public.job_run_kept_warm(p_budget_ms integer DEFAULT 20000, p_limit integer DEFAULT 12)
RETURNS jsonb
LANGUAGE sql
VOLATILE SECURITY DEFINER
SET statement_timeout TO '60s'
SET search_path = ''
AS $$
    SELECT kept.warm(LEAST(GREATEST(COALESCE(p_budget_ms, 20000), 1000), 45000), LEAST(GREATEST(COALESCE(p_limit, 12), 1), 50));
$$;

REVOKE ALL ON FUNCTION public.job_run_kept_warm(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_kept_warm(integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
