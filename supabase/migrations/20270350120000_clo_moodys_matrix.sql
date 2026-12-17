-- The Moody's test matrix, kept per CLO and chosen from.
--
-- A CLO indenture gives the manager a grid of points: each row a minimum
-- diversity score, each column a minimum weighted average spread, each cell the
-- maximum WARF that goes with them. The manager elects one point and may move to
-- another; the WARF, WAS and diversity tests are then held to that point.
--
-- The grid is the CLO transaction's CLO_MOODYS_MATRIX value (dated like any
-- value, so As Of and Known read the grid that applied):
--   {"diversity": [40, 45, ...],          rows, ascending
--    "spread_bps": [300, 325, ...],       columns, ascending
--    "warf": [[2500, 2600, ...], ...]}    one row of cells per diversity row
--
-- public.clo_choose_matrix_point moves a CLO to a point from a date. In one
-- transaction it
--   * writes the point (CLO_MOODYS_MATRIX_ROW, CLO_MOODYS_MATRIX_COLUMN) and the
--     limits it gives (CLO_MAX_WARF, CLO_MIN_WAS_BPS, CLO_MIN_DIVERSITY_SCORE)
--     on the CLO transaction, as manual values from that date, with the reason;
--   * moves the fund's own targets for the rules the matrix sets (a rule whose
--     metadata names clo_matrix_axis WARF, WAS or DIVERSITY) to the new limits
--     from that date. The old target ends the day before, so a past date still
--     scores against the point that applied then. The engine reads only these
--     targets (20261218100000), so this is what moves the tests; the values in
--     step 1 record the point on the deal.
-- A fund not enrolled in one of those rules is left unenrolled; the answer says so.
-- It runs as the caller, so row security decides who may change the values and
-- the targets.

-- The cell of a grid point, or NULL when the point is not on the grid.
CREATE OR REPLACE FUNCTION compliance.clo_matrix_cell(p_matrix JSONB, p_diversity NUMERIC, p_spread_bps NUMERIC)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT NULLIF(p_matrix -> 'warf' -> (r.i - 1)::INT ->> (c.i - 1)::INT, '')::NUMERIC
    FROM jsonb_array_elements_text(p_matrix -> 'diversity') WITH ORDINALITY AS r(v, i),
         jsonb_array_elements_text(p_matrix -> 'spread_bps') WITH ORDINALITY AS c(v, i)
    WHERE r.v::NUMERIC = p_diversity
      AND c.v::NUMERIC = p_spread_bps
    LIMIT 1;
$$;

-- What is wrong with a grid, or NULL when it is sound.
CREATE OR REPLACE FUNCTION compliance.clo_matrix_problem(p_matrix JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_rows INT;
    v_cols INT;
    v_row JSONB;
BEGIN
    IF p_matrix IS NULL OR jsonb_typeof(p_matrix) <> 'object' THEN
        RETURN 'The matrix is not a grid';
    END IF;
    IF jsonb_typeof(p_matrix -> 'diversity') <> 'array' OR jsonb_typeof(p_matrix -> 'spread_bps') <> 'array'
       OR jsonb_typeof(p_matrix -> 'warf') <> 'array' THEN
        RETURN 'The matrix needs diversity rows, spread_bps columns and warf cells';
    END IF;
    v_rows := jsonb_array_length(p_matrix -> 'diversity');
    v_cols := jsonb_array_length(p_matrix -> 'spread_bps');
    IF v_rows = 0 OR v_cols = 0 THEN
        RETURN 'The matrix has no rows or no columns';
    END IF;
    IF jsonb_array_length(p_matrix -> 'warf') <> v_rows THEN
        RETURN format('The matrix has %s diversity rows but %s rows of cells', v_rows, jsonb_array_length(p_matrix -> 'warf'));
    END IF;
    FOR v_row IN SELECT value FROM jsonb_array_elements(p_matrix -> 'warf') LOOP
        IF jsonb_typeof(v_row) <> 'array' OR jsonb_array_length(v_row) <> v_cols THEN
            RETURN format('Every row of cells needs %s cells, one per spread column', v_cols);
        END IF;
    END LOOP;
    IF EXISTS (
        SELECT 1 FROM (
            SELECT v::NUMERIC AS v, LAG(v::NUMERIC) OVER (ORDER BY i) AS prev
            FROM jsonb_array_elements_text(p_matrix -> 'diversity') WITH ORDINALITY AS t(v, i)
        ) x WHERE x.prev IS NOT NULL AND x.v <= x.prev
    ) OR EXISTS (
        SELECT 1 FROM (
            SELECT v::NUMERIC AS v, LAG(v::NUMERIC) OVER (ORDER BY i) AS prev
            FROM jsonb_array_elements_text(p_matrix -> 'spread_bps') WITH ORDINALITY AS t(v, i)
        ) x WHERE x.prev IS NOT NULL AND x.v <= x.prev
    ) THEN
        RETURN 'Diversity rows and spread columns must rise from first to last';
    END IF;
    RETURN NULL;
EXCEPTION WHEN invalid_text_representation THEN
    RETURN 'Every row, column and cell must be a number';
END;
$$;

-- A CLO fund's grid on a date, read from its CLO transaction.
CREATE OR REPLACE FUNCTION compliance.clo_matrix(
    p_fund_id UUID,
    p_as_of DATE DEFAULT NULL,
    p_knowledge TIMESTAMPTZ DEFAULT NULL,
    OUT transaction_id UUID,
    OUT matrix JSONB,
    OUT diversity NUMERIC,
    OUT spread_bps NUMERIC
)
LANGUAGE plpgsql
STABLE
SET search_path = compliance, golden_master, pg_temp
AS $$
DECLARE
    v_as_of DATE := COALESCE(p_as_of, CURRENT_DATE);
    v_literal JSONB;
BEGIN
    transaction_id := golden_master.related_one(p_fund_id, 'DOWN', ARRAY['FUND_CLO_TRANSACTION'], v_as_of, p_knowledge);
    IF transaction_id IS NULL THEN
        RETURN;
    END IF;
    v_literal := golden_master.golden_literal(transaction_id, 'CLO_MOODYS_MATRIX', v_as_of, 0, p_knowledge);
    IF jsonb_typeof(v_literal) = 'string' THEN
        BEGIN
            matrix := (v_literal #>> '{}')::JSONB;
        EXCEPTION WHEN others THEN
            matrix := NULL;
        END;
    ELSIF jsonb_typeof(v_literal) = 'object' THEN
        matrix := v_literal;
    END IF;
    diversity := NULLIF(golden_master.golden_literal(transaction_id, 'CLO_MOODYS_MATRIX_ROW', v_as_of, 0, p_knowledge) #>> '{}', '')::NUMERIC;
    spread_bps := NULLIF(golden_master.golden_literal(transaction_id, 'CLO_MOODYS_MATRIX_COLUMN', v_as_of, 0, p_knowledge) #>> '{}', '')::NUMERIC;
END;
$$;

CREATE OR REPLACE FUNCTION public.clo_choose_matrix_point(
    p_fund_id UUID,
    p_diversity NUMERIC,
    p_spread_bps NUMERIC,
    p_effective DATE,
    p_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = compliance, golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_grid RECORD;
    v_problem TEXT;
    v_warf NUMERIC;
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_manual UUID;
    v_attr RECORD;
    v_rule RECORD;
    v_row compliance.rule_thresholds%ROWTYPE;
    v_limit NUMERIC;
    v_soft NUMERIC;
    v_moved JSONB := '[]'::jsonb;
    v_unenrolled JSONB := '[]'::jsonb;
    v_note TEXT;
BEGIN
    IF p_effective IS NULL THEN
        RAISE EXCEPTION 'Say from which date the point applies' USING ERRCODE = '22023';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the point changes' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_grid FROM compliance.clo_matrix(p_fund_id, p_effective, NULL);
    IF v_grid.transaction_id IS NULL THEN
        RAISE EXCEPTION 'The fund has no CLO transaction on %', p_effective USING ERRCODE = 'P0002';
    END IF;
    v_problem := compliance.clo_matrix_problem(v_grid.matrix);
    IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
    END IF;
    v_warf := compliance.clo_matrix_cell(v_grid.matrix, p_diversity, p_spread_bps);
    IF v_warf IS NULL THEN
        RAISE EXCEPTION 'Diversity % and spread % bps is not a point on the matrix', p_diversity, p_spread_bps USING ERRCODE = '22023';
    END IF;

    -- 1. The point and its limits on the CLO transaction, typed in by hand from the date.
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    FOR v_attr IN
        SELECT ar.id, v.value
        FROM (VALUES
            ('CLO_MOODYS_MATRIX_ROW', p_diversity),
            ('CLO_MOODYS_MATRIX_COLUMN', p_spread_bps),
            ('CLO_MAX_WARF', v_warf),
            ('CLO_MIN_WAS_BPS', p_spread_bps),
            ('CLO_MIN_DIVERSITY_SCORE', p_diversity)
        ) AS v(code, value)
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.code
    LOOP
        PERFORM golden_master.write_value(
            v_grid.transaction_id, v_attr.id, v_manual, p_effective,
            jsonb_build_object(
                'golden_value', trim_scale(v_attr.value)::TEXT,
                'golden_value_numeric', v_attr.value,
                'precedence_rank', 1,
                'is_manual_override', TRUE,
                'override_reason', v_reason),
            NULL);
    END LOOP;

    -- 2. The fund's own targets for the rules the matrix sets.
    v_note := format('Moody''s matrix point: diversity %s, spread %s bps, WARF %s, from %s. %s',
                     p_diversity, p_spread_bps, v_warf, p_effective, v_reason);
    FOR v_rule IN
        SELECT r.id, r.rule_code, r.rule_name, upper(r.metadata ->> 'clo_matrix_axis') AS axis
        FROM compliance.rules r
        WHERE upper(r.metadata ->> 'clo_matrix_axis') IN ('WARF', 'WAS', 'DIVERSITY')
          AND r.is_active
          AND (r.client_id IS NULL OR r.client_id = entity_instances.record_client_id(p_fund_id))
    LOOP
        v_limit := CASE v_rule.axis WHEN 'WARF' THEN v_warf WHEN 'WAS' THEN p_spread_bps ELSE p_diversity END;
        SELECT * INTO v_row
        FROM compliance.rule_thresholds t
        WHERE t.rule_id = v_rule.id
          AND t.entity_id = p_fund_id
          AND t.group_value IS NULL AND t.rank_from IS NULL
          AND t.valid_from <= p_effective AND t.valid_to >= p_effective
        ORDER BY t.valid_from DESC
        LIMIT 1;
        IF NOT FOUND THEN
            v_unenrolled := v_unenrolled || jsonb_build_array(jsonb_build_object('rule', v_rule.rule_name, 'axis', v_rule.axis));
            CONTINUE;
        END IF;
        -- A warning level keeps its distance from the limit, in proportion.
        v_soft := CASE WHEN v_row.soft_limit_value IS NOT NULL AND COALESCE(v_row.hard_limit_value, 0) <> 0
                       THEN round(v_row.soft_limit_value * v_limit / v_row.hard_limit_value, 4) END;
        IF v_row.valid_from = p_effective THEN
            UPDATE compliance.rule_thresholds
            SET hard_limit_value = v_limit, soft_limit_value = v_soft,
                notes = v_note, updated_at = now()
            WHERE id = v_row.id;
        ELSE
            UPDATE compliance.rule_thresholds
            SET valid_to = p_effective - 1, updated_at = now()
            WHERE id = v_row.id;
            INSERT INTO compliance.rule_thresholds (
                rule_id, entity_id, soft_limit_value, hard_limit_value, applies, notes,
                valid_from, valid_to, limit_direction
            ) VALUES (
                v_rule.id, p_fund_id, v_soft, v_limit, v_row.applies, v_note,
                p_effective, v_row.valid_to, v_row.limit_direction
            );
        END IF;
        v_moved := v_moved || jsonb_build_array(jsonb_build_object(
            'rule', v_rule.rule_name, 'axis', v_rule.axis, 'from', v_row.hard_limit_value, 'to', v_limit));
    END LOOP;

    RETURN jsonb_build_object(
        'transactionId', v_grid.transaction_id,
        'diversity', p_diversity, 'spreadBps', p_spread_bps, 'warf', v_warf,
        'effective', p_effective, 'targets', v_moved, 'notEnrolled', v_unenrolled);
END;
$$;

COMMENT ON FUNCTION public.clo_choose_matrix_point(UUID, NUMERIC, NUMERIC, DATE, TEXT) IS
    'Moves a CLO fund to a Moody''s matrix point from a date: writes the point and its limits on the CLO transaction and moves the fund''s WARF, WAS and diversity targets. Runs as the caller.';

REVOKE ALL ON FUNCTION compliance.clo_matrix_cell(JSONB, NUMERIC, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION compliance.clo_matrix_problem(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION compliance.clo_matrix(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clo_choose_matrix_point(UUID, NUMERIC, NUMERIC, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.clo_matrix_cell(JSONB, NUMERIC, NUMERIC) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION compliance.clo_matrix_problem(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION compliance.clo_matrix(UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clo_choose_matrix_point(UUID, NUMERIC, NUMERIC, DATE, TEXT) TO authenticated, service_role;

-- The point and the limits it sets are written by the point, so the record page
-- shows them as part of the matrix.
UPDATE metadata_register.attribute_register
SET description = CASE attribute_code
        WHEN 'CLO_MOODYS_MATRIX' THEN 'The indenture''s Moody''s test matrix: diversity rows, spread columns (bps) and the maximum WARF in each cell. Chosen from on the CLO page''s Matrix tab.'
        WHEN 'CLO_MOODYS_MATRIX_ROW' THEN 'Diversity score of the matrix point in force. Set by choosing a point on the Matrix tab.'
        WHEN 'CLO_MOODYS_MATRIX_COLUMN' THEN 'Spread (bps) of the matrix point in force. Set by choosing a point on the Matrix tab.'
        WHEN 'CLO_MAX_WARF' THEN 'Maximum weighted average rating factor: the cell of the matrix point in force.'
        ELSE description END,
    updated_at = NOW()
WHERE attribute_code IN ('CLO_MOODYS_MATRIX', 'CLO_MOODYS_MATRIX_ROW', 'CLO_MOODYS_MATRIX_COLUMN', 'CLO_MAX_WARF');

NOTIFY pgrst, 'reload schema';
