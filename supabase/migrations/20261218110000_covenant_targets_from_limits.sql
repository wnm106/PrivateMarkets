-- A statement period's covenant targets are written when its limits are stored.
--
-- Since 20261218100000_targets_are_thresholds_only every target is an explicit
-- row in compliance.rule_thresholds, and a record with no row is not scored.
-- supabase/seed/explicit_rule_targets.sql wrote the rows for the statements
-- scored on 2026-12-04; a quarter loaded since had its limits stored on the
-- statement but no target, so it was not scored until someone typed one.
--
-- Now a rule can say which value on the record its target is written from, in
-- its version metadata:
--     "target_from": {"attribute": "<attribute code>", "warning_share": 0.9}
-- (warning_share blank: no warning level). Whenever that value is stored on a
-- record, compliance.write_targets_from_record writes the record's own plain
-- threshold row for the rule: the hard limit is the value, the warning is the
-- value times the share, and the direction is the rule's. The engine still
-- reads only compliance.rule_thresholds; nothing here changes
-- resolve_threshold or evaluate_rule.
--
--   * A record with no row gets one. A row whose numbers differ is updated in
--     place, and its notes keep what it was. A row with the same numbers is
--     left alone. Group and rank-band rows are never touched.
--   * A blank value writes no row and changes no row. Nothing is deleted.
--   * Each row's notes say what set it: the caller names itself through
--     p_set_by or the transaction setting compliance.target_set_by (a
--     borrower financials load, a certificate restatement); otherwise the note
--     says the value was stored.
--
-- Two writers store a statement's covenant section, and both now call it:
--   * golden_master.refresh_statement_covenants, run by
--     public.recalculate_covenant after a package or certificate is loaded and
--     after a covenant is restated;
--   * golden_master.process_calc_invalidations_each, when a queued calculation
--     changes a value (a level or a statement line edited).
-- public.recalculate_covenant takes p_set_by, the load or certificate that
-- asked for it, and passes it on for the notes.
--
-- The rules' target_from metadata is a record: supabase/seed/covenant_targets_from_limits.sql
-- sets it and writes the rows the statements loaded since 2026-12-04 lack.

CREATE OR REPLACE FUNCTION compliance.write_targets_from_record(
    p_entity_id UUID,
    p_attribute_ids UUID[] DEFAULT NULL,
    p_set_by TEXT DEFAULT NULL
) RETURNS INTEGER
LANGUAGE plpgsql
SET search_path TO 'compliance', 'metadata_register', 'entity_instances', 'pg_temp'
AS $function$
DECLARE
    -- Clock time, not the start of the transaction, so a value stored a moment
    -- ago in this transaction is read.
    v_known TIMESTAMPTZ := clock_timestamp();
    v_client UUID;
    v_rule RECORD;
    v_value NUMERIC;
    v_soft NUMERIC;
    v_row compliance.rule_thresholds%ROWTYPE;
    v_from DATE;
    v_label TEXT;
    v_set_by TEXT;
    v_note TEXT;
    v_written INTEGER := 0;
BEGIN
    IF p_entity_id IS NULL THEN
        RETURN 0;
    END IF;
    -- Most stored values are no rule's target. Leave at once.
    IF NOT EXISTS (
        SELECT 1
        FROM compliance.rule_versions rv
        JOIN metadata_register.attribute_register a ON a.attribute_code = rv.metadata #>> '{target_from,attribute}'
        WHERE rv.metadata ? 'target_from'
          AND (p_attribute_ids IS NULL OR a.id = ANY (p_attribute_ids))
    ) THEN
        RETURN 0;
    END IF;

    SELECT me.client_id INTO v_client FROM entity_instances.master_entities me WHERE me.id = p_entity_id;
    v_set_by := COALESCE(NULLIF(btrim(p_set_by), ''), NULLIF(btrim(current_setting('compliance.target_set_by', TRUE)), ''));

    FOR v_rule IN
        SELECT r.id AS rule_id,
               COALESCE(v.limit_direction, 'MAX') AS limit_direction,
               COALESCE(v.default_source_scope, 'GOLDEN') AS source_scope,
               v.metadata #>> '{target_from,attribute}' AS attribute_code,
               NULLIF(v.metadata #>> '{target_from,warning_share}', '')::NUMERIC AS warning_share
        FROM compliance.rules r
        CROSS JOIN LATERAL compliance.resolve_rule_version(r.id, CURRENT_DATE, v_known) v
        WHERE r.id IN (SELECT rv.rule_id FROM compliance.rule_versions rv WHERE rv.metadata ? 'target_from')
          AND r.is_active
          AND (r.client_id IS NULL OR r.client_id = v_client)
          AND v.id IS NOT NULL
          AND v.metadata ? 'target_from'
          AND (p_attribute_ids IS NULL OR EXISTS (
                SELECT 1 FROM metadata_register.attribute_register a
                WHERE a.attribute_code = v.metadata #>> '{target_from,attribute}'
                  AND a.id = ANY (p_attribute_ids)
          ))
        ORDER BY r.rule_code
    LOOP
        v_value := NULL;
        SELECT g.val INTO v_value
        FROM compliance.get_numeric_values(ARRAY[p_entity_id], v_rule.attribute_code, CURRENT_DATE, v_known, v_rule.source_scope) g
        LIMIT 1;
        -- A blank limit sets no target, and leaves one already set alone.
        CONTINUE WHEN v_value IS NULL;
        v_soft := CASE WHEN v_rule.warning_share IS NOT NULL THEN v_value * v_rule.warning_share END;

        v_label := COALESCE(compliance.attribute_label(v_rule.attribute_code, v_client), v_rule.attribute_code);
        v_note := format('Written from %s %s on %s %s.',
            v_label, trim_scale(v_value), CURRENT_DATE,
            COALESCE('by ' || v_set_by, 'when the value was stored'));

        v_row := NULL;
        SELECT t.* INTO v_row
        FROM compliance.rule_thresholds t
        WHERE t.rule_id = v_rule.rule_id AND t.entity_id = p_entity_id
          AND t.group_value IS NULL AND t.rank_from IS NULL AND t.rank_to IS NULL
          AND t.valid_from <= CURRENT_DATE AND t.valid_to >= CURRENT_DATE
        ORDER BY t.valid_from DESC
        LIMIT 1;

        IF v_row.id IS NOT NULL THEN
            CONTINUE WHEN v_row.hard_limit_value IS NOT DISTINCT FROM v_value
                      AND v_row.soft_limit_value IS NOT DISTINCT FROM v_soft
                      AND v_row.limit_direction IS NOT DISTINCT FROM v_rule.limit_direction;
            -- A restatement: the new numbers, and what they replace.
            UPDATE compliance.rule_thresholds t
            SET hard_limit_value = v_value,
                soft_limit_value = v_soft,
                limit_direction = v_rule.limit_direction,
                notes = v_note || format(' Was %s%s.',
                    COALESCE(trim_scale(v_row.hard_limit_value)::TEXT, 'blank'),
                    CASE WHEN v_row.soft_limit_value IS NOT NULL THEN format(', warning %s', trim_scale(v_row.soft_limit_value)) ELSE '' END),
                updated_at = now()
            WHERE t.id = v_row.id;
        ELSE
            -- A new row starts after any earlier one ends.
            SELECT max(t.valid_to) + 1 INTO v_from
            FROM compliance.rule_thresholds t
            WHERE t.rule_id = v_rule.rule_id AND t.entity_id = p_entity_id
              AND t.group_value IS NULL AND t.rank_from IS NULL AND t.rank_to IS NULL
              AND t.valid_to < CURRENT_DATE;
            INSERT INTO compliance.rule_thresholds
                (rule_id, entity_id, soft_limit_value, hard_limit_value, applies, limit_direction, notes, valid_from)
            VALUES
                (v_rule.rule_id, p_entity_id, v_soft, v_value, TRUE, v_rule.limit_direction, v_note,
                 COALESCE(v_from, DATE '2020-01-01'));
        END IF;
        v_written := v_written + 1;
    END LOOP;
    RETURN v_written;
END;
$function$;

COMMENT ON FUNCTION compliance.write_targets_from_record(UUID, UUID[], TEXT) IS
    'Writes the record''s own threshold row for every rule whose version metadata target_from names a value on it: the hard limit is the value, the warning the value times warning_share. Adds a missing row, updates one whose numbers differ (its notes keep the old numbers), and writes nothing for a blank value. p_attribute_ids limits it to rules reading those attributes; p_set_by, or the setting compliance.target_set_by, names the load or certificate in the notes.';

REVOKE ALL ON FUNCTION compliance.write_targets_from_record(UUID, UUID[], TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION compliance.write_targets_from_record(UUID, UUID[], TEXT) TO service_role;

-- A queued calculation that changes a value a rule writes its target from sets the target.
CREATE OR REPLACE FUNCTION golden_master.process_calc_invalidations_each(p_limit integer, p_entity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);
    v_processed INTEGER := 0;
    v_failed INTEGER := 0;
    v_pending INTEGER;
    v_job golden_master.calc_invalidations%ROWTYPE;
    v_calc_id UUID;
    v_slices JSONB;
    v_row RECORD;
    v_value NUMERIC;
    v_changed BOOLEAN;
    v_next DATE;
BEGIN
    LOOP
        EXIT WHEN v_processed + v_failed >= v_limit;

        SELECT i.* INTO v_job
        FROM golden_master.calc_invalidations i
        WHERE i.status = 'PENDING'
          AND (i.not_before IS NULL OR i.not_before <= CURRENT_DATE)
          AND (p_entity_id IS NULL OR i.entity_id = p_entity_id)
        ORDER BY golden_master.calc_depth(i.calc_attribute_id), i.window_start, i.enqueued_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED;

        EXIT WHEN NOT FOUND;

        UPDATE golden_master.calc_invalidations
        SET status = 'RUNNING', started_at = clock_timestamp(), last_error = NULL
        WHERE id = v_job.id;

        BEGIN
            SELECT id INTO v_calc_id
            FROM metadata_register.calc_definitions
            WHERE attribute_id = v_job.calc_attribute_id
              AND evaluation_mode = 'MATERIALIZED';

            IF v_calc_id IS NULL THEN
                UPDATE golden_master.calc_invalidations
                SET status = 'DONE', finished_at = clock_timestamp()
                WHERE id = v_job.id;
                v_processed := v_processed + 1;
                CONTINUE;
            END IF;

            v_slices := '[]'::jsonb;
            FOR v_row IN
                SELECT * FROM golden_master.calc_output_dates(
                    v_calc_id, v_job.entity_id, v_job.window_start, v_job.window_end
                )
            LOOP
                v_value := golden_master.eval_calc(v_calc_id, v_job.entity_id, v_row.as_of, 0);
                v_slices := v_slices || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_row.as_of,
                    'valid_to', v_row.valid_to,
                    'value', v_value
                ));
            END LOOP;

            IF jsonb_array_length(v_slices) = 0 THEN
                v_next := golden_master.next_calc_date(v_calc_id, v_job.window_start);
                IF v_next IS NOT NULL AND v_next > CURRENT_DATE AND v_job.window_end >= v_next THEN
                    UPDATE golden_master.calc_invalidations
                    SET status = 'PENDING', not_before = v_next, started_at = NULL
                    WHERE id = v_job.id;
                    CONTINUE;
                END IF;
                UPDATE golden_master.calc_invalidations
                SET status = 'DONE', finished_at = clock_timestamp()
                WHERE id = v_job.id;
                v_processed := v_processed + 1;
                CONTINUE;
            END IF;

            PERFORM set_config('golden_master.suppress_calc_enqueue', '1', true);
            v_changed := golden_master.write_derived_slices(v_job.entity_id, v_job.calc_attribute_id, v_slices);
            PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);

            IF v_changed THEN
                PERFORM golden_master.enqueue_for_attribute_change(
                    v_job.entity_id, v_job.calc_attribute_id, v_job.window_start, v_job.window_end
                );
                -- A rule whose target is written from this value sets the record's target again.
                PERFORM compliance.write_targets_from_record(v_job.entity_id, ARRAY[v_job.calc_attribute_id]);
            END IF;

            v_next := golden_master.next_calc_date(v_calc_id, v_job.window_start);
            IF v_next > CURRENT_DATE AND v_job.window_end >= v_next AND EXISTS (
                SELECT 1 FROM metadata_register.calc_definitions
                WHERE id = v_calc_id AND calc_kind = 'DEFINITION' AND output_grain = 'QUARTER_END'
            ) THEN
                UPDATE golden_master.calc_invalidations
                SET status = 'PENDING', not_before = v_next, started_at = NULL
                WHERE id = v_job.id;
            ELSE
                UPDATE golden_master.calc_invalidations
                SET status = 'DONE', finished_at = clock_timestamp()
                WHERE id = v_job.id;
            END IF;
            v_processed := v_processed + 1;
        EXCEPTION
            WHEN OTHERS THEN
                PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
                UPDATE golden_master.calc_invalidations
                SET status = 'FAILED', last_error = SQLERRM, finished_at = clock_timestamp()
                WHERE id = v_job.id;
                v_failed := v_failed + 1;
        END;
    END LOOP;

    SELECT COUNT(*) INTO v_pending
    FROM golden_master.calc_invalidations
    WHERE status IN ('PENDING', 'RUNNING')
      AND (p_entity_id IS NULL OR entity_id = p_entity_id);

    RETURN jsonb_build_object(
        'processed', v_processed,
        'failed', v_failed,
        'pending', v_pending
    );
END;
$function$;

-- Storing a statement's covenant section sets its targets from the limits stored.
CREATE OR REPLACE FUNCTION golden_master.refresh_statement_covenants(p_statement uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_calc RECORD;
    v_end date;
    v_periods jsonb;
    v_slices jsonb;
    v_written integer := 0;
BEGIN
    v_end := golden_master.golden_date(p_statement, 'STATEMENT_END'::varchar, CURRENT_DATE);

    -- Every covenant attribute of a statement changes on the same dates and
    -- reads the same covenants on each.
    SELECT jsonb_agg(to_jsonb(d) || jsonb_build_object(
               'covenants', golden_master.statement_covenant(p_statement, GREATEST(d.as_of, v_end))
           ) ORDER BY d.as_of)
      INTO v_periods
    FROM golden_master.calc_output_dates((
        SELECT cd.id
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register a ON a.id = cd.attribute_id
        WHERE a.attribute_code LIKE 'STATEMENT_COV_%'
        ORDER BY a.attribute_code
        LIMIT 1
    ), p_statement, DATE '2020-01-01', DATE '9999-12-31') AS d;

    FOR v_calc IN
        SELECT cd.id, cd.attribute_id
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register a ON a.id = cd.attribute_id
        WHERE a.attribute_code LIKE 'STATEMENT_COV_%'
    LOOP
        SELECT jsonb_agg(jsonb_build_object(
                   'valid_from', d.as_of,
                   'valid_to', d.valid_to,
                   'value', golden_master.statement_covenant_value(v_calc.attribute_id, p_statement, 0, d.as_of, d.covenants)
               ) ORDER BY d.as_of)
          INTO v_slices
        FROM jsonb_to_recordset(v_periods) AS d(as_of date, valid_to date, covenants jsonb);

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_slices) s WHERE jsonb_typeof(s->'value') = 'number')
           OR EXISTS (
            SELECT 1 FROM golden_master.entity_attribute_values eav
            WHERE eav.entity_id = p_statement AND eav.client_id = (SELECT entity_instances.record_client_id(p_statement)) AND eav.attribute_id = v_calc.attribute_id
              AND eav.system_to = golden_master.open_system_to()
        ) THEN
            PERFORM golden_master.write_derived_slices(p_statement, v_calc.attribute_id, v_slices);
            v_written := v_written + 1;
        END IF;
        UPDATE golden_master.calc_invalidations
        SET status = 'DONE', finished_at = clock_timestamp()
        WHERE entity_id = p_statement
          AND calc_attribute_id = v_calc.attribute_id
          AND status = 'PENDING';
    END LOOP;
    -- The limits just stored set the statement's targets (compliance.write_targets_from_record).
    IF v_written > 0 THEN
        PERFORM compliance.write_targets_from_record(p_statement);
    END IF;
    RETURN v_written;
END;
$function$;

-- Recalculating a covenant names what asked for it (a borrower financials
-- load, a certificate restatement), so the statement targets it writes say so.
DROP FUNCTION IF EXISTS public.recalculate_covenant(uuid, date);

CREATE OR REPLACE FUNCTION public.recalculate_covenant(
    p_covenant_id uuid,
    p_from date DEFAULT '2024-01-01'::date,
    p_set_by text DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_attr uuid;
    v_result jsonb;
    v_statement uuid;
    v_refreshed integer := 0;
    v_set_by text;
    v_before text := current_setting('compliance.target_set_by', TRUE);
BEGIN
    IF NOT tenancy.has_entity_access(p_covenant_id, 'WRITE') THEN
        RAISE EXCEPTION 'You cannot change this covenant';
    END IF;
    SELECT id INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = 'COVENANT_CURRENT';
    v_set_by := COALESCE(
        NULLIF(btrim(p_set_by), ''),
        'recalculating covenant ' || (SELECT COALESCE(me.entity_name, me.entity_code) FROM entity_instances.master_entities me WHERE me.id = p_covenant_id)
    );
    PERFORM set_config('compliance.target_set_by', COALESCE(v_set_by, ''), true);

    PERFORM golden_master.enqueue_calc(v_attr, p_covenant_id, COALESCE(p_from, DATE '2024-01-01'), DATE '9999-12-31', NULL, NULL, NULL);
    v_result := golden_master.process_calc_invalidations(200, p_covenant_id);

    FOR v_statement IN
        SELECT unnest(golden_master.related_ids(
            p_covenant_id, 'DOWN', ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'], CURRENT_DATE
        ))
    LOOP
        PERFORM golden_master.refresh_statement_covenants(v_statement);
        v_refreshed := v_refreshed + 1;
    END LOOP;

    PERFORM set_config('compliance.target_set_by', COALESCE(v_before, ''), true);
    RETURN COALESCE(v_result, '{}'::jsonb) || jsonb_build_object('statementsRefreshed', v_refreshed);
END;
$function$;

COMMENT ON FUNCTION public.recalculate_covenant(uuid, date, text) IS
    'Stores the covenant again from p_from, then the covenant section of its borrower''s statements, which writes each statement''s covenant targets (compliance.write_targets_from_record). p_set_by names the load or certificate that asked for it, for the targets'' notes.';

REVOKE ALL ON FUNCTION public.recalculate_covenant(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_covenant(uuid, date, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
