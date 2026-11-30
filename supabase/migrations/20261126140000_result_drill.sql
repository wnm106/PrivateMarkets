-- Drill into a compliance result: what contributes to it.
--
-- One explanation serves every rule. A simple rule (an attribute summed over
-- the records that match, over a denominator) explains as one line and its
-- records. A rule built from amounts (an overcollateralization test: performing
-- par, plus defaulted carry, less the excess CCC haircut, less discount
-- haircuts, plus cash, over the notes' par, against a trigger read from a note
-- class) explains as a statement: each amount as the evaluator scored it, with
-- the records behind it, the working of any excess over a cap, the limit and
-- where it came from, and the cushion before the test fails.
--
-- Nothing here scores anything again in its own way.
--   * Each amount's total is the one stored on the result (detail.terms).
--   * Which records an amount reads is compliance.clo_term_ids, as in the
--     evaluator.
--   * The excess over a cap and the weighted average move out of
--     compliance.eval_clo_term into compliance.excess_over_pct_parts and
--     compliance.wavg_term_rows. The evaluator now calls them, so the drill
--     and the score are the same arithmetic.
--   * A simple rule's records are compliance.result_contributor_values.
--   * compliance.measure_line_contributors now reads compliance.result_line_records.
--
-- How a drill is laid out is the rule's to say: metadata.drill_layout on the
-- version or the rule (SUMMARY or REPORT). Without it, a rule with more than
-- two amounts, or with an excess over a cap, is a REPORT.

-- ---------------------------------------------------------------------------
-- The working of an excess over a percentage cap.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.excess_over_pct_parts(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR,
    p_ids UUID[] DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_attr TEXT := p_term ->> 'attribute';
    v_ids UUID[];
    v_total_ids UUID[];
    v_pct NUMERIC;
    v_sum_where NUMERIC;
    v_sum_total NUMERIC;
    v_before NUMERIC;
    v_excess NUMERIC;
    v_avg_price NUMERIC;
    v_factor NUMERIC;
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := COALESCE(p_ids, compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code));

    IF p_term ? 'pct' THEN
        v_pct := (p_term ->> 'pct')::NUMERIC;
    ELSE
        v_pct := compliance.eval_clo_term(p_anchor_id, p_term -> 'pct_term',
                                          p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code);
    END IF;
    IF v_pct IS NULL THEN
        RETURN jsonb_build_object(
            'pct', NULL,
            'pct_from', CASE WHEN p_term ? 'pct' THEN 'FIXED' ELSE 'ATTRIBUTE' END,
            'pct_attribute', p_term -> 'pct_term' ->> 'attribute',
            'excess', NULL);
    END IF;

    v_total_ids := compliance.clo_term_ids(
        p_anchor_id,
        COALESCE(p_term -> 'total_path', p_term -> 'path'),
        p_term -> 'total_where',
        p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code
    );

    SELECT COALESCE(SUM(g.val), 0) INTO v_sum_where
    FROM compliance.get_numeric_values(v_ids, v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g;
    SELECT COALESCE(SUM(g.val), 0) INTO v_sum_total
    FROM compliance.get_numeric_values(v_total_ids, v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g;

    v_before := GREATEST(v_sum_where - (v_pct / 100.0) * v_sum_total, 0);
    v_excess := v_before;

    IF v_excess > 0 AND p_term ? 'price_attribute' AND v_sum_where > 0 THEN
        SELECT SUM(w.val * p.val) / NULLIF(SUM(w.val), 0) INTO v_avg_price
        FROM compliance.get_numeric_values(v_ids, v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) w
        JOIN compliance.get_numeric_values(v_ids, p_term ->> 'price_attribute', p_as_of_date, p_knowledge_date, p_source_scope) p
          ON p.entity_id = w.entity_id;
        IF v_avg_price IS NOT NULL THEN
            v_factor := GREATEST(1 - v_avg_price / 100.0, 0);
            v_excess := v_excess * v_factor;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'pct', v_pct,
        'pct_from', CASE WHEN p_term ? 'pct' THEN 'FIXED' ELSE 'ATTRIBUTE' END,
        'pct_attribute', p_term -> 'pct_term' ->> 'attribute',
        'bucket', v_sum_where,
        'bucket_count', COALESCE(array_length(v_ids, 1), 0),
        'total', v_sum_total,
        'total_count', COALESCE(array_length(v_total_ids, 1), 0),
        'allowed', (v_pct / 100.0) * v_sum_total,
        'excess_before_price', v_before,
        'price_attribute', p_term ->> 'price_attribute',
        'avg_price', v_avg_price,
        'price_factor', v_factor,
        'excess', v_excess);
END;
$$;

COMMENT ON FUNCTION compliance.excess_over_pct_parts IS
    'The working of an EXCESS_OVER_PCT amount: the bucket, the total it is measured against, the cap, what the cap allows, the excess, and the market value adjustment. compliance.eval_clo_term returns its excess.';
GRANT EXECUTE ON FUNCTION compliance.excess_over_pct_parts(UUID, JSONB, DATE, TIMESTAMPTZ, VARCHAR, VARCHAR, UUID[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The records of a weighted average: each weight and the value it weights.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.wavg_term_rows(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR,
    p_ids UUID[] DEFAULT NULL
) RETURNS TABLE (entity_id UUID, subject_id UUID, weight NUMERIC, value NUMERIC)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_attr TEXT := p_term ->> 'attribute';
    v_ids UUID[];
    v_weights JSONB;
    v_subject_of JSONB := '{}'::JSONB;
    v_subject_vals JSONB;
    v_base UUID;
    v_walked UUID[];
    v_subject UUID;
    v_w NUMERIC;
    v_v NUMERIC;
    v_text TEXT;
    v_subjects UUID[];
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := COALESCE(p_ids, compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code));
    IF array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    SELECT COALESCE(jsonb_object_agg(g.entity_id::TEXT, g.val), '{}'::JSONB) INTO v_weights
    FROM compliance.get_numeric_values(v_ids, p_term ->> 'weight_attribute', p_as_of_date, p_knowledge_date, p_source_scope) g
    WHERE g.val IS NOT NULL;

    -- Which entity holds the value for each weighted entity.
    FOR v_base IN SELECT unnest(v_ids) LOOP
        IF p_term ? 'value_path' AND jsonb_array_length(p_term -> 'value_path') > 0 THEN
            v_walked := compliance.walk_path_flexible(ARRAY[v_base], p_term -> 'value_path', p_as_of_date, p_knowledge_date);
            v_subject := CASE WHEN array_length(v_walked, 1) IS NULL THEN NULL ELSE v_walked[1] END;
        ELSE
            v_subject := v_base;
        END IF;
        IF v_subject IS NOT NULL THEN
            v_subject_of := v_subject_of || jsonb_build_object(v_base::TEXT, v_subject::TEXT);
        END IF;
    END LOOP;

    IF upper(COALESCE(p_term ->> 'transform', '')) <> 'YEARS_TO_DATE' THEN
        SELECT array_agg(DISTINCT t.x::UUID) INTO v_subjects
        FROM jsonb_each_text(v_subject_of) AS t(k, x);
        SELECT COALESCE(jsonb_object_agg(g.entity_id::TEXT, g.val), '{}'::JSONB) INTO v_subject_vals
        FROM compliance.get_numeric_values(COALESCE(v_subjects, '{}'::UUID[]), v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g
        WHERE g.val IS NOT NULL;
    END IF;

    FOR v_base IN SELECT unnest(v_ids) LOOP
        v_w := NULLIF(v_weights ->> v_base::TEXT, '')::NUMERIC;
        v_subject := NULLIF(v_subject_of ->> v_base::TEXT, '')::UUID;
        IF v_w IS NULL OR v_subject IS NULL THEN
            CONTINUE;
        END IF;

        v_v := NULL;
        IF upper(COALESCE(p_term ->> 'transform', '')) = 'YEARS_TO_DATE' THEN
            v_text := compliance.get_text_value(v_subject, v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source);
            IF v_text IS NOT NULL THEN
                BEGIN
                    v_v := GREATEST((v_text::DATE - p_as_of_date)::NUMERIC / 365.25, 0);
                EXCEPTION WHEN OTHERS THEN
                    v_v := NULL;
                END;
            END IF;
        ELSE
            v_v := NULLIF(v_subject_vals ->> v_subject::TEXT, '')::NUMERIC;
        END IF;

        IF v_v IS NULL THEN
            CONTINUE;
        END IF;
        entity_id := v_base;
        subject_id := v_subject;
        weight := v_w;
        value := v_v;
        RETURN NEXT;
    END LOOP;
END;
$$;

COMMENT ON FUNCTION compliance.wavg_term_rows IS
    'Each record a WAVG amount weights: its weight and the value it weights, read from the record the value path reaches. compliance.eval_clo_term averages these rows.';
GRANT EXECUTE ON FUNCTION compliance.wavg_term_rows(UUID, JSONB, DATE, TIMESTAMPTZ, VARCHAR, VARCHAR, UUID[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The evaluator's amounts, now reading the two helpers above.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.eval_clo_term(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR
) RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_kind TEXT := upper(COALESCE(p_term ->> 'kind', 'SUM'));
    v_attr TEXT := p_term ->> 'attribute';
    v_ids UUID[];
    v_values NUMERIC[];
    v_w_sum NUMERIC;
    v_wv_sum NUMERIC;
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code);

    IF v_kind IN ('SUM', 'COUNT', 'MIN', 'MAX', 'AVG', 'VALUE') THEN
        IF array_length(v_ids, 1) IS NULL THEN
            RETURN CASE WHEN v_kind IN ('SUM', 'COUNT') THEN 0 ELSE NULL END;
        END IF;
        IF jsonb_typeof(p_term -> 'expression') = 'object' THEN
            -- A formula amount: evaluate it on each record, then aggregate the results.
            SELECT array_agg(x.val) INTO v_values
            FROM (
                SELECT CASE WHEN r.t ~ '^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$' THEN r.t::NUMERIC END AS val
                FROM unnest(v_ids) AS e
                CROSS JOIN LATERAL (
                    SELECT compliance.eval_operand(e, p_term -> 'expression', p_as_of_date, p_knowledge_date, p_source_scope, '{}'::JSONB) AS t
                ) AS r
            ) x
            WHERE x.val IS NOT NULL;
        ELSE
            SELECT array_agg(g.val) INTO v_values
            FROM compliance.get_numeric_values(v_ids, v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g
            WHERE g.val IS NOT NULL;
        END IF;
        IF v_values IS NULL OR array_length(v_values, 1) IS NULL THEN
            RETURN CASE WHEN v_kind IN ('SUM', 'COUNT') THEN 0 ELSE NULL END;
        END IF;
        RETURN compliance.apply_aggregation(v_kind, v_values);

    ELSIF v_kind = 'EXCESS_OVER_PCT' THEN
        RETURN (compliance.excess_over_pct_parts(p_anchor_id, p_term, p_as_of_date, p_knowledge_date,
                                                 p_source_scope, p_scenario_code, v_ids) ->> 'excess')::NUMERIC;

    ELSIF v_kind = 'WAVG' THEN
        IF array_length(v_ids, 1) IS NULL THEN
            RETURN NULL;
        END IF;
        SELECT SUM(w.weight), SUM(w.weight * w.value) INTO v_w_sum, v_wv_sum
        FROM compliance.wavg_term_rows(p_anchor_id, p_term, p_as_of_date, p_knowledge_date,
                                       p_source_scope, p_scenario_code, v_ids) AS w;
        IF COALESCE(v_w_sum, 0) = 0 THEN
            RETURN NULL;
        END IF;
        RETURN v_wv_sum / v_w_sum;
    END IF;

    RAISE EXCEPTION 'Unknown composite term kind: %', v_kind;
END;
$$;

COMMENT ON FUNCTION compliance.eval_clo_term IS
    'Evaluates one term of a composite compliance rule for one anchor: a sum or other aggregate, a par-weighted average (compliance.wavg_term_rows), or an excess over a percentage cap (compliance.excess_over_pct_parts). The term dimension sets where and when its attribute is read.';

-- ---------------------------------------------------------------------------
-- The records behind one amount of a stored result.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.result_line_records(p_result_id UUID, p_side TEXT, p_line_order INTEGER)
RETURNS TABLE (
    entity_id UUID,
    subject_id UUID,
    attribute_code TEXT,
    value NUMERIC,
    weight NUMERIC,
    contribution NUMERIC
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_temp'
AS $$
#variable_conflict use_column
DECLARE
    r compliance.rule_evaluation_results;
    v_version compliance.rule_versions;
    v_side TEXT := upper(p_side);
    v_pos INTEGER;
    v_term JSONB;
    v_kind TEXT;
    v_sign NUMERIC;
    v_ids UUID[];
    v_rd RECORD;
    v_total_weight NUMERIC;
    v_scenario TEXT;
BEGIN
    -- A result is readable by whoever can read the record it was scored for.
    SELECT * INTO r FROM compliance.rule_evaluation_results res WHERE res.id = p_result_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Result not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(r.anchor_entity_id, 'READ');
    END IF;
    SELECT * INTO v_version FROM compliance.rule_versions v WHERE v.id = r.rule_version_id;
    v_scenario := compliance.result_scenario(r.run_id);

    IF NOT EXISTS (SELECT 1 FROM compliance.rule_measure_lines l WHERE l.rule_version_id = r.rule_version_id) THEN
        -- A simple rule: its records are the ones the result stored.
        IF v_side <> 'NUMERATOR' THEN
            RETURN;
        END IF;
        RETURN QUERY
        SELECT c.entity_id, c.entity_id, v_version.numerator_attribute_code::TEXT, c.numerator_value, NULL::NUMERIC, c.numerator_value
        FROM compliance.result_contributor_values(p_result_id) AS c;
        RETURN;
    END IF;

    -- measure_line_terms lists a side's lines in line order.
    SELECT count(*)::INTEGER INTO v_pos
    FROM compliance.rule_measure_lines l
    WHERE l.rule_version_id = r.rule_version_id AND l.side = v_side AND l.line_order < p_line_order;
    v_term := compliance.measure_line_terms(r.rule_version_id, v_side) -> v_pos;
    IF v_term IS NULL THEN
        RETURN;
    END IF;
    v_kind := upper(COALESCE(v_term ->> 'kind', 'SUM'));
    v_sign := COALESCE((v_term ->> 'sign')::NUMERIC, 1);

    v_ids := compliance.clo_term_ids(r.anchor_entity_id, v_term -> 'path', v_term -> 'where',
                                     r.as_of_date, r.knowledge_date, r.source_scope, v_scenario);
    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;
    SELECT * INTO v_rd FROM compliance.resolve_dimension(r.as_of_date, r.knowledge_date, r.source_scope, v_term -> 'dimension');

    IF v_kind = 'WAVG' THEN
        -- Each record's part of the average is its weight times its value, over all the weight.
        SELECT SUM(w.weight) INTO v_total_weight
        FROM compliance.wavg_term_rows(r.anchor_entity_id, v_term, r.as_of_date, r.knowledge_date, r.source_scope, v_scenario, v_ids) AS w;
        RETURN QUERY
        SELECT w.entity_id, w.subject_id, (v_term ->> 'attribute')::TEXT, w.value, w.weight,
               CASE WHEN COALESCE(v_total_weight, 0) = 0 THEN NULL ELSE w.weight * w.value / v_total_weight END
        FROM compliance.wavg_term_rows(r.anchor_entity_id, v_term, r.as_of_date, r.knowledge_date, r.source_scope, v_scenario, v_ids) AS w;
        RETURN;
    END IF;

    IF jsonb_typeof(v_term -> 'expression') = 'object' THEN
        RETURN QUERY
        SELECT q.id, q.id, NULL::TEXT, q.val, NULL::NUMERIC,
               CASE WHEN v_kind = 'SUM' THEN q.val * v_sign WHEN v_kind = 'COUNT' AND q.val IS NOT NULL THEN v_sign END
        FROM (
            SELECT ids.id,
                   CASE WHEN o.txt ~ '^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$' THEN o.txt::NUMERIC END AS val
            FROM unnest(v_ids) AS ids(id)
            CROSS JOIN LATERAL (
                SELECT compliance.eval_operand(ids.id, v_term -> 'expression', r.as_of_date, r.knowledge_date, r.source_scope, '{}'::jsonb) AS txt
            ) AS o
        ) AS q;
        RETURN;
    END IF;

    -- A sum, count, highest, lowest, average or value; or the bucket of an
    -- excess over a cap, whose excess is not any one record's.
    RETURN QUERY
    SELECT g.entity_id, g.entity_id, (v_term ->> 'attribute')::TEXT, g.val, NULL::NUMERIC,
           CASE
               WHEN v_kind = 'SUM' THEN g.val * v_sign
               WHEN v_kind = 'COUNT' AND g.val IS NOT NULL THEN v_sign
           END
    FROM compliance.get_numeric_values(v_ids, v_term ->> 'attribute', v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) AS g;
END;
$$;

COMMENT ON FUNCTION compliance.result_line_records IS
    'The records behind one amount of a stored result (side NUMERATOR, DENOMINATOR or LIMIT, and its line order), read as the evaluator reads them at the result''s dates: each value, the weight for a weighted average, and what the record adds to the amount. A simple rule has one amount, its numerator.';
REVOKE ALL ON FUNCTION compliance.result_line_records(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.result_line_records(UUID, TEXT, INTEGER) TO authenticated, service_role;

-- The contributor list of a rule built from amounts reads the same records.
CREATE OR REPLACE FUNCTION compliance.measure_line_contributors(p_result_id uuid)
 RETURNS TABLE(amount_side text, amount_order integer, amount_label text, amount_kind text, amount_sign integer, entity_id uuid, amount_value numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_temp'
AS $$
#variable_conflict use_column
DECLARE
    r compliance.rule_evaluation_results;
    v_line RECORD;
BEGIN
    SELECT * INTO r FROM compliance.rule_evaluation_results res WHERE res.id = p_result_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF NOT tenancy.is_backend_caller() AND NOT tenancy.has_entity_access(r.anchor_entity_id, 'READ') THEN
        RAISE EXCEPTION 'You do not have access to this record' USING ERRCODE = '42501';
    END IF;
    FOR v_line IN
        SELECT l.side, l.line_order, row_number() OVER (PARTITION BY l.side ORDER BY l.line_order)::INTEGER AS ord,
               l.label, upper(l.kind) AS kind, l.sign
        FROM compliance.rule_measure_lines l
        WHERE l.rule_version_id = r.rule_version_id AND l.side IN ('NUMERATOR', 'DENOMINATOR')
        ORDER BY CASE l.side WHEN 'NUMERATOR' THEN 0 ELSE 1 END, l.line_order
    LOOP
        RETURN QUERY
        SELECT v_line.side::TEXT, v_line.ord, v_line.label, v_line.kind::TEXT, v_line.sign, rec.entity_id, rec.value
        FROM compliance.result_line_records(p_result_id, v_line.side, v_line.line_order) AS rec;
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- The explanation of a stored result.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.attribute_label(p_code TEXT, p_client_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT a.attribute_name::TEXT
    FROM metadata_register.attribute_register a
    WHERE a.attribute_code = p_code
    ORDER BY (a.client_id IS NOT DISTINCT FROM p_client_id) DESC, (a.client_id IS NULL) DESC
    LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION compliance.attribute_label(TEXT, UUID) TO authenticated, service_role;

-- The pro forma a stored result was scored under, if any. Its records are read
-- with it, so a hypothetical buy shows among the records it changed.
CREATE OR REPLACE FUNCTION compliance.result_scenario(p_run_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT NULLIF(run.metadata ->> 'scenario_code', '')
    FROM compliance.rule_evaluation_runs run
    WHERE run.id = p_run_id;
$$;
GRANT EXECUTE ON FUNCTION compliance.result_scenario(UUID) TO authenticated, service_role;

-- One amount of a result: the line it is, and the total the evaluator stored.
CREATE OR REPLACE FUNCTION compliance.explain_line(
    p_result compliance.rule_evaluation_results,
    p_version compliance.rule_versions,
    p_client_id UUID,
    p_line_id UUID,
    p_scenario TEXT,
    p_scored BOOLEAN,
    p_value NUMERIC,
    p_sign NUMERIC
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path TO 'compliance', 'pg_temp'
AS $$
DECLARE
    l compliance.rule_measure_lines;
    v_pos INTEGER;
    v_sign NUMERIC;
    v_excess JSONB;
BEGIN
    SELECT * INTO l FROM compliance.rule_measure_lines x WHERE x.id = p_line_id;
    v_sign := COALESCE(p_sign, l.sign);
    IF upper(l.kind) = 'EXCESS_OVER_PCT' THEN
        SELECT count(*)::INTEGER INTO v_pos
        FROM compliance.rule_measure_lines x
        WHERE x.rule_version_id = l.rule_version_id AND x.side = l.side AND x.line_order < l.line_order;
        v_excess := compliance.excess_over_pct_parts(
                p_result.anchor_entity_id, compliance.measure_line_terms(l.rule_version_id, l.side) -> v_pos,
                p_result.as_of_date, p_result.knowledge_date, p_result.source_scope, p_scenario)
            || jsonb_strip_nulls(jsonb_build_object(
                'pct_attribute_name', compliance.attribute_label(l.pct_attribute_code, p_client_id),
                'price_attribute_name', compliance.attribute_label(l.price_attribute_code, p_client_id)));
    END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object(
        'side', l.side,
        'order', l.line_order,
        'label', COALESCE(NULLIF(l.label, ''), compliance.attribute_label(l.attribute_code, p_client_id), l.attribute_code),
        'kind', upper(l.kind),
        'sign', v_sign,
        'counted', v_sign <> 0,
        'scored', p_scored,
        'required', l.required,
        'attribute_code', l.attribute_code,
        'attribute_name', compliance.attribute_label(l.attribute_code, p_client_id),
        'weight_attribute_code', l.weight_attribute_code,
        'weight_attribute_name', compliance.attribute_label(l.weight_attribute_code, p_client_id),
        'transform', l.transform,
        'is_formula', jsonb_typeof(l.expression) = 'object',
        'value', p_value,
        'contribution', p_value * v_sign,
        'has_records', TRUE,
        'excess', v_excess));
END;
$$;
GRANT EXECUTE ON FUNCTION compliance.explain_line(compliance.rule_evaluation_results, compliance.rule_versions, UUID, UUID, TEXT, BOOLEAN, NUMERIC, NUMERIC) TO authenticated, service_role;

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

    -- Where the limit came from.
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
    v_limit := v_limit || jsonb_strip_nulls(jsonb_build_object(
        'direction', COALESCE(r.limit_direction, v.limit_direction),
        'hard', r.hard_limit_value,
        'soft', r.soft_limit_value,
        'source', r.detail ->> 'limit_source'));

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
    'What a stored compliance result is made of: each amount as the evaluator scored it (with the working of an excess over a cap), the limit and where it came from, how far the result is from failing, and whether to lay the drill out as a summary or a report. The records behind an amount are compliance.result_line_records.';
REVOKE ALL ON FUNCTION compliance.explain_result(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.explain_result(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
