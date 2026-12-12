-- Kept answers follow their sources: an answer is reused while nothing it could read has
-- changed, and worked out again as soon as something has (docs/PERFORMANCE_TESTS.md,
-- "Kept answers").
--
-- Why: 20270101130000 kept the Data quality dashboard for a fixed 60 s. A fixed age shows a
-- figure up to a minute old after a write, and works the answer out again every minute
-- although nothing changed. The CLO and Pro forma pages score about 40 tests live on every
-- visit (2.2 s, 103k blocks for one CLO on hosted, 2026-12-08) with no single hot spot.
--
-- What changes:
--
--   kept.source_tables   every table in the schemas an answer reads (golden_master,
--                        entity_instances, metadata_register, compliance, data_quality, plus
--                        tenancy.entity_grants), watched or not, and how a changed row names
--                        its client: its own client_id, its parent's client_id, or none
--                        (shared: every client's answers go stale). npm run guard:db refuses a
--                        table in those schemas that is not listed, and a watched one without
--                        its triggers. Register a new table with kept.watch(...) or
--                        kept.unwatched(...).
--   kept.source_changes  one row per client per writing statement, added by statement
--                        triggers (no row triggers, no shared counter row, so writers never
--                        wait on each other).
--   kept.source_token()  the caller's clients' changes plus shared ones as "count.max id".
--                        Any committed write changes it: a later id raises the max, and a
--                        write that took a lower id but committed late raises the count.
--   kept.answers         answers keyed by question and caller, with the token they were
--                        worked out under. Reused only while the token is unchanged, and
--                        never past kept.max_age_seconds (default 600) as a backstop.
--
--   public.data_quality_dashboard_kept   now goes by the token instead of 60 s.
--   compliance.proforma_snapshot_kept    new: the CLO book and Pro forma scores, same
--                                        arguments and rows as proforma_snapshot.
--
-- Pro forma writes ephemeral positions and removes them in the same call. Those writes are
-- not changes to anyone's data: a write made inside a function listed in kept.quiet_writers
-- (materialize_proforma_legs, write_proforma_value, cleanup_proforma) is skipped, found from
-- the call stack. (A SET on those functions needs a superuser on hosted.) A session may
-- also SET kept.quiet = 'on'.
--
-- Safety: the kept schema is not exposed; its tables have row security on with no policies,
-- and only the definer functions here read or write them. The key holds
-- tenancy.caller_identity() and tenancy.caller_scope() (plus the user when records are
-- granted one by one), so two people share an answer only when both see the same.

CREATE SCHEMA IF NOT EXISTS kept;
REVOKE ALL ON SCHEMA kept FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA kept TO service_role;

-- ---------------------------------------------------------------------------
-- 1. Which tables are watched, and how a changed row names its client
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS kept.source_tables (
    table_name    text PRIMARY KEY,
    watched       boolean NOT NULL,
    client_column text,
    parent_table  text,
    parent_column text,
    note          text,
    CHECK (parent_table IS NULL OR (parent_column IS NOT NULL AND client_column IS NULL)),
    CHECK (watched OR note IS NOT NULL)
);
COMMENT ON TABLE kept.source_tables IS
    'Every table a kept answer could read, watched or not (with why), and how a changed row names its client: client_column, or parent_table.id = parent_column, or neither (shared).';

CREATE TABLE IF NOT EXISTS kept.source_changes (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id  uuid,
    table_name text NOT NULL,
    at         timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS source_changes_client ON kept.source_changes (client_id, id);
CREATE INDEX IF NOT EXISTS source_changes_at ON kept.source_changes (at);
COMMENT ON TABLE kept.source_changes IS
    'One row per client per statement that wrote a watched table, and which table (client_id NULL: shared data). Rows older than an hour are removed.';

CREATE UNLOGGED TABLE IF NOT EXISTS kept.answers (
    cache_key   text PRIMARY KEY,
    token       text NOT NULL,
    result      jsonb NOT NULL,
    computed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE kept.answers IS
    'Answers kept per question and caller with the source token they were worked out under. A cache: unlogged, never copied.';

CREATE TABLE IF NOT EXISTS kept.quiet_writers (
    function_name text PRIMARY KEY,
    note          text NOT NULL
);
COMMENT ON TABLE kept.quiet_writers IS
    'Functions whose writes are not changes to anyone''s data (pro forma''s ephemeral positions). A write made inside one does not change any source token.';

ALTER TABLE kept.quiet_writers ENABLE ROW LEVEL SECURITY;
ALTER TABLE kept.source_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE kept.source_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE kept.answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON kept.source_tables, kept.source_changes, kept.answers, kept.quiet_writers FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The statement trigger
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION kept.note_source_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_source kept.source_tables;
    v_clients uuid[];
    v_stack text;
BEGIN
    IF current_setting('kept.quiet', TRUE) = 'on' THEN
        RETURN NULL;
    END IF;
    GET DIAGNOSTICS v_stack = PG_CONTEXT;
    -- The stack names a function with its schema only when the schema is not on the
    -- search path at that moment, so both spellings are looked for.
    IF EXISTS (SELECT 1 FROM kept.quiet_writers q
               WHERE strpos(v_stack, 'function ' || q.function_name || '(') > 0
                  OR strpos(v_stack, 'function ' || split_part(q.function_name, '.', 2) || '(') > 0) THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_source FROM kept.source_tables s WHERE s.table_name = TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME;
    IF v_source.client_column IS NOT NULL THEN
        EXECUTE format('SELECT array_agg(DISTINCT r.%I) FROM changed_rows r', v_source.client_column) INTO v_clients;
    ELSIF v_source.parent_table IS NOT NULL THEN
        -- A child whose parent is gone (removed in the same statement chain) names no
        -- client here; the parent's own removal was noted.
        EXECUTE format('SELECT array_agg(DISTINCT p.client_id) FROM changed_rows r JOIN %s p ON p.id = r.%I',
                       v_source.parent_table, v_source.parent_column) INTO v_clients;
    ELSE
        EXECUTE 'SELECT CASE WHEN EXISTS (SELECT 1 FROM changed_rows) THEN ARRAY[NULL]::uuid[] END' INTO v_clients;
    END IF;
    IF v_clients IS NOT NULL THEN
        INSERT INTO kept.source_changes (client_id, table_name)
        SELECT c, TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME FROM unnest(v_clients) AS c;
    END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION kept.watch(p_table text, p_parent_table text DEFAULT NULL, p_parent_column text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_rel regclass := p_table::regclass;
    v_client text;
    v_op text;
BEGIN
    SELECT a.attname INTO v_client FROM pg_attribute a
    WHERE a.attrelid = v_rel AND a.attname = 'client_id' AND NOT a.attisdropped;
    IF v_client IS NOT NULL THEN
        p_parent_table := NULL;
        p_parent_column := NULL;
    END IF;
    INSERT INTO kept.source_tables (table_name, watched, client_column, parent_table, parent_column, note)
    VALUES (p_table, TRUE, v_client, p_parent_table, p_parent_column, NULL)
    ON CONFLICT (table_name) DO UPDATE SET watched = TRUE, client_column = EXCLUDED.client_column,
        parent_table = EXCLUDED.parent_table, parent_column = EXCLUDED.parent_column, note = NULL;
    FOREACH v_op IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
        IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_rel AND t.tgname = 'kept_source_' || lower(v_op)) THEN
            EXECUTE format('DROP TRIGGER %I ON %s', 'kept_source_' || lower(v_op), v_rel);
        END IF;
        EXECUTE format('CREATE TRIGGER %I AFTER %s ON %s REFERENCING %s TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION kept.note_source_change()',
                       'kept_source_' || lower(v_op), v_op, v_rel,
                       CASE v_op WHEN 'DELETE' THEN 'OLD' ELSE 'NEW' END);
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION kept.unwatched(p_table text, p_why text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_rel regclass := p_table::regclass;
    v_op text;
BEGIN
    INSERT INTO kept.source_tables (table_name, watched, note) VALUES (p_table, FALSE, p_why)
    ON CONFLICT (table_name) DO UPDATE SET watched = FALSE, client_column = NULL, parent_table = NULL, parent_column = NULL, note = p_why;
    FOREACH v_op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
        IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = v_rel AND t.tgname = 'kept_source_' || v_op) THEN
            EXECUTE format('DROP TRIGGER %I ON %s', 'kept_source_' || v_op, v_rel);
        END IF;
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION kept.note_source_change(), kept.watch(text, text, text), kept.unwatched(text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Register every table
-- ---------------------------------------------------------------------------

DO $reg$
DECLARE
    v_table text;
    v_parent jsonb := jsonb_build_object(
        -- child table -> [parent table, column naming the parent's id] (scripts/cells/tables.json)
        'entity_instances.entity_relationships', jsonb_build_array('entity_instances.master_entities', 'parent_entity_id'),
        'entity_instances.entity_aliases', jsonb_build_array('entity_instances.master_entities', 'entity_id'),
        'entity_instances.entity_template_choices', jsonb_build_array('entity_instances.master_entities', 'entity_id'),
        'entity_instances.source_attribute_values', jsonb_build_array('entity_instances.master_entities', 'entity_id'),
        'entity_instances.intersection_members', jsonb_build_array('entity_instances.intersection_instances', 'intersection_id'),
        'golden_master.value_receipts', jsonb_build_array('golden_master.entity_attribute_values', 'value_id'),
        'golden_master.golden_source_history', jsonb_build_array('golden_master.entity_attribute_values', 'value_id'),
        'golden_master.certifications', jsonb_build_array('entity_instances.master_entities', 'subject_entity_id'),
        'golden_master.intersection_attribute_values', jsonb_build_array('entity_instances.intersection_instances', 'intersection_id'),
        'compliance.rule_scope_assignments', jsonb_build_array('entity_instances.master_entities', 'entity_id'),
        'compliance.rule_versions', jsonb_build_array('compliance.rules', 'rule_id'),
        'compliance.rule_thresholds', jsonb_build_array('compliance.rules', 'rule_id'),
        'data_quality.consensus_resolutions', jsonb_build_array('entity_instances.master_entities', 'entity_id'),
        'data_quality.dq_exceptions', jsonb_build_array('entity_instances.master_entities', 'entity_id')
    );
    v_unwatched jsonb := jsonb_build_object(
        'compliance.rule_evaluation_results', 'Results of runs, written by every run and every pro forma; no kept answer reads them. Watch it before keeping one that does.',
        'compliance.rule_evaluation_runs', 'Run bookkeeping, written by every run and every pro forma.',
        'compliance.dirty_scopes', 'The compliance watch''s queue.',
        'compliance.watch_cursors', 'The compliance watch''s cursors.',
        'compliance.compliance_audit_log', 'An audit trail; nothing is worked out from it.',
        'compliance.rule_hop_index', 'Rebuilt from rule definitions, which are watched.',
        'compliance.rule_read_index', 'Rebuilt from rule definitions, which are watched.',
        'compliance.rule_watch_state', 'Rebuilt from rule definitions, which are watched.',
        'data_quality.dashboard_kept', 'The 60 s cache of 20270101130000, no longer used.',
        'entity_instances.load_batches', 'Load staging; a load''s effect lands in watched tables.',
        'entity_instances.load_batch_journal', 'Load staging.',
        'entity_instances.load_batch_links', 'Load staging.',
        'entity_instances.load_batch_records', 'Load staging.',
        'entity_instances.load_batch_values', 'Load staging.',
        'entity_instances.load_sessions', 'Load staging.',
        'entity_instances.import_executions', 'Import staging.',
        'entity_instances.import_instances', 'Import staging.',
        'entity_instances.import_maps', 'Import staging.',
        'entity_instances.import_rows', 'Import staging.',
        'entity_instances.feed_lineage', 'Feed bookkeeping.',
        'golden_master.calc_invalidations', 'A queue of calculations to redo; their results land in watched values.'
    );
BEGIN
    FOR v_table IN
        SELECT n.nspname || '.' || c.relname
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND n.nspname IN ('golden_master', 'entity_instances', 'metadata_register', 'compliance', 'data_quality')
        UNION SELECT 'tenancy.entity_grants'
        ORDER BY 1
    LOOP
        IF v_unwatched ? v_table THEN
            PERFORM kept.unwatched(v_table, v_unwatched ->> v_table);
        ELSE
            PERFORM kept.watch(v_table, v_parent -> v_table ->> 0, v_parent -> v_table ->> 1);
        END IF;
    END LOOP;
END;
$reg$;

-- Pro forma's own ephemeral writes are not changes to anyone's data.
INSERT INTO kept.quiet_writers (function_name, note) VALUES
    ('compliance.materialize_proforma_legs', 'Writes the ephemeral positions of a pro forma.'),
    ('compliance.write_proforma_value', 'Writes values onto ephemeral pro forma positions.'),
    ('compliance.cleanup_proforma', 'Removes the ephemeral positions and runs of a pro forma.')
ON CONFLICT (function_name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Token, key, read and keep
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION kept.source_token()
RETURNS text
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_clients uuid[] := (tenancy.caller_identity()).client_ids;
    v_token text;
BEGIN
    IF COALESCE(cardinality(v_clients), 0) = 0 THEN
        -- No signed-in clients (a job or the service role): every change counts.
        SELECT count(*) || '.' || COALESCE(max(s.id), 0) INTO v_token FROM kept.source_changes s;
    ELSE
        SELECT count(*) || '.' || COALESCE(max(s.id), 0) INTO v_token
        FROM kept.source_changes s
        WHERE s.client_id = ANY (v_clients) OR s.client_id IS NULL;
    END IF;
    RETURN v_token;
END;
$$;

-- Who is asking, as far as an answer can depend on it.
CREATE OR REPLACE FUNCTION kept.caller_key(p_per_user boolean DEFAULT FALSE)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT concat_ws(E'\x1f',
        tenancy.caller_identity()::text,
        tenancy.caller_scope()::text,
        CASE WHEN p_per_user OR EXISTS (SELECT 1 FROM tenancy.entity_grants)
             THEN COALESCE(auth.uid()::text, '') ELSE '' END);
$$;

CREATE OR REPLACE FUNCTION kept.answer(p_key text, p_token text)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT a.result FROM kept.answers a
    WHERE a.cache_key = p_key AND a.token = p_token
      AND a.computed_at > clock_timestamp() - make_interval(secs =>
          COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 600));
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
        COALESCE(NULLIF(current_setting('kept.max_age_seconds', TRUE), '')::integer, 600));
    -- Removing old changes alters the tokens they counted in: answers worked out again once.
    DELETE FROM kept.source_changes s WHERE s.at < clock_timestamp() - interval '1 hour';
END;
$$;

REVOKE ALL ON FUNCTION kept.source_token(), kept.caller_key(boolean), kept.answer(text, text), kept.keep(text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Data quality dashboard: by token, not by age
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
AS $$
DECLARE
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now()) THEN
        RETURN public.data_quality_dashboard(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_sections, p_mine);
    END IF;

    -- The token first: an answer worked out after it can only be newer than it says.
    v_token := kept.source_token();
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

COMMENT ON FUNCTION public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean) IS
    'data_quality_dashboard() kept per question and caller until anything it could read changes (kept.source_token), at most 10 minutes. A past Knowledge date is answered live.';

-- data_quality.dashboard_kept is no longer read or written. It stays until no running
-- code calls the 60 s version (docs/SCALING.md 4.5), then goes in a later migration.
TRUNCATE data_quality.dashboard_kept;

-- ---------------------------------------------------------------------------
-- 6. CLO book and Pro forma scores
-- ---------------------------------------------------------------------------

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

    v_token := kept.source_token();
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

COMMENT ON FUNCTION compliance.proforma_snapshot_kept(uuid, jsonb, date, timestamptz, character varying, text[]) IS
    'proforma_snapshot() kept per question and caller until anything it could read changes (kept.source_token), at most 10 minutes. A Knowledge date more than a minute past is answered live.';

REVOKE ALL ON FUNCTION compliance.proforma_snapshot_kept(uuid, jsonb, date, timestamptz, character varying, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.proforma_snapshot_kept(uuid, jsonb, date, timestamptz, character varying, text[]) TO authenticated, service_role;
