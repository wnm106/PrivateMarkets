-- Score each rule once over the funds that have a limit for it, and stop
-- keeping deal-scoring runs.
--
-- compliance.evaluate_rules_for_funds called evaluate_rule once per fund, so a
-- deal score was one run per fund per rule, and deal capacity probed and read
-- each fund on its own. Every score also kept its runs: by 2026-11-27 deal
-- scoring had left 26,685 runs and 127,308 results (150 MB).
--
-- 1. evaluate_rule takes a set of funds (compliance.anchor_ids, set by
--    evaluate_rules_for_funds) when no single anchor is named, and scores them
--    in one run. Each fund is scored exactly as before: the same anchor loop,
--    the same conditions and limits.
-- 2. evaluate_rules_for_funds scores its funds in that one run. Every fund
--    still gets only the rules it has a limit for: the deal plan
--    (compliance.deal_score_plans) lists each rule with its funds.
-- 3. deal_capacity_observations writes the probe legs on every fund, then
--    scores each rule once over the funds it covers. A parent that rolls its
--    children up would count their legs, so funds go in layers: the
--    portfolios, then their sleeves.
-- 4. score_deal_funds keeps only its own score: a scenario's earlier runs of
--    the rules it scored are deleted (compliance.prune_scenario_runs), except
--    runs younger than five minutes. The runs kept so far are deleted, leaving
--    the latest of each scenario and rule, which the drill-down reads.

-- ============================================================
-- 1. evaluate_rule scores a set of funds in one run
-- ============================================================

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

            -- fund_threshold_enrollment: the test can cover every fund, but it
            -- runs only for a fund with its own applies threshold.
            SELECT NOT EXISTS (
                SELECT 1
                FROM compliance.rule_thresholds t
                WHERE t.rule_id = v_rule.id
                  AND t.entity_id = v_anchor.entity_id
                  AND t.group_value IS NULL
                  AND t.rank_from IS NULL
                  AND t.rank_to IS NULL
                  AND t.applies = TRUE
                  AND t.valid_from <= p_as_of_date AND t.valid_to >= p_as_of_date
            ) INTO v_opt_out;
            -- test_all_funds: a test run covers funds that have no threshold yet.
            -- score_all_anchors: a rule on records that are not funds, such as
            -- statement periods, scores every anchor without enrollment rows.
            IF v_opt_out AND COALESCE(current_setting('compliance.test_all_funds', TRUE), '') <> 'on'
               AND NOT COALESCE((v_meta->>'score_all_anchors')::BOOLEAN, FALSE) THEN
                CONTINUE;
            END IF;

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



-- ============================================================
-- Deal capacity: probe every fund, score each rule once per layer
-- ============================================================

CREATE OR REPLACE FUNCTION compliance.deal_capacity_observations(p_fund_ids uuid[], p_legs jsonb, p_as_of_date date, p_knowledge_date timestamp with time zone DEFAULT now(), p_deal_code character varying DEFAULT NULL::character varying, p_rule_codes text[] DEFAULT NULL::text[], p_all_groups boolean DEFAULT false)
 RETURNS TABLE(fund_id uuid, rule_code character varying, rule_name character varying, group_value text, group_label text, limit_direction character varying, result_unit character varying, base_numerator numeric, base_denominator numeric, base_value numeric, base_status character varying, base_soft_limit numeric, base_hard_limit numeric, probe_numerator numeric, probe_denominator numeric, probe_value numeric, probe_status character varying, probe_soft_limit numeric, probe_hard_limit numeric, probe_rank integer, contributions jsonb, rank_sensitive boolean, error_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
    v_scenario VARCHAR;
    v_fund UUID;
    v_plan RECORD;
    v_run UUID;
    v_runs UUID[] := '{}'::UUID[];
    v_batch UUID[];
    v_legs UUID[] := '{}'::UUID[];
    v_layer_legs UUID[];
    v_single UUID[];
    v_leg RECORD;
    v_version compliance.rule_versions;
    v_err TEXT;
    v_depth INTEGER;
    v_layer UUID[];
    v_suppress TEXT := current_setting('golden_master.suppress_calc_enqueue', TRUE);
BEGIN
    IF p_fund_ids IS NULL OR p_legs IS NULL OR jsonb_typeof(p_legs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_legs) = 0 THEN
        RETURN;
    END IF;

    -- The plan already chose the funds each rule covers, the way the deal's
    -- pro forma panel does, so the evaluator does not filter by enrollment again.
    PERFORM set_config('compliance.test_all_funds', 'on', TRUE);
    PERFORM set_config('statement_timeout', '20000', TRUE);
    -- The probe positions live only inside this call. Queueing calculated
    -- attributes for them is work no one reads: they are gone before a worker
    -- could pick the queue up.
    PERFORM set_config('golden_master.suppress_calc_enqueue', '1', TRUE);
    v_scenario := COALESCE(NULLIF(split_part(COALESCE(p_deal_code, ''), '#', 1), ''), 'CAPACITY') || '#CAPACITY';

    CREATE TEMP TABLE IF NOT EXISTS cap_obs (
        phase TEXT,
        fund_id UUID,
        rule_id UUID,
        rule_version_id UUID,
        group_value TEXT,
        numerator NUMERIC,
        denominator NUMERIC,
        computed NUMERIC,
        status TEXT,
        soft_limit NUMERIC,
        hard_limit NUMERIC,
        rank_position INTEGER,
        direction TEXT,
        contributing UUID[],
        contributions JSONB,
        error_message TEXT
    ) ON COMMIT DROP;
    DELETE FROM cap_obs WHERE TRUE;

    -- The funds and rules whose book without the deal was read.
    CREATE TEMP TABLE IF NOT EXISTS cap_based (fund_id UUID, rule_id UUID, PRIMARY KEY (fund_id, rule_id)) ON COMMIT DROP;
    DELETE FROM cap_based WHERE TRUE;

    -- Every probe leg, with its fund, security and par.
    CREATE TEMP TABLE IF NOT EXISTS cap_leg (leg_id UUID PRIMARY KEY, fund_id UUID, security_id TEXT, par NUMERIC) ON COMMIT DROP;
    DELETE FROM cap_leg WHERE TRUE;

    CREATE TEMP TABLE IF NOT EXISTS cap_plan ON COMMIT DROP AS
    SELECT * FROM compliance.deal_score_plans('{}'::UUID[], p_as_of_date) LIMIT 0;
    DELETE FROM cap_plan WHERE TRUE;
    INSERT INTO cap_plan
    SELECT * FROM compliance.deal_score_plans(p_fund_ids, p_as_of_date) dp
    WHERE p_rule_codes IS NULL OR dp.rule_code = ANY (p_rule_codes);

    -- Funds are probed together, one run per rule over the funds it covers. A
    -- parent that rolls its children up would count their legs as its own, so
    -- funds go in layers by how many of their ancestors are also on the call:
    -- the portfolios, then their sleeves. Funds in one layer never contain one another.
    CREATE TEMP TABLE IF NOT EXISTS cap_layer (fund_id UUID PRIMARY KEY, depth INTEGER) ON COMMIT DROP;
    DELETE FROM cap_layer WHERE TRUE;
    INSERT INTO cap_layer
    SELECT f, (
        SELECT count(*) FROM unnest(COALESCE(compliance.walk_path(
            ARRAY[f], '[{"relationship_code":"FUND_PARENT","direction":"UP","recursive":true}]'::jsonb,
            p_as_of_date, p_knowledge_date), '{}'::UUID[])) AS up(id)
        WHERE up.id = ANY (p_fund_ids) AND up.id <> f
    )
    FROM (SELECT DISTINCT unnest(p_fund_ids) AS f) funds
    -- A fund no rule is scored for has nothing to read: no legs and no runs.
    WHERE EXISTS (SELECT 1 FROM cap_plan cp WHERE funds.f = ANY (cp.anchor_ids));

    BEGIN
        FOR v_depth IN SELECT DISTINCT depth FROM cap_layer ORDER BY depth LOOP
            SELECT array_agg(fund_id) INTO v_layer FROM cap_layer WHERE depth = v_depth;

            -- The same books with one leg of every security, on every fund in the layer.
            v_layer_legs := '{}'::UUID[];
            FOREACH v_fund IN ARRAY v_layer LOOP
                v_single := compliance.materialize_proforma_legs(v_fund, p_legs, v_scenario, p_as_of_date, p_knowledge_date);
                v_layer_legs := v_layer_legs || v_single;
                v_legs := v_legs || v_single;
                INSERT INTO cap_leg (leg_id, fund_id, security_id, par)
                SELECT l.id, v_fund,
                       COALESCE(j.leg->>'security_id', j.leg->>'securityId'),
                       NULLIF(COALESCE(j.leg->>'par', j.leg->>'amount'), '')::NUMERIC
                FROM unnest(v_single) WITH ORDINALITY AS l(id, n)
                JOIN jsonb_array_elements(p_legs) WITH ORDINALITY AS j(leg, n) ON j.n = l.n;
            END LOOP;

            -- Each rule once, over the funds in this layer it covers.
            FOR v_plan IN SELECT * FROM cap_plan LOOP
                SELECT array_agg(a) INTO v_batch FROM unnest(v_plan.anchor_ids) a WHERE a = ANY (v_layer);
                CONTINUE WHEN v_batch IS NULL;
                BEGIN
                    v_run := (compliance.evaluate_rules_for_funds(v_plan.rule_code, p_as_of_date, p_knowledge_date, NULL, NULL, v_batch, v_scenario, TRUE))[1];
                    v_runs := v_runs || v_run;
                    INSERT INTO cap_obs (phase, fund_id, rule_id, rule_version_id, group_value, numerator, denominator, computed, status, soft_limit, hard_limit, rank_position, direction, contributing)
                    SELECT 'probe', res.anchor_entity_id, res.rule_id, res.rule_version_id, res.group_by_value, res.numerator_value, res.denominator_value,
                           res.computed_value, res.status, res.soft_limit_value, res.hard_limit_value, res.rank_position, res.limit_direction, res.contributing_entity_ids
                    FROM compliance.rule_evaluation_results res
                    WHERE res.run_id = v_run AND res.anchor_entity_id = ANY (v_batch);
                EXCEPTION WHEN OTHERS THEN
                    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
                    INSERT INTO cap_obs (phase, fund_id, rule_id, status, error_message)
                    SELECT 'probe', b, v_plan.rule_id, 'ERROR', v_err FROM unnest(v_batch) b;
                END;
            END LOOP;

            -- What each leg added to the group it landed in: its own value of
            -- the numerator attribute when the rule sums it, and of the
            -- denominator attribute when the denominator sums the book.
            FOR v_plan IN SELECT * FROM cap_plan WHERE anchor_ids && v_layer LOOP
                v_version := compliance.resolve_rule_version(v_plan.rule_id, p_as_of_date, p_knowledge_date);
                CONTINUE WHEN v_version.id IS NULL;
                UPDATE cap_obs o
                SET contributions = sub.contribs
                FROM (
                    SELECT o2.ctid AS row_id,
                           jsonb_object_agg(l.security_id, jsonb_build_object(
                               'par', l.par,
                               'numerator', CASE WHEN v_version.numerator_aggregation = 'SUM' THEN COALESCE(nv.val, 0) END,
                               'denominator', CASE
                                   WHEN v_version.denominator_attribute_code IS NULL
                                     OR v_version.denominator_source = 'ANCHOR'
                                     OR v_version.denominator_aggregation = 'VALUE'
                                     OR v_version.denominator_scope NOT IN ('ANCHOR_TOTAL', 'SAME_GROUP') THEN 0
                                   ELSE COALESCE(dv.val, 0) END)) AS contribs
                    FROM cap_obs o2
                    CROSS JOIN LATERAL unnest(o2.contributing) AS leg(id)
                    JOIN cap_leg l ON l.leg_id = leg.id AND l.fund_id = o2.fund_id
                    LEFT JOIN LATERAL (
                        SELECT g.val FROM compliance.get_numeric_values(ARRAY[leg.id], v_version.numerator_attribute_code, p_as_of_date, p_knowledge_date, 'GOLDEN') g LIMIT 1
                    ) nv ON TRUE
                    LEFT JOIN LATERAL (
                        SELECT g.val FROM compliance.get_numeric_values(ARRAY[leg.id], v_version.denominator_attribute_code, p_as_of_date, p_knowledge_date, 'GOLDEN') g
                        WHERE v_version.denominator_attribute_code IS NOT NULL LIMIT 1
                    ) dv ON TRUE
                    WHERE o2.phase = 'probe' AND o2.fund_id = ANY (v_layer) AND o2.rule_id = v_plan.rule_id
                    GROUP BY o2.ctid
                ) sub
                WHERE o.ctid = sub.row_id;

                -- A book-total denominator grows with every leg the rule counts,
                -- including legs that landed in another group.
                IF v_version.denominator_scope = 'ANCHOR_TOTAL'
                   AND v_version.denominator_attribute_code IS NOT NULL
                   AND v_version.denominator_source IS DISTINCT FROM 'ANCHOR'
                   AND v_version.denominator_aggregation IS DISTINCT FROM 'VALUE' THEN
                    UPDATE cap_obs o
                    SET contributions = COALESCE(o.contributions, '{}'::JSONB) || other.extra
                    FROM (
                        SELECT target.ctid AS row_id,
                               jsonb_object_agg(sec, jsonb_build_object('par', c.value->'par', 'numerator', 0, 'denominator', c.value->'denominator')) AS extra
                        FROM cap_obs target
                        JOIN cap_obs src ON src.phase = 'probe' AND src.fund_id = target.fund_id AND src.rule_id = target.rule_id
                                        AND src.ctid <> target.ctid AND src.contributions IS NOT NULL
                        CROSS JOIN LATERAL jsonb_each(src.contributions) AS c(sec, value)
                        WHERE target.phase = 'probe' AND target.fund_id = ANY (v_layer) AND target.rule_id = v_plan.rule_id
                          AND NOT (COALESCE(target.contributions, '{}'::JSONB) ? c.sec)
                        GROUP BY target.ctid
                    ) other
                    WHERE o.ctid = other.row_id;
                END IF;
            END LOOP;

            PERFORM compliance.cleanup_proforma(v_layer_legs, NULL);
            v_legs := ARRAY(SELECT x FROM unnest(v_legs) x WHERE NOT (x = ANY (v_layer_legs)));

            -- The book without this deal, read only where the probe cannot give
            -- it, as before: a fund and rule whose probe named some legs and not
            -- others, or named none on a MIN rule or a rule with a row that
            -- names no members, or failed; every pair on a rank walk. Each rule
            -- once, over the funds in this layer that need it.
            FOR v_plan IN SELECT * FROM cap_plan WHERE anchor_ids && v_layer LOOP
                SELECT array_agg(f) INTO v_batch
                FROM unnest(v_plan.anchor_ids) f
                WHERE f = ANY (v_layer)
                  AND (p_all_groups
                       OR EXISTS (SELECT 1 FROM cap_obs e WHERE e.phase = 'probe' AND e.fund_id = f AND e.rule_id = v_plan.rule_id AND e.error_message IS NOT NULL)
                       OR (
                           -- Some leg is named and some is not: an unnamed leg can
                           -- still have grown a book-total denominator.
                           EXISTS (
                               SELECT 1 FROM cap_leg l
                               WHERE l.fund_id = f
                                 AND NOT EXISTS (
                                     SELECT 1 FROM cap_obs o
                                     WHERE o.phase = 'probe' AND o.fund_id = f AND o.rule_id = v_plan.rule_id
                                       AND l.leg_id = ANY (o.contributing)))
                           AND (
                               EXISTS (
                                   SELECT 1 FROM cap_obs o JOIN cap_leg l ON l.fund_id = f AND l.leg_id = ANY (o.contributing)
                                   WHERE o.phase = 'probe' AND o.fund_id = f AND o.rule_id = v_plan.rule_id)
                               -- No leg is named: only a growing denominator can
                               -- have moved, which cannot use up a MAX limit. A
                               -- MIN limit, or a row that names no members (a
                               -- composite ratio, an empty book), is read again.
                               OR EXISTS (
                                   SELECT 1 FROM cap_obs n
                                   WHERE n.phase = 'probe' AND n.fund_id = f AND n.rule_id = v_plan.rule_id
                                     AND (n.contributing IS NULL OR n.direction IS DISTINCT FROM 'MAX')))));
                CONTINUE WHEN v_batch IS NULL;
                -- Read, even when the book has no row for it (an empty book).
                INSERT INTO cap_based (fund_id, rule_id) SELECT b, v_plan.rule_id FROM unnest(v_batch) b ON CONFLICT DO NOTHING;
                BEGIN
                    v_run := (compliance.evaluate_rules_for_funds(v_plan.rule_code, p_as_of_date, p_knowledge_date, NULL, NULL, v_batch, v_scenario, TRUE))[1];
                    v_runs := v_runs || v_run;
                    INSERT INTO cap_obs (phase, fund_id, rule_id, rule_version_id, group_value, numerator, denominator, computed, status, soft_limit, hard_limit, rank_position, contributing)
                    SELECT 'base', res.anchor_entity_id, res.rule_id, res.rule_version_id, res.group_by_value, res.numerator_value, res.denominator_value,
                           res.computed_value, res.status, res.soft_limit_value, res.hard_limit_value, res.rank_position, res.contributing_entity_ids
                    FROM compliance.rule_evaluation_results res
                    WHERE res.run_id = v_run AND res.anchor_entity_id = ANY (v_batch);
                EXCEPTION WHEN OTHERS THEN
                    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
                    INSERT INTO cap_obs (phase, fund_id, rule_id, status, error_message)
                    SELECT 'base', b, v_plan.rule_id, 'ERROR', v_err FROM unnest(v_batch) b;
                END;
            END LOOP;

            -- A rule that moved without naming any leg as a contributor (a
            -- composite ratio) is read one leg at a time from the change it makes.
            FOREACH v_fund IN ARRAY v_layer LOOP
                FOR v_plan IN SELECT * FROM cap_plan WHERE v_fund = ANY (anchor_ids) LOOP
                    IF EXISTS (SELECT 1 FROM cap_based cb WHERE cb.fund_id = v_fund AND cb.rule_id = v_plan.rule_id)
                    AND NOT EXISTS (
                        SELECT 1 FROM cap_obs o WHERE o.phase = 'probe' AND o.fund_id = v_fund AND o.rule_id = v_plan.rule_id AND o.contributions IS NOT NULL
                    ) AND EXISTS (
                        SELECT 1
                        FROM cap_obs p
                        LEFT JOIN cap_obs b ON b.phase = 'base' AND b.fund_id = p.fund_id AND b.rule_id = p.rule_id
                                           AND b.group_value IS NOT DISTINCT FROM p.group_value
                        WHERE p.phase = 'probe' AND p.fund_id = v_fund AND p.rule_id = v_plan.rule_id
                          AND (b.ctid IS NULL OR p.numerator IS DISTINCT FROM b.numerator OR p.denominator IS DISTINCT FROM b.denominator)
                    ) THEN
                        FOR v_leg IN SELECT j.leg FROM jsonb_array_elements(p_legs) AS j(leg) LOOP
                            BEGIN
                                v_single := compliance.materialize_proforma_legs(v_fund, jsonb_build_array(v_leg.leg), v_scenario, p_as_of_date, p_knowledge_date);
                                v_run := compliance.evaluate_rule(v_plan.rule_code, p_as_of_date, p_knowledge_date, NULL, NULL, v_fund, v_scenario);
                                v_runs := v_runs || v_run;
                                UPDATE cap_obs o
                                SET contributions = COALESCE(o.contributions, '{}'::JSONB) || jsonb_build_object(
                                        COALESCE(v_leg.leg->>'security_id', v_leg.leg->>'securityId'), jsonb_build_object(
                                            'par', NULLIF(COALESCE(v_leg.leg->>'par', v_leg.leg->>'amount'), '')::NUMERIC,
                                            'numerator', COALESCE(res.numerator_value, 0) - COALESCE(b.numerator, 0),
                                            'denominator', COALESCE(res.denominator_value, 0) - COALESCE(b.denominator, 0)))
                                FROM compliance.rule_evaluation_results res
                                LEFT JOIN cap_obs b ON b.phase = 'base' AND b.fund_id = v_fund AND b.rule_id = v_plan.rule_id
                                                   AND b.group_value IS NOT DISTINCT FROM res.group_by_value
                                WHERE res.run_id = v_run AND res.anchor_entity_id = v_fund
                                  AND o.phase = 'probe' AND o.fund_id = v_fund AND o.rule_id = v_plan.rule_id
                                  AND o.group_value IS NOT DISTINCT FROM res.group_by_value
                                  AND (COALESCE(res.numerator_value, 0) <> COALESCE(b.numerator, 0)
                                       OR COALESCE(res.denominator_value, 0) <> COALESCE(b.denominator, 0));
                                PERFORM compliance.cleanup_proforma(v_single, NULL);
                            EXCEPTION WHEN OTHERS THEN
                                GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
                                UPDATE cap_obs o SET error_message = v_err
                                WHERE o.phase = 'probe' AND o.fund_id = v_fund AND o.rule_id = v_plan.rule_id;
                            END;
                        END LOOP;
                    END IF;
                END LOOP;
            END LOOP;
        END LOOP;

        RETURN QUERY
        SELECT COALESCE(p.fund_id, b.fund_id),
               r.rule_code,
               COALESCE(v.rule_name, r.rule_name)::VARCHAR,
               COALESCE(p.group_value, b.group_value),
               COALESCE(r.metadata->>'group_label', ar.attribute_name)::TEXT,
               v.limit_direction::VARCHAR,
               v.result_unit::VARCHAR,
               b.numerator, b.denominator, b.computed, b.status::VARCHAR, b.soft_limit, b.hard_limit,
               p.numerator, p.denominator, p.computed, p.status::VARCHAR, p.soft_limit, p.hard_limit, p.rank_position,
               p.contributions,
               EXISTS (
                   SELECT 1 FROM compliance.rule_thresholds t
                   WHERE t.rule_id = r.id
                     AND (t.entity_id = COALESCE(p.fund_id, b.fund_id) OR t.entity_id IS NULL)
                     AND t.rank_from IS NOT NULL
                     AND t.valid_from <= p_as_of_date AND t.valid_to >= p_as_of_date
               ),
               COALESCE(p.error_message, b.error_message)
        FROM (SELECT * FROM cap_obs WHERE phase = 'probe') p
        FULL JOIN (SELECT * FROM cap_obs WHERE phase = 'base') b
          ON b.fund_id = p.fund_id AND b.rule_id = p.rule_id AND b.group_value IS NOT DISTINCT FROM p.group_value
        JOIN compliance.rules r ON r.id = COALESCE(p.rule_id, b.rule_id)
        LEFT JOIN compliance.rule_versions v ON v.id = COALESCE(p.rule_version_id, b.rule_version_id)
        LEFT JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.group_by_attribute_code
        WHERE p_all_groups
           OR p.contributions IS NOT NULL
           OR COALESCE(p.error_message, b.error_message) IS NOT NULL
           OR (p.status IS DISTINCT FROM b.status
               AND EXISTS (SELECT 1 FROM cap_based cb WHERE cb.fund_id = COALESCE(p.fund_id, b.fund_id) AND cb.rule_id = COALESCE(p.rule_id, b.rule_id)));

        PERFORM compliance.cleanup_proforma(v_legs, v_runs);
        PERFORM set_config('golden_master.suppress_calc_enqueue', COALESCE(v_suppress, ''), TRUE);
    EXCEPTION WHEN OTHERS THEN
        PERFORM compliance.cleanup_proforma(v_legs, v_runs);
        PERFORM set_config('golden_master.suppress_calc_enqueue', COALESCE(v_suppress, ''), TRUE);
        RAISE;
    END;
END;
$function$;


-- ============================================================
-- 2. One run per rule over the funds it covers
-- ============================================================

CREATE OR REPLACE FUNCTION compliance.evaluate_rules_for_funds(
    p_rule_code character varying,
    p_as_of_date date,
    p_knowledge_date timestamp with time zone DEFAULT now(),
    p_source_scope character varying DEFAULT NULL,
    p_triggered_by uuid DEFAULT NULL,
    p_anchor_ids uuid[] DEFAULT NULL,
    p_scenario_code character varying DEFAULT NULL,
    p_ignore_enrollment boolean DEFAULT FALSE
) RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'compliance', 'pg_temp'
AS $$
DECLARE
    v_run uuid;
    v_client uuid;
    v_prev_ids text := current_setting('compliance.anchor_ids', TRUE);
    v_prev_client text := current_setting('compliance.client_id', TRUE);
BEGIN
    IF p_anchor_ids IS NULL OR cardinality(p_anchor_ids) = 0 THEN
        RETURN ARRAY[]::uuid[];
    END IF;

    IF COALESCE(p_ignore_enrollment, FALSE) THEN
        PERFORM set_config('compliance.test_all_funds', 'on', TRUE);
    END IF;

    -- One run scores every fund named: evaluate_rule reads the set from
    -- compliance.anchor_ids. The rule code is read for the funds' client.
    SELECT me.client_id INTO v_client FROM entity_instances.master_entities me WHERE me.id = p_anchor_ids[1];
    PERFORM set_config('compliance.anchor_ids', p_anchor_ids::text, TRUE);
    IF v_client IS NOT NULL THEN
        PERFORM set_config('compliance.client_id', v_client::text, TRUE);
    END IF;
    BEGIN
        v_run := compliance.evaluate_rule(
            p_rule_code, p_as_of_date, p_knowledge_date, p_source_scope,
            p_triggered_by, NULL, p_scenario_code
        );
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('compliance.anchor_ids', COALESCE(v_prev_ids, ''), TRUE);
        PERFORM set_config('compliance.client_id', COALESCE(v_prev_client, ''), TRUE);
        RAISE;
    END;
    PERFORM set_config('compliance.anchor_ids', COALESCE(v_prev_ids, ''), TRUE);
    PERFORM set_config('compliance.client_id', COALESCE(v_prev_client, ''), TRUE);
    RETURN ARRAY[v_run];
END;
$$;
COMMENT ON FUNCTION compliance.evaluate_rules_for_funds IS
    'Scores one rule for every fund id in one run. When p_ignore_enrollment is true, funds without a threshold are included. Used by deal scoring and deal capacity.';

-- ============================================================
-- 3. Scenario runs are not kept
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_compliance_runs_scenario_rule
    ON compliance.rule_evaluation_runs ((metadata->>'scenario_code'), rule_id)
    WHERE COALESCE(metadata->>'scenario_code', '') <> '';

-- Drop a scenario's earlier runs of the rules just scored, keeping the runs
-- named. A run younger than five minutes stays, so a score still being read
-- by another request is not taken from under it. Results go with their run.
CREATE OR REPLACE FUNCTION compliance.prune_scenario_runs(p_scenario VARCHAR, p_keep UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'compliance', 'pg_temp'
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    IF COALESCE(p_scenario, '') = '' OR p_keep IS NULL OR cardinality(p_keep) = 0 THEN
        RETURN 0;
    END IF;
    DELETE FROM compliance.rule_evaluation_runs r
    WHERE r.metadata->>'scenario_code' = p_scenario
      AND COALESCE(r.metadata->>'scenario_code', '') <> ''
      AND r.rule_id IN (SELECT k.rule_id FROM compliance.rule_evaluation_runs k WHERE k.id = ANY (p_keep))
      AND NOT (r.id = ANY (p_keep))
      AND r.started_at < now() - INTERVAL '5 minutes';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION compliance.prune_scenario_runs(VARCHAR, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.prune_scenario_runs(VARCHAR, UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION compliance.score_deal_funds(
    p_plans JSONB,
    p_as_of DATE,
    p_knowledge TIMESTAMPTZ,
    p_scenario VARCHAR,
    p_triggered_by UUID DEFAULT NULL
) RETURNS SETOF compliance.rule_evaluation_results
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_plan JSONB;
    v_runs UUID[];
    v_all UUID[] := '{}'::UUID[];
BEGIN
    PERFORM set_config('statement_timeout', '20000', true);
    IF p_plans IS NULL OR jsonb_typeof(p_plans) IS DISTINCT FROM 'array' THEN
        RETURN;
    END IF;

    PERFORM set_config('compliance.test_all_funds', 'on', TRUE);

    -- Each rule once, over the funds that have a limit for it.
    FOR v_plan IN SELECT value FROM jsonb_array_elements(p_plans) LOOP
        v_runs := compliance.evaluate_rules_for_funds(
            v_plan->>'ruleCode',
            p_as_of,
            p_knowledge,
            NULL,
            p_triggered_by,
            ARRAY(SELECT jsonb_array_elements_text(v_plan->'anchors')::UUID),
            p_scenario,
            TRUE
        );
        v_all := v_all || COALESCE(v_runs, '{}'::UUID[]);
    END LOOP;

    -- A deal is scored again on every edit. Only this score is kept.
    PERFORM compliance.prune_scenario_runs(p_scenario, v_all);

    RETURN QUERY
    SELECT * FROM compliance.rule_evaluation_results
    WHERE run_id = ANY (v_all);
END;
$$;

-- ============================================================
-- 4. The runs kept so far
-- ============================================================

-- guard: data-migration Deal scoring kept every run of every edit (26,685 runs and 127,308 results by 2026-11-27); only the latest of each scenario and rule is read.
DELETE FROM compliance.rule_evaluation_runs r
USING (
    SELECT id, row_number() OVER (PARTITION BY metadata->>'scenario_code', rule_id ORDER BY started_at DESC, id DESC) AS n
    FROM compliance.rule_evaluation_runs
    WHERE COALESCE(metadata->>'scenario_code', '') <> ''
) ranked
WHERE r.id = ranked.id AND ranked.n > 1;

NOTIFY pgrst, 'reload schema';
