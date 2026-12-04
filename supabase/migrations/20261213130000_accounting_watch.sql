-- The books follow the data within a minute.
--
-- A paydown or a draw must reach a position's figures (20261213120000) soon after it is booked, for
-- liquidity and compliance. The job accounting.watch, on a schedule every minute, looks for values
-- written since it last looked on the records that feed a book the engine keeps, and queues one
-- accounting.process run for each book they feed. docs/INVESTMENT_ACCOUNTING.md, "The watch".
--
--   * What feeds a book is data: accounting.watch_paths gives, for each kind of record, the links from
--     it to its book (a cash flow to its position, then to the fund). The records are walked with
--     compliance.walk_each, which tries each link both ways, as the engine reads them.
--   * Values are found by ops.workflow_trigger_value_changes, the scan the workflow triggers use, with
--     a cursor per client and kind of record (accounting.watch_cursors). A client's first watch starts
--     from now; the daily run covers what came before.
--   * Calculated attributes are not watched (the inputs they are worked out from are), nor the figures
--     the engine writes back, so a run never wakes another.
--   * One run per book is queued at a time. While a book's run is working, the cursor waits, so a
--     change it may not have read is picked up again once it finishes.
--   * ops.workflow_trigger_value_changes works its attribute and domain lists out once per call rather
--     than once per attribute (about 370ms down to about 40ms a call on hosted). Otherwise as in
--     20261130120000_restricted_attributes.sql; the workflow triggers gain the same.
--
-- Schema and functions only; the paths and the schedule are in supabase/seed/accounting_standard.sql.

CREATE TABLE IF NOT EXISTS accounting.watch_paths (
    domain_code TEXT PRIMARY KEY,
    path JSONB NOT NULL CHECK (jsonb_typeof(path) = 'array' AND jsonb_array_length(path) > 0),
    note TEXT NOT NULL DEFAULT ''
);
COMMENT ON TABLE accounting.watch_paths IS
    'For each kind of record that feeds a book, the links from it to the book, as compliance.walk_each reads a path: [{"relationship_code", "direction"}], each tried both ways.';
ALTER TABLE accounting.watch_paths ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.watch_paths FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS accounting.watch_cursors (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain_code TEXT NOT NULL,
    cursor_at TIMESTAMPTZ NOT NULL,
    cursor_id UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, domain_code)
);
COMMENT ON TABLE accounting.watch_cursors IS
    'How far the watch has read each client''s values, per kind of record: the last value''s created_at and id.';
ALTER TABLE accounting.watch_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.watch_cursors FROM PUBLIC, anon, authenticated;

-- As in 20261130120000, with the lists worked out once.
CREATE OR REPLACE FUNCTION ops.workflow_trigger_value_changes(p_trigger ops.workflow_triggers)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'ops', 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
    WITH lists AS MATERIALIZED (
        SELECT ops.workflow_trigger_list(p_trigger.match -> 'attributeCodes') AS codes,
               ops.workflow_trigger_list(p_trigger.match -> 'domainCodes') AS domains
    ),
    attrs AS (
        SELECT ar.id, ar.attribute_code, ar.restricted_permission IS NOT NULL AS restricted  -- restricted
        FROM metadata_register.attribute_register AS ar, lists
        WHERE upper(ar.attribute_code) = ANY (lists.codes)
    ),
    scanned AS (
        SELECT v.id, v.created_at, v.entity_id, v.golden_value, a.attribute_code, a.restricted,  -- restricted
               m.entity_code, m.domain_code
        FROM golden_master.entity_attribute_values AS v
        JOIN attrs AS a ON a.id = v.attribute_id
        JOIN entity_instances.master_entities AS m ON m.id = v.entity_id
        CROSS JOIN lists
        WHERE m.client_id = p_trigger.client_id
          AND v.client_id = p_trigger.client_id
          AND v.system_to = golden_master.open_system_to()
          AND v.created_at IS NOT NULL
          AND (v.created_at, v.id) > (p_trigger.cursor_at, COALESCE(p_trigger.cursor_id, '00000000-0000-0000-0000-000000000000'::uuid))
          AND (cardinality(lists.domains) = 0 OR upper(m.domain_code) = ANY (lists.domains))
        ORDER BY v.created_at, v.id
        LIMIT 2000
    ),
    numbered AS (SELECT s.*, row_number() OVER (ORDER BY s.created_at, s.id) AS rn FROM scanned AS s)
    SELECT jsonb_build_object(
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'entityId', n.entity_id, 'entityCode', n.entity_code, 'attributeCode', n.attribute_code,
                     'value', CASE WHEN n.restricted THEN '[restricted]' ELSE left(n.golden_value, 200) END) ORDER BY n.rn)
                   FROM numbered AS n WHERE n.rn <= 50), '[]'::jsonb),
        'entityIds', COALESCE((SELECT to_jsonb((array_agg(DISTINCT n.entity_id))[1:500]) FROM numbered AS n), '[]'::jsonb),
        'count', (SELECT count(*) FROM scanned),
        'lastAt', (SELECT max(s.created_at) FROM scanned AS s),
        'lastId', (SELECT s.id FROM scanned AS s ORDER BY s.created_at DESC, s.id DESC LIMIT 1)
    );
$function$;

CREATE OR REPLACE FUNCTION public.job_run_accounting_watch()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, ops, pg_temp
AS $$
DECLARE
    v_engine JSONB := public.accounting_engine_books(NULL);
    v_client UUID;
    v_path accounting.watch_paths;
    v_cursor accounting.watch_cursors;
    v_trigger ops.workflow_triggers;
    v_found JSONB;
    v_books UUID[];
    v_book UUID;
    v_job UUID;
    v_wait BOOLEAN;
    v_changes INTEGER := 0;
    v_queued INTEGER := 0;
    v_waiting INTEGER := 0;
BEGIN
    PERFORM accounting.require_service_role();
    FOR v_client IN SELECT DISTINCT (b ->> 'clientId')::UUID FROM jsonb_array_elements(v_engine) b LOOP
        FOR v_path IN SELECT * FROM accounting.watch_paths ORDER BY domain_code LOOP
            SELECT * INTO v_cursor FROM accounting.watch_cursors
            WHERE client_id = v_client AND domain_code = v_path.domain_code
            FOR UPDATE SKIP LOCKED;
            IF NOT FOUND THEN
                INSERT INTO accounting.watch_cursors (client_id, domain_code, cursor_at)
                VALUES (v_client, v_path.domain_code, NOW())
                ON CONFLICT DO NOTHING;
                CONTINUE;
            END IF;

            v_trigger.client_id := v_client;
            v_trigger.cursor_at := v_cursor.cursor_at;
            v_trigger.cursor_id := v_cursor.cursor_id;
            v_trigger.match := jsonb_build_object(
                'domainCodes', jsonb_build_array(v_path.domain_code),
                'attributeCodes', (
                    SELECT COALESCE(jsonb_agg(a.attribute_code), '[]'::JSONB)
                    FROM metadata_register.attribute_register a
                    WHERE a.domain_code = v_path.domain_code AND NOT a.is_derived AND NOT (a.metadata ? 'accounting_measure')
                ));
            v_found := ops.workflow_trigger_value_changes(v_trigger);
            CONTINUE WHEN v_found ->> 'lastId' IS NULL;
            v_changes := v_changes + COALESCE((v_found ->> 'count')::INTEGER, 0);

            SELECT array_agg(DISTINCT w.subject) INTO v_books
            FROM compliance.walk_each(
                ARRAY(SELECT x::UUID FROM jsonb_array_elements_text(v_found -> 'entityIds') x),
                v_path.path, CURRENT_DATE, NOW()) w
            WHERE w.subject IN (SELECT (b ->> 'bookId')::UUID FROM jsonb_array_elements(v_engine) b WHERE (b ->> 'clientId')::UUID = v_client);

            v_wait := FALSE;
            FOREACH v_book IN ARRAY COALESCE(v_books, '{}'::UUID[]) LOOP
                v_job := NULL;
                INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
                VALUES (v_client, 'accounting.process', jsonb_build_object('bookId', v_book, 'basis', '', 'reason', 'watch'), 3,
                        'accounting-watch:' || v_book::TEXT)
                ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
                RETURNING id INTO v_job;
                IF v_job IS NOT NULL THEN
                    v_queued := v_queued + 1;
                ELSIF EXISTS (SELECT 1 FROM ops.job_runs WHERE dedupe_key = 'accounting-watch:' || v_book::TEXT AND status = 'RUNNING') THEN
                    -- A run working now may have read before these values: look again once it finishes.
                    v_wait := TRUE;
                END IF;
            END LOOP;
            IF v_wait THEN
                v_waiting := v_waiting + 1;
                CONTINUE;
            END IF;
            UPDATE accounting.watch_cursors
            SET cursor_at = (v_found ->> 'lastAt')::TIMESTAMPTZ, cursor_id = (v_found ->> 'lastId')::UUID, updated_at = NOW()
            WHERE client_id = v_client AND domain_code = v_path.domain_code;
        END LOOP;
    END LOOP;
    RETURN jsonb_build_object('changes', v_changes, 'queued', v_queued, 'waiting', v_waiting);
END;
$$;
REVOKE ALL ON FUNCTION public.job_run_accounting_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_run_accounting_watch() TO service_role;

NOTIFY pgrst, 'reload schema';
