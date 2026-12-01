-- The cash flows behind an XIRR or MOIC formula, as a list.
--
-- A person checking a deal or tranche return needs every dated amount it is
-- solved from. performance_flows now holds the rules that used to sit inside
-- performance_formula (which records, which dates, which signs), one row per
-- record. performance_formula adds those rows up and solves them, so the list
-- shown and the figure solved cannot differ. calc_cash_flows is the list for
-- one record and attribute.

-- One row for each record the formula reads. Opening values are money in, so
-- they are negative. A window whose start is not before its end has no rows.
CREATE OR REPLACE FUNCTION golden_master.performance_flows(
    p_calc_id uuid,
    p_entity_id uuid,
    p_expr jsonb,
    p_as_of date,
    p_depth integer,
    p_knowledge timestamptz,
    p_window_start date DEFAULT NULL
) RETURNS TABLE (
    seq integer,
    flow_kind text,
    flow_date date,
    amount numeric,
    record_id uuid,
    amount_code text,
    date_code text
)
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, pg_temp
AS $function$
DECLARE
    v_kind text;
    v_args jsonb;
    v_arg jsonb;
    v_fn text;
    v_index integer;
    v_open_code text;
    v_open_offset jsonb;
    v_close_code text;
    v_close_offset jsonb;
    v_flow_amounts text[] := '{}';
    v_flow_dates text[] := '{}';
    v_amount_code text;
    v_date_code text;
    v_start date;
    v_end date;
    v_entity uuid;
    v_amount numeric;
    v_flow_date date;
    v_open_read text;
    v_seq integer := 0;
BEGIN
    IF p_depth > 8 OR p_as_of IS NULL THEN
        RETURN;
    END IF;

    v_kind := upper(COALESCE(p_expr->>'fn', ''));
    v_args := COALESCE(p_expr->'args', '[]'::jsonb);
    IF jsonb_typeof(v_args) = 'array' AND jsonb_array_length(v_args) > 0 THEN
        FOR v_index IN 0..jsonb_array_length(v_args) - 1 LOOP
            v_arg := v_args->v_index;
            v_fn := upper(COALESCE(v_arg->>'fn', ''));
            IF v_fn = 'OPEN' THEN
                IF v_open_code IS NOT NULL THEN
                    RAISE EXCEPTION '% takes one OPEN', v_kind;
                END IF;
                v_open_code := v_arg->'args'->0->>'ref';
                v_open_offset := v_arg->'args'->1;
                IF v_open_offset IS NULL OR jsonb_typeof(v_open_offset) = 'null' THEN
                    v_open_offset := v_arg->'args'->0->'asOf';
                END IF;
                IF v_open_code IS NULL THEN
                    RAISE EXCEPTION 'OPEN expects the value field';
                END IF;
            ELSIF v_fn = 'CLOSE' THEN
                IF v_close_code IS NOT NULL THEN
                    RAISE EXCEPTION '% takes one CLOSE', v_kind;
                END IF;
                v_close_code := v_arg->'args'->0->>'ref';
                v_close_offset := v_arg->'args'->1;
                IF v_close_offset IS NULL OR jsonb_typeof(v_close_offset) = 'null' THEN
                    v_close_offset := v_arg->'args'->0->'asOf';
                END IF;
                IF v_close_code IS NULL THEN
                    RAISE EXCEPTION 'CLOSE expects the value field';
                END IF;
            ELSIF v_fn = 'FLOWS' THEN
                v_amount_code := v_arg->'args'->0->>'ref';
                v_date_code := v_arg->'args'->1->>'ref';
                IF v_amount_code IS NULL OR v_date_code IS NULL THEN
                    RAISE EXCEPTION 'FLOWS expects an amount field and a date field';
                END IF;
                v_flow_amounts := v_flow_amounts || v_amount_code;
                v_flow_dates := v_flow_dates || v_date_code;
            ELSE
                RAISE EXCEPTION '% arguments are OPEN, FLOWS, and CLOSE', v_kind;
            END IF;
        END LOOP;
    END IF;

    IF v_close_code IS NULL OR cardinality(v_flow_amounts) = 0 THEN
        RAISE EXCEPTION '% expects CLOSE and at least one FLOWS', v_kind;
    END IF;

    v_end := COALESCE(golden_master.performance_offset_date(v_close_offset, p_entity_id, p_as_of), p_as_of);
    -- A caller-supplied window, such as quarter to date, replaces the formula's own offset.
    -- The opening value is the OPEN field, or the CLOSE field when the formula is inception to date.
    IF p_window_start IS NOT NULL THEN
        v_start := p_window_start;
    ELSE
        v_start := golden_master.performance_offset_date(v_open_offset, p_entity_id, p_as_of);
    END IF;
    IF v_start IS NOT NULL AND v_start >= v_end THEN
        RETURN;
    END IF;

    v_open_read := COALESCE(v_open_code, CASE WHEN p_window_start IS NOT NULL THEN v_close_code ELSE NULL END);
    IF v_open_read IS NOT NULL AND v_start IS NOT NULL THEN
        FOREACH v_entity IN ARRAY golden_master.performance_entities(p_calc_id, p_entity_id, v_open_read, v_start, p_knowledge) LOOP
            v_amount := golden_master.golden_numeric(v_entity, v_open_read, v_start, p_depth + 1);
            IF v_amount IS NOT NULL AND v_amount <> 0 THEN
                v_seq := v_seq + 1;
                seq := v_seq;
                flow_kind := 'OPENING';
                flow_date := v_start;
                amount := -v_amount;
                record_id := v_entity;
                amount_code := v_open_read;
                date_code := NULL;
                RETURN NEXT;
            END IF;
        END LOOP;
    END IF;

    FOR v_index IN 1..cardinality(v_flow_amounts) LOOP
        v_amount_code := v_flow_amounts[v_index];
        v_date_code := v_flow_dates[v_index];
        FOREACH v_entity IN ARRAY golden_master.performance_entities(p_calc_id, p_entity_id, v_amount_code, v_end, p_knowledge) LOOP
            v_amount := golden_master.golden_numeric(v_entity, v_amount_code, v_end, p_depth + 1);
            v_flow_date := golden_master.golden_date(v_entity, v_date_code, v_end);
            IF v_amount IS NOT NULL AND v_amount <> 0 AND v_flow_date IS NOT NULL
               AND v_flow_date <= v_end AND (v_start IS NULL OR v_flow_date > v_start) THEN
                v_seq := v_seq + 1;
                seq := v_seq;
                flow_kind := 'FLOW';
                flow_date := v_flow_date;
                amount := v_amount;
                record_id := v_entity;
                amount_code := v_amount_code;
                date_code := v_date_code;
                RETURN NEXT;
            END IF;
        END LOOP;
    END LOOP;

    FOREACH v_entity IN ARRAY golden_master.performance_entities(p_calc_id, p_entity_id, v_close_code, v_end, p_knowledge) LOOP
        v_amount := golden_master.golden_numeric(v_entity, v_close_code, v_end, p_depth + 1);
        IF v_amount IS NOT NULL AND v_amount <> 0 THEN
            v_seq := v_seq + 1;
            seq := v_seq;
            flow_kind := 'CLOSING';
            flow_date := v_end;
            amount := v_amount;
            record_id := v_entity;
            amount_code := v_close_code;
            date_code := NULL;
            RETURN NEXT;
        END IF;
    END LOOP;
END;
$function$;

-- XIRR or MOIC for one formula call. Returns a decimal rate, or a multiple.
CREATE OR REPLACE FUNCTION golden_master.performance_formula(
    p_calc_id uuid,
    p_entity_id uuid,
    p_expr jsonb,
    p_as_of date,
    p_depth integer,
    p_knowledge timestamptz,
    p_window_start date DEFAULT NULL
) RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = golden_master, metadata_register, pg_temp
AS $function$
DECLARE
    v_dates date[];
    v_amounts numeric[];
    v_in numeric;
    v_back numeric;
BEGIN
    -- The opening and closing values are each one amount: the sum across their records.
    SELECT array_agg(f.d ORDER BY f.d, f.seq),
           array_agg(f.a ORDER BY f.d, f.seq),
           COALESCE(sum(-f.a) FILTER (WHERE f.k = 'OPENING' OR (f.k = 'FLOW' AND f.a < 0)), 0),
           COALESCE(sum(f.a) FILTER (WHERE f.k = 'CLOSING' OR (f.k = 'FLOW' AND f.a > 0)), 0)
      INTO v_dates, v_amounts, v_in, v_back
    FROM (
        SELECT s.flow_kind AS k, s.flow_date AS d, sum(s.amount) AS a, min(s.seq) AS seq
        FROM golden_master.performance_flows(
            p_calc_id, p_entity_id, p_expr, p_as_of, p_depth, p_knowledge, p_window_start
        ) s
        GROUP BY s.flow_kind, s.flow_date, CASE WHEN s.flow_kind = 'FLOW' THEN s.seq END
        HAVING sum(s.amount) <> 0
    ) f;

    IF v_dates IS NULL THEN
        RETURN NULL;
    END IF;

    IF upper(COALESCE(p_expr->>'fn', '')) = 'MOIC' THEN
        IF v_in <= 0 THEN
            RETURN NULL;
        END IF;
        RETURN v_back / v_in;
    END IF;

    RETURN golden_master.xirr(v_dates, v_amounts);
END;
$function$;

-- Its rules now live in performance_flows.
DROP FUNCTION IF EXISTS golden_master.performance_sum(uuid, uuid, text, date, integer, timestamptz);

-- The list behind one record's XIRR or MOIC attribute, or null when the
-- attribute is not such a formula. A start date asks for that period, as
-- period_returns does. It runs as the caller, so row security applies.
CREATE OR REPLACE FUNCTION golden_master.calc_cash_flows(
    p_entity_id uuid,
    p_attribute_code text,
    p_start date DEFAULT NULL,
    p_end date DEFAULT NULL,
    p_knowledge timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $function$
    SELECT jsonb_build_object(
        'function', upper(cd.expression->>'fn'),
        'flows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'kind', s.flow_kind,
                       'date', s.flow_date,
                       'amount', s.amount,
                       'recordId', s.record_id,
                       'amountCode', s.amount_code,
                       'dateCode', s.date_code
                   ) ORDER BY s.flow_date, s.amount, s.seq)
            FROM golden_master.performance_flows(
                cd.id, p_entity_id, cd.expression, COALESCE(p_end, CURRENT_DATE), 0, p_knowledge, p_start
            ) s
        ), '[]'::jsonb)
    )
    FROM metadata_register.calc_definitions cd
    JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
    WHERE ar.attribute_code = p_attribute_code
      AND cd.calc_kind = 'EXPRESSION'
      AND upper(COALESCE(cd.expression->>'fn', '')) IN ('XIRR', 'MOIC');
$function$;

REVOKE ALL ON FUNCTION golden_master.performance_flows(uuid, uuid, jsonb, date, integer, timestamptz, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.calc_cash_flows(uuid, text, date, date, timestamptz) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION golden_master.performance_flows(uuid, uuid, jsonb, date, integer, timestamptz, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.calc_cash_flows(uuid, text, date, date, timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
