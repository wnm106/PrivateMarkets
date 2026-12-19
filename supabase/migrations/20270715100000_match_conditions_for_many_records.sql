-- Rule conditions matched for a set of records at once.
--
-- Deal allocation's capacity call (compliance.deal_capacity_observations)
-- timed out about half the time on hosted: 6 to 9 s against the 8 s limit for
-- a signed-in call. Its plan review (Dec 18) found the biggest single piece
-- was the evaluator's BASE filter: each position of each fund was matched to
-- the rule's conditions on its own, one value read (winning_attribute_values,
-- with its own client lookup) per position, condition and subject. 13 funds
-- took ~1,100 such reads for ~1.7 s.
--
-- The matcher is still one interpreter (docs/GUARDRAILS.md rule 2). It now
-- takes a set of records:
--
-- * compliance.entities_matching_condition_set(ids, conditions, ...) returns
--   the ids that match, in the order given. A condition that compares one
--   attribute of each record (or of the records a relationship path reaches)
--   with a fixed value reads that attribute for every subject in one call.
--   Any other condition (an expression, or a compared attribute) is matched
--   record by record by compliance.entity_condition_matches, the body the
--   single-record matcher always had.
-- * compliance.entity_matches_condition_set(id, ...) is that set matcher for
--   one record, so population filters, the editor preview and accounting
--   maps get the same answer they always did.
-- * compliance.entities_matching_conditions(ids, version, applies_to, ...)
--   reads a rule version's conditions once; compliance.evaluate_rule filters
--   its base records with it.
--
-- Groups and logic are read exactly as before: conditions in a group fold left
-- to right in condition_order (AND unless the condition says OR), a missing
-- answer counts as no, any matching group matches, and no conditions match
-- everything.

-- One condition for one record: the body of the single-record matcher's loop.
CREATE OR REPLACE FUNCTION compliance.entity_condition_matches(p_entity_id uuid, p_cond compliance.rule_conditions, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_scope character varying DEFAULT 'GOLDEN'::character varying)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_actual TEXT;
    v_expected TEXT;
    v_cond_result BOOLEAN;
    v_attr_path JSONB;
    v_cmp_path JSONB;
    v_subjects UUID[];
    v_cmp_ids UUID[];
    v_subject UUID;
    v_cmp_id UUID;
BEGIN
    v_attr_path := COALESCE(p_cond.attribute_dimension->'relationship_path', '[]'::jsonb);
    v_cmp_path := COALESCE(p_cond.compare_dimension->'relationship_path', '[]'::jsonb);
    v_cond_result := FALSE;
    IF p_cond.left_expression IS NOT NULL OR p_cond.right_expression IS NOT NULL THEN
        v_cond_result := compliance.expression_condition_matches(
            p_entity_id, p_cond, v_attr_path, v_cmp_path, p_as_of_date, p_knowledge_date, p_source_scope
        );
    ELSE
        v_subjects := compliance.condition_subject_ids(p_entity_id, v_attr_path, p_as_of_date, p_knowledge_date);
        IF v_subjects IS NULL OR array_length(v_subjects, 1) IS NULL THEN
            v_cond_result := compliance.condition_null_subject_matches(p_entity_id, p_cond, v_attr_path, v_cmp_path, p_as_of_date, p_knowledge_date, p_source_scope);
        ELSE
            FOREACH v_subject IN ARRAY v_subjects LOOP
                v_actual := compliance.get_text_value_dim(v_subject, p_cond.attribute_code, p_as_of_date, p_knowledge_date, p_source_scope, p_cond.attribute_dimension);
                IF p_cond.compare_attribute_code IS NULL THEN
                    v_cond_result := compliance.evaluate_operator(v_actual, p_cond.operator, compliance.resolve_rhs(p_cond.value, NULL, p_as_of_date));
                ELSIF jsonb_typeof(v_cmp_path) IS DISTINCT FROM 'array' OR jsonb_array_length(v_cmp_path) = 0 OR v_cmp_path = v_attr_path THEN
                    v_expected := compliance.compared_value(p_cond.value, v_subject, p_cond.compare_attribute_code, p_as_of_date, p_knowledge_date, p_source_scope, p_cond.compare_dimension);
                    v_cond_result := compliance.evaluate_operator(v_actual, p_cond.operator, v_expected);
                ELSE
                    v_cmp_ids := compliance.condition_subject_ids(p_entity_id, v_cmp_path, p_as_of_date, p_knowledge_date);
                    IF v_cmp_ids IS NULL OR array_length(v_cmp_ids, 1) IS NULL THEN
                        v_cond_result := compliance.evaluate_operator(v_actual, p_cond.operator, NULL);
                    ELSE
                        FOREACH v_cmp_id IN ARRAY v_cmp_ids LOOP
                            v_expected := compliance.compared_value(p_cond.value, v_cmp_id, p_cond.compare_attribute_code, p_as_of_date, p_knowledge_date, p_source_scope, p_cond.compare_dimension);
                            IF compliance.evaluate_operator(v_actual, p_cond.operator, v_expected) THEN
                                v_cond_result := TRUE;
                                EXIT;
                            END IF;
                        END LOOP;
                    END IF;
                END IF;
                IF v_cond_result THEN EXIT; END IF;
            END LOOP;
        END IF;
    END IF;
    RETURN COALESCE(v_cond_result, FALSE);
END;
$function$;

-- One condition for many records: a yes or no for each, in the order given.
CREATE OR REPLACE FUNCTION compliance.condition_results(p_entity_ids uuid[], p_cond compliance.rule_conditions, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_scope character varying DEFAULT 'GOLDEN'::character varying)
 RETURNS boolean[]
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_attr_path JSONB := COALESCE(p_cond.attribute_dimension->'relationship_path', '[]'::jsonb);
    v_rhs TEXT;
    v_none BOOLEAN;
    v_dim RECORD;
    v_attribute_id UUID;
    v_out BOOLEAN[];
BEGIN
    IF p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 THEN
        RETURN '{}'::BOOLEAN[];
    END IF;

    -- An expression, or a value compared with another attribute: record by record.
    IF p_cond.left_expression IS NOT NULL OR p_cond.right_expression IS NOT NULL
       OR p_cond.compare_attribute_code IS NOT NULL THEN
        RETURN ARRAY(
            SELECT compliance.entity_condition_matches(e.id, p_cond, p_as_of_date, p_knowledge_date, p_source_scope)
            FROM unnest(p_entity_ids) WITH ORDINALITY AS e(id, ord)
            ORDER BY e.ord
        );
    END IF;

    -- An attribute compared with a fixed value. The value side, the dates the
    -- attribute is read at and what a record with no subject gets do not
    -- depend on the record: work them out once.
    v_rhs := compliance.resolve_rhs(p_cond.value, NULL, p_as_of_date);
    v_none := COALESCE(compliance.evaluate_operator(NULL, p_cond.operator, v_rhs), FALSE);
    SELECT * INTO v_dim FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_cond.attribute_dimension);
    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_cond.attribute_code;

    WITH records AS (
        SELECT e.id, e.ord,
               CASE WHEN jsonb_typeof(v_attr_path) IS DISTINCT FROM 'array' OR jsonb_array_length(v_attr_path) = 0
                    THEN ARRAY[e.id]
                    ELSE compliance.condition_subject_ids(e.id, v_attr_path, p_as_of_date, p_knowledge_date)
               END AS subjects
        FROM unnest(p_entity_ids) WITH ORDINALITY AS e(id, ord)
    ),
    pairs AS (
        SELECT r.ord, s.subject
        FROM records r
        CROSS JOIN LATERAL unnest(r.subjects) AS s(subject)
    ),
    subject_ids AS (
        SELECT array_agg(DISTINCT p.subject) AS ids FROM pairs p WHERE p.subject IS NOT NULL
    ),
    golden AS (
        SELECT w.entity_id, w.golden_value
        FROM subject_ids si
        CROSS JOIN LATERAL golden_master.winning_attribute_values(
            si.ids, ARRAY[v_attribute_id], v_dim.o_as_of, v_dim.o_knowledge, false) w
        WHERE v_attribute_id IS NOT NULL
          AND (v_dim.o_source IS NULL OR v_dim.o_source = 'GOLDEN')
    ),
    answers AS (
        SELECT p.ord,
               bool_or(COALESCE(compliance.evaluate_operator(
                   CASE WHEN v_dim.o_source IS NULL OR v_dim.o_source = 'GOLDEN' THEN g.golden_value
                        ELSE compliance.get_text_value(p.subject, p_cond.attribute_code, v_dim.o_as_of, v_dim.o_knowledge, v_dim.o_source)
                   END,
                   p_cond.operator, v_rhs), FALSE)) AS matched
        FROM pairs p
        LEFT JOIN golden g ON g.entity_id = p.subject
        GROUP BY p.ord
    )
    SELECT array_agg(COALESCE(a.matched, v_none) ORDER BY r.ord) INTO v_out
    FROM records r
    LEFT JOIN answers a ON a.ord = r.ord;
    RETURN v_out;
END;
$function$;

-- The matcher: which of the records match the conditions, in the order given.
CREATE OR REPLACE FUNCTION compliance.entities_matching_condition_set(p_entity_ids uuid[], p_conditions compliance.rule_conditions[], p_applies_to character varying, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_scope character varying DEFAULT 'GOLDEN'::character varying)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_group RECORD;
    v_cond compliance.rule_conditions;
    v_group_match BOOLEAN[];
    v_cond_match BOOLEAN[];
    v_any BOOLEAN[];
    v_has_conditions BOOLEAN := FALSE;
BEGIN
    IF p_entity_ids IS NULL OR cardinality(p_entity_ids) = 0 THEN
        RETURN '{}'::UUID[];
    END IF;
    v_any := array_fill(FALSE, ARRAY[cardinality(p_entity_ids)]);

    FOR v_group IN
        SELECT DISTINCT c.condition_group FROM unnest(p_conditions) AS c
        WHERE c.applies_to = p_applies_to
    LOOP
        v_has_conditions := TRUE;
        v_group_match := NULL;
        FOR v_cond IN
            SELECT c.* FROM unnest(p_conditions) AS c
            WHERE c.applies_to = p_applies_to
              AND c.condition_group = v_group.condition_group
            ORDER BY c.condition_order
        LOOP
            v_cond_match := compliance.condition_results(p_entity_ids, v_cond, p_as_of_date, p_knowledge_date, p_source_scope);
            IF v_group_match IS NULL THEN
                v_group_match := v_cond_match;
            ELSIF v_cond.logic_operator = 'OR' THEN
                v_group_match := ARRAY(SELECT z.g OR z.c FROM unnest(v_group_match, v_cond_match) WITH ORDINALITY AS z(g, c, ord) ORDER BY z.ord);
            ELSE
                v_group_match := ARRAY(SELECT z.g AND z.c FROM unnest(v_group_match, v_cond_match) WITH ORDINALITY AS z(g, c, ord) ORDER BY z.ord);
            END IF;
        END LOOP;
        v_any := ARRAY(SELECT z.a OR z.g FROM unnest(v_any, v_group_match) WITH ORDINALITY AS z(a, g, ord) ORDER BY z.ord);
    END LOOP;

    IF NOT v_has_conditions THEN
        RETURN p_entity_ids;
    END IF;
    RETURN ARRAY(
        SELECT z.id FROM unnest(p_entity_ids, v_any) WITH ORDINALITY AS z(id, matched, ord)
        WHERE z.matched
        ORDER BY z.ord
    );
END;
$function$;

COMMENT ON FUNCTION compliance.entities_matching_condition_set(uuid[], compliance.rule_conditions[], character varying, date, timestamp with time zone, character varying) IS
'The one condition matcher (docs/GUARDRAILS.md rule 2): the records among p_entity_ids, in order, that match the conditions. A condition comparing an attribute with a fixed value reads it for every record at once.';

-- One record: the same matcher.
CREATE OR REPLACE FUNCTION compliance.entity_matches_condition_set(p_entity_id uuid, p_conditions compliance.rule_conditions[], p_applies_to character varying, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_scope character varying DEFAULT 'GOLDEN'::character varying)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
    SELECT cardinality(compliance.entities_matching_condition_set(
        ARRAY[p_entity_id], p_conditions, p_applies_to, p_as_of_date, p_knowledge_date, p_source_scope)) > 0;
$function$;

-- A rule version's conditions, read once, for many records.
CREATE OR REPLACE FUNCTION compliance.entities_matching_conditions(p_entity_ids uuid[], p_rule_version_id uuid, p_applies_to character varying, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_scope character varying DEFAULT 'GOLDEN'::character varying)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
AS $function$
    SELECT compliance.entities_matching_condition_set(
        p_entity_ids,
        ARRAY(
            SELECT c FROM compliance.rule_conditions c
            WHERE c.rule_version_id = p_rule_version_id AND c.applies_to = p_applies_to
            ORDER BY c.condition_group, c.condition_order
        ),
        p_applies_to, p_as_of_date, p_knowledge_date, p_source_scope
    );
$function$;

REVOKE ALL ON FUNCTION compliance.entity_condition_matches(uuid, compliance.rule_conditions, date, timestamp with time zone, character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.entity_condition_matches(uuid, compliance.rule_conditions, date, timestamp with time zone, character varying) TO authenticated, service_role;
REVOKE ALL ON FUNCTION compliance.condition_results(uuid[], compliance.rule_conditions, date, timestamp with time zone, character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.condition_results(uuid[], compliance.rule_conditions, date, timestamp with time zone, character varying) TO authenticated, service_role;
REVOKE ALL ON FUNCTION compliance.entities_matching_condition_set(uuid[], compliance.rule_conditions[], character varying, date, timestamp with time zone, character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.entities_matching_condition_set(uuid[], compliance.rule_conditions[], character varying, date, timestamp with time zone, character varying) TO authenticated, service_role;
REVOKE ALL ON FUNCTION compliance.entities_matching_conditions(uuid[], uuid, character varying, date, timestamp with time zone, character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.entities_matching_conditions(uuid[], uuid, character varying, date, timestamp with time zone, character varying) TO authenticated, service_role;


-- The evaluator filters a run's base records with the set matcher. Only the
-- BASE filter changes; the body is otherwise 20261218100000's.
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
                    -- The conditions are matched for every base record at once.
                    SELECT array_agg(m.eid ORDER BY m.ord) INTO v_eligible_base_ids
                    FROM unnest(compliance.entities_matching_conditions(v_base_ids, v_version.id, 'BASE', p_as_of_date, p_knowledge_date, v_source_scope))
                         WITH ORDINALITY AS m(eid, ord)
                    WHERE (NOT v_strict OR compliance.scenario_strict_include(m.eid, p_scenario_code, p_as_of_date, p_knowledge_date, v_source_scope));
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

-- Deal capacity: what each leg added is read for all the layer's legs at
-- once, not one leg and one attribute per call (about 640 reads for 13 funds).
-- The body is otherwise 20261127100000's.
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
                    -- Each leg's numerator and denominator values, read for
                    -- every leg in the layer at once.
                    LEFT JOIN (
                        SELECT g.entity_id, g.val
                        FROM compliance.get_numeric_values(v_layer_legs, v_version.numerator_attribute_code, p_as_of_date, p_knowledge_date, 'GOLDEN') g
                    ) nv ON nv.entity_id = leg.id
                    LEFT JOIN (
                        SELECT g.entity_id, g.val
                        FROM compliance.get_numeric_values(v_layer_legs, v_version.denominator_attribute_code, p_as_of_date, p_knowledge_date, 'GOLDEN') g
                        WHERE v_version.denominator_attribute_code IS NOT NULL
                    ) dv ON dv.entity_id = leg.id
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

-- A probe or pro forma position's values are written without the golden
-- preference decision. They are the only values of a record that lives only
-- inside the call, each written as its own golden source, so nothing competes
-- with them; the decision, its sibling stamping and the gate hold sync cost
-- ~3 ms a row (about a third of the capacity call's writes). Reads do not use
-- the stamp: winning_attribute_values picks by precedence. The body is
-- otherwise the live one.
CREATE OR REPLACE FUNCTION compliance.materialize_proforma_legs(p_anchor_entity_id uuid, p_legs jsonb, p_scenario_code character varying, p_as_of_date date, p_knowledge_date timestamp with time zone)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_resolving TEXT := current_setting('golden_master.resolving', TRUE);
    v_ids UUID[] := '{}'::UUID[];
    v_client UUID;
    v_source UUID;
    v_template UUID;
    v_fund_rel TEXT;
    v_sec_rel TEXT;
    v_tranche_rel TEXT;
    v_leg JSONB;
    v_security UUID;
    v_security_code TEXT;
    v_tranche UUID;
    v_unfunded BOOLEAN;
    v_domain TEXT;
    v_par NUMERIC;
    v_position UUID;
    v_code TEXT;
    v_attr JSONB;
    v_key TEXT;
    v_text TEXT;
    v_amount_code TEXT;
    v_divide_by TEXT;
    v_unit NUMERIC;
BEGIN
    IF p_legs IS NULL OR jsonb_typeof(p_legs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_legs) = 0 THEN
        RETURN v_ids;
    END IF;

    SELECT client_id INTO v_client
    FROM entity_instances.master_entities
    WHERE id = p_anchor_entity_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown anchor %', p_anchor_entity_id;
    END IF;

    SELECT id INTO v_source
    FROM entity_instances.source_registry
    WHERE source_code = 'INTERNAL'
    ORDER BY precedence_rank
    LIMIT 1;
    IF v_source IS NULL THEN
        SELECT id INTO v_source
        FROM entity_instances.source_registry
        WHERE source_code = 'MANUAL'
        LIMIT 1;
    END IF;
    IF v_source IS NULL THEN
        RAISE EXCEPTION 'No INTERNAL or MANUAL source is registered';
    END IF;

    SELECT id INTO v_template
    FROM metadata_register.domain_templates
    WHERE template_code = 'POSITION_STANDARD'
    LIMIT 1;

    SELECT relationship_name INTO v_fund_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_FUND';
    SELECT relationship_name INTO v_sec_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_SECURITY';
    SELECT relationship_name INTO v_tranche_rel
    FROM metadata_register.relationship_types
    WHERE relationship_code = 'POSITION_TRANCHE';
    IF v_fund_rel IS NULL OR v_sec_rel IS NULL THEN
        RAISE EXCEPTION 'POSITION_FUND and POSITION_SECURITY relationship types are required';
    END IF;

    -- A hypothetical position is known as of the pro forma's Knowledge date, so
    -- the evaluation at that date sees it. The row guards stamp a signed-in
    -- write as known now, which is later than that date; this function is a
    -- trusted writer for the inserts below and clears the mark when it is done.
    PERFORM set_config('golden_master.trusted_writer', 'on', TRUE);
    -- The rows below live only inside the caller's transaction and are deleted
    -- before it ends. They are the only values of a new record, written as their
    -- own golden source, so no other source competes for them: the preference
    -- decision and its sibling stamping are skipped, as they are while the
    -- engine stamps rows itself.
    PERFORM set_config('golden_master.resolving', '1', TRUE);
    BEGIN
        FOR v_leg IN SELECT value FROM jsonb_array_elements(p_legs) LOOP
            v_par := NULLIF(COALESCE(v_leg->>'par', v_leg->>'amount'), '')::NUMERIC;
            IF v_par IS NULL OR v_par = 0 THEN
                RAISE EXCEPTION 'Each proforma leg needs a non-zero par. Positive par is a buy and negative par is a sell.';
            END IF;
            v_unfunded := lower(COALESCE(v_leg->>'unfunded', 'false')) IN ('true', 't', '1', 'yes');

            v_security := NULL;
            v_security_code := NULLIF(COALESCE(v_leg->>'security_code', v_leg->>'securityCode'), '');
            IF NULLIF(COALESCE(v_leg->>'security_id', v_leg->>'securityId'), '') IS NOT NULL THEN
                v_security := NULLIF(COALESCE(v_leg->>'security_id', v_leg->>'securityId'), '')::UUID;
                -- Only the fund's own client's securities: an id from another client is unknown here.
                SELECT entity_code, domain_code INTO v_security_code, v_domain
                FROM entity_instances.master_entities
                WHERE id = v_security AND client_id = v_client;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Unknown security %', v_security;
                END IF;
            ELSIF v_security_code IS NOT NULL THEN
                -- A code names a record within one client. Read it in the fund's client.
                SELECT id, domain_code INTO v_security, v_domain
                FROM entity_instances.master_entities
                WHERE entity_code = v_security_code AND client_id = v_client;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Unknown security %', v_security_code;
                END IF;
            ELSE
                RAISE EXCEPTION 'Each proforma leg needs a security id or security code';
            END IF;
            IF v_domain IS DISTINCT FROM 'SECURITY' THEN
                RAISE EXCEPTION 'Proforma legs reference a security. % is a %', COALESCE(v_security_code, v_security::TEXT), v_domain;
            END IF;

            v_tranche := NULLIF(COALESCE(v_leg->>'tranche_id', v_leg->>'trancheId'), '')::UUID;
            IF v_tranche IS NOT NULL AND v_tranche_rel IS NULL THEN
                RAISE EXCEPTION 'A leg names a tranche, but the POSITION_TRANCHE relationship type is not registered';
            END IF;

            v_code := 'PF-' || replace(gen_random_uuid()::TEXT, '-', '');
            INSERT INTO entity_instances.master_entities (
                entity_code, domain_code, template_id, entity_name, description, client_id, metadata
            ) VALUES (
                v_code, 'POSITION', v_template,
                CASE WHEN v_par > 0 THEN 'Proforma buy ' ELSE 'Proforma sell ' END || COALESCE(v_security_code, v_code),
                'Ephemeral proforma position',
                v_client,
                jsonb_build_object('proforma', TRUE, 'scenario_code', p_scenario_code)
            ) RETURNING id INTO v_position;
            v_ids := v_ids || v_position;

            INSERT INTO entity_instances.entity_relationships (
                parent_entity_id, child_entity_id, relationship_type, relationship_code,
                is_primary, valid_from, valid_to, system_from, system_to, metadata
            ) VALUES
                (v_position, p_anchor_entity_id, v_fund_rel, 'POSITION_FUND', TRUE,
                 p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                 TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB),
                (v_position, v_security, v_sec_rel, 'POSITION_SECURITY', TRUE,
                 p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                 TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB);
            IF v_tranche IS NOT NULL THEN
                INSERT INTO entity_instances.entity_relationships (
                    parent_entity_id, child_entity_id, relationship_type, relationship_code,
                    is_primary, valid_from, valid_to, system_from, system_to, metadata
                ) VALUES
                    (v_position, v_tranche, v_tranche_rel, 'POSITION_TRANCHE', TRUE,
                     p_as_of_date, DATE '9999-12-31', p_knowledge_date - INTERVAL '1 second',
                     TIMESTAMPTZ '9999-12-31 23:59:59+00', '{"proforma":true}'::JSONB);
            END IF;

            v_attr := v_leg->'attributes';
            IF v_attr IS NOT NULL AND jsonb_typeof(v_attr) = 'object' THEN
                FOR v_key, v_text IN
                    SELECT key, CASE jsonb_typeof(value)
                        WHEN 'string' THEN value #>> '{}'
                        WHEN 'number' THEN value #>> '{}'
                        WHEN 'boolean' THEN value #>> '{}'
                        ELSE NULL
                    END
                    FROM jsonb_each(v_attr)
                LOOP
                    IF v_text IS NULL THEN
                        CONTINUE;
                    END IF;
                    IF v_key IN (
                        'POSITION_IS_HYPOTHETICAL', 'POSITION_SCENARIO_CODE', 'FUNDED_PAR_AMOUNT',
                        'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE', 'POSITION_ALLOCATION_ROLE'
                    ) THEN
                        CONTINUE;
                    END IF;
                    IF NOT compliance.write_proforma_value(
                        v_position, v_key, v_text, p_as_of_date, p_knowledge_date, v_source) THEN
                        RAISE EXCEPTION 'Attribute % is not registered', v_key;
                    END IF;
                END LOOP;
            END IF;

            IF NOT compliance.write_proforma_value(v_position, 'POSITION_IS_HYPOTHETICAL', 'true', p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute POSITION_IS_HYPOTHETICAL is not registered';
            END IF;
            IF NOT compliance.write_proforma_value(v_position, 'POSITION_SCENARIO_CODE', p_scenario_code, p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute POSITION_SCENARIO_CODE is not registered';
            END IF;
            -- An unfunded commitment is exposure (market value) but not funded par,
            -- the same split the allocation writes for a revolver or delayed draw.
            IF v_unfunded THEN
                IF NOT compliance.write_proforma_value(v_position, 'UNFUNDED_COMMITMENT_AMOUNT', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source) THEN
                    RAISE EXCEPTION 'Attribute UNFUNDED_COMMITMENT_AMOUNT is not registered';
                END IF;
            ELSIF NOT compliance.write_proforma_value(v_position, 'FUNDED_PAR_AMOUNT', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source) THEN
                RAISE EXCEPTION 'Attribute FUNDED_PAR_AMOUNT is not registered';
            END IF;
            PERFORM compliance.write_proforma_value(v_position, 'MARKET_VALUE', v_par::TEXT, p_as_of_date, p_knowledge_date, v_source);
            -- The position attributes marked as holding a buy's amount
            -- (attribute_register.metadata.proforma_amount) take the leg's par,
            -- or the par in units of the security's divide_by attribute, so a
            -- rule that sums one of them sees the buy. A value the leg gave the
            -- attribute is kept.
            FOR v_amount_code, v_divide_by IN
                SELECT ar.attribute_code,
                       CASE WHEN jsonb_typeof(ar.metadata->'proforma_amount') = 'object'
                            THEN NULLIF(ar.metadata->'proforma_amount'->>'divide_by', '') END
                FROM metadata_register.attribute_register ar
                WHERE ar.domain_code = 'POSITION'
                  AND (ar.metadata->>'proforma_amount' = 'true' OR jsonb_typeof(ar.metadata->'proforma_amount') = 'object')
                  AND (ar.client_id IS NULL OR ar.client_id = v_client)
                  AND ar.attribute_code NOT IN ('FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE')
                  AND NULLIF(v_attr ->> ar.attribute_code, '') IS NULL
            LOOP
                IF v_divide_by IS NULL THEN
                    PERFORM compliance.write_proforma_value(v_position, v_amount_code, v_par::TEXT, p_as_of_date, p_knowledge_date, v_source);
                ELSE
                    SELECT g.val INTO v_unit
                    FROM compliance.get_numeric_values(ARRAY[v_security], v_divide_by, p_as_of_date, p_knowledge_date, 'GOLDEN') g
                    LIMIT 1;
                    IF COALESCE(v_unit, 0) <> 0 THEN
                        PERFORM compliance.write_proforma_value(v_position, v_amount_code, (v_par / v_unit)::TEXT, p_as_of_date, p_knowledge_date, v_source);
                    END IF;
                END IF;
            END LOOP;
            PERFORM compliance.write_proforma_value(v_position, 'POSITION_ALLOCATION_ROLE', 'PROPOSAL', p_as_of_date, p_knowledge_date, v_source);
        END LOOP;
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('golden_master.trusted_writer', '', TRUE);
        PERFORM set_config('golden_master.resolving', COALESCE(v_resolving, ''), TRUE);
        PERFORM compliance.cleanup_proforma(v_ids, NULL);
        RAISE;
    END;

    PERFORM set_config('golden_master.trusted_writer', '', TRUE);
    PERFORM set_config('golden_master.resolving', COALESCE(v_resolving, ''), TRUE);
    RETURN v_ids;
END;
$function$;
