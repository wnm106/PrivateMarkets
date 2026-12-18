-- Kept answers are worked out again only when something they read changed (Bill, Dec 18:
-- "if no data changed since that update, no need to rerun").
--
-- Two things made answers be worked out again with nothing changed:
--   * The age ceiling (kept.max_age_seconds, 600 s): every answer lapsed after ten minutes, so
--     the warm job recomputed pages in use every eight minutes, and the next person after a
--     quiet spell waited for the whole computation.
--   * The tokens were "count.max id" of kept.source_changes. kept.keep removes changes older
--     than an hour, so the count fell and every token moved about once an hour.
-- Now:
--   * A token is the newest change id alone (kept.source_token, kept.question_token): it moves
--     only when a change it covers is written.
--   * Clearing old changes keeps the newest row per client and table, so the newest id a token
--     can see never goes away.
--   * The ceiling is one day (kept.max_age_seconds still overrides it). Every key already
--     carries the day, so an answer never outlives its day; within the day only a change moves it.
-- The warm job's refresh before the ceiling (20270650100000) follows the same default.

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
        SELECT 'c' || COALESCE(max(s.id), 0) INTO v_token
        FROM kept.source_changes s WHERE s.table_name <> ALL (v_out);
    ELSE
        SELECT 'c' || COALESCE(max(s.id), 0) INTO v_token
        FROM kept.source_changes s
        WHERE (s.client_id = ANY (v_clients) OR s.client_id IS NULL) AND s.table_name <> ALL (v_out);
    END IF;
    RETURN v_token;
END;
$$;
COMMENT ON FUNCTION kept.source_token() IS
    'The newest change the caller''s clients (and shared data) have had, outside the tables kept out of the default token. Moves only when such a change is written.';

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
    SELECT 'c' || COALESCE(max(s.id), 0) INTO v_token
    FROM kept.source_changes s
    WHERE (COALESCE(cardinality(v_clients), 0) = 0 OR s.client_id = ANY (v_clients) OR s.client_id IS NULL)
      AND (s.table_name = ANY (v_reads) OR split_part(s.table_name, '.', 1) = ANY (v_reads))
      AND NOT ('-' || s.table_name = ANY (v_reads));
    RETURN p_question || ':' || v_token;
END;
$$;
COMMENT ON FUNCTION kept.question_token(text) IS
    'The newest change, for the caller''s clients, in what a kept question reads. Moves only when such a change is written.';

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
          COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 86400)
          - CASE WHEN current_setting('kept.warming', TRUE) = 'on' THEN 120 ELSE 0 END);
$$;

CREATE OR REPLACE FUNCTION kept.keep(p_key text, p_token text, p_result jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO kept.answers (cache_key, token, result, computed_at)
    VALUES (p_key, p_token, p_result, clock_timestamp())
    ON CONFLICT (cache_key) DO UPDATE SET token = EXCLUDED.token, result = EXCLUDED.result, computed_at = EXCLUDED.computed_at;
    DELETE FROM kept.answers a WHERE a.computed_at < clock_timestamp() - make_interval(secs =>
        COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 86400));
    -- Old changes go, but the newest per client and table stays: a token is the newest id it
    -- can see, so removing old rows never moves one.
    DELETE FROM kept.source_changes s
    WHERE s.at < clock_timestamp() - interval '1 hour'
      AND EXISTS (SELECT 1 FROM kept.source_changes n
                  WHERE n.table_name = s.table_name AND n.client_id IS NOT DISTINCT FROM s.client_id AND n.id > s.id);
END;
$$;

REVOKE ALL ON FUNCTION kept.source_token(), kept.question_token(text), kept.answer(text, text), kept.keep(text, text, jsonb)
    FROM PUBLIC, anon, authenticated;
