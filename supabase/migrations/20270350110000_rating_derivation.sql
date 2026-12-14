-- Ratings worked out from the agencies' ratings, by rules kept as data.
--
-- A CLO test reads a security's Moody's rating factor, its place on the S&P and
-- Moody's scales and whether it is in the CCC bucket. Until now each was a field
-- someone typed or a seed wrote, so a downgrade moved nothing until the factor,
-- the scale position and the CCC flag were keyed again.
--
-- Two new kinds of calculation, run by the one calculation engine
-- (golden_master.eval_calc and its job processor), stored on the DERIVED source
-- like every materialized calculation, so they follow As Of and Known and the
-- compliance engine reads them as it reads any value:
--
--   RATING         The rating an indenture uses, from the agencies' ratings by
--                  ordered steps. The first step with a rating on its scale wins;
--                  it may be moved down a number of notches (a flat number, or
--                  by band of the rating it starts from), and adjustments move it
--                  further (on watch for downgrade: one notch). Scales line up by
--                  their ordinal property, so an S&P rating can stand in for a
--                  Moody's one. Expression:
--                    {"scale": "<output list>",
--                     "steps": [{"attribute": "<code>", "scale": "<list>",
--                                "notches_down": n,
--                                "bands": [{"through": <ordinal>, "notches_down": n}, ...]}],
--                     "adjust": [{"attribute": "<code>", "when": ["<value>", ...], "notches_down": n}]}
--   LIST_PROPERTY  A property of the list value an attribute holds: the rating
--                  factor of the rating used, or the CCC flag of either rating.
--                  Expression:
--                    {"sources": [{"attribute": "<code>", "list": "<list>"}, ...],
--                     "property": "<property_code>",
--                     "combine": "FIRST" | "ANY" | "ALL" | "MAX" | "MIN"}
--
-- Every attribute a step, adjustment or source names is a calc input (SELF, or
-- UP/DOWN with its relationship path), so a change to it queues the calculation
-- like any input. A change to a list property the calculation reads queues it
-- too, from the date the property changes (enqueue_list_dependents).
--
-- Which ratings feed which, and the notching, are data in the calc definitions
-- below and can be changed there; no code names a rating attribute.
--
-- The calculations added here:
--   CLO_MOODYS_DERIVED_RATING  Moody's rating used (new): DPR, else CFR, else the
--                              issuer rating, else the facility rating one notch
--                              down, else S&P two notches down (one through BBB-);
--                              one notch down more on watch for downgrade.
--   CLO_SP_DERIVED_RATING      S&P rating used (new): the S&P facility rating,
--                              else Moody's CFR one notch down through Baa3, two below.
--   CLO_MOODYS_RATING_FACTOR   rating_factor of the Moody's rating used.
--   CLO_MOODYS_RATING_ORDINAL  ordinal of the Moody's rating used.
--   CLO_SP_RATING_ORDINAL      ordinal of the S&P rating used.
--   CLO_IS_CCC                 ccc_bucket of either rating used.
-- A value a source supplied for one of these still counts when the calculation
-- has no result (golden_master.preference_decision: CALCULATED, then the source
-- sequence). A manual value still wins over both.

-- ============================================================
-- 1. The two kinds
-- ============================================================

ALTER TABLE metadata_register.calc_definitions
    DROP CONSTRAINT IF EXISTS calc_definitions_calc_kind_check;
ALTER TABLE metadata_register.calc_definitions
    ADD CONSTRAINT calc_definitions_calc_kind_check
    CHECK (calc_kind IN ('EXPRESSION', 'AGGREGATE', 'SERIES', 'DEFINITION', 'RATING', 'LIST_PROPERTY'));

COMMENT ON COLUMN metadata_register.calc_definitions.calc_kind IS
    'EXPRESSION, AGGREGATE, SERIES, DEFINITION (the record''s own components are the formula), RATING (a rating from ordered agency steps with notching) or LIST_PROPERTY (a property of the list value an attribute holds).';

-- The lists a calculation reads, from its expression.
CREATE OR REPLACE FUNCTION golden_master.calc_list_codes(p_expression JSONB)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT COALESCE(array_agg(DISTINCT code) FILTER (WHERE code IS NOT NULL), '{}')
    FROM (
        SELECT p_expression ->> 'scale' AS code
        UNION ALL
        SELECT s ->> 'scale' FROM jsonb_array_elements(COALESCE(p_expression -> 'steps', '[]'::jsonb)) s
        UNION ALL
        SELECT s ->> 'list' FROM jsonb_array_elements(COALESCE(p_expression -> 'sources', '[]'::jsonb)) s
    ) x;
$$;

-- One input of a calculation as it stood on p_as_of: the record it is read on
-- (the calc's own record, or the record its relationship path reaches) and its
-- value as text.
CREATE OR REPLACE FUNCTION golden_master.calc_input_text(
    p_calc_id UUID,
    p_entity_id UUID,
    p_attribute_code TEXT,
    p_as_of DATE,
    p_depth INTEGER,
    p_knowledge TIMESTAMPTZ DEFAULT NULL,
    OUT entity_id UUID,
    OUT value TEXT
)
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_input metadata_register.calc_inputs%ROWTYPE;
    v_literal JSONB;
BEGIN
    SELECT * INTO v_input
    FROM metadata_register.calc_inputs
    WHERE calc_definition_id = p_calc_id AND attribute_code = p_attribute_code
    ORDER BY ordinal
    LIMIT 1;
    IF NOT FOUND OR v_input.traversal = 'SELF' THEN
        entity_id := p_entity_id;
    ELSE
        entity_id := golden_master.related_one(p_entity_id, v_input.traversal, v_input.relationship_codes, p_as_of, p_knowledge);
    END IF;
    IF entity_id IS NULL THEN
        RETURN;
    END IF;
    v_literal := golden_master.golden_literal(entity_id, p_attribute_code, p_as_of, p_depth + 1, p_knowledge);
    IF v_literal IS NOT NULL AND jsonb_typeof(v_literal) <> 'null' THEN
        value := NULLIF(btrim(v_literal #>> '{}'), '');
    END IF;
END;
$$;

-- RATING: the rating used, with how it was reached.
--   {"value": "B3", "step": 2, "attribute": "CLO_MOODYS_CFR", "input": "B2",
--    "inputScale": "MOODYS_RATING_SCALE", "stepNotchesDown": 0, "notchesDown": 1,
--    "steps": [{"attribute", "value", "used", "note"}], "adjustments": [...]}
CREATE OR REPLACE FUNCTION golden_master.eval_rating(
    p_calc_id UUID,
    p_entity_id UUID,
    p_as_of DATE,
    p_depth INTEGER DEFAULT 0,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_expr JSONB;
    v_target TEXT;
    v_step JSONB;
    v_band JSONB;
    v_adj JSONB;
    v_n INTEGER := 0;
    v_input RECORD;
    v_scale TEXT;
    v_ord NUMERIC;
    v_notches INTEGER;
    v_chosen JSONB;
    v_steps JSONB := '[]'::jsonb;
    v_adjustments JSONB := '[]'::jsonb;
    v_total INTEGER;
    v_max NUMERIC;
    v_new NUMERIC;
    v_value TEXT;
BEGIN
    IF p_depth > 8 THEN
        RETURN NULL;
    END IF;
    SELECT expression INTO v_expr FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    v_target := v_expr ->> 'scale';
    IF v_target IS NULL THEN
        RETURN NULL;
    END IF;

    FOR v_step IN SELECT value FROM jsonb_array_elements(COALESCE(v_expr -> 'steps', '[]'::jsonb)) LOOP
        v_n := v_n + 1;
        IF v_chosen IS NOT NULL THEN
            v_steps := v_steps || jsonb_build_array(jsonb_build_object('attribute', v_step ->> 'attribute', 'used', false, 'note', 'not read: an earlier step has a rating'));
            CONTINUE;
        END IF;
        SELECT * INTO v_input FROM golden_master.calc_input_text(p_calc_id, p_entity_id, v_step ->> 'attribute', p_as_of, p_depth, p_knowledge);
        v_scale := COALESCE(v_step ->> 'scale', v_target);
        IF v_input.value IS NULL THEN
            v_steps := v_steps || jsonb_build_array(jsonb_build_object('attribute', v_step ->> 'attribute', 'used', false, 'note', 'no rating'));
            CONTINUE;
        END IF;
        v_ord := NULLIF(metadata_register.list_property(v_scale, v_input.value, 'ordinal', p_as_of, p_knowledge), '')::NUMERIC;
        IF v_ord IS NULL THEN
            v_steps := v_steps || jsonb_build_array(jsonb_build_object('attribute', v_step ->> 'attribute', 'value', v_input.value, 'used', false, 'note', 'not on the scale'));
            CONTINUE;
        END IF;

        v_notches := COALESCE((v_step ->> 'notches_down')::INTEGER, 0);
        IF jsonb_typeof(v_step -> 'bands') = 'array' THEN
            FOR v_band IN SELECT value FROM jsonb_array_elements(v_step -> 'bands') LOOP
                IF v_band ->> 'through' IS NULL OR v_ord <= (v_band ->> 'through')::NUMERIC THEN
                    v_notches := COALESCE((v_band ->> 'notches_down')::INTEGER, 0);
                    EXIT;
                END IF;
            END LOOP;
        END IF;

        v_chosen := jsonb_build_object(
            'step', v_n, 'attribute', v_step ->> 'attribute', 'input', v_input.value,
            'inputEntityId', v_input.entity_id, 'inputScale', v_scale,
            'inputOrdinal', v_ord, 'stepNotchesDown', v_notches);
        v_steps := v_steps || jsonb_build_array(jsonb_build_object(
            'attribute', v_step ->> 'attribute', 'value', v_input.value, 'used', true,
            'note', CASE WHEN v_notches = 0 THEN 'used as it stands'
                         WHEN v_notches = 1 THEN 'used, one notch down'
                         WHEN v_notches > 1 THEN 'used, ' || v_notches || ' notches down'
                         ELSE 'used, ' || abs(v_notches) || ' notch(es) up' END));
    END LOOP;

    IF v_chosen IS NULL THEN
        RETURN jsonb_build_object('value', NULL, 'steps', v_steps, 'adjustments', '[]'::jsonb, 'notchesDown', 0);
    END IF;

    v_total := (v_chosen ->> 'stepNotchesDown')::INTEGER;
    FOR v_adj IN SELECT value FROM jsonb_array_elements(COALESCE(v_expr -> 'adjust', '[]'::jsonb)) LOOP
        SELECT * INTO v_input FROM golden_master.calc_input_text(p_calc_id, p_entity_id, v_adj ->> 'attribute', p_as_of, p_depth, p_knowledge);
        IF v_input.value IS NOT NULL AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(COALESCE(v_adj -> 'when', '[]'::jsonb)) w
            WHERE upper(w) = upper(v_input.value)
        ) THEN
            v_total := v_total + COALESCE((v_adj ->> 'notches_down')::INTEGER, 0);
            v_adjustments := v_adjustments || jsonb_build_array(jsonb_build_object(
                'attribute', v_adj ->> 'attribute', 'value', v_input.value,
                'notchesDown', COALESCE((v_adj ->> 'notches_down')::INTEGER, 0)));
        END IF;
    END LOOP;

    v_max := metadata_register.list_property_max(v_target, 'ordinal', p_as_of, p_knowledge);
    v_new := GREATEST(1, LEAST(COALESCE(v_max, 1), (v_chosen ->> 'inputOrdinal')::NUMERIC + v_total));
    v_value := metadata_register.list_value_with_property(v_target, 'ordinal', v_new, p_as_of, p_knowledge);

    RETURN v_chosen || jsonb_build_object(
        'value', v_value, 'scale', v_target, 'ordinal', v_new, 'notchesDown', v_total,
        'steps', v_steps, 'adjustments', v_adjustments);
END;
$$;

-- LIST_PROPERTY: the property, with each source it was read from.
--   {"value": 2720 | "true" | "text", "property": "rating_factor", "combine": "FIRST",
--    "dataType": "NUMBER", "sources": [{"attribute", "list", "input", "value"}]}
CREATE OR REPLACE FUNCTION golden_master.eval_list_property(
    p_calc_id UUID,
    p_entity_id UUID,
    p_as_of DATE,
    p_depth INTEGER DEFAULT 0,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_expr JSONB;
    v_property TEXT;
    v_combine TEXT;
    v_type TEXT;
    v_src JSONB;
    v_input RECORD;
    v_prop TEXT;
    v_sources JSONB := '[]'::jsonb;
    v_values TEXT[] := '{}';
    v_result TEXT;
BEGIN
    IF p_depth > 8 THEN
        RETURN NULL;
    END IF;
    SELECT expression INTO v_expr FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    v_property := v_expr ->> 'property';
    v_combine := upper(COALESCE(v_expr ->> 'combine', 'FIRST'));

    SELECT p.data_type INTO v_type
    FROM metadata_register.reference_list_properties p
    JOIN metadata_register.reference_lists rl ON rl.id = p.list_id
    WHERE rl.list_code = v_expr -> 'sources' -> 0 ->> 'list'
      AND p.property_code = v_property;

    FOR v_src IN SELECT value FROM jsonb_array_elements(COALESCE(v_expr -> 'sources', '[]'::jsonb)) LOOP
        SELECT * INTO v_input FROM golden_master.calc_input_text(p_calc_id, p_entity_id, v_src ->> 'attribute', p_as_of, p_depth, p_knowledge);
        v_prop := CASE WHEN v_input.value IS NULL THEN NULL
                       ELSE metadata_register.list_property(v_src ->> 'list', v_input.value, v_property, p_as_of, p_knowledge) END;
        v_sources := v_sources || jsonb_build_array(jsonb_build_object(
            'attribute', v_src ->> 'attribute', 'list', v_src ->> 'list',
            'input', v_input.value, 'inputEntityId', v_input.entity_id, 'value', v_prop));
        IF v_prop IS NOT NULL THEN
            v_values := v_values || v_prop;
        END IF;
    END LOOP;

    IF cardinality(v_values) > 0 THEN
        v_result := CASE v_combine
            WHEN 'ANY' THEN CASE WHEN 'true' = ANY (v_values) THEN 'true' ELSE 'false' END
            WHEN 'ALL' THEN CASE WHEN 'false' = ANY (v_values) THEN 'false' ELSE 'true' END
            WHEN 'MAX' THEN (SELECT MAX(x::NUMERIC)::TEXT FROM unnest(v_values) x)
            WHEN 'MIN' THEN (SELECT MIN(x::NUMERIC)::TEXT FROM unnest(v_values) x)
            ELSE v_values[1]
        END;
    END IF;

    RETURN jsonb_build_object(
        'value', CASE WHEN v_result IS NULL THEN 'null'::jsonb
                      WHEN v_type = 'NUMBER' THEN to_jsonb(v_result::NUMERIC)
                      ELSE to_jsonb(v_result) END,
        'property', v_property, 'combine', v_combine, 'dataType', v_type,
        'sources', v_sources);
END;
$$;

-- What a calculation stores for a date, as JSON: a number or text.
CREATE OR REPLACE FUNCTION golden_master.eval_calc_literal(
    p_calc_id UUID,
    p_entity_id UUID,
    p_as_of DATE,
    p_depth INTEGER DEFAULT 0,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_kind TEXT;
    v_out JSONB;
    v_numeric NUMERIC;
BEGIN
    SELECT calc_kind INTO v_kind FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    IF v_kind = 'RATING' THEN
        v_out := golden_master.eval_rating(p_calc_id, p_entity_id, p_as_of, p_depth, p_knowledge) -> 'value';
    ELSIF v_kind = 'LIST_PROPERTY' THEN
        v_out := golden_master.eval_list_property(p_calc_id, p_entity_id, p_as_of, p_depth, p_knowledge) -> 'value';
    ELSE
        v_numeric := golden_master.eval_calc(p_calc_id, p_entity_id, p_as_of, p_depth);
        v_out := CASE WHEN v_numeric IS NULL THEN NULL ELSE to_jsonb(v_numeric) END;
    END IF;
    IF v_out IS NULL OR jsonb_typeof(v_out) = 'null' THEN
        RETURN 'null'::jsonb;
    END IF;
    RETURN v_out;
END;
$$;

-- A list property changed: queue every calculation that reads the list, for
-- every record that holds one of its inputs, from the date the change applies.
CREATE OR REPLACE FUNCTION golden_master.enqueue_list_dependents(p_list_code TEXT, p_from DATE, p_cause TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_calc RECORD;
    v_ids UUID[];
    v_inputs UUID[];
    v_entity UUID;
    v_count INTEGER := 0;
BEGIN
    IF current_setting('golden_master.suppress_calc_enqueue', TRUE) = '1' THEN
        RETURN 0;
    END IF;
    FOR v_calc IN
        SELECT cd.id, cd.attribute_id, cd.domain_code
        FROM metadata_register.calc_definitions cd
        WHERE cd.calc_kind IN ('RATING', 'LIST_PROPERTY')
          AND cd.evaluation_mode = 'MATERIALIZED'
          AND p_list_code = ANY (golden_master.calc_list_codes(cd.expression))
    LOOP
        SELECT array_agg(ar.id) INTO v_inputs
        FROM metadata_register.calc_inputs ci
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
        WHERE ci.calc_definition_id = v_calc.id AND ci.traversal = 'SELF';
        IF v_inputs IS NULL THEN
            CONTINUE;
        END IF;
        v_ids := reporting.resolve_entities('DOMAIN', v_calc.domain_code, NULL, NULL, FALSE, CURRENT_DATE, NULL);
        FOR v_entity IN
            SELECT DISTINCT w.entity_id
            FROM golden_master.winning_attribute_values(v_ids, v_inputs, CURRENT_DATE, NOW()) w
        LOOP
            PERFORM golden_master.enqueue_calc(v_calc.attribute_id, v_entity, COALESCE(p_from, DATE '1900-01-01'), DATE '9999-12-31', NULL, left(p_cause, 100), p_from);
            v_count := v_count + 1;
        END LOOP;
    END LOOP;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION golden_master.enqueue_list_dependents(TEXT, DATE, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION golden_master.enqueue_list_dependents(TEXT, DATE, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION golden_master.enqueue_from_list_property()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, metadata_register, pg_temp
AS $$
DECLARE
    v_list TEXT;
    v_property TEXT;
BEGIN
    SELECT rl.list_code, p.property_code INTO v_list, v_property
    FROM metadata_register.reference_list_properties p
    JOIN metadata_register.reference_lists rl ON rl.id = p.list_id
    WHERE p.id = NEW.property_id;
    PERFORM golden_master.enqueue_list_dependents(v_list, NEW.valid_from, 'LIST ' || v_list || '.' || v_property);
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION golden_master.enqueue_from_list_property() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_enqueue_calc_from_list_property
    AFTER INSERT ON metadata_register.reference_list_value_properties
    FOR EACH ROW EXECUTE FUNCTION golden_master.enqueue_from_list_property();

REVOKE ALL ON FUNCTION golden_master.calc_input_text(UUID, UUID, TEXT, DATE, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.eval_rating(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.eval_list_property(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.eval_calc_literal(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.calc_list_codes(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.calc_input_text(UUID, UUID, TEXT, DATE, INTEGER, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.eval_rating(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.eval_list_property(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.eval_calc_literal(UUID, UUID, DATE, INTEGER, TIMESTAMPTZ) TO authenticated, service_role;

-- ============================================================
-- 2. The engine runs them
-- ============================================================
-- The job processor stores RATING and LIST_PROPERTY results as text or a number,
-- and picks its next job without working out every queued job's depth again.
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
    v_kind TEXT;
    v_literal JSONB;
    v_changed BOOLEAN;
    v_next DATE;
BEGIN
    LOOP
        EXIT WHEN v_processed + v_failed >= v_limit;

        -- A calculation's depth is worked out once per calculation, not once per
        -- queued job: with hundreds queued, picking the next job was most of the run.
        WITH depths AS MATERIALIZED (
            SELECT x.calc_attribute_id, golden_master.calc_depth(x.calc_attribute_id) AS depth
            FROM (
                SELECT DISTINCT q.calc_attribute_id
                FROM golden_master.calc_invalidations q
                WHERE q.status = 'PENDING'
            ) x
        )
        SELECT i.* INTO v_job
        FROM golden_master.calc_invalidations i
        JOIN depths d ON d.calc_attribute_id = i.calc_attribute_id
        WHERE i.status = 'PENDING'
          AND (i.not_before IS NULL OR i.not_before <= CURRENT_DATE)
          AND (p_entity_id IS NULL OR i.entity_id = p_entity_id)
        ORDER BY d.depth, i.window_start, i.enqueued_at
        LIMIT 1
        FOR UPDATE OF i SKIP LOCKED;

        EXIT WHEN NOT FOUND;

        UPDATE golden_master.calc_invalidations
        SET status = 'RUNNING', started_at = clock_timestamp(), last_error = NULL
        WHERE id = v_job.id;

        BEGIN
            SELECT id, calc_kind INTO v_calc_id, v_kind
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
                IF v_kind IN ('RATING', 'LIST_PROPERTY') THEN
                    -- These store text (a rating, a flag) as well as numbers.
                    v_literal := golden_master.eval_calc_literal(v_calc_id, v_job.entity_id, v_row.as_of, 0);
                    v_slices := v_slices || jsonb_build_array(CASE
                        WHEN jsonb_typeof(v_literal) = 'string' THEN jsonb_build_object(
                            'valid_from', v_row.as_of, 'valid_to', v_row.valid_to, 'text', v_literal #>> '{}')
                        WHEN jsonb_typeof(v_literal) = 'boolean' THEN jsonb_build_object(
                            'valid_from', v_row.as_of, 'valid_to', v_row.valid_to, 'text', v_literal::TEXT)
                        ELSE jsonb_build_object(
                            'valid_from', v_row.as_of, 'valid_to', v_row.valid_to, 'value', v_literal)
                    END);
                ELSE
                    v_value := golden_master.eval_calc(v_calc_id, v_job.entity_id, v_row.as_of, 0);
                    v_slices := v_slices || jsonb_build_array(jsonb_build_object(
                        'valid_from', v_row.as_of,
                        'valid_to', v_row.valid_to,
                        'value', v_value
                    ));
                END IF;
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

-- eval_calc answers a LIST_PROPERTY that gives a number.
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

    -- RATING gives text; LIST_PROPERTY a number when its property is one.
    IF v_def.calc_kind IN ('RATING', 'LIST_PROPERTY') THEN
        v_result := golden_master.eval_calc_literal(p_calc_id, p_entity_id, p_as_of, p_depth);
        IF jsonb_typeof(v_result) = 'number' THEN
            RETURN (v_result #>> '{}')::NUMERIC;
        END IF;
        RETURN NULL;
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

-- A calculation that reads a list also changes on the dates the list's properties change.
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
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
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
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
            UNION
            SELECT eav.valid_from
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN LATERAL unnest(golden_master.related_ids(p_entity_id, ci.traversal, ci.relationship_codes, v_cap)) AS related(entity_id) ON TRUE
            JOIN golden_master.entity_attribute_values eav
              ON eav.entity_id = related.entity_id
                AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
             AND eav.attribute_id = ar.id
             AND eav.source_id = eav.golden_source_id
             AND eav.system_to = golden_master.open_system_to()
            WHERE ci.calc_definition_id = p_calc_id
              AND ci.traversal <> 'SELF'
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
            UNION
            -- A rating or list calculation changes wherever any value of an
            -- input starts or ends, whichever source holds it: a past slice
            -- carries no golden source, and the rating read on each date is the
            -- winning one then.
            SELECT b.changes_on
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN LATERAL unnest(CASE WHEN ci.traversal = 'SELF' THEN ARRAY[p_entity_id]
                                     ELSE golden_master.related_ids(p_entity_id, ci.traversal, ci.relationship_codes, v_cap) END) AS related(entity_id) ON TRUE
            JOIN golden_master.entity_attribute_values eav
              ON eav.entity_id = related.entity_id
             AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
             AND eav.attribute_id = ar.id
             AND eav.system_to = golden_master.open_system_to()
            CROSS JOIN LATERAL (VALUES (eav.valid_from), (eav.valid_to + 1)) AS b(changes_on)
            WHERE v_def.calc_kind IN ('RATING', 'LIST_PROPERTY')
              AND ci.calc_definition_id = p_calc_id
              AND b.changes_on > p_window_start
              AND b.changes_on <= v_cap
            UNION
            -- A list property the calculation reads starts or ends.
            SELECT b.changes_on
            FROM metadata_register.reference_lists rl
            JOIN metadata_register.reference_list_properties lp ON lp.list_id = rl.id
            JOIN metadata_register.reference_list_value_properties vp ON vp.property_id = lp.id
            CROSS JOIN LATERAL (VALUES (vp.valid_from), (vp.valid_to + 1)) AS b(changes_on)
            WHERE v_def.calc_kind IN ('RATING', 'LIST_PROPERTY')
              AND rl.list_code = ANY (golden_master.calc_list_codes(v_def.expression))
              AND vp.system_to = golden_master.open_system_to()
              AND vp.valid_to < DATE '9999-12-31'
              AND b.changes_on > p_window_start
              AND b.changes_on <= v_cap
            UNION
            SELECT vp.valid_from
            FROM metadata_register.reference_lists rl
            JOIN metadata_register.reference_list_properties lp ON lp.list_id = rl.id
            JOIN metadata_register.reference_list_value_properties vp ON vp.property_id = lp.id
            WHERE v_def.calc_kind IN ('RATING', 'LIST_PROPERTY')
              AND rl.list_code = ANY (golden_master.calc_list_codes(v_def.expression))
              AND vp.system_to = golden_master.open_system_to()
              AND vp.valid_from > p_window_start
              AND vp.valid_from <= v_cap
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

-- RATING and LIST_PROPERTY calcs are checked like the others.
CREATE OR REPLACE FUNCTION metadata_register.assert_calc_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'metadata_register', 'pg_temp'
AS $function$
DECLARE
    v_def metadata_register.calc_definitions%ROWTYPE;
    v_refs TEXT[];
    v_missing TEXT;
BEGIN
    SELECT * INTO v_def FROM metadata_register.calc_definitions WHERE id = NEW.id;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF v_def.calc_kind = 'AGGREGATE' OR v_def.calc_kind = 'SERIES' THEN
        IF v_def.evaluation_mode <> 'MATERIALIZED' THEN
            RAISE EXCEPTION '% calcs are materialized', v_def.calc_kind;
        END IF;
    END IF;

    IF v_def.evaluation_mode = 'ON_READ' AND v_def.calc_kind <> 'EXPRESSION' THEN
        RAISE EXCEPTION 'On-read calcs must be expressions';
    END IF;

    IF EXISTS (
        SELECT 1 FROM metadata_register.calc_inputs ci
        WHERE ci.calc_definition_id = v_def.id
          AND (
              (ci.traversal = 'SELF' AND cardinality(ci.relationship_codes) > 0)
              OR (ci.traversal <> 'SELF' AND cardinality(ci.relationship_codes) = 0)
          )
    ) THEN
        RAISE EXCEPTION 'SELF inputs have no relationship path; UP and DOWN inputs require one';
    END IF;

    IF v_def.calc_kind = 'EXPRESSION' THEN
        IF v_def.expression IS NULL THEN
            RAISE EXCEPTION 'Expression calcs require an expression';
        END IF;
        v_refs := metadata_register.expr_refs(v_def.expression);
        SELECT ref INTO v_missing
        FROM unnest(v_refs) AS ref
        WHERE upper(ref) <> 'CURRENT_DATE'
          AND NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs ci
            WHERE ci.calc_definition_id = v_def.id
              AND ci.input_role = 'OPERAND'
              AND ci.attribute_code = ref
        )
        LIMIT 1;
        IF v_missing IS NOT NULL THEN
            RAISE EXCEPTION 'Expression ref % has no OPERAND input', v_missing;
        END IF;
    ELSIF v_def.calc_kind = 'AGGREGATE' THEN
        IF v_def.aggregate_fn IS NULL THEN
            RAISE EXCEPTION 'Aggregate calcs require an aggregate function';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs ci
            WHERE ci.calc_definition_id = v_def.id AND ci.input_role = 'MEASURE'
        ) THEN
            RAISE EXCEPTION 'Aggregate calcs require a MEASURE input';
        END IF;
        IF v_def.aggregate_fn = 'WAVG' AND NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs ci
            WHERE ci.calc_definition_id = v_def.id AND ci.input_role = 'WEIGHT'
        ) THEN
            RAISE EXCEPTION 'Weighted average calcs require a WEIGHT input';
        END IF;
    ELSIF v_def.calc_kind = 'SERIES' THEN
        IF v_def.series_fn IS NULL THEN
            RAISE EXCEPTION 'Series calcs require a series function';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs
            WHERE calc_definition_id = v_def.id AND input_role = 'AMOUNT'
        ) OR NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs
            WHERE calc_definition_id = v_def.id AND input_role = 'FLOW_DATE'
        ) OR NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs
            WHERE calc_definition_id = v_def.id AND input_role = 'TERMINAL'
        ) THEN
            RAISE EXCEPTION 'Series calcs require AMOUNT, FLOW_DATE, and TERMINAL inputs';
        END IF;
    ELSIF v_def.calc_kind IN ('RATING', 'LIST_PROPERTY') THEN
        IF v_def.evaluation_mode <> 'MATERIALIZED' THEN
            RAISE EXCEPTION '% calcs are materialized', v_def.calc_kind;
        END IF;
        IF v_def.expression IS NULL THEN
            RAISE EXCEPTION '% calcs require an expression', v_def.calc_kind;
        END IF;
        IF v_def.calc_kind = 'RATING' AND (
            v_def.expression ->> 'scale' IS NULL
            OR jsonb_typeof(v_def.expression -> 'steps') <> 'array'
            OR jsonb_array_length(v_def.expression -> 'steps') = 0
        ) THEN
            RAISE EXCEPTION 'Rating calcs require a scale and at least one step';
        END IF;
        IF v_def.calc_kind = 'LIST_PROPERTY' AND (
            v_def.expression ->> 'property' IS NULL
            OR jsonb_typeof(v_def.expression -> 'sources') <> 'array'
            OR jsonb_array_length(v_def.expression -> 'sources') = 0
        ) THEN
            RAISE EXCEPTION 'List property calcs require a property and at least one source';
        END IF;
        SELECT code INTO v_missing
        FROM (
            SELECT s ->> 'attribute' AS code FROM jsonb_array_elements(COALESCE(v_def.expression -> 'steps', '[]'::jsonb)) s
            UNION ALL
            SELECT s ->> 'attribute' FROM jsonb_array_elements(COALESCE(v_def.expression -> 'adjust', '[]'::jsonb)) s
            UNION ALL
            SELECT s ->> 'attribute' FROM jsonb_array_elements(COALESCE(v_def.expression -> 'sources', '[]'::jsonb)) s
        ) refs
        WHERE NOT EXISTS (
            SELECT 1 FROM metadata_register.calc_inputs ci
            WHERE ci.calc_definition_id = v_def.id
              AND ci.input_role = 'OPERAND'
              AND ci.attribute_code = refs.code
        )
        LIMIT 1;
        IF v_missing IS NOT NULL THEN
            RAISE EXCEPTION 'Rating or list attribute % has no OPERAND input', v_missing;
        END IF;
        SELECT code INTO v_missing
        FROM unnest(golden_master.calc_list_codes(v_def.expression)) AS code
        WHERE NOT EXISTS (SELECT 1 FROM metadata_register.reference_lists rl WHERE rl.list_code = code)
        LIMIT 1;
        IF v_missing IS NOT NULL THEN
            RAISE EXCEPTION 'List % does not exist', v_missing;
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

-- explain_calc shows a rating's steps and a list property's sources.
CREATE OR REPLACE FUNCTION public.explain_calc(p_entity_id uuid, p_attribute_code text, p_as_of date DEFAULT NULL::date, p_knowledge timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_as_of DATE := COALESCE(p_as_of, CURRENT_DATE);
    v_def metadata_register.calc_definitions%ROWTYPE;
    v_code TEXT;
    v_input metadata_register.calc_inputs%ROWTYPE;
    v_amount metadata_register.calc_inputs%ROWTYPE;
    v_date metadata_register.calc_inputs%ROWTYPE;
    v_terminal metadata_register.calc_inputs%ROWTYPE;
    v_weight_code TEXT;
    v_components JSONB := '[]'::jsonb;
    v_count INTEGER := 0;
    v_truncated BOOLEAN := FALSE;
    v_limit INTEGER := 40;
    v_entity UUID;
    v_ids UUID[];
    v_result JSONB;
    v_numeric NUMERIC;
    v_text TEXT;
    v_flow_date DATE;
    v_amount_value NUMERIC;
BEGIN
    -- Callers see only records they may read. Server code is trusted.
    PERFORM tenancy.assert_entity_access(p_entity_id, 'READ');
    SELECT cd.* INTO v_def
    FROM metadata_register.calc_definitions cd
    JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
    WHERE ar.attribute_code = p_attribute_code;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT ar.attribute_code INTO v_code
    FROM metadata_register.attribute_register ar
    WHERE ar.id = v_def.attribute_id;

    IF v_def.calc_kind = 'EXPRESSION' THEN
        FOR v_input IN
            SELECT * FROM metadata_register.calc_inputs
            WHERE calc_definition_id = v_def.id AND input_role = 'OPERAND'
            ORDER BY ordinal, attribute_code
        LOOP
            v_entity := golden_master.operand_entity(
                v_def.id, p_entity_id, v_input.attribute_code, v_input.traversal,
                v_input.relationship_codes, v_as_of, v_def.expression, p_knowledge
            );
            v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                v_def.domain_code, v_entity, v_input.attribute_code, v_input.input_role,
                v_input.traversal, v_input.relationship_codes, v_as_of, 1, NULL, p_knowledge
            ));
        END LOOP;
        v_result := golden_master.eval_expression_result(v_def.id, p_entity_id, v_as_of, 0, p_knowledge);
        IF v_result IS NOT NULL AND jsonb_typeof(v_result) <> 'null' THEN
            v_text := v_result #>> '{}';
        END IF;
    ELSIF v_def.calc_kind = 'AGGREGATE' THEN
        SELECT * INTO v_input
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = v_def.id AND input_role = 'MEASURE'
        LIMIT 1;

        SELECT attribute_code INTO v_weight_code
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = v_def.id AND input_role = 'WEIGHT'
        LIMIT 1;

        IF v_input.attribute_code IS NOT NULL THEN
        v_ids := golden_master.related_ids(p_entity_id, v_input.traversal, v_input.relationship_codes, v_as_of);
        IF v_ids IS NOT NULL THEN
            FOREACH v_entity IN ARRAY v_ids LOOP
                v_count := v_count + 1;
                IF v_count > v_limit THEN
                    v_truncated := TRUE;
                    EXIT;
                END IF;
                v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                    v_def.domain_code, v_entity, v_input.attribute_code, 'MEASURE',
                    v_input.traversal, v_input.relationship_codes, v_as_of, 1, NULL
                ));
                IF v_weight_code IS NOT NULL THEN
                    v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                        v_def.domain_code, v_entity, v_weight_code, 'WEIGHT',
                        v_input.traversal, v_input.relationship_codes, v_as_of, 1, NULL
                    ));
                END IF;
            END LOOP;
        END IF;
        END IF;
        v_numeric := golden_master.eval_calc(v_def.id, p_entity_id, v_as_of, 0);
        IF v_numeric IS NOT NULL THEN
            v_text := v_numeric::TEXT;
        END IF;
    ELSIF v_def.calc_kind IN ('RATING', 'LIST_PROPERTY') THEN
        -- Each rating or source read, with what it did, then the answer.
        v_result := CASE v_def.calc_kind
            WHEN 'RATING' THEN golden_master.eval_rating(v_def.id, p_entity_id, v_as_of, 0, p_knowledge)
            ELSE golden_master.eval_list_property(v_def.id, p_entity_id, v_as_of, 0, p_knowledge)
        END;
        FOR v_input IN
            SELECT * FROM metadata_register.calc_inputs
            WHERE calc_definition_id = v_def.id AND input_role = 'OPERAND'
            ORDER BY ordinal, attribute_code
        LOOP
            v_entity := CASE WHEN v_input.traversal = 'SELF' THEN p_entity_id
                             ELSE golden_master.related_one(p_entity_id, v_input.traversal, v_input.relationship_codes, v_as_of, p_knowledge) END;
            SELECT COALESCE(
                       (SELECT s ->> 'note' FROM jsonb_array_elements(COALESCE(v_result -> 'steps', '[]'::jsonb)) s
                        WHERE s ->> 'attribute' = v_input.attribute_code LIMIT 1),
                       (SELECT 'moves the rating ' || (s ->> 'notchesDown') || ' notch(es) down'
                        FROM jsonb_array_elements(COALESCE(v_result -> 'adjustments', '[]'::jsonb)) s
                        WHERE s ->> 'attribute' = v_input.attribute_code LIMIT 1),
                       (SELECT CASE WHEN s ->> 'value' IS NULL THEN 'not on ' || (s ->> 'list')
                                    ELSE (v_result ->> 'property') || ' ' || (s ->> 'value') || ' on ' || (s ->> 'list') END
                        FROM jsonb_array_elements(COALESCE(v_result -> 'sources', '[]'::jsonb)) s
                        WHERE s ->> 'attribute' = v_input.attribute_code AND s ->> 'input' IS NOT NULL LIMIT 1))
              INTO v_text;
            v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                v_def.domain_code, v_entity, v_input.attribute_code, v_input.input_role,
                v_input.traversal, v_input.relationship_codes, v_as_of, 1, v_text, p_knowledge
            ));
        END LOOP;
        v_text := NULLIF(v_result -> 'value', 'null'::jsonb) #>> '{}';
    ELSE
        SELECT * INTO v_amount
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = v_def.id AND input_role = 'AMOUNT'
        LIMIT 1;
        SELECT * INTO v_date
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = v_def.id AND input_role = 'FLOW_DATE'
        LIMIT 1;
        SELECT * INTO v_terminal
        FROM metadata_register.calc_inputs
        WHERE calc_definition_id = v_def.id AND input_role = 'TERMINAL'
        LIMIT 1;

        IF v_amount.attribute_code IS NOT NULL THEN
        v_ids := golden_master.related_ids(p_entity_id, v_amount.traversal, v_amount.relationship_codes, v_as_of);
        IF v_ids IS NOT NULL THEN
            FOREACH v_entity IN ARRAY v_ids LOOP
                v_amount_value := golden_master.golden_numeric(v_entity, v_amount.attribute_code, v_as_of, 1);
                v_flow_date := golden_master.golden_date(v_entity, v_date.attribute_code, v_as_of);
                IF v_amount_value IS NULL OR v_flow_date IS NULL OR v_flow_date > v_as_of THEN
                    CONTINUE;
                END IF;
                v_count := v_count + 1;
                IF v_count > v_limit THEN
                    v_truncated := TRUE;
                    EXIT;
                END IF;
                v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                    v_def.domain_code, v_entity, v_amount.attribute_code, 'AMOUNT',
                    v_amount.traversal, v_amount.relationship_codes, v_as_of, 1, v_flow_date::TEXT
                ));
            END LOOP;
        END IF;
        END IF;

        IF v_terminal.attribute_code IS NOT NULL THEN
            v_components := v_components || jsonb_build_array(golden_master.describe_calc_component(
                v_def.domain_code, p_entity_id, v_terminal.attribute_code, 'TERMINAL',
                'SELF', '{}'::text[], v_as_of, 1, 'Terminal value'
            ));
        END IF;
        v_numeric := golden_master.eval_calc(v_def.id, p_entity_id, v_as_of, 0);
        IF v_numeric IS NOT NULL THEN
            v_text := v_numeric::TEXT;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'attributeCode', v_code,
        'calcKind', v_def.calc_kind,
        'domainCode', v_def.domain_code,
        'expression', v_def.expression,
        'value', v_text,
        'truncated', v_truncated,
        'components', v_components,
        'detail', CASE WHEN v_def.calc_kind IN ('RATING', 'LIST_PROPERTY') THEN v_result END
    );
END;
$function$;

-- ============================================================
-- 3. The ratings used, and what they give
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
) VALUES
    ('CLO_MOODYS_DERIVED_RATING', 'Moody''s Rating Used', 'STRING',
     'The Moody''s rating the CLO tests use, worked out from the agencies'' ratings by the rating rules: rating factor, scale position and CCC bucket all follow it.',
     'SECURITY', 'MOODYS_RATING_SCALE', FALSE, FALSE, 100, 'CLO Ratings', 119, FALSE, TRUE, TRUE, 'VALID_TIME'),
    ('CLO_SP_DERIVED_RATING', 'S&P Rating Used', 'STRING',
     'The S&P rating the CLO tests use, worked out from the agencies'' ratings by the rating rules.',
     'SECURITY', 'SP_RATING_SCALE', FALSE, FALSE, 100, 'CLO Ratings', 124, FALSE, TRUE, TRUE, 'VALID_TIME')
ON CONFLICT (attribute_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code AND t.template_code = 'SECURITY_STANDARD'
WHERE a.attribute_code IN ('CLO_MOODYS_DERIVED_RATING', 'CLO_SP_DERIVED_RATING')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- The calculations. Each is MATERIALIZED and changes when an input changes.
INSERT INTO metadata_register.calc_definitions (
    attribute_id, domain_code, calc_kind, evaluation_mode, time_impact, output_grain, expression
)
SELECT ar.id, 'SECURITY', v.kind, 'MATERIALIZED', 'FORWARD', 'ON_INPUT_CHANGE', v.expression::jsonb
FROM (VALUES
    ('CLO_MOODYS_DERIVED_RATING', 'RATING', '{
        "scale": "MOODYS_RATING_SCALE",
        "steps": [
            {"attribute": "CLO_MOODYS_DPR", "scale": "MOODYS_RATING_SCALE"},
            {"attribute": "CLO_MOODYS_CFR", "scale": "MOODYS_RATING_SCALE"},
            {"attribute": "MOODYS_ISSUER_RATING", "scale": "MOODYS_RATING_SCALE"},
            {"attribute": "CLO_MOODYS_FACILITY_RATING", "scale": "MOODYS_RATING_SCALE", "notches_down": 1},
            {"attribute": "CLO_SP_FACILITY_RATING", "scale": "SP_RATING_SCALE",
             "bands": [{"through": 10, "notches_down": 1}, {"notches_down": 2}]}
        ],
        "adjust": [{"attribute": "CLO_RATING_OUTLOOK", "when": ["WATCH_NEGATIVE"], "notches_down": 1}]
    }'),
    ('CLO_SP_DERIVED_RATING', 'RATING', '{
        "scale": "SP_RATING_SCALE",
        "steps": [
            {"attribute": "CLO_SP_FACILITY_RATING", "scale": "SP_RATING_SCALE"},
            {"attribute": "CLO_MOODYS_CFR", "scale": "MOODYS_RATING_SCALE",
             "bands": [{"through": 10, "notches_down": 1}, {"notches_down": 2}]}
        ]
    }'),
    ('CLO_MOODYS_RATING_FACTOR', 'LIST_PROPERTY', '{
        "sources": [{"attribute": "CLO_MOODYS_DERIVED_RATING", "list": "MOODYS_RATING_SCALE"}],
        "property": "rating_factor", "combine": "FIRST"
    }'),
    ('CLO_MOODYS_RATING_ORDINAL', 'LIST_PROPERTY', '{
        "sources": [{"attribute": "CLO_MOODYS_DERIVED_RATING", "list": "MOODYS_RATING_SCALE"}],
        "property": "ordinal", "combine": "FIRST"
    }'),
    ('CLO_SP_RATING_ORDINAL', 'LIST_PROPERTY', '{
        "sources": [{"attribute": "CLO_SP_DERIVED_RATING", "list": "SP_RATING_SCALE"}],
        "property": "ordinal", "combine": "FIRST"
    }'),
    ('CLO_IS_CCC', 'LIST_PROPERTY', '{
        "sources": [
            {"attribute": "CLO_MOODYS_DERIVED_RATING", "list": "MOODYS_RATING_SCALE"},
            {"attribute": "CLO_SP_DERIVED_RATING", "list": "SP_RATING_SCALE"}
        ],
        "property": "ccc_bucket", "combine": "ANY"
    }')
) AS v(code, kind, expression)
JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.code
ON CONFLICT (attribute_id) DO NOTHING;

INSERT INTO metadata_register.calc_inputs (
    calc_definition_id, input_role, attribute_code, traversal, relationship_codes, ordinal
)
SELECT cd.id, 'OPERAND', v.input_code, v.traversal, v.path::text[], v.ordinal
FROM (VALUES
    ('CLO_MOODYS_DERIVED_RATING', 'CLO_MOODYS_DPR', 'SELF', '{}', 1),
    ('CLO_MOODYS_DERIVED_RATING', 'CLO_MOODYS_CFR', 'SELF', '{}', 2),
    ('CLO_MOODYS_DERIVED_RATING', 'MOODYS_ISSUER_RATING', 'DOWN', '{SECURITY_ISSUER}', 3),
    ('CLO_MOODYS_DERIVED_RATING', 'CLO_MOODYS_FACILITY_RATING', 'SELF', '{}', 4),
    ('CLO_MOODYS_DERIVED_RATING', 'CLO_SP_FACILITY_RATING', 'SELF', '{}', 5),
    ('CLO_MOODYS_DERIVED_RATING', 'CLO_RATING_OUTLOOK', 'SELF', '{}', 6),
    ('CLO_SP_DERIVED_RATING', 'CLO_SP_FACILITY_RATING', 'SELF', '{}', 1),
    ('CLO_SP_DERIVED_RATING', 'CLO_MOODYS_CFR', 'SELF', '{}', 2),
    ('CLO_MOODYS_RATING_FACTOR', 'CLO_MOODYS_DERIVED_RATING', 'SELF', '{}', 1),
    ('CLO_MOODYS_RATING_ORDINAL', 'CLO_MOODYS_DERIVED_RATING', 'SELF', '{}', 1),
    ('CLO_SP_RATING_ORDINAL', 'CLO_SP_DERIVED_RATING', 'SELF', '{}', 1),
    ('CLO_IS_CCC', 'CLO_MOODYS_DERIVED_RATING', 'SELF', '{}', 1),
    ('CLO_IS_CCC', 'CLO_SP_DERIVED_RATING', 'SELF', '{}', 2)
) AS v(code, input_code, traversal, path, ordinal)
JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.code
JOIN metadata_register.calc_definitions cd ON cd.attribute_id = ar.id
ON CONFLICT (calc_definition_id, input_role, attribute_code) DO NOTHING;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- The worked-out fields are not typed in.
UPDATE metadata_register.attribute_register
SET is_editable = FALSE,
    description = CASE attribute_code
        WHEN 'CLO_MOODYS_RATING_FACTOR' THEN 'WARF rating factor of the Moody''s rating used, read from the Moody''s rating scale list.'
        WHEN 'CLO_MOODYS_RATING_ORDINAL' THEN 'Place of the Moody''s rating used on its scale. 1 is Aaa. Used by rating floors.'
        WHEN 'CLO_SP_RATING_ORDINAL' THEN 'Place of the S&P rating used on its scale. 1 is AAA. Used by rating floors.'
        WHEN 'CLO_IS_CCC' THEN 'True when the Moody''s or the S&P rating used is CCC+/Caa1 or lower.'
        ELSE description END,
    updated_at = NOW()
WHERE attribute_code IN ('CLO_MOODYS_RATING_FACTOR', 'CLO_MOODYS_RATING_ORDINAL', 'CLO_SP_RATING_ORDINAL', 'CLO_IS_CCC');

NOTIFY pgrst, 'reload schema';
