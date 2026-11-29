-- Score a pro forma against a baseline the caller already has.
--
-- Why: compliance.evaluate_proforma scores the booked book and then the book
-- with the legs, and compares them. A screen that scores many candidate buys
-- for one fund (the CLO surface's Opportunities tab scores 30 offered loans)
-- scored the same booked book once per candidate. The CLO tab runs five at a
-- time, and on the hosted database each call then ran past the 8s signed-in
-- limit, so 29 of 30 loans could not be scored.
--
-- Now compliance.evaluate_proforma_against takes the baseline, as the rows
-- compliance.proforma_snapshot returned for the booked book (no legs, the same
-- dates, source and rule codes), and scores only the book with the legs. With
-- no baseline it scores the booked book itself. It holds the comparison and
-- the verdicts; compliance.evaluate_proforma calls it with no baseline, so
-- there is one interpreter and evaluate_proforma's results do not change.
--
-- A baseline passed in is the caller's own claim about the book it is
-- comparing against. It can change only the caller's verdicts, never a record:
-- the access check and the scenario are the same as evaluate_proforma's.

CREATE OR REPLACE FUNCTION compliance.evaluate_proforma_against(
    p_anchor_entity_id UUID,
    p_legs JSONB,
    p_baseline JSONB DEFAULT NULL,
    p_as_of_date DATE DEFAULT CURRENT_DATE,
    p_knowledge_date TIMESTAMPTZ DEFAULT now(),
    p_source_scope VARCHAR DEFAULT NULL,
    p_rule_codes TEXT[] DEFAULT NULL
)
RETURNS TABLE(rule_code character varying, rule_name character varying, group_by_value text, limit_direction character varying, baseline_value numeric, scenario_value numeric, baseline_status character varying, scenario_status character varying, hard_limit_value numeric, soft_limit_value numeric, baseline_numerator numeric, scenario_numerator numeric, baseline_denominator numeric, scenario_denominator numeric, verdict text, approved boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'compliance', 'pg_temp'
AS $function$
DECLARE
    v_dir TEXT;
    v_base_fail BOOLEAN;
    v_scen_fail BOOLEAN;
    v_verdict TEXT;
    v_ok BOOLEAN;
    v_row RECORD;
BEGIN
    -- A signed-in caller may test only a fund they can read. Server code is trusted.
    PERFORM tenancy.assert_entity_access(p_anchor_entity_id, 'READ');
    IF p_legs IS NULL OR jsonb_typeof(p_legs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_legs) = 0 THEN
        RAISE EXCEPTION 'A proforma needs at least one buy or sell';
    END IF;
    IF p_baseline IS NOT NULL AND jsonb_typeof(p_baseline) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'A baseline is the list of rows proforma_snapshot returned for the booked book';
    END IF;

    CREATE TEMP TABLE IF NOT EXISTS compliance_pf_base (
        rule_code VARCHAR,
        rule_name VARCHAR,
        group_by_value TEXT,
        limit_direction VARCHAR,
        numerator_value NUMERIC,
        denominator_value NUMERIC,
        computed_value NUMERIC,
        soft_limit_value NUMERIC,
        hard_limit_value NUMERIC,
        status VARCHAR,
        result_unit VARCHAR,
        error_message TEXT
    ) ON COMMIT DROP;
    CREATE TEMP TABLE IF NOT EXISTS compliance_pf_scenario (
        LIKE compliance_pf_base
    ) ON COMMIT DROP;
    DELETE FROM compliance_pf_base WHERE TRUE;
    DELETE FROM compliance_pf_scenario WHERE TRUE;

    IF p_baseline IS NULL THEN
        INSERT INTO compliance_pf_base
        SELECT * FROM compliance.proforma_snapshot(
            p_anchor_entity_id, '[]'::JSONB, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes);
    ELSE
        INSERT INTO compliance_pf_base
        SELECT b.rule_code, b.rule_name, b.group_by_value, b.limit_direction,
               b.numerator_value, b.denominator_value, b.computed_value,
               b.soft_limit_value, b.hard_limit_value, b.status, b.result_unit, b.error_message
        FROM jsonb_to_recordset(p_baseline) AS b(
            rule_code VARCHAR, rule_name VARCHAR, group_by_value TEXT, limit_direction VARCHAR,
            numerator_value NUMERIC, denominator_value NUMERIC, computed_value NUMERIC,
            soft_limit_value NUMERIC, hard_limit_value NUMERIC, status VARCHAR,
            result_unit VARCHAR, error_message TEXT);
    END IF;
    INSERT INTO compliance_pf_scenario
    SELECT * FROM compliance.proforma_snapshot(
        p_anchor_entity_id, p_legs, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes);

    FOR v_row IN
        SELECT COALESCE(b.rule_code, s.rule_code) AS rule_code,
               COALESCE(s.rule_name, b.rule_name) AS rule_name,
               COALESCE(s.group_by_value, b.group_by_value) AS group_by_value,
               COALESCE(s.limit_direction, b.limit_direction) AS limit_direction,
               b.computed_value AS baseline_value,
               s.computed_value AS scenario_value,
               b.status AS baseline_status,
               s.status AS scenario_status,
               COALESCE(s.hard_limit_value, b.hard_limit_value) AS hard_limit_value,
               COALESCE(s.soft_limit_value, b.soft_limit_value) AS soft_limit_value,
               b.numerator_value AS baseline_numerator,
               s.numerator_value AS scenario_numerator,
               b.denominator_value AS baseline_denominator,
               s.denominator_value AS scenario_denominator,
               COALESCE(b.error_message, s.error_message) AS error_message
        FROM compliance_pf_base b
        FULL JOIN compliance_pf_scenario s
          ON b.rule_code = s.rule_code
         AND COALESCE(b.group_by_value, '') = COALESCE(s.group_by_value, '')
    LOOP
        v_dir := COALESCE(v_row.limit_direction, 'MAX');
        v_base_fail := COALESCE(v_row.baseline_status, '') = 'HARD_BREACH';
        v_scen_fail := COALESCE(v_row.scenario_status, '') = 'HARD_BREACH';

        IF v_row.error_message IS NOT NULL OR v_row.scenario_status = 'ERROR' OR v_row.baseline_status = 'ERROR' THEN
            v_verdict := 'NO_DATA';
            v_ok := FALSE;
        ELSIF v_row.scenario_status IS NULL THEN
            v_verdict := 'NO_CHANGE';
            v_ok := TRUE;
        ELSIF v_row.scenario_status = 'NO_DATA' THEN
            v_verdict := 'NO_DATA';
            v_ok := COALESCE(v_row.baseline_status, 'NO_DATA') = 'NO_DATA';
        ELSIF NOT v_scen_fail AND NOT v_base_fail THEN
            v_verdict := 'PASS';
            v_ok := TRUE;
        ELSIF v_scen_fail AND NOT v_base_fail THEN
            v_verdict := 'NEW_BREACH';
            v_ok := FALSE;
        ELSIF NOT v_scen_fail AND v_base_fail THEN
            v_verdict := 'CURED';
            v_ok := TRUE;
        ELSIF v_row.baseline_value IS NULL OR v_row.scenario_value IS NULL OR v_row.scenario_value = v_row.baseline_value THEN
            v_verdict := 'MAINTAINS';
            v_ok := TRUE;
        ELSIF (v_dir = 'MAX' AND v_row.scenario_value > v_row.baseline_value)
           OR (v_dir = 'MIN' AND v_row.scenario_value < v_row.baseline_value) THEN
            v_verdict := 'DETERIORATES';
            v_ok := FALSE;
        ELSE
            v_verdict := 'IMPROVES';
            v_ok := TRUE;
        END IF;

        rule_code := v_row.rule_code;
        rule_name := v_row.rule_name;
        group_by_value := v_row.group_by_value;
        limit_direction := v_row.limit_direction;
        baseline_value := v_row.baseline_value;
        scenario_value := v_row.scenario_value;
        baseline_status := v_row.baseline_status;
        scenario_status := v_row.scenario_status;
        hard_limit_value := v_row.hard_limit_value;
        soft_limit_value := v_row.soft_limit_value;
        baseline_numerator := v_row.baseline_numerator;
        scenario_numerator := v_row.scenario_numerator;
        baseline_denominator := v_row.baseline_denominator;
        scenario_denominator := v_row.scenario_denominator;
        verdict := v_verdict;
        approved := v_ok;
        RETURN NEXT;
    END LOOP;
END;
$function$;

GRANT EXECUTE ON FUNCTION compliance.evaluate_proforma_against(UUID, JSONB, JSONB, DATE, TIMESTAMPTZ, VARCHAR, TEXT[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION compliance.evaluate_proforma(p_anchor_entity_id uuid, p_legs jsonb, p_as_of_date date DEFAULT CURRENT_DATE, p_knowledge_date timestamp with time zone DEFAULT now(), p_source_scope character varying DEFAULT NULL::character varying, p_rule_codes text[] DEFAULT NULL::text[])
 RETURNS TABLE(rule_code character varying, rule_name character varying, group_by_value text, limit_direction character varying, baseline_value numeric, scenario_value numeric, baseline_status character varying, scenario_status character varying, hard_limit_value numeric, soft_limit_value numeric, baseline_numerator numeric, scenario_numerator numeric, baseline_denominator numeric, scenario_denominator numeric, verdict text, approved boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'pg_temp'
AS $function$
BEGIN
    RETURN QUERY
    SELECT * FROM compliance.evaluate_proforma_against(
        p_anchor_entity_id, p_legs, NULL::JSONB, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes);
END;
$function$;
