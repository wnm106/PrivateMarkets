-- Turning gating on for a rule over a decimal, currency, percentage or whole
-- number attribute failed with "operator does not exist: text > integer".
--
-- data_quality.regate_rule found the records to re-decide by running
-- data_quality.scan_rule, which runs the rule's expression as written over a
-- pivot of each record's values. That pivot types only NUMBER, DATE, TIMESTAMP,
-- BOOLEAN and JSON attributes; every other type is a text column, so
-- "SPREAD_BPS > 2000" on a DECIMAL attribute compared text with an integer and
-- raised. The gate itself never ran: it checks values with
-- data_quality.apply_compiled_rule, which reads each value as the rule needs.
--
-- regate_rule does not need the expression to find its records. A value can be
-- held only where the record has a current value of the gated attribute, so
-- those records, of the rule's entity type and of the clients the rule checks,
-- are the ones re-decided. The decision (golden_master.preference_decision)
-- applies the rule, through the one evaluator. It also reads far less: one
-- attribute's current rows, not every attribute of every record of the type.
--
-- p_client_id now narrows the population as well as the holds, so a client
-- switching a shared gating rule on re-decides its own records only.

CREATE OR REPLACE FUNCTION data_quality.regate_rule(p_rule_id UUID, p_attribute_id UUID, p_client_id UUID, p_population BOOLEAN)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'golden_master', 'pg_temp'
AS $$
DECLARE
    v_entity UUID;
    v_count INTEGER := 0;
BEGIN
    IF p_attribute_id IS NULL THEN
        RETURN 0;
    END IF;
    FOR v_entity IN
        SELECT h.entity_id
        FROM data_quality.golden_gate_holds h
        WHERE h.rule_id = p_rule_id
          AND (p_client_id IS NULL OR h.client_id = p_client_id)
        UNION
        SELECT me.id
        FROM data_quality.dq_rules r
        JOIN entity_instances.master_entities me
          ON (r.domain_code IS NULL OR me.domain_code = r.domain_code)
        WHERE p_population
          AND r.id = p_rule_id
          AND (p_client_id IS NULL OR me.client_id = p_client_id)
          AND EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values eav
              WHERE eav.entity_id = me.id
                AND eav.attribute_id = p_attribute_id
                AND eav.valid_to = DATE '9999-12-31'
                AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
                AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
          )
          -- Decided once per client, not per record.
          AND EXISTS (
              SELECT 1
              FROM (
                  SELECT c.client_id, data_quality.rule_applies_to_client(p_rule_id, c.client_id) AS applies
                  FROM (SELECT DISTINCT m.client_id FROM entity_instances.master_entities m
                        WHERE r.domain_code IS NULL OR m.domain_code = r.domain_code) AS c
              ) AS checked
              WHERE checked.applies AND checked.client_id IS NOT DISTINCT FROM me.client_id
          )
    LOOP
        PERFORM golden_master.resolve_current_preference(v_entity, p_attribute_id);
        v_count := v_count + 1;
    END LOOP;
    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION data_quality.regate_rule(UUID, UUID, UUID, BOOLEAN) IS
  'Re-decides the records a gating rule touches and returns how many: those it held a value on, and with p_population every record of the rule''s entity type and clients that has a current value of the attribute. It does not run the rule; golden_master.preference_decision does.';

REVOKE ALL ON FUNCTION data_quality.regate_rule(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION data_quality.regate_rule(UUID, UUID, UUID, BOOLEAN) TO service_role;
