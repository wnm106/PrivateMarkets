-- DECIMAL, CURRENCY, PERCENTAGE and INTEGER are numbers.
--
-- An attribute's data type says how a number is shown, and every one of
-- NUMBER, DECIMAL, CURRENCY, PERCENTAGE and INTEGER holds a number: the value
-- writers fill golden_value_numeric for all five. data_quality.pivot_sql, the
-- record view under scan_rule, evaluate_dq_rule and entities_failing_rule,
-- named only NUMBER, so the other four came out as text columns and a rule
-- such as "SPREAD_BPS > 2000" raised "operator does not exist: text > integer".
--
-- pivot_sql now reads all five as NUMBER. Edited in place, not redefined, so a
-- later change to the function is not undone by a copy taken here; it raises
-- unless the line it changes is there exactly once. Safe to run again.
DO $patch$
DECLARE
    v_function CONSTANT regprocedure := 'data_quality.pivot_sql(character varying, uuid, uuid, boolean)';
    v_anchor CONSTANT text := 'SELECT ar.id, ar.attribute_code, ar.data_type';
    v_replacement CONSTANT text := 'SELECT ar.id, ar.attribute_code, CASE WHEN ar.data_type IN (''NUMBER'', ''DECIMAL'', ''CURRENCY'', ''PERCENTAGE'', ''INTEGER'') THEN ''NUMBER'' ELSE ar.data_type END AS data_type';
    v_source text := replace(pg_get_functiondef(v_function), E'\r', '');
BEGIN
    IF position(v_replacement IN v_source) > 0 THEN
        RETURN;
    END IF;
    IF (length(v_source) - length(replace(v_source, v_anchor, ''))) / length(v_anchor) <> 1 THEN
        RAISE EXCEPTION 'data_quality.pivot_sql: expected one line reading the attribute data type';
    END IF;
    EXECUTE replace(v_source, v_anchor, v_replacement);
END;
$patch$;
