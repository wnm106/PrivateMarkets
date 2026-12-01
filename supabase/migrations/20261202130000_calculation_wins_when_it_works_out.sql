-- A calculation wins when it works out; when it has no result, the stored value wins.
--
-- A field the platform calculates when read (an ON_READ calculation, such as a
-- statement's EBITDA or gross profit) can also hold values a source supplied: a
-- borrower's package prints its own EBITDA, and the import keeps it for the record
-- and for comparison. The calculation is the answer whenever it has a result. Until
-- now these two readers returned the calculation even when it had none, so a field
-- whose inputs are missing read as blank although a source had supplied it. Now they
-- fall back to the stored winning value, read the same way as for any stored field.
--
-- Nothing else changes: a calculation with a result is returned as before, and a
-- field with no calculation is read as before. The record screen and the lineage
-- apply the same rule (packages/graphql/src/lib/on-read-values.ts).

CREATE OR REPLACE FUNCTION golden_master.golden_numeric(p_entity_id uuid, p_attribute_code character varying, p_as_of date, p_depth integer DEFAULT 0)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_calc_id UUID;
    v_mode TEXT;
    v_value NUMERIC;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
BEGIN
    IF p_depth > 8 THEN
        RETURN NULL;
    END IF;

    SELECT cd.id, cd.evaluation_mode
      INTO v_calc_id, v_mode
    FROM metadata_register.calc_definitions cd
    JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
    WHERE ar.attribute_code = p_attribute_code;

    IF v_mode = 'ON_READ' THEN
        v_value := golden_master.eval_calc(v_calc_id, p_entity_id, p_as_of, p_depth + 1);
        -- The calculation wins when it works out. With no result, the stored value is read below.
        IF v_value IS NOT NULL THEN
            RETURN v_value;
        END IF;
    END IF;

    SELECT COALESCE(
        eav.golden_value_numeric,
        CASE
            WHEN eav.golden_value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN eav.golden_value::NUMERIC
            ELSE NULL
        END
    )
      INTO v_value
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
    WHERE eav.entity_id = p_entity_id
      AND ar.attribute_code = p_attribute_code
      AND eav.source_id = eav.golden_source_id
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_to = v_open
    LIMIT 1;

    RETURN v_value;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.golden_literal(p_entity_id uuid, p_attribute_code character varying, p_as_of date, p_depth integer DEFAULT 0, p_knowledge timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_calc_id UUID;
    v_mode TEXT;
    v_kind TEXT;
    v_data_type TEXT;
    v_numeric NUMERIC;
    v_text TEXT;
    v_result JSONB;
BEGIN
    IF p_depth > 16 OR p_entity_id IS NULL THEN
        RETURN 'null'::jsonb;
    END IF;

    SELECT cd.id, cd.evaluation_mode, cd.calc_kind, ar.data_type
      INTO v_calc_id, v_mode, v_kind, v_data_type
    FROM metadata_register.attribute_register ar
    LEFT JOIN metadata_register.calc_definitions cd ON cd.attribute_id = ar.id
    WHERE ar.attribute_code = p_attribute_code;

    -- The calculation wins when it works out. With no result, the stored value is read below.
    IF v_mode = 'ON_READ' AND v_kind = 'EXPRESSION' THEN
        v_result := golden_master.eval_expression_result(v_calc_id, p_entity_id, p_as_of, p_depth + 1, p_knowledge);
        IF v_result IS NOT NULL AND jsonb_typeof(v_result) <> 'null' THEN
            RETURN v_result;
        END IF;
    ELSIF v_mode = 'ON_READ' THEN
        v_numeric := golden_master.eval_calc(v_calc_id, p_entity_id, p_as_of, p_depth + 1);
        IF v_numeric IS NOT NULL THEN
            RETURN to_jsonb(v_numeric);
        END IF;
    END IF;

    SELECT eav.golden_value_numeric, eav.golden_value
      INTO v_numeric, v_text
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
    WHERE eav.entity_id = p_entity_id
      AND ar.attribute_code = p_attribute_code
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND golden_master.row_known(eav.system_from, eav.system_to, p_knowledge)
    ORDER BY
        CASE
            WHEN eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge)
             AND COALESCE(eav.golden_value_numeric::TEXT, eav.golden_value) IS NOT NULL
             AND btrim(COALESCE(eav.golden_value, '')) <> '' THEN 0
            WHEN eav.golden_value_numeric IS NOT NULL
              OR (eav.golden_value IS NOT NULL AND btrim(eav.golden_value) <> '') THEN 1
            ELSE 2
        END,
        eav.precedence_rank
    LIMIT 1;

    IF v_numeric IS NOT NULL THEN
        RETURN to_jsonb(v_numeric);
    END IF;
    IF v_text IS NULL THEN
        RETURN 'null'::jsonb;
    END IF;
    IF upper(COALESCE(v_data_type, '')) IN ('NUMBER', 'INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE')
       AND v_text ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
        RETURN to_jsonb(v_text::NUMERIC);
    END IF;
    RETURN to_jsonb(v_text);
END;
$function$;
