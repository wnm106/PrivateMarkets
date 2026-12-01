-- A covenant quarter reads the latest statement figures.
--
-- Two readings were being mixed. The stored value, the statement's Covenant
-- section and compliance read a quarter at its end, so a figure dated later (a
-- restatement, a correction, a statement loaded after the quarter) was left
-- out. The Test tab read everything at the As Of date and then reported the
-- stored value as behind, which Recalculate could not clear.
--
-- Every reader now uses the same two dates:
--   * the test date, the borrower's quarter end: the definition, the level and
--     the first test are the ones in force on it;
--   * the As Of date: statement figures and links are the latest on it.
-- A stored value starts a new period on each date its answer can change, so the
-- value stored for a date is the value the Test tab shows for that date.

-- ============================================================
-- 1. The test date and the statements read
-- ============================================================

-- The quarter end a test of p_quarter reads its definition on: the latest
-- calendar quarter end by then, or the borrower's own period end when that
-- falls in the same month or later (a quarter dated the 30th, or a fiscal
-- quarter that ends off the calendar).
CREATE FUNCTION golden_master.covenant_test_date(p_latest_end date, p_quarter date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = pg_temp
AS $$
    SELECT CASE
        WHEN p_latest_end IS NOT NULL
         AND date_trunc('month', p_latest_end::timestamp) >= date_trunc('month', q.ends::timestamp)
        THEN p_latest_end
        ELSE q.ends
    END
    FROM (SELECT (date_trunc('quarter', (p_quarter + 1)::timestamp) - INTERVAL '1 day')::date AS ends) q;
$$;

-- The borrower's latest four quarters ending on or before p_until, newest
-- first, from the statements and period ends on file on p_as_of. The path is
-- covenant -> deal -> issuer <- statement.
DROP FUNCTION golden_master.covenant_statements(uuid, date);

CREATE FUNCTION golden_master.covenant_statements(p_subject uuid, p_until date, p_as_of date)
RETURNS TABLE(statement_id uuid, period_end date)
LANGUAGE sql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
    SELECT s.id, s.period_end
    FROM (
        SELECT sid AS id, golden_master.golden_date(sid, 'STATEMENT_END'::varchar, p_as_of) AS period_end
        FROM unnest(golden_master.related_ids(
            p_subject, 'DOWN', ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'], p_as_of
        )) AS sid
    ) s
    WHERE s.period_end IS NOT NULL
      AND s.period_end <= p_until
    ORDER BY s.period_end DESC
    LIMIT 4;
$$;

-- ============================================================
-- 2. Evaluating a definition
-- ============================================================

-- A number on a date. The golden row answers when it covers the date. When a
-- later-dated figure from another source holds the golden marker, or the slice
-- was never marked, golden_literal finds the figure valid on the date.
CREATE OR REPLACE FUNCTION golden_master.covenant_number(p_entity uuid, p_code text, p_as_of date)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
    SELECT COALESCE(
        golden_master.golden_numeric(p_entity, p_code::varchar, p_as_of, 0),
        (SELECT CASE WHEN (v #>> '{}') ~ '^-?[0-9]+([.][0-9]+)?$' THEN (v #>> '{}')::numeric END
         FROM (SELECT golden_master.golden_literal(p_entity, p_code::varchar, p_as_of) AS v) x)
    );
$$;

-- Evaluates p_definition's components against p_subject's statements. For a
-- deal's own test both are the covenant. For the house standard the definition
-- is the house record and the subject is the deal's covenant.
--
-- p_quarter says which quarter is tested; p_figures_as_of says which statement
-- figures are used, and is the quarter itself when not given or earlier.
--
-- Uncapped components on a side add up to that side's base. A capped
-- component is limited to its amount, or to a percent of the base, before
-- its sign is applied. A side with no denominator components is a plain
-- amount, such as liquidity.
DROP FUNCTION golden_master.covenant_evaluate(uuid, uuid, date, integer);

CREATE FUNCTION golden_master.covenant_evaluate(
    p_definition uuid,
    p_subject uuid,
    p_quarter date,
    p_depth integer DEFAULT 0,
    p_figures_as_of date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_as_of date;
    v_test date;
    v_ids uuid[];
    v_ends date[];
    v_comp RECORD;
    v_items jsonb := '[]'::jsonb;
    v_item jsonb;
    v_rows jsonb := '[]'::jsonb;
    v_missing text[] := '{}';
    v_base_num numeric := 0;
    v_base_den numeric := 0;
    v_num numeric := 0;
    v_den numeric := 0;
    v_has_num boolean := FALSE;
    v_has_den boolean := FALSE;
    v_incomplete boolean := FALSE;
    v_raw numeric;
    v_limit numeric;
    v_allowed numeric;
    v_applied numeric;
    v_sign integer;
    v_value numeric;
    v_part numeric;
    v_seen integer;
    v_i integer;
    v_active boolean;
    v_side text;
    v_cap text;
BEGIN
    IF p_depth > 8 OR p_definition IS NULL OR p_subject IS NULL OR p_quarter IS NULL THEN
        RETURN NULL;
    END IF;
    v_as_of := GREATEST(COALESCE(p_figures_as_of, p_quarter), p_quarter);

    SELECT array_agg(statement_id ORDER BY period_end DESC), array_agg(period_end ORDER BY period_end DESC)
      INTO v_ids, v_ends
    FROM golden_master.covenant_statements(p_subject, p_quarter, v_as_of);

    v_test := golden_master.covenant_test_date(v_ends[1], p_quarter);

    IF v_ids IS NULL THEN
        v_missing := v_missing || format('No borrower statement ends on or before %s', p_quarter);
    END IF;

    FOR v_comp IN
        SELECT c.id,
               me.entity_name AS name,
               upper(COALESCE(golden_master.covenant_text(c.id, 'COMPONENT_SIDE', v_test), 'NUMERATOR')) AS side,
               golden_master.covenant_text(c.id, 'COMPONENT_LINE', v_test) AS line,
               upper(COALESCE(golden_master.covenant_text(c.id, 'COMPONENT_SIGN', v_test), 'ADD')) AS sign,
               upper(COALESCE(golden_master.covenant_text(c.id, 'COMPONENT_MEASURE', v_test), 'POINT')) AS measure,
               upper(COALESCE(golden_master.covenant_text(c.id, 'COMPONENT_CAP_TYPE', v_test), 'NONE')) AS cap_type,
               golden_master.covenant_number(c.id, 'COMPONENT_CAP_VALUE', v_test) AS cap_value,
               golden_master.golden_date(c.id, 'COMPONENT_EFFECTIVE_FROM'::varchar, v_test) AS effective_from,
               golden_master.golden_date(c.id, 'COMPONENT_EFFECTIVE_TO'::varchar, v_test) AS effective_to,
               golden_master.covenant_text(c.id, 'COMPONENT_CLAUSE', v_test) AS clause
        FROM unnest(golden_master.related_ids(p_definition, 'UP', ARRAY['COMPONENT_COVENANT'], v_test)) AS c(id)
        JOIN entity_instances.master_entities me ON me.id = c.id AND me.is_active
    LOOP
        v_active := (v_comp.effective_from IS NULL OR v_comp.effective_from <= v_test)
                AND (v_comp.effective_to IS NULL OR v_comp.effective_to >= v_test);
        v_raw := NULL;

        IF v_active AND v_ids IS NOT NULL AND v_comp.line IS NOT NULL THEN
            IF v_comp.measure = 'LTM' THEN
                IF cardinality(v_ids) < 4 OR v_ends[4] <= (v_ends[1] - INTERVAL '12 months')::date THEN
                    v_missing := v_missing || format('%s needs four quarters ending %s', v_comp.name, v_ends[1]);
                ELSE
                    v_raw := 0;
                    v_seen := 0;
                    FOR v_i IN 1..4 LOOP
                        v_part := golden_master.covenant_number(v_ids[v_i], v_comp.line, v_as_of);
                        IF v_part IS NOT NULL THEN
                            v_raw := v_raw + v_part;
                            v_seen := v_seen + 1;
                        END IF;
                    END LOOP;
                    IF v_seen = 0 THEN
                        v_raw := NULL;
                    END IF;
                END IF;
            ELSE
                v_raw := golden_master.covenant_number(v_ids[1], v_comp.line, v_as_of);
                IF v_raw IS NOT NULL AND v_comp.measure = 'ANNUALIZED' THEN
                    v_raw := v_raw * 4;
                END IF;
            END IF;
            IF v_raw IS NULL AND NOT (v_missing @> ARRAY[format('%s needs four quarters ending %s', v_comp.name, v_ends[1])]) THEN
                v_missing := v_missing || format('%s has no value for the quarter ending %s', v_comp.name, v_ends[1]);
            END IF;
        END IF;

        IF v_active AND v_comp.line IS NULL THEN
            v_missing := v_missing || format('%s has no statement line', v_comp.name);
        END IF;

        IF v_active THEN
            IF v_comp.side = 'DENOMINATOR' THEN
                v_has_den := TRUE;
            ELSE
                v_has_num := TRUE;
            END IF;
            IF v_raw IS NULL THEN
                v_incomplete := TRUE;
            END IF;
        END IF;

        v_sign := CASE WHEN v_comp.sign = 'SUBTRACT' THEN -1 ELSE 1 END;
        IF v_active AND v_raw IS NOT NULL AND v_comp.cap_type = 'NONE' THEN
            IF v_comp.side = 'DENOMINATOR' THEN
                v_base_den := v_base_den + v_sign * v_raw;
            ELSE
                v_base_num := v_base_num + v_sign * v_raw;
            END IF;
        END IF;

        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'id', v_comp.id,
            'name', v_comp.name,
            'side', v_comp.side,
            'line', v_comp.line,
            'lineName', (SELECT attribute_name FROM metadata_register.attribute_register WHERE attribute_code = v_comp.line),
            'sign', v_comp.sign,
            'measure', v_comp.measure,
            'capType', v_comp.cap_type,
            'capValue', v_comp.cap_value,
            'effectiveFrom', v_comp.effective_from,
            'effectiveTo', v_comp.effective_to,
            'clause', v_comp.clause,
            'active', v_active,
            'raw', v_raw
        ));
    END LOOP;

    v_num := v_base_num;
    v_den := v_base_den;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) ORDER BY
        CASE WHEN value->>'side' = 'DENOMINATOR' THEN 1 ELSE 0 END,
        CASE WHEN value->>'capType' = 'NONE' THEN 0 ELSE 1 END,
        value->>'name'
    LOOP
        v_raw := (v_item->>'raw')::numeric;
        v_side := v_item->>'side';
        v_cap := v_item->>'capType';
        v_sign := CASE WHEN v_item->>'sign' = 'SUBTRACT' THEN -1 ELSE 1 END;
        v_limit := NULL;
        v_allowed := NULL;
        v_applied := NULL;

        IF (v_item->>'active')::boolean AND v_raw IS NOT NULL THEN
            IF v_cap = 'AMOUNT' THEN
                v_limit := (v_item->>'capValue')::numeric;
            ELSIF v_cap = 'PCT_OF_BASE' THEN
                v_limit := GREATEST(
                    COALESCE((v_item->>'capValue')::numeric, 0) / 100
                        * CASE WHEN v_side = 'DENOMINATOR' THEN v_base_den ELSE v_base_num END,
                    0
                );
            END IF;
            v_allowed := CASE WHEN v_limit IS NOT NULL AND v_raw > v_limit THEN v_limit ELSE v_raw END;
            v_applied := v_sign * v_allowed;
            IF v_cap <> 'NONE' THEN
                IF v_side = 'DENOMINATOR' THEN
                    v_den := v_den + v_applied;
                ELSE
                    v_num := v_num + v_applied;
                END IF;
            END IF;
        END IF;

        v_rows := v_rows || jsonb_build_array(v_item || jsonb_build_object(
            'capLimit', v_limit,
            'allowed', v_allowed,
            'applied', v_applied,
            'capped', v_limit IS NOT NULL AND v_raw > v_limit
        ));
    END LOOP;

    IF NOT v_has_num AND NOT v_has_den THEN
        v_missing := v_missing || 'The definition has no components in force on this date'::text;
        v_incomplete := TRUE;
    END IF;

    IF v_incomplete OR v_ids IS NULL THEN
        v_value := NULL;
    ELSIF v_has_den THEN
        IF v_den <= 0 THEN
            v_missing := v_missing || 'The denominator is zero or negative'::text;
            v_value := NULL;
        ELSE
            v_value := v_num / v_den;
        END IF;
    ELSE
        v_value := v_num;
    END IF;

    RETURN jsonb_build_object(
        'asOf', v_as_of,
        'testDate', v_ends[1],
        'definitionDate', v_test,
        'statementId', v_ids[1],
        'numerator', CASE WHEN v_has_num AND NOT v_incomplete THEN v_num END,
        'denominator', CASE WHEN v_has_den AND NOT v_incomplete THEN v_den END,
        'value', v_value,
        'components', v_rows,
        'missing', to_jsonb(v_missing)
    );
END;
$$;

COMMENT ON FUNCTION golden_master.covenant_evaluate(uuid, uuid, date, integer, date) IS
    'Evaluates the components of one covenant definition against another covenant''s borrower statements for a quarter, using the statement figures on file on an as-of date. Returns the value and a line-by-line breakdown.';

-- ============================================================
-- 3. A statement's Covenant section
-- ============================================================

-- The deal covenant for each metric on the statement's borrower, as one object
-- keyed by metric: the first by code where a metric has more than one. One call
-- answers every Covenant attribute, so a statement is looked up once per date.
DROP FUNCTION golden_master.statement_covenant(uuid, text, date);

CREATE FUNCTION golden_master.statement_covenant(p_statement uuid, p_as_of date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(first.metric, first.id), '{}'::jsonb)
    FROM (
        SELECT DISTINCT ON (named.metric) named.metric, named.id
        FROM (
            SELECT c.id, c.entity_code, golden_master.covenant_text(c.id, 'COVENANT_METRIC', p_as_of) AS metric
            FROM unnest(golden_master.related_ids(
                p_statement, 'DOWN', ARRAY['STATEMENT_ISSUER', '~DEAL_ISSUER', '~COVENANT_DEAL'], p_as_of
            )) AS r(id)
            JOIN entity_instances.master_entities c ON c.id = r.id AND c.is_active AND c.domain_code = 'DEAL_COVENANT'
        ) named
        WHERE named.metric IS NOT NULL
        ORDER BY named.metric, named.entity_code
    ) first;
$$;

-- The value or the limit for one Covenant attribute on one statement, as of a
-- date. The statement's own period end is the test date: the limit is the one in
-- force then, and the value uses the statement figures on file on the date asked.
DROP FUNCTION golden_master.statement_covenant_value(uuid, uuid, integer);

CREATE FUNCTION golden_master.statement_covenant_value(
    p_attribute_id uuid,
    p_statement uuid,
    p_depth integer DEFAULT 0,
    p_as_of date DEFAULT NULL,
    p_covenants jsonb DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_meta jsonb;
    v_end date;
    v_as_of date;
    v_covenant uuid;
BEGIN
    SELECT metadata INTO v_meta FROM metadata_register.attribute_register WHERE id = p_attribute_id;
    IF v_meta IS NULL OR NOT (v_meta ? 'covenantMetric') THEN
        RETURN NULL;
    END IF;

    v_end := golden_master.golden_date(p_statement, 'STATEMENT_END'::varchar, CURRENT_DATE);
    IF v_end IS NULL THEN
        RETURN NULL;
    END IF;

    -- A statement not yet on file on the date asked has nothing to show then.
    v_as_of := GREATEST(COALESCE(p_as_of, CURRENT_DATE), v_end);
    IF golden_master.golden_date(p_statement, 'STATEMENT_END'::varchar, v_as_of) IS NULL THEN
        RETURN NULL;
    END IF;

    -- p_covenants is statement_covenant's answer for this date, when the caller has it.
    v_covenant := (COALESCE(p_covenants, golden_master.statement_covenant(p_statement, v_as_of)) ->> (v_meta->>'covenantMetric'))::uuid;
    IF v_covenant IS NULL THEN
        RETURN NULL;
    END IF;

    -- Quarters before the first test have a value to monitor but no limit,
    -- so compliance does not score them.
    IF v_meta->>'covenantPart' = 'LIMIT' THEN
        IF golden_master.golden_date(v_covenant, 'COVENANT_FIRST_TEST'::varchar, v_end) > v_end THEN
            RETURN NULL;
        END IF;
        RETURN golden_master.covenant_number(v_covenant, 'COVENANT_LEVEL', v_end);
    END IF;
    RETURN (golden_master.covenant_evaluate(v_covenant, v_covenant, v_end, p_depth + 1, v_as_of)->>'value')::numeric;
END;
$$;

-- eval_calc is unchanged except that a statement's covenant is asked as of the
-- calc's date.
CREATE OR REPLACE FUNCTION golden_master.eval_calc(p_calc_id uuid, p_entity_id uuid, p_as_of date, p_depth integer DEFAULT 0)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_def metadata_register.calc_definitions%ROWTYPE;
    v_input metadata_register.calc_inputs%ROWTYPE;
    v_result JSONB;
    v_ids UUID[];
    v_entity UUID;
    v_value NUMERIC;
    v_weight NUMERIC;
    v_weighted NUMERIC := 0;
    v_weight_sum NUMERIC := 0;
    v_sum NUMERIC := 0;
    v_min NUMERIC;
    v_max NUMERIC;
    v_count INTEGER := 0;
    v_dates DATE[] := '{}';
    v_amounts NUMERIC[] := '{}';
    v_amount_code VARCHAR(100);
    v_date_code VARCHAR(100);
    v_terminal_code VARCHAR(100);
    v_path TEXT[];
    v_traversal TEXT;
    v_flow_date DATE;
    v_amount NUMERIC;
    v_terminal NUMERIC;
    v_weight_code VARCHAR(100);
BEGIN
    IF p_depth > 8 THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_def FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- DEFINITION: the entity's own component records are the formula.
    IF v_def.calc_kind = 'DEFINITION' THEN
        IF v_def.domain_code = 'STATEMENT_PERIOD' THEN
            RETURN golden_master.statement_covenant_value(v_def.attribute_id, p_entity_id, p_depth + 1, p_as_of);
        END IF;
        RETURN (golden_master.covenant_evaluate(p_entity_id, p_entity_id, p_as_of, p_depth + 1)->>'value')::NUMERIC;
    END IF;

    IF v_def.calc_kind = 'EXPRESSION' THEN
        v_result := golden_master.eval_expression_result(p_calc_id, p_entity_id, p_as_of, p_depth);
        IF v_result IS NULL OR jsonb_typeof(v_result) = 'null' THEN
            RETURN NULL;
        END IF;
        IF jsonb_typeof(v_result) = 'number'
           OR (jsonb_typeof(v_result) = 'string' AND (v_result #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$') THEN
            RETURN (v_result #>> '{}')::NUMERIC;
        END IF;
        RETURN NULL;
    END IF;

    IF v_def.calc_kind = 'AGGREGATE' THEN
        SELECT * INTO v_input
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = p_calc_id AND input_role = 'MEASURE'
        LIMIT 1;
        v_ids := golden_master.related_ids(p_entity_id, v_input.traversal, v_input.relationship_codes, p_as_of);

        SELECT attribute_code INTO v_weight_code
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = p_calc_id AND input_role = 'WEIGHT'
        LIMIT 1;

        FOREACH v_entity IN ARRAY v_ids LOOP
            v_value := golden_master.golden_numeric(v_entity, v_input.attribute_code, p_as_of, p_depth + 1);
            IF v_value IS NULL THEN
                CONTINUE;
            END IF;
            v_count := v_count + 1;
            v_sum := v_sum + v_value;
            v_min := LEAST(COALESCE(v_min, v_value), v_value);
            v_max := GREATEST(COALESCE(v_max, v_value), v_value);
            IF v_def.aggregate_fn = 'WAVG' THEN
                v_weight := golden_master.golden_numeric(v_entity, v_weight_code, p_as_of, p_depth + 1);
                IF v_weight IS NOT NULL THEN
                    v_weighted := v_weighted + (v_value * v_weight);
                    v_weight_sum := v_weight_sum + v_weight;
                END IF;
            END IF;
        END LOOP;

        IF v_count = 0 THEN
            RETURN NULL;
        END IF;
        IF v_def.aggregate_fn = 'SUM' THEN
            RETURN v_sum;
        ELSIF v_def.aggregate_fn = 'MIN' THEN
            RETURN v_min;
        ELSIF v_def.aggregate_fn = 'MAX' THEN
            RETURN v_max;
        ELSIF v_def.aggregate_fn = 'WAVG' THEN
            IF v_weight_sum = 0 THEN
                RETURN NULL;
            END IF;
            RETURN v_weighted / v_weight_sum;
        END IF;
        RETURN NULL;
    END IF;

    -- SERIES: the same function answers a stored window and a query-time period.
    RETURN golden_master.series_value(
        p_calc_id, p_entity_id,
        golden_master.series_window_start(v_def.series_window, p_as_of), p_as_of,
        v_def.series_fn, p_depth
    );
END;
$function$;

-- ============================================================
-- 4. The dates a stored value changes on
-- ============================================================

-- write_derived_slices is unchanged except that a covenant's past periods stay
-- readable as the golden value beside a certificate.
CREATE OR REPLACE FUNCTION golden_master.write_derived_slices(p_entity_id uuid, p_attribute_id uuid, p_slices jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_source UUID;
    v_rank INTEGER;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
    v_ts TIMESTAMPTZ := clock_timestamp();
    v_start DATE;
    v_end DATE;
    v_before JSONB;
    v_desired JSONB := '[]'::jsonb;
    v_old RECORD;
    v_slice JSONB;
    v_value NUMERIC;
    v_text TEXT;
BEGIN
    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = 'DERIVED';

    IF v_source IS NULL THEN
        RAISE EXCEPTION 'DERIVED source is not registered';
    END IF;

    SELECT MIN((slice->>'valid_from')::DATE), MAX((slice->>'valid_to')::DATE)
      INTO v_start, v_end
    FROM jsonb_array_elements(COALESCE(p_slices, '[]'::jsonb)) AS slice;

    IF v_start IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT COALESCE(jsonb_agg(
               CASE
                   WHEN eav.golden_value_numeric IS NULL AND eav.golden_value IS NOT NULL THEN
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'text', eav.golden_value)
                   ELSE
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'value', eav.golden_value_numeric)
               END
               ORDER BY eav.valid_from, eav.valid_to
           ), '[]'::jsonb)
      INTO v_before
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = p_entity_id
      AND eav.attribute_id = p_attribute_id
      AND eav.source_id = v_source
      AND eav.system_to = v_open
      AND eav.valid_to >= v_start
      AND eav.valid_from <= v_end;

    FOR v_old IN
        SELECT valid_from, valid_to, golden_value, golden_value_numeric
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'text', v_slice->>'text'
            ));
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'value', (v_slice->>'value')::NUMERIC
            ));
        END IF;
    END LOOP;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'valid_from', item->>'valid_to'), '[]'::jsonb)
      INTO v_desired
    FROM jsonb_array_elements(v_desired) AS item;

    IF v_before = v_desired THEN
        RETURN FALSE;
    END IF;

    FOR v_old IN
        SELECT *
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_ts
        WHERE id = v_old.id;

        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_old.valid_from, v_start - 1, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;

        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_end + 1, v_old.valid_to, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_text := v_slice->>'text';
            v_value := NULL;
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_value := (v_slice->>'value')::NUMERIC;
            v_text := v_value::TEXT;
        ELSE
            CONTINUE;
        END IF;
        INSERT INTO golden_master.entity_attribute_values (
            entity_id, attribute_id, source_id, golden_value, golden_value_numeric,
            valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
        ) VALUES (
            p_entity_id, p_attribute_id, v_source, v_text, v_value,
            (v_slice->>'valid_from')::DATE, (v_slice->>'valid_to')::DATE,
            v_ts, v_open, v_rank, FALSE
        );
    END LOOP;

    -- A calculated value has one source. The preference trigger only marks open rows, so the
    -- closed periods written above are marked here. Without this, history reads back blank.
    PERFORM set_config('golden_master.resolving', '1', true);
    UPDATE golden_master.entity_attribute_values eav
    SET golden_source_id = v_source, resolved_at = now()
    WHERE eav.entity_id = p_entity_id AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
      AND eav.system_to = v_open AND eav.golden_source_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values other
          WHERE other.entity_id = p_entity_id AND other.attribute_id = p_attribute_id
            AND other.system_to = v_open AND other.source_id <> v_source
      );
    PERFORM set_config('golden_master.resolving', '0', true);

    -- A covenant has the borrower's certificate beside the calculation. While the
    -- calculation is the current golden value, its past periods are golden too,
    -- unless another source claims the golden value for part of that period.
    IF EXISTS (
        SELECT 1 FROM metadata_register.calc_definitions cd
        WHERE cd.attribute_id = p_attribute_id AND cd.calc_kind = 'DEFINITION'
    ) THEN
        PERFORM set_config('golden_master.resolving', '1', true);
        UPDATE golden_master.entity_attribute_values eav
        SET golden_source_id = v_source, resolved_at = now()
        WHERE eav.entity_id = p_entity_id AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
          AND eav.system_to = v_open AND eav.valid_to <> DATE '9999-12-31'
          AND eav.golden_source_id IS DISTINCT FROM v_source
          AND EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values latest
              WHERE latest.entity_id = p_entity_id AND latest.attribute_id = p_attribute_id
                AND latest.system_to = v_open AND latest.valid_to = DATE '9999-12-31'
                AND latest.golden_source_id = v_source
          )
          AND NOT EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values other
              WHERE other.entity_id = p_entity_id AND other.attribute_id = p_attribute_id
                AND other.system_to = v_open AND other.source_id <> v_source
                AND other.golden_source_id = other.source_id
                AND other.valid_from <= eav.valid_to AND other.valid_to >= eav.valid_from
          );
        PERFORM set_config('golden_master.resolving', '0', true);
    END IF;

    RETURN TRUE;
END;
$function$;

-- calc_output_dates is unchanged except for the DEFINITION branch: every date in
-- the window on which the answer can change. For a covenant that is a quarter end
-- or a borrower's period end from the first statement on, and a date a statement
-- figure starts or ends. A statement's quarter is read at its own end, so only
-- later dates can change it, and only through the statements it reads: itself and
-- the quarters back to the fourth on file then. A statement linked or unlinked
-- since the last of those dates adds today.
CREATE OR REPLACE FUNCTION golden_master.calc_output_dates(p_calc_id uuid, p_entity_id uuid, p_window_start date, p_window_end date)
 RETURNS TABLE(as_of date, valid_to date)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_def metadata_register.calc_definitions%ROWTYPE;
    v_grain TEXT;
    v_grain_trunc TEXT;
    v_cap DATE;
    v_step INTERVAL;
    v_anchor TIMESTAMP;
    v_path TEXT[];
    v_statements UUID[];
    v_linked_then UUID[];
    v_dates DATE[];
    v_read UUID[];
    v_own_end DATE;
    v_fourth_end DATE;
    v_first_end DATE;
    v_since DATE;
BEGIN
    SELECT * INTO v_def FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    v_grain := v_def.output_grain;
    v_cap := LEAST(p_window_end, CURRENT_DATE);
    IF p_window_start > v_cap THEN
        RETURN;
    END IF;

    -- DEFINITION: the value stored for a date is the value the test gives on it,
    -- so a new period starts wherever that can change.
    IF v_def.calc_kind = 'DEFINITION' THEN
        v_path := CASE WHEN v_def.domain_code = 'STATEMENT_PERIOD'
                       THEN ARRAY['STATEMENT_ISSUER', '~STATEMENT_ISSUER']
                       ELSE ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'] END;
        v_statements := golden_master.related_ids(p_entity_id, 'DOWN', v_path, v_cap);

        IF v_def.domain_code = 'STATEMENT_PERIOD' THEN
            v_own_end := golden_master.golden_date(p_entity_id, 'STATEMENT_END'::VARCHAR, v_cap);
            -- The fourth latest quarter on file at the end: an older one is never read.
            SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_own_end)
              INTO v_fourth_end
            FROM unnest(v_statements) AS s(id)
            WHERE golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_own_end) <= v_own_end
            ORDER BY 1 DESC
            OFFSET 3 LIMIT 1;
            SELECT array_agg(s.id)
              INTO v_read
            FROM unnest(v_statements) AS s(id)
            CROSS JOIN LATERAL (SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap) AS ends) e
            WHERE e.ends <= v_own_end
              AND (v_fourth_end IS NULL OR e.ends >= v_fourth_end);
        ELSE
            v_read := v_statements;
            SELECT MIN(golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap))
              INTO v_first_end
            FROM unnest(v_statements) AS s(id);
        END IF;

        SELECT array_agg(DISTINCT b.changes_on ORDER BY b.changes_on)
          INTO v_dates
        FROM (
            SELECT p_window_start AS changes_on
            UNION ALL
            -- Before the first statement there is nothing to test.
            SELECT q.ends
            FROM generate_series(date_trunc('quarter', p_window_start::TIMESTAMP), v_cap::TIMESTAMP, INTERVAL '3 months') AS gs
            CROSS JOIN LATERAL (SELECT (date_trunc('quarter', gs) + INTERVAL '3 months' - INTERVAL '1 day')::DATE AS ends) q
            WHERE q.ends >= v_first_end
            UNION ALL
            SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap)
            FROM unnest(v_statements) AS s(id)
            WHERE v_def.domain_code <> 'STATEMENT_PERIOD'
            UNION ALL
            SELECT d.changes_on
            FROM golden_master.entity_attribute_values eav
            JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.domain_code = 'STATEMENT_PERIOD'
            CROSS JOIN LATERAL (VALUES (eav.valid_from), (eav.valid_to + 1)) AS d(changes_on)
            WHERE eav.entity_id = ANY (v_read)
              AND eav.system_to = golden_master.open_system_to()
              AND NOT EXISTS (
                  SELECT 1 FROM metadata_register.calc_definitions own
                  WHERE own.attribute_id = ar.id AND own.calc_kind = 'DEFINITION'
              )
        ) b
        WHERE b.changes_on >= p_window_start
          AND b.changes_on <= v_cap
          -- A statement is read no earlier than its own end, so earlier dates give one answer.
          AND (b.changes_on = p_window_start OR v_own_end IS NULL OR b.changes_on > v_own_end);

        v_since := GREATEST(v_dates[cardinality(v_dates)], v_own_end);
        v_linked_then := golden_master.related_ids(p_entity_id, 'DOWN', v_path, v_since);
        IF v_cap > v_dates[cardinality(v_dates)]
           AND NOT (v_statements @> v_linked_then AND v_statements <@ v_linked_then) THEN
            v_dates := v_dates || v_cap;
        END IF;

        RETURN QUERY
        SELECT d.changes_on,
               COALESCE(
                   (LEAD(d.changes_on) OVER (ORDER BY d.changes_on) - 1),
                   CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
               )
        FROM unnest(v_dates) AS d(changes_on);
        RETURN;
    END IF;

    IF v_grain = 'ON_INPUT_CHANGE' THEN
        RETURN QUERY
        WITH boundaries AS (
            SELECT p_window_start AS boundary
            UNION
            SELECT eav.valid_from
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN golden_master.entity_attribute_values eav
              ON eav.attribute_id = ar.id
             AND eav.source_id = eav.golden_source_id
             AND eav.system_to = golden_master.open_system_to()
            WHERE ci.calc_definition_id = p_calc_id
              AND ci.traversal = 'SELF'
              AND eav.entity_id = p_entity_id
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
            UNION
            SELECT eav.valid_from
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN LATERAL unnest(golden_master.related_ids(p_entity_id, ci.traversal, ci.relationship_codes, v_cap)) AS related(entity_id) ON TRUE
            JOIN golden_master.entity_attribute_values eav
              ON eav.entity_id = related.entity_id
             AND eav.attribute_id = ar.id
             AND eav.source_id = eav.golden_source_id
             AND eav.system_to = golden_master.open_system_to()
            WHERE ci.calc_definition_id = p_calc_id
              AND ci.traversal <> 'SELF'
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
        ),
        ordered AS (
            SELECT DISTINCT boundary
            FROM boundaries
            WHERE boundary >= p_window_start AND boundary <= v_cap
            ORDER BY boundary
        )
        SELECT boundary,
               COALESCE(
                   (LEAD(boundary) OVER (ORDER BY boundary) - 1),
                   CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
               )
        FROM ordered;
        RETURN;
    END IF;

    v_step := CASE v_grain
        WHEN 'MONTH_END' THEN INTERVAL '1 month'
        WHEN 'YEAR_END' THEN INTERVAL '1 year'
        ELSE INTERVAL '3 months'
    END;
    v_grain_trunc := CASE v_grain
        WHEN 'MONTH_END' THEN 'month'
        WHEN 'YEAR_END' THEN 'year'
        ELSE 'quarter'
    END;
    v_anchor := date_trunc(v_grain_trunc, p_window_start::TIMESTAMP);

    RETURN QUERY
    WITH ends AS (
        SELECT (date_trunc(v_grain_trunc, gs) + v_step - INTERVAL '1 day')::DATE AS boundary
        FROM generate_series(
            v_anchor,
            date_trunc(v_grain_trunc, v_cap::TIMESTAMP),
            v_step
        ) AS gs
    )
    SELECT boundary,
           COALESCE(
               (LEAD(boundary) OVER (ORDER BY boundary) - 1),
               CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
           )
    FROM ends
    WHERE boundary >= p_window_start
      AND boundary <= v_cap;
END;
$function$;

-- The job processor is unchanged except that a covenant job inside the open
-- quarter, now stored from its own date, still runs again at the quarter end,
-- when a definition change dated inside the quarter takes effect.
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

-- Writes the whole Covenant section of one statement, a period for each date its
-- figures change on, and closes any queued jobs for it.
CREATE OR REPLACE FUNCTION golden_master.refresh_statement_covenants(p_statement uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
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
            WHERE eav.entity_id = p_statement AND eav.attribute_id = v_calc.attribute_id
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
    RETURN v_written;
END;
$$;

-- ============================================================
-- 5. The test as the app shows it
-- ============================================================

-- p_as_of is the date looked from. p_quarter, when given, is an earlier quarter
-- tested with the figures on file on p_as_of; the certificate shown is the one
-- for that quarter. stored is the calculated value on file for p_as_of and
-- recalculated is what Recalculate would store for it.
DROP FUNCTION public.covenant_test(uuid, date, integer);
DROP FUNCTION public.deal_covenant_tests(uuid, date);
DROP FUNCTION golden_master.covenant_summary(uuid, date, integer);

CREATE FUNCTION golden_master.covenant_summary(
    p_covenant uuid,
    p_as_of date,
    p_history integer,
    p_quarter date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_entity entity_instances.master_entities%ROWTYPE;
    v_asked date := COALESCE(p_quarter, p_as_of);
    v_test date;
    v_own jsonb;
    v_house uuid;
    v_house_result jsonb;
    v_history jsonb := '[]'::jsonb;
    v_point jsonb;
    v_reported jsonb;
    v_stored numeric;
    v_recalculated numeric;
    v_deal RECORD;
    v_quarter date;
    v_k integer;
BEGIN
    SELECT * INTO v_entity FROM entity_instances.master_entities WHERE id = p_covenant AND domain_code = 'DEAL_COVENANT';
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_own := golden_master.covenant_evaluate(p_covenant, p_covenant, v_asked, 0, p_as_of);
    v_test := (v_own->>'definitionDate')::date;
    v_house := golden_master.covenant_house(p_covenant, p_as_of);
    IF v_house IS NOT NULL AND v_house <> p_covenant THEN
        v_house_result := golden_master.covenant_evaluate(v_house, p_covenant, v_asked, 0, p_as_of);
    END IF;

    SELECT eav.golden_value_numeric INTO v_stored
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'COVENANT_CURRENT'
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id AND sr.source_code = 'DERIVED'
    WHERE eav.entity_id = p_covenant
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_to = golden_master.open_system_to()
    ORDER BY eav.valid_from DESC
    LIMIT 1;

    -- Recalculate stores from 2024 up to today, and the last stored period runs on.
    IF p_as_of < DATE '2024-01-01' THEN
        v_recalculated := v_stored;
    ELSIF p_quarter IS NULL AND p_as_of <= CURRENT_DATE THEN
        v_recalculated := (v_own->>'value')::numeric;
    ELSE
        v_recalculated := (golden_master.covenant_evaluate(p_covenant, p_covenant, LEAST(p_as_of, CURRENT_DATE), 0)->>'value')::numeric;
    END IF;

    SELECT d.id, d.entity_name INTO v_deal
    FROM unnest(golden_master.related_ids(p_covenant, 'DOWN', ARRAY['COVENANT_DEAL'], p_as_of)) AS r(id)
    JOIN entity_instances.master_entities d ON d.id = r.id
    LIMIT 1;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'sourceCode', sr.source_code,
               'sourceName', sr.source_name,
               'value', eav.golden_value_numeric,
               'validFrom', eav.valid_from
           ) ORDER BY sr.precedence_rank, sr.source_code), '[]'::jsonb)
      INTO v_reported
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'COVENANT_CURRENT'
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_covenant
      AND sr.source_code NOT IN ('DERIVED', 'CALCULATED')
      AND eav.valid_from <= v_asked
      AND eav.valid_to >= v_asked
      AND eav.system_to = golden_master.open_system_to();

    FOR v_k IN 0..GREATEST(COALESCE(p_history, 0), 0) - 1 LOOP
        v_quarter := (date_trunc('quarter', v_asked + 1) - make_interval(months => 3 * v_k) - INTERVAL '1 day')::date;
        v_point := golden_master.covenant_evaluate(p_covenant, p_covenant, v_quarter, 0, p_as_of);
        v_history := jsonb_build_array(jsonb_build_object(
            'testDate', v_quarter,
            'value', v_point->'value',
            'house', CASE WHEN v_house IS NOT NULL AND v_house <> p_covenant
                          THEN golden_master.covenant_evaluate(v_house, p_covenant, v_quarter, 0, p_as_of)->'value' END,
            'level', golden_master.covenant_number(p_covenant, 'COVENANT_LEVEL', (v_point->>'definitionDate')::date),
            'tested', COALESCE(golden_master.golden_date(p_covenant, 'COVENANT_FIRST_TEST'::varchar, v_quarter) <= v_quarter, TRUE)
        )) || v_history;
    END LOOP;

    RETURN v_own || jsonb_build_object(
        'covenantId', v_entity.id,
        'code', v_entity.entity_code,
        'name', v_entity.entity_name,
        'dealId', v_deal.id,
        'dealName', v_deal.entity_name,
        'metric', golden_master.covenant_text(p_covenant, 'COVENANT_METRIC', p_as_of),
        'direction', golden_master.covenant_text(p_covenant, 'COVENANT_DIRECTION', p_as_of),
        'unit', golden_master.covenant_text(p_covenant, 'COVENANT_UNIT', p_as_of),
        'level', golden_master.covenant_number(p_covenant, 'COVENANT_LEVEL', v_test),
        'firstTest', golden_master.golden_date(p_covenant, 'COVENANT_FIRST_TEST'::varchar, v_test),
        'isLibrary', lower(COALESCE(golden_master.covenant_text(p_covenant, 'COVENANT_IS_LIBRARY', p_as_of), 'false')) = 'true',
        'isHouse', lower(COALESCE(golden_master.covenant_text(p_covenant, 'COVENANT_IS_HOUSE', p_as_of), 'false')) = 'true',
        'stored', v_stored,
        'recalculated', v_recalculated,
        'houseId', v_house,
        'houseName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = v_house),
        'house', v_house_result->'value',
        'reported', v_reported,
        'history', v_history
    );
END;
$$;

CREATE FUNCTION public.covenant_test(
    p_covenant_id uuid,
    p_as_of date DEFAULT NULL,
    p_history integer DEFAULT 8,
    p_quarter date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
BEGIN
    IF NOT tenancy.has_entity_access(p_covenant_id, 'READ') THEN
        RAISE EXCEPTION 'Covenant not found';
    END IF;
    RETURN golden_master.covenant_summary(p_covenant_id, COALESCE(p_as_of, CURRENT_DATE), LEAST(COALESCE(p_history, 8), 16), p_quarter);
END;
$$;

CREATE FUNCTION public.deal_covenant_tests(
    p_deal_id uuid,
    p_as_of date DEFAULT NULL,
    p_quarter date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_as_of date := COALESCE(p_as_of, CURRENT_DATE);
BEGIN
    IF NOT tenancy.has_entity_access(p_deal_id, 'READ') THEN
        RAISE EXCEPTION 'Deal not found';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(golden_master.covenant_summary(c.id, v_as_of, 0, p_quarter) ORDER BY c.entity_code)
        FROM unnest(golden_master.related_ids(p_deal_id, 'UP', ARRAY['COVENANT_DEAL'], v_as_of)) AS r(id)
        JOIN entity_instances.master_entities c ON c.id = r.id AND c.is_active
        WHERE tenancy.has_entity_access(c.id, 'READ')
    ), '[]'::jsonb);
END;
$$;

-- ============================================================
-- 6. Who may call what
-- ============================================================

REVOKE ALL ON FUNCTION golden_master.covenant_test_date(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.covenant_statements(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.covenant_evaluate(uuid, uuid, date, integer, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.statement_covenant(uuid, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.statement_covenant_value(uuid, uuid, integer, date, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.covenant_summary(uuid, date, integer, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.covenant_test(uuid, date, integer, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.deal_covenant_tests(uuid, date, date) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION golden_master.covenant_test_date(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.covenant_statements(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.covenant_evaluate(uuid, uuid, date, integer, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.statement_covenant(uuid, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.statement_covenant_value(uuid, uuid, integer, date, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.covenant_summary(uuid, date, integer, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.covenant_test(uuid, date, integer, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.deal_covenant_tests(uuid, date, date) TO authenticated, service_role;

-- ============================================================
-- 7. Store the calculated values again under these dates
-- ============================================================

DO $$
DECLARE
    v_attr uuid;
    v_id uuid;
BEGIN
    SELECT id INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = 'COVENANT_CURRENT';
    FOR v_id IN
        SELECT id FROM entity_instances.master_entities
        WHERE domain_code = 'DEAL_COVENANT' AND is_active
        ORDER BY entity_code
    LOOP
        PERFORM golden_master.enqueue_calc(v_attr, v_id, DATE '2024-01-01', DATE '9999-12-31', NULL, NULL, NULL);
        PERFORM golden_master.process_calc_invalidations(200, v_id);
    END LOOP;

    FOR v_id IN
        SELECT DISTINCT s.id
        FROM entity_instances.master_entities c
        CROSS JOIN LATERAL unnest(golden_master.related_ids(
            c.id, 'DOWN', ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'], CURRENT_DATE
        )) AS s(id)
        WHERE c.domain_code = 'DEAL_COVENANT' AND c.is_active
    LOOP
        PERFORM golden_master.refresh_statement_covenants(v_id);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
