-- Every target is an explicit threshold row on the record. There are no other sources.
--
-- A rule says what is measured. A target says how far it may go for one record
-- (a fund, a deal, a credit facility, a statement period): a row in
-- compliance.rule_thresholds for that rule and that record, optionally per
-- group or rank band. Before this, a record could also be scored against
--   * the rule version's own soft and hard numbers, when it had no row (every
--     rule not anchored on a fund, through metadata.score_all_anchors);
--   * an attribute on the record (hard_limit_attribute_code, with
--     soft_limit_factor), a limit_term or a LIMIT measure line, when its row
--     was blank;
--   * a rule-wide row (entity_id NULL) on a rule not anchored on a fund;
--   * and the asset-coverage and empty-book paths of evaluate_rule wrote the
--     version's numbers without reading a threshold at all.
-- resolve_threshold also named the anchor type FUND in code.
--
-- Now:
--   * compliance.resolve_threshold reads only the record's own rows. No row:
--     the rule does not apply (source NONE). A blank row: the record is scored with no limit.
--     It is the same on every anchor type. A record whose targets are all
--     group or rank-band rows is in without a plain row.
--   * compliance.evaluate_rule resolves the record's threshold once, before any
--     scoring path, and every path scores against it. Results record
--     limit_source = THRESHOLD.
--   * A rule builder preview (compliance.rule_preview, set by
--     evaluate_rule_all_funds) still scores every anchor against the rule's
--     preview limit, so a rule can be tried before any record has a target.
--   * A new compliance.rule_thresholds row must name its record.
--   * compliance.explain_result names a threshold as where the limit came from.
--
-- The functions that read limits through resolve_threshold
-- (fund_security_capacities, proforma_snapshot, security_test_metrics,
-- group_membership, the CLO pre-trade check) follow without change.
--
-- Run supabase/seed/explicit_rule_targets.sql first: it writes what every
-- scored record resolved to into its own row, so no result changes here.
-- On a database built from migrations there is nothing to convert.

-- A threshold belongs to one record. There is no rule-wide row. One retired
-- rule-wide row (closed 2026-11-20, never read: its rule is on funds) stays as
-- history, so the check is NOT VALID: it refuses every new or changed row.
ALTER TABLE compliance.rule_thresholds
    ADD CONSTRAINT rule_thresholds_name_a_record CHECK (entity_id IS NOT NULL) NOT VALID;
COMMENT ON COLUMN compliance.rule_thresholds.entity_id IS
    'The record this target is for. Every target is set on a record; a rule has no limit of its own outside a preview.';

CREATE OR REPLACE FUNCTION compliance.resolve_threshold(
    p_rule_id UUID,
    p_entity_id UUID,
    p_group TEXT,
    p_rank BIGINT,
    p_as_of DATE,
    p_fallback_soft NUMERIC,
    p_fallback_hard NUMERIC
) RETURNS TABLE (soft_limit NUMERIC, hard_limit NUMERIC, applies BOOLEAN, source TEXT)
LANGUAGE sql STABLE
AS $function$
    WITH preview AS (
        SELECT COALESCE(current_setting('compliance.rule_preview', TRUE), '') = 'on' AS is_on
    ),
    picked AS (
        SELECT t.soft_limit_value, t.hard_limit_value, t.applies
        FROM compliance.rule_thresholds t
        WHERE t.rule_id = p_rule_id
          AND t.entity_id = p_entity_id
          AND t.valid_from <= p_as_of AND t.valid_to >= p_as_of
          AND (t.group_value IS NULL OR t.group_value = p_group)
          AND (
                (t.rank_from IS NULL AND t.rank_to IS NULL)
                OR (
                    p_rank IS NOT NULL
                    AND t.rank_from IS NOT NULL
                    AND t.rank_from <= p_rank
                    AND (t.rank_to IS NULL OR p_rank <= t.rank_to)
                )
          )
        ORDER BY
            CASE WHEN t.group_value IS NOT NULL THEN 0 ELSE 1 END,
            CASE WHEN t.rank_from IS NOT NULL THEN 0 ELSE 1 END
        LIMIT 1
    )
    -- The record's own row: its numbers. In a preview a blank row takes the
    -- rule's preview limit.
    SELECT
        CASE WHEN pv.is_on AND p.soft_limit_value IS NULL AND p.hard_limit_value IS NULL THEN p_fallback_soft ELSE p.soft_limit_value END,
        CASE WHEN pv.is_on AND p.soft_limit_value IS NULL AND p.hard_limit_value IS NULL THEN p_fallback_hard ELSE p.hard_limit_value END,
        p.applies,
        CASE WHEN pv.is_on AND p.soft_limit_value IS NULL AND p.hard_limit_value IS NULL THEN 'PREVIEW' ELSE 'THRESHOLD' END
    FROM picked p, preview pv
    UNION ALL
    -- No row: the rule does not apply (NONE), except in a rule builder preview.
    SELECT p_fallback_soft, p_fallback_hard, pv.is_on, CASE WHEN pv.is_on THEN 'PREVIEW' ELSE 'NONE' END
    FROM preview pv
    WHERE NOT EXISTS (SELECT 1 FROM picked);
$function$;

COMMENT ON FUNCTION compliance.resolve_threshold(UUID, UUID, TEXT, BIGINT, DATE, NUMERIC, NUMERIC) IS
    'The limit for one rule, record, group and rank: the record''s own threshold row, the most specific of a group or rank-band row and its plain row. With no row the rule does not apply to the record. The fallback numbers are read only in a rule builder preview (compliance.rule_preview).';

GRANT EXECUTE ON FUNCTION compliance.resolve_threshold(UUID, UUID, TEXT, BIGINT, DATE, NUMERIC, NUMERIC) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION compliance.evaluate_rule(p_rule_code character varying, p_as_of_date date, p_knowledge_date timestamp with time zone DEFAULT now(), p_source_scope character varying DEFAULT NULL::character varying, p_triggered_by uuid DEFAULT NULL::uuid, p_anchor_entity_id uuid DEFAULT NULL::uuid, p_scenario_code character varying DEFAULT NULL::character varying)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_rule compliance.rules;
    v_version compliance.rule_versions;
    v_run_id UUID;
    v_source_scope VARCHAR;
    v_anchor RECORD;
    v_base_ids UUID[];
    v_more UUID[];
    v_child_funds UUID[];
    v_eligible_base_ids UUID[];
    v_numerator NUMERIC;
    v_denominator NUMERIC;
    v_computed NUMERIC;
    v_status VARCHAR;
    v_breach NUMERIC;
    v_result_count INTEGER := 0;
    v_breach_count INTEGER := 0;
    v_base_eid UUID;
    v_key TEXT;
    v_group_map JSONB;
    v_part RECORD;
    v_row RECORD;
    v_num_dim RECORD;
    v_den_dim RECORD;
    v_detail JSONB;
    v_hard NUMERIC;
    v_soft NUMERIC;
    v_lim NUMERIC;
    v_anc_den NUMERIC;
    v_opt_out BOOLEAN;
    v_limit RECORD;
    v_group_label TEXT;
    v_meta JSONB;
    v_walked UUID[];
    v_subject UUID;
    v_group_entities JSONB;
    v_addend NUMERIC;
    v_assets NUMERIC;
    v_debt NUMERIC;
    v_excess NUMERIC;
    v_basket_group NUMERIC;
    v_basket_cap NUMERIC;
    v_is_coverage BOOLEAN;
    v_pass_empty BOOLEAN;
    v_is_composite BOOLEAN;
    v_strict BOOLEAN;
    v_term JSONB;
    v_tval NUMERIC;
    v_num_sum NUMERIC;
    v_den_sum NUMERIC;
    v_has_den BOOLEAN;
    v_missing BOOLEAN;
    v_term_detail JSONB;
    v_limit_val NUMERIC;
    -- A set of funds to score in this one run (evaluate_rules_for_funds), when no single anchor is named.
    v_anchor_set UUID[] := NULLIF(current_setting('compliance.anchor_ids', TRUE), '')::UUID[];
BEGIN
    -- A code names a rule among the shared ones and one client's own: the anchor's,
    -- else the client the caller named (evaluate_rule_for_client), else the caller's.
    SELECT * INTO v_rule FROM compliance.rules
    WHERE id = compliance.rule_id_for_code(
        p_rule_code,
        COALESCE((SELECT a.client_id FROM entity_instances.master_entities a WHERE a.id = p_anchor_entity_id), NULLIF(current_setting('compliance.client_id', TRUE), '')::uuid)
    );
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown compliance rule: %', p_rule_code;
    END IF;

    v_version := compliance.resolve_rule_version(v_rule.id, p_as_of_date, p_knowledge_date);
    IF v_version.id IS NULL THEN
        RAISE EXCEPTION 'No rule_version of % is in force for as_of_date=% / knowledge_date=%', p_rule_code, p_as_of_date, p_knowledge_date;
    END IF;

    v_source_scope := COALESCE(p_source_scope, v_version.default_source_scope, 'GOLDEN');
    v_meta := compliance.overlay_measure_lines(v_version.id, COALESCE(v_version.metadata, '{}'::jsonb));
    v_pass_empty := COALESCE((v_meta->>'pass_if_empty')::BOOLEAN, FALSE);
    v_is_coverage := COALESCE(v_meta->>'logic', '') = 'asset_coverage';
    v_is_composite := COALESCE(v_meta->>'logic', '') = 'composite_ratio';
    v_strict := COALESCE(v_meta->>'scenario_mode', '') = 'strict';
    v_basket_group := NULLIF(v_meta #>> '{exception_basket,per_group_limit}', '')::NUMERIC;
    v_basket_cap := NULLIF(v_meta #>> '{exception_basket,basket_limit}', '')::NUMERIC;

    SELECT * INTO v_num_dim FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, v_source_scope, v_version.numerator_dimension);
    SELECT * INTO v_den_dim FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, v_source_scope, v_version.denominator_dimension);

    v_detail := jsonb_build_object(
        'numerator', jsonb_build_object('as_of', v_num_dim.o_as_of, 'knowledge', v_num_dim.o_knowledge, 'source', v_num_dim.o_source),
        'denominator', jsonb_build_object('as_of', v_den_dim.o_as_of, 'knowledge', v_den_dim.o_knowledge, 'source', v_den_dim.o_source),
        'result_transform', v_version.result_transform,
        'consolidate_descendants', COALESCE(v_version.consolidate_descendants, FALSE),
        'logic', NULLIF(v_meta->>'logic', '')
    );

    INSERT INTO compliance.rule_evaluation_runs (rule_id, rule_version_id, as_of_date, knowledge_date, source_scope, triggered_by, metadata)
    VALUES (v_rule.id, v_version.id, p_as_of_date, p_knowledge_date, v_source_scope, p_triggered_by,
            CASE WHEN p_scenario_code IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('scenario_code', p_scenario_code) END)
    RETURNING id INTO v_run_id;

    CREATE TEMP TABLE IF NOT EXISTS compliance_eval_parts (
        group_key TEXT,
        numerator NUMERIC,
        denominator NUMERIC,
        computed NUMERIC,
        contributing_ids UUID[]
    ) ON COMMIT DROP;

    BEGIN
        FOR v_anchor IN
            SELECT a.entity_id
            FROM compliance.get_anchor_entities(v_rule.id, p_as_of_date, p_knowledge_date) a
        LOOP
            IF p_anchor_entity_id IS NOT NULL AND v_anchor.entity_id <> p_anchor_entity_id THEN
                CONTINUE;
            END IF;
            IF p_anchor_entity_id IS NULL AND v_anchor_set IS NOT NULL AND NOT (v_anchor.entity_id = ANY (v_anchor_set)) THEN
                CONTINUE;
            END IF;

            IF NOT compliance.entity_matches_conditions(v_anchor.entity_id, v_version.id, 'ANCHOR', p_as_of_date, p_knowledge_date, v_source_scope) THEN
                CONTINUE;
            END IF;

            -- The record's own threshold row is its limit; with no row the rule
            -- does not apply to it. Every scoring path below reads v_soft and
            -- v_hard from here, so none can score against anything else.
            -- Only a rule builder preview (compliance.rule_preview) reads the
            -- rule's own preview limit: the version's numbers, or the record's
            -- limit attribute or limit line.
            v_hard := NULL;
            v_soft := NULL;
            IF COALESCE(current_setting('compliance.rule_preview', TRUE), '') = 'on' THEN
                v_hard := v_version.hard_limit_value;
                v_soft := v_version.soft_limit_value;
                IF v_version.hard_limit_attribute_code IS NOT NULL THEN
                    v_lim := NULL;
                    SELECT g.val INTO v_lim
                    FROM compliance.get_numeric_values(ARRAY[v_anchor.entity_id], v_version.hard_limit_attribute_code, p_as_of_date, p_knowledge_date, v_source_scope) AS g
                    LIMIT 1;
                    IF v_lim IS NOT NULL THEN
                        v_hard := v_lim;
                        v_soft := CASE WHEN v_version.soft_limit_factor IS NOT NULL THEN v_lim * v_version.soft_limit_factor END;
                    END IF;
                END IF;
                IF v_meta ? 'limit_term' THEN
                    v_limit_val := compliance.eval_clo_term(
                        v_anchor.entity_id, v_meta->'limit_term',
                        p_as_of_date, p_knowledge_date, v_source_scope, p_scenario_code
                    );
                    IF v_limit_val IS NOT NULL THEN
                        v_hard := v_limit_val;
                        v_soft := CASE WHEN v_version.soft_limit_factor IS NOT NULL THEN v_limit_val * v_version.soft_limit_factor END;
                    END IF;
                END IF;
            END IF;

            SELECT * INTO v_limit
            FROM compliance.resolve_threshold(v_rule.id, v_anchor.entity_id, NULL, NULL::BIGINT, p_as_of_date, v_soft, v_hard);
            -- No plain row: the record is still in when its targets are all
            -- group or rank-band rows (a facility's concentration bands). A
            -- plain row that does not apply takes it out.
            IF NOT COALESCE(v_limit.applies, FALSE) AND (
                v_limit.source <> 'NONE' OR NOT EXISTS (
                    SELECT 1 FROM compliance.rule_thresholds t
                    WHERE t.rule_id = v_rule.id AND t.entity_id = v_anchor.entity_id
                      AND t.valid_from <= p_as_of_date AND t.valid_to >= p_as_of_date
                      AND t.applies AND (t.group_value IS NOT NULL OR t.rank_from IS NOT NULL)
                )
            ) THEN
                CONTINUE;
            END IF;
            v_soft := v_limit.soft_limit;
            v_hard := v_limit.hard_limit;
            v_detail := v_detail || jsonb_build_object('limit_source', CASE WHEN v_limit.source = 'NONE' THEN 'THRESHOLD' ELSE v_limit.source END);

            IF v_is_composite THEN
                v_num_sum := 0;
                v_den_sum := 0;
                v_missing := FALSE;
                v_term_detail := '[]'::jsonb;
                v_has_den := jsonb_array_length(COALESCE(v_meta->'denominator_terms', '[]'::jsonb)) > 0;

                FOR v_term IN SELECT * FROM jsonb_array_elements(COALESCE(v_meta->'numerator_terms', '[]'::jsonb)) LOOP
                    v_tval := compliance.eval_clo_term(v_anchor.entity_id, v_term, p_as_of_date, p_knowledge_date, v_source_scope, p_scenario_code);
                    IF v_tval IS NULL AND COALESCE((v_term->>'required')::BOOLEAN, FALSE) THEN
                        v_missing := TRUE;
                    END IF;
                    v_num_sum := v_num_sum + COALESCE(v_tval, 0) * COALESCE((v_term->>'sign')::NUMERIC, 1);
                    v_term_detail := v_term_detail || jsonb_build_array(jsonb_build_object(
                        'side', 'numerator', 'label', v_term->>'label', 'value', v_tval,
                        'sign', COALESCE((v_term->>'sign')::NUMERIC, 1)));
                END LOOP;

                FOR v_term IN SELECT * FROM jsonb_array_elements(COALESCE(v_meta->'denominator_terms', '[]'::jsonb)) LOOP
                    v_tval := compliance.eval_clo_term(v_anchor.entity_id, v_term, p_as_of_date, p_knowledge_date, v_source_scope, p_scenario_code);
                    IF v_tval IS NULL AND COALESCE((v_term->>'required')::BOOLEAN, FALSE) THEN
                        v_missing := TRUE;
                    END IF;
                    v_den_sum := v_den_sum + COALESCE(v_tval, 0) * COALESCE((v_term->>'sign')::NUMERIC, 1);
                    v_term_detail := v_term_detail || jsonb_build_array(jsonb_build_object(
                        'side', 'denominator', 'label', v_term->>'label', 'value', v_tval,
                        'sign', COALESCE((v_term->>'sign')::NUMERIC, 1)));
                END LOOP;

                -- A fund row in rule_thresholds overrides the limit.
                SELECT * INTO v_limit
                FROM compliance.resolve_threshold(v_rule.id, v_anchor.entity_id, NULL, NULL::BIGINT, p_as_of_date, v_soft, v_hard);
                IF NOT COALESCE(v_limit.applies, TRUE) THEN
                    CONTINUE;
                END IF;

                IF v_missing OR (v_has_den AND COALESCE(v_den_sum, 0) = 0) THEN
                    v_computed := NULL;
                ELSIF v_has_den THEN
                    v_computed := v_num_sum / v_den_sum;
                    IF v_version.result_unit = 'PERCENTAGE' THEN
                        v_computed := v_computed * 100;
                    END IF;
                ELSE
                    v_computed := v_num_sum;
                END IF;

                IF v_computed IS NULL THEN
                    v_status := 'NO_DATA';
                    v_breach := NULL;
                ELSIF v_limit.hard_limit IS NULL AND v_limit.soft_limit IS NULL THEN
                    -- Nothing says what the limit is, so there is nothing to pass.
                    v_status := 'NO_DATA';
                    v_breach := NULL;
                ELSIF v_version.limit_direction = 'MAX' THEN
                    IF v_limit.hard_limit IS NOT NULL AND v_computed > v_limit.hard_limit THEN
                        v_status := 'HARD_BREACH';
                        v_breach := v_computed - v_limit.hard_limit;
                    ELSIF v_limit.soft_limit IS NOT NULL AND v_computed > v_limit.soft_limit THEN
                        v_status := 'SOFT_BREACH';
                        v_breach := v_computed - v_limit.soft_limit;
                    ELSE
                        v_status := 'PASS';
                        v_breach := NULL;
                    END IF;
                ELSE
                    IF v_limit.hard_limit IS NOT NULL AND v_computed < v_limit.hard_limit THEN
                        v_status := 'HARD_BREACH';
                        v_breach := v_limit.hard_limit - v_computed;
                    ELSIF v_limit.soft_limit IS NOT NULL AND v_computed < v_limit.soft_limit THEN
                        v_status := 'SOFT_BREACH';
                        v_breach := v_limit.soft_limit - v_computed;
                    ELSE
                        v_status := 'PASS';
                        v_breach := NULL;
                    END IF;
                END IF;

                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, breach_amount, contributing_count, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, NULL,
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    v_num_sum, CASE WHEN v_has_den THEN v_den_sum END, v_computed,
                    v_version.limit_direction, v_limit.soft_limit, v_limit.hard_limit,
                    v_status, v_breach, 0,
                    v_detail || jsonb_build_object('terms', v_term_detail, 'limit_source', v_limit.source)
                    || CASE
                        WHEN v_has_den AND v_version.limit_direction = 'MAX' AND v_limit.hard_limit IS NOT NULL
                             AND v_version.result_unit IN ('PERCENTAGE', 'RATIO')
                        THEN jsonb_build_object('excess_amount', GREATEST(
                            v_num_sum - (v_limit.hard_limit / CASE WHEN v_version.result_unit = 'PERCENTAGE' THEN 100.0 ELSE 1.0 END) * v_den_sum, 0))
                        ELSE '{}'::jsonb
                       END
                );
                v_result_count := v_result_count + 1;
                IF v_status IN ('SOFT_BREACH', 'HARD_BREACH') THEN
                    v_breach_count := v_breach_count + 1;
                END IF;
                CONTINUE;
            END IF;

            v_anc_den := NULL;
            IF v_version.denominator_source = 'ANCHOR' AND v_version.denominator_attribute_code IS NOT NULL THEN
                SELECT g.val INTO v_anc_den
                FROM compliance.get_numeric_values(ARRAY[v_anchor.entity_id], v_version.denominator_attribute_code, v_den_dim.o_as_of, v_den_dim.o_knowledge, v_den_dim.o_source) AS g
                LIMIT 1;
            END IF;

            IF v_version.base_rollup_path IS NULL OR jsonb_array_length(v_version.base_rollup_path) = 0 THEN
                v_base_ids := ARRAY[v_anchor.entity_id];
            ELSE
                v_base_ids := compliance.walk_path(ARRAY[v_anchor.entity_id], v_version.base_rollup_path, p_as_of_date, p_knowledge_date);
            END IF;

            IF COALESCE(v_version.consolidate_descendants, FALSE) THEN
                v_child_funds := compliance.walk_path(
                    ARRAY[v_anchor.entity_id],
                    '[{"relationship_code":"FUND_PARENT","direction":"DOWN","recursive":true}]'::jsonb,
                    p_as_of_date,
                    p_knowledge_date
                );
                IF v_child_funds IS NOT NULL AND array_length(v_child_funds, 1) IS NOT NULL THEN
                    IF v_version.base_rollup_path IS NULL OR jsonb_array_length(v_version.base_rollup_path) = 0 THEN
                        v_more := v_child_funds;
                    ELSE
                        v_more := compliance.walk_path(v_child_funds, v_version.base_rollup_path, p_as_of_date, p_knowledge_date);
                    END IF;
                    SELECT array_agg(DISTINCT x) INTO v_base_ids
                    FROM unnest(COALESCE(v_base_ids, '{}'::UUID[]) || COALESCE(v_more, '{}'::UUID[])) AS x
                    WHERE x IS NOT NULL;
                END IF;
            END IF;

            IF (v_base_ids IS NULL OR array_length(v_base_ids, 1) IS NULL) AND NOT v_is_coverage THEN
                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, contributing_count, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, NULL,
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    CASE WHEN v_pass_empty THEN 0 ELSE NULL END,
                    NULL,
                    CASE WHEN v_pass_empty THEN 0 ELSE NULL END,
                    v_version.limit_direction, v_soft, v_hard,
                    CASE WHEN v_pass_empty THEN 'PASS' ELSE 'NO_DATA' END,
                    0, v_detail || jsonb_build_object('empty', TRUE)
                );
                v_result_count := v_result_count + 1;
                CONTINUE;
            END IF;

            IF v_is_coverage AND (v_base_ids IS NULL OR array_length(v_base_ids, 1) IS NULL) THEN
                v_eligible_base_ids := ARRAY[]::UUID[];
            ELSE
                -- Portfolio locks are one attribute on every position. Read it once.
                v_base_ids := compliance.without_allocation_locks(v_base_ids, p_as_of_date, p_knowledge_date, v_source_scope, p_scenario_code);
                IF NOT v_strict AND NOT EXISTS (
                    SELECT 1 FROM compliance.rule_conditions c
                    WHERE c.rule_version_id = v_version.id AND c.applies_to = 'BASE'
                ) THEN
                    v_eligible_base_ids := v_base_ids;
                ELSE
                    SELECT array_agg(eid) INTO v_eligible_base_ids
                    FROM unnest(v_base_ids) AS eid
                    WHERE compliance.entity_matches_conditions(eid, v_version.id, 'BASE', p_as_of_date, p_knowledge_date, v_source_scope)
                      AND (NOT v_strict OR compliance.scenario_strict_include(eid, p_scenario_code, p_as_of_date, p_knowledge_date, v_source_scope));
                END IF;
            END IF;

            IF v_is_coverage THEN
                v_addend := 0;
                IF v_eligible_base_ids IS NOT NULL AND array_length(v_eligible_base_ids, 1) IS NOT NULL THEN
                    SELECT COALESCE(SUM(g.val), 0) INTO v_addend
                    FROM compliance.get_numeric_values(
                        v_eligible_base_ids,
                        COALESCE(v_meta->>'addend_attribute', 'ESTIMATED_VALUE'),
                        p_as_of_date, p_knowledge_date, v_source_scope
                    ) AS g;
                END IF;
                v_assets := NULL;
                v_debt := NULL;
                SELECT g.val INTO v_assets
                FROM compliance.get_numeric_values(ARRAY[v_anchor.entity_id], COALESCE(v_meta->>'assets_attribute', 'TOTAL_AUM'), p_as_of_date, p_knowledge_date, v_source_scope) AS g
                LIMIT 1;
                SELECT g.val INTO v_debt
                FROM compliance.get_numeric_values(ARRAY[v_anchor.entity_id], COALESCE(v_meta->>'debt_attribute', 'TOTAL_DEBT'), p_as_of_date, p_knowledge_date, v_source_scope) AS g
                LIMIT 1;

                IF v_assets IS NULL OR v_debt IS NULL THEN
                    v_numerator := NULL;
                    v_denominator := NULL;
                    v_computed := NULL;
                    v_status := 'NO_DATA';
                    v_breach := NULL;
                ELSE
                    v_numerator := v_assets + COALESCE(v_addend, 0);
                    v_denominator := v_debt + COALESCE(v_addend, 0);
                    IF v_denominator = 0 THEN
                        v_computed := NULL;
                        v_status := 'NO_DATA';
                        v_breach := NULL;
                    ELSE
                        v_computed := v_numerator / v_denominator;
                        IF v_version.limit_direction = 'MAX' THEN
                            IF v_hard IS NOT NULL AND v_computed > v_hard THEN
                                v_status := 'HARD_BREACH';
                                v_breach := v_computed - v_hard;
                            ELSIF v_soft IS NOT NULL AND v_computed > v_soft THEN
                                v_status := 'SOFT_BREACH';
                                v_breach := v_computed - v_soft;
                            ELSE
                                v_status := 'PASS';
                                v_breach := NULL;
                            END IF;
                        ELSE
                            IF v_hard IS NOT NULL AND v_computed < v_hard THEN
                                v_status := 'HARD_BREACH';
                                v_breach := v_hard - v_computed;
                            ELSIF v_soft IS NOT NULL AND v_computed < v_soft THEN
                                v_status := 'SOFT_BREACH';
                                v_breach := v_soft - v_computed;
                            ELSE
                                v_status := 'PASS';
                                v_breach := NULL;
                            END IF;
                        END IF;
                    END IF;
                END IF;

                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, breach_amount, contributing_entity_ids, contributing_count, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, NULL,
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    v_numerator, v_denominator, v_computed,
                    v_version.limit_direction, v_soft, v_hard,
                    v_status, v_breach, v_eligible_base_ids, COALESCE(array_length(v_eligible_base_ids, 1), 0),
                    v_detail || jsonb_build_object(
                        'assets', v_assets,
                        'debt', v_debt,
                        'addend', v_addend,
                        'book_coverage', CASE WHEN v_debt IS NULL OR v_debt = 0 THEN NULL ELSE v_assets / v_debt END,
                        'projected_coverage', v_computed
                    )
                );
                v_result_count := v_result_count + 1;
                IF v_status IN ('SOFT_BREACH', 'HARD_BREACH') THEN
                    v_breach_count := v_breach_count + 1;
                END IF;
                CONTINUE;
            END IF;

            IF v_eligible_base_ids IS NULL OR array_length(v_eligible_base_ids, 1) IS NULL THEN
                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, contributing_count, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, NULL,
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    CASE WHEN v_pass_empty THEN 0 ELSE NULL END,
                    NULL,
                    CASE WHEN v_pass_empty THEN 0 ELSE NULL END,
                    v_version.limit_direction, v_soft, v_hard,
                    CASE WHEN v_pass_empty THEN 'PASS' ELSE 'NO_DATA' END,
                    0, v_detail || jsonb_build_object('empty', TRUE)
                );
                v_result_count := v_result_count + 1;
                CONTINUE;
            END IF;

            v_group_map := '{}'::JSONB;
            v_group_entities := '{}'::JSONB;

            IF v_version.group_by_attribute_code IS NULL THEN
                v_group_map := jsonb_build_object('__ALL__', to_jsonb(v_eligible_base_ids));
            ELSE
                SELECT COALESCE(jsonb_object_agg(g.group_key, g.base_ids), '{}'::jsonb),
                       COALESCE(jsonb_object_agg(g.group_key, g.subjects) FILTER (WHERE g.subjects IS NOT NULL), '{}'::jsonb)
                INTO v_group_map, v_group_entities
                FROM (
                    SELECT m.group_key,
                           to_jsonb(array_agg(m.base_id ORDER BY m.base_id)) AS base_ids,
                           to_jsonb(array_agg(m.subject_id ORDER BY m.subject_id) FILTER (WHERE m.subject_id IS NOT NULL)) AS subjects
                    FROM compliance.group_membership(
                        v_eligible_base_ids,
                        v_version.group_by_path,
                        v_version.group_by_attribute_code,
                        v_version.group_by_dimension,
                        p_as_of_date,
                        p_knowledge_date,
                        v_source_scope
                    ) m
                    GROUP BY m.group_key
                ) g;
            END IF;

            DELETE FROM compliance_eval_parts WHERE TRUE;

            FOR v_part IN
                SELECT *
                FROM compliance.grouped_ratio_parts(
                    v_group_map,
                    v_version.numerator_attribute_code,
                    v_version.numerator_aggregation,
                    v_version.numerator_dimension,
                    CASE WHEN v_version.denominator_source IN ('ANCHOR', 'GROUP') THEN NULL ELSE v_version.denominator_attribute_code END,
                    v_version.denominator_aggregation,
                    v_version.denominator_scope,
                    v_version.denominator_dimension,
                    v_version.denominator_constant_value,
                    p_as_of_date,
                    p_knowledge_date,
                    v_source_scope
                )
            LOOP
                v_key := v_part.group_key;
                v_numerator := v_part.numerator_value;
                v_denominator := v_part.denominator_value;
                IF v_version.denominator_source = 'ANCHOR' THEN
                    v_denominator := v_anc_den;
                END IF;
                IF v_version.denominator_source = 'GROUP' THEN
                    v_denominator := NULL;
                    IF v_group_entities ? v_key AND jsonb_array_length(v_group_entities -> v_key) > 0 THEN
                        SELECT MAX(g.val) INTO v_denominator
                        FROM compliance.get_numeric_values(
                            ARRAY(SELECT DISTINCT t.elem::UUID FROM jsonb_array_elements_text(v_group_entities -> v_key) AS t(elem)),
                            v_version.denominator_attribute_code,
                            v_den_dim.o_as_of, v_den_dim.o_knowledge, v_den_dim.o_source
                        ) AS g;
                    END IF;
                END IF;

                IF v_version.denominator_source IN ('ANCHOR', 'GROUP') AND COALESCE(v_denominator, 0) = 0 THEN
                    v_computed := NULL;
                ELSIF v_denominator IS NULL THEN
                    v_computed := v_numerator;
                ELSIF v_version.result_transform = 'DIFFERENCE' THEN
                    v_computed := v_numerator - v_denominator;
                ELSIF v_version.result_transform = 'ABS_DIFFERENCE' THEN
                    v_computed := abs(v_numerator - v_denominator);
                ELSIF v_denominator = 0 THEN
                    v_computed := NULL;
                ELSIF v_version.result_transform IN ('PCT_CHANGE', 'ABS_PCT_CHANGE') THEN
                    v_computed := (v_numerator - v_denominator) / v_denominator;
                    IF v_version.result_transform = 'ABS_PCT_CHANGE' THEN
                        v_computed := abs(v_computed);
                    END IF;
                    IF v_version.result_unit = 'PERCENTAGE' THEN
                        v_computed := v_computed * 100;
                    END IF;
                ELSE
                    v_computed := v_numerator / v_denominator;
                    IF v_version.result_unit = 'PERCENTAGE' THEN
                        v_computed := v_computed * 100;
                    END IF;
                END IF;

                INSERT INTO compliance_eval_parts (group_key, numerator, denominator, computed, contributing_ids)
                VALUES (v_key, v_numerator, v_denominator, v_computed, v_part.contributing_ids);
            END LOOP;

            v_excess := NULL;
            IF v_basket_group IS NOT NULL THEN
                SELECT COALESCE(SUM(GREATEST(p.computed - v_basket_group, 0)), 0)
                INTO v_excess
                FROM compliance_eval_parts p
                WHERE p.computed IS NOT NULL;
            END IF;

            FOR v_row IN
                SELECT p.*,
                       CASE
                           WHEN p.computed IS NULL THEN NULL
                           ELSE row_number() OVER (
                               ORDER BY
                                   CASE WHEN v_version.limit_direction = 'MIN' THEN p.computed END ASC NULLS LAST,
                                   CASE WHEN COALESCE(v_version.limit_direction, 'MAX') <> 'MIN' THEN p.computed END DESC NULLS LAST,
                                   p.group_key
                           )
                       END AS rank_pos
                FROM compliance_eval_parts p
            LOOP
                v_group_label := CASE WHEN v_row.group_key IN ('__ALL__', '__UNASSIGNED__') THEN NULL ELSE v_row.group_key END;
                SELECT * INTO v_limit
                FROM compliance.resolve_threshold(
                    v_rule.id, v_anchor.entity_id, v_group_label, v_row.rank_pos, p_as_of_date, v_soft, v_hard
                );

                IF NOT COALESCE(v_limit.applies, TRUE) THEN
                    CONTINUE;
                END IF;

                v_computed := v_row.computed;
                IF v_computed IS NULL THEN
                    v_status := 'NO_DATA';
                    v_breach := NULL;
                ELSIF v_basket_group IS NOT NULL AND v_computed > v_basket_group THEN
                    IF v_basket_cap IS NOT NULL AND v_excess > v_basket_cap THEN
                        v_status := 'HARD_BREACH';
                        v_breach := v_computed - v_basket_group;
                    ELSE
                        v_status := 'PASS';
                        v_breach := NULL;
                    END IF;
                ELSIF v_version.limit_direction = 'MAX' THEN
                    IF v_limit.hard_limit IS NOT NULL AND v_computed > v_limit.hard_limit THEN
                        v_status := 'HARD_BREACH';
                        v_breach := v_computed - v_limit.hard_limit;
                    ELSIF v_limit.soft_limit IS NOT NULL AND v_computed > v_limit.soft_limit THEN
                        v_status := 'SOFT_BREACH';
                        v_breach := v_computed - v_limit.soft_limit;
                    ELSE
                        v_status := 'PASS';
                        v_breach := NULL;
                    END IF;
                ELSE
                    IF v_limit.hard_limit IS NOT NULL AND v_computed < v_limit.hard_limit THEN
                        v_status := 'HARD_BREACH';
                        v_breach := v_limit.hard_limit - v_computed;
                    ELSIF v_limit.soft_limit IS NOT NULL AND v_computed < v_limit.soft_limit THEN
                        v_status := 'SOFT_BREACH';
                        v_breach := v_limit.soft_limit - v_computed;
                    ELSE
                        v_status := 'PASS';
                        v_breach := NULL;
                    END IF;
                END IF;

                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, breach_amount, contributing_entity_ids, contributing_count,
                    rank_position, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, v_group_label,
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    v_row.numerator, v_row.denominator, v_computed,
                    v_version.limit_direction, v_limit.soft_limit, v_limit.hard_limit,
                    v_status, v_breach, v_row.contributing_ids, array_length(v_row.contributing_ids, 1),
                    v_row.rank_pos,
                    v_detail || jsonb_build_object('rank', v_row.rank_pos, 'threshold_source', v_limit.source)
                    || CASE
                        WHEN v_version.limit_direction = 'MAX'
                         AND v_limit.hard_limit IS NOT NULL
                         AND v_row.denominator IS NOT NULL AND v_row.denominator <> 0
                         AND v_version.result_transform = 'NONE'
                         AND v_version.result_unit IN ('PERCENTAGE', 'RATIO')
                        THEN jsonb_build_object('excess_amount', GREATEST(
                            v_row.numerator - (v_limit.hard_limit / CASE WHEN v_version.result_unit = 'PERCENTAGE' THEN 100.0 ELSE 1.0 END) * v_row.denominator, 0))
                        ELSE '{}'::jsonb
                       END
                    || CASE
                        WHEN v_basket_group IS NULL THEN '{}'::jsonb
                        ELSE jsonb_build_object(
                            'basket_excess', v_excess,
                            'basket_limit', v_basket_cap,
                            'allowed_exception',
                            v_computed > v_basket_group AND NOT (v_basket_cap IS NOT NULL AND v_excess > v_basket_cap)
                        )
                       END
                );

                v_result_count := v_result_count + 1;
                IF v_status IN ('SOFT_BREACH', 'HARD_BREACH') THEN
                    v_breach_count := v_breach_count + 1;
                END IF;
            END LOOP;

            IF v_basket_group IS NOT NULL THEN
                v_computed := v_excess;
                IF v_computed IS NULL THEN
                    v_status := 'NO_DATA';
                    v_breach := NULL;
                ELSIF v_basket_cap IS NOT NULL AND v_computed > v_basket_cap THEN
                    v_status := 'HARD_BREACH';
                    v_breach := v_computed - v_basket_cap;
                ELSE
                    v_status := 'PASS';
                    v_breach := NULL;
                END IF;
                INSERT INTO compliance.rule_evaluation_results (
                    run_id, rule_id, rule_version_id, anchor_entity_id, group_by_value,
                    as_of_date, knowledge_date, source_scope,
                    numerator_value, denominator_value, computed_value,
                    limit_direction, soft_limit_value, hard_limit_value,
                    status, breach_amount, contributing_count, detail
                ) VALUES (
                    v_run_id, v_rule.id, v_version.id, v_anchor.entity_id, 'Exception basket',
                    p_as_of_date, p_knowledge_date, v_source_scope,
                    v_excess, NULL, v_computed,
                    'MAX', NULL, v_basket_cap,
                    v_status, v_breach, NULL,
                    v_detail || jsonb_build_object(
                        'basket_excess', v_excess,
                        'basket_limit', v_basket_cap,
                        'per_group_limit', v_basket_group
                    )
                );
                v_result_count := v_result_count + 1;
                IF v_status IN ('SOFT_BREACH', 'HARD_BREACH') THEN
                    v_breach_count := v_breach_count + 1;
                END IF;
            END IF;
        END LOOP;

        UPDATE compliance.rule_evaluation_runs
        SET run_status = 'COMPLETED', completed_at = NOW(), result_count = v_result_count, breach_count = v_breach_count
        WHERE id = v_run_id;

    EXCEPTION WHEN OTHERS THEN
        UPDATE compliance.rule_evaluation_runs
        SET run_status = 'FAILED', completed_at = NOW(), error_message = SQLERRM
        WHERE id = v_run_id;
        RAISE;
    END;

    RETURN v_run_id;
END;
$function$;

COMMENT ON FUNCTION compliance.evaluate_rule(character varying, date, timestamp with time zone, character varying, uuid, uuid, character varying) IS
    'Scores one rule for every record that has a threshold row for it, against that row. A rule builder preview scores every anchor against the rule''s preview limit.';

CREATE OR REPLACE FUNCTION compliance.explain_result(p_result_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_temp'
AS $$
DECLARE
    r compliance.rule_evaluation_results;
    v compliance.rule_versions;
    ru compliance.rules;
    v_has_lines BOOLEAN;
    v_lines JSONB := '[]'::jsonb;
    v_limit JSONB;
    v_mult NUMERIC;
    v_cushion JSONB := NULL;
    v_layout TEXT;
    v_stored JSONB;
    v_ord INTEGER;
    v_side TEXT;
    v_line_id UUID;
    v_used UUID[] := '{}'::UUID[];
    v_value NUMERIC;
    v_sign NUMERIC;
    v_limit_line RECORD;
    v_limit_at NUMERIC;
    v_scenario TEXT;
BEGIN
    SELECT * INTO r FROM compliance.rule_evaluation_results res WHERE res.id = p_result_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Result not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(r.anchor_entity_id, 'READ');
    END IF;
    SELECT * INTO v FROM compliance.rule_versions rv WHERE rv.id = r.rule_version_id;
    SELECT * INTO ru FROM compliance.rules x WHERE x.id = r.rule_id;
    v_scenario := compliance.result_scenario(r.run_id);
    v_mult := CASE WHEN v.result_unit = 'PERCENTAGE' THEN 100 ELSE 1 END;
    v_has_lines := EXISTS (SELECT 1 FROM compliance.rule_measure_lines l WHERE l.rule_version_id = v.id AND l.side IN ('NUMERATOR', 'DENOMINATOR'));

    IF v_has_lines THEN
        -- Each amount as the evaluator stored it (detail.terms, the numerator's
        -- in order, then the denominator's), joined to the line it came from:
        -- the unused line of that side with the same label, else the next
        -- unused one. A term shown and not counted (sign 0) that no line has
        -- is kept as a memo. A line the stored score has no term for (the rule
        -- changed after it was scored) is listed with no value.
        FOR v_stored, v_ord IN
            SELECT e.term, e.ord::INTEGER
            FROM jsonb_array_elements(COALESCE(r.detail -> 'terms', '[]'::jsonb)) WITH ORDINALITY AS e(term, ord)
            WHERE upper(e.term ->> 'side') IN ('NUMERATOR', 'DENOMINATOR')
        LOOP
            v_side := upper(v_stored ->> 'side');
            v_sign := COALESCE((v_stored ->> 'sign')::NUMERIC, 1);
            v_value := CASE WHEN jsonb_typeof(v_stored -> 'value') = 'number' THEN (v_stored ->> 'value')::NUMERIC END;
            v_line_id := NULL;
            SELECT l.id INTO v_line_id
            FROM compliance.rule_measure_lines l
            WHERE l.rule_version_id = v.id AND l.side = v_side AND l.id <> ALL (v_used)
              AND NULLIF(l.label, '') IS NOT DISTINCT FROM NULLIF(v_stored ->> 'label', '')
            ORDER BY l.line_order LIMIT 1;
            IF v_line_id IS NULL AND v_sign <> 0 THEN
                SELECT l.id INTO v_line_id
                FROM compliance.rule_measure_lines l
                WHERE l.rule_version_id = v.id AND l.side = v_side AND l.id <> ALL (v_used)
                ORDER BY l.line_order LIMIT 1;
            END IF;

            IF v_line_id IS NULL THEN
                v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                    'side', v_side,
                    'label', COALESCE(v_stored ->> 'label', 'Amount'),
                    'sign', v_sign,
                    'counted', v_sign <> 0,
                    'memo', TRUE,
                    'value', v_value,
                    'contribution', CASE WHEN v_sign <> 0 THEN v_value * v_sign END,
                    'has_records', FALSE)));
                CONTINUE;
            END IF;
            v_used := v_used || v_line_id;
            v_lines := v_lines || jsonb_build_array(compliance.explain_line(r, v, ru.client_id, v_line_id, v_scenario, TRUE, v_value, v_sign));
        END LOOP;
        FOR v_line_id IN
            SELECT l.id FROM compliance.rule_measure_lines l
            WHERE l.rule_version_id = v.id AND l.side IN ('NUMERATOR', 'DENOMINATOR') AND l.id <> ALL (v_used)
            ORDER BY CASE l.side WHEN 'NUMERATOR' THEN 0 ELSE 1 END, l.line_order
        LOOP
            v_lines := v_lines || jsonb_build_array(compliance.explain_line(r, v, ru.client_id, v_line_id, v_scenario, FALSE, NULL, NULL));
        END LOOP;
    ELSE
        -- A simple rule: one amount over the records the rule matched, and its denominator.
        v_lines := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
            'side', 'NUMERATOR',
            'order', 1,
            'label', COALESCE(compliance.attribute_label(v.numerator_attribute_code, ru.client_id), v.numerator_attribute_code, 'Numerator'),
            'kind', upper(COALESCE(v.numerator_aggregation, 'SUM')),
            'sign', 1,
            'counted', TRUE,
            'attribute_code', v.numerator_attribute_code,
            'attribute_name', compliance.attribute_label(v.numerator_attribute_code, ru.client_id),
            'base_domain_code', v.base_domain_code,
            'group_attribute_code', v.group_by_attribute_code,
            'group_attribute_name', compliance.attribute_label(v.group_by_attribute_code, ru.client_id),
            'value', r.numerator_value,
            'contribution', r.numerator_value,
            'record_count', r.contributing_count,
            'has_records', COALESCE(r.contributing_count, 0) > 0
        )));
        IF r.denominator_value IS NOT NULL OR v.denominator_attribute_code IS NOT NULL OR v.denominator_scope = 'CONSTANT' THEN
            v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                'side', 'DENOMINATOR',
                'order', 1,
                'label', CASE
                    WHEN v.denominator_scope = 'CONSTANT' THEN 'Fixed number'
                    ELSE COALESCE(compliance.attribute_label(v.denominator_attribute_code, ru.client_id), v.denominator_attribute_code, 'Denominator')
                END,
                'kind', upper(COALESCE(v.denominator_aggregation, 'SUM')),
                'sign', 1,
                'counted', TRUE,
                'attribute_code', v.denominator_attribute_code,
                'attribute_name', compliance.attribute_label(v.denominator_attribute_code, ru.client_id),
                -- CONSTANT, SAME_GROUP (the total of the result's group) or ANCHOR_TOTAL (every record).
                'scope', v.denominator_scope,
                -- BASE (the records), GROUP or ANCHOR (a value on the record the result is for).
                'source', v.denominator_source,
                'constant', v.denominator_constant_value,
                'value', r.denominator_value,
                'contribution', r.denominator_value,
                'has_records', FALSE
            )));
        END IF;
    END IF;

    -- Where the limit came from. Since 20261218100000 a limit is always the
    -- record's own threshold row (THRESHOLD). Results stored before then name
    -- the limit line, attribute or rule version they were scored against.
    IF COALESCE(r.detail ->> 'limit_source', r.detail ->> 'threshold_source') = 'THRESHOLD' THEN
        v_limit := jsonb_build_object('from', 'THRESHOLD');
    ELSE
    SELECT l.* INTO v_limit_line FROM compliance.rule_measure_lines l WHERE l.rule_version_id = v.id AND l.side = 'LIMIT' ORDER BY l.line_order LIMIT 1;
    IF FOUND THEN
        v_limit := jsonb_build_object(
            'from', 'LINE',
            'order', v_limit_line.line_order,
            'label', COALESCE(NULLIF(v_limit_line.label, ''), compliance.attribute_label(v_limit_line.attribute_code, ru.client_id), v_limit_line.attribute_code),
            'kind', upper(v_limit_line.kind),
            'attribute_code', v_limit_line.attribute_code,
            'attribute_name', compliance.attribute_label(v_limit_line.attribute_code, ru.client_id));
    ELSIF v.hard_limit_attribute_code IS NOT NULL THEN
        v_limit := jsonb_build_object(
            'from', 'ATTRIBUTE',
            'attribute_code', v.hard_limit_attribute_code,
            'attribute_name', compliance.attribute_label(v.hard_limit_attribute_code, ru.client_id),
            'soft_factor', v.soft_limit_factor);
    ELSE
        v_limit := jsonb_build_object('from', COALESCE(r.detail ->> 'limit_source', 'VERSION'));
    END IF;
    END IF;
    v_limit := v_limit || jsonb_strip_nulls(jsonb_build_object(
        'direction', COALESCE(r.limit_direction, v.limit_direction),
        'hard', r.hard_limit_value,
        'soft', r.soft_limit_value,
        'source', COALESCE(r.detail ->> 'limit_source', r.detail ->> 'threshold_source')));

    -- How far the result is from failing, in its own unit and in the amounts.
    v_limit_at := r.hard_limit_value;
    IF r.computed_value IS NOT NULL AND v_limit_at IS NOT NULL AND COALESCE(v.result_transform, 'NONE') = 'NONE' THEN
        v_cushion := jsonb_build_object(
            'value', CASE WHEN COALESCE(r.limit_direction, v.limit_direction) = 'MIN' THEN r.computed_value - v_limit_at ELSE v_limit_at - r.computed_value END);
        IF r.denominator_value IS NOT NULL AND r.denominator_value <> 0 AND r.numerator_value IS NOT NULL THEN
            v_cushion := v_cushion || jsonb_build_object(
                -- The numerator at which the result reaches the limit, and how far it may move.
                'numerator_at_limit', v_limit_at / v_mult * r.denominator_value,
                'numerator', CASE WHEN COALESCE(r.limit_direction, v.limit_direction) = 'MIN'
                    THEN r.numerator_value - v_limit_at / v_mult * r.denominator_value
                    ELSE v_limit_at / v_mult * r.denominator_value - r.numerator_value END,
                'denominator_at_limit', CASE WHEN v_limit_at <> 0 THEN r.numerator_value * v_mult / v_limit_at END,
                'denominator', CASE WHEN v_limit_at = 0 THEN NULL
                    WHEN COALESCE(r.limit_direction, v.limit_direction) = 'MIN'
                    THEN r.numerator_value * v_mult / v_limit_at - r.denominator_value
                    ELSE r.denominator_value - r.numerator_value * v_mult / v_limit_at END);
        END IF;
    END IF;

    v_layout := upper(COALESCE(v.metadata ->> 'drill_layout', ru.metadata ->> 'drill_layout', CASE
        WHEN jsonb_array_length(v_lines) > 2
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) AS e WHERE e ->> 'kind' = 'EXCESS_OVER_PCT')
        THEN 'REPORT' ELSE 'SUMMARY' END));

    RETURN jsonb_strip_nulls(jsonb_build_object(
        'result_id', r.id,
        'rule', jsonb_build_object('id', ru.id, 'code', ru.rule_code, 'name', COALESCE(v.rule_name, ru.rule_name),
                                   'category', ru.rule_category, 'description', COALESCE(v.description, ru.description)),
        'version', jsonb_build_object('id', v.id, 'number', v.version_number, 'unit', v.result_unit,
                                      'direction', v.limit_direction, 'transform', v.result_transform,
                                      'value_format', v.metadata ->> 'value_format'),
        'anchor_entity_id', r.anchor_entity_id,
        'anchor_domain_code', ru.anchor_domain_code,
        'group', r.group_by_value,
        'rank', r.rank_position,
        'as_of_date', r.as_of_date,
        'knowledge_date', r.knowledge_date,
        'source_scope', r.source_scope,
        'scenario_code', v_scenario,
        'evaluated_at', r.evaluated_at,
        'status', r.status,
        'numerator', r.numerator_value,
        'denominator', r.denominator_value,
        'computed', r.computed_value,
        'breach', r.breach_amount,
        'unit_multiplier', v_mult,
        -- A rule with logic of its own (for example asset coverage) stores the
        -- figures it worked with. They are shown as they were stored.
        'logic', CASE WHEN NOT v_has_lines THEN NULLIF(r.detail ->> 'logic', '') END,
        'working', CASE WHEN NOT v_has_lines AND COALESCE(r.detail ->> 'logic', '') <> '' THEN (
            SELECT jsonb_object_agg(d.key, d.value)
            FROM jsonb_each(r.detail) AS d
            WHERE jsonb_typeof(d.value) = 'number'
        ) END,
        'shape', CASE WHEN v_has_lines THEN 'LINES' ELSE 'SIMPLE' END,
        'layout', v_layout,
        'lines', v_lines,
        'limit', v_limit,
        'cushion', v_cushion
    ));
END;
$$;

COMMENT ON FUNCTION compliance.explain_result(UUID) IS
    'What a stored compliance result is made of: each amount as the evaluator scored it (with the working of an excess over a cap), the limit and where it came from (the record''s threshold row, or for older results the limit line, attribute or rule version), how far the result is from failing, and whether to lay the drill out as a summary or a report. The records behind an amount are compliance.result_line_records.';
REVOKE ALL ON FUNCTION compliance.explain_result(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.explain_result(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
