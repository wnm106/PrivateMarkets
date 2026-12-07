-- Gate the golden source on data quality rules.
--
-- A data quality rule used to check only the golden value, after the
-- waterfall had picked it: a feed that sent a bad NAV made that NAV golden,
-- and the rule raised an exception while a second source's good value went
-- unused. A rule flagged gates_golden now checks each candidate value as the
-- waterfall reaches it. A value that fails is held at the gate: it does not
-- become golden, the waterfall takes the next source, and the hold is kept
-- (record, attribute, source, value, rule, when) for a person to review on the
-- Quality tab of Data quality.
--
--   1. MANUAL_OVERRIDE  never gated: a person's judgement wins
--   2. PINNED_SOURCE    gated: a pinned value that fails is held, and the
--                       order below decides until the source sends a value
--                       that passes (docs/SOURCE_PINS.md)
--   3. CALCULATED       not gated: it is worked out from golden values that
--                       were gated themselves
--   4. the sequences    gated, source by source in order
--
-- When every source's value fails, the field is left blank (tier
-- HELD_AT_GATE) rather than keeping a value no source now sends. A blank
-- required value counts as missing under Availability, and the holds say why.
--
-- One interpreter: golden_master.preference_decision walks the waterfall and says
-- what it held. preference_decision (the triggers' decision) and
-- explain_golden_source read it; data_quality.sync_gate_holds keeps the hold
-- log level with it after every write and re-decision. Rules are applied by
-- data_quality.apply_compiled_rule, the evaluator the dashboard uses, to the
-- record's golden values with the candidate in place of the gated attribute.
--
-- An attribute with no gating rule pays one index probe per decision and per
-- write, and decides exactly as before.

-- ============================================================
-- The flag
-- ============================================================
ALTER TABLE data_quality.dq_rules
    ADD COLUMN IF NOT EXISTS gates_golden BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE data_quality.dq_rules DROP CONSTRAINT IF EXISTS dq_rules_gate_needs_attribute;
ALTER TABLE data_quality.dq_rules
    ADD CONSTRAINT dq_rules_gate_needs_attribute CHECK (NOT gates_golden OR attribute_id IS NOT NULL);

COMMENT ON COLUMN data_quality.dq_rules.gates_golden IS
  'When true, a source value of attribute_id that fails this rule is held at the gate: it does not become golden and the waterfall takes the next source. See golden_master.preference_decision.';

CREATE INDEX IF NOT EXISTS idx_dq_rules_gating
    ON data_quality.dq_rules (attribute_id)
    WHERE gates_golden AND is_active;

-- ============================================================
-- The hold log
-- ============================================================
CREATE TABLE IF NOT EXISTS data_quality.golden_gate_holds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID,
    entity_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    attribute_id UUID NOT NULL REFERENCES metadata_register.attribute_register(id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES entity_instances.source_registry(id),
    rule_id UUID NOT NULL REFERENCES data_quality.dq_rules(id) ON DELETE CASCADE,
    value_id UUID,
    held_value TEXT,
    message TEXT,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    -- The waterfall's winner while the value was held: NULL when every source was held.
    won_source_id UUID REFERENCES entity_instances.source_registry(id),
    won_value TEXT,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RAISED', 'CLEARED', 'ACCEPTED', 'KEPT')),
    opened_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    closed_at TIMESTAMPTZ NOT NULL DEFAULT '9999-12-31 23:59:59+00',
    closed_by UUID,
    raised_by UUID,
    raised_at TIMESTAMPTZ,
    note TEXT,
    CONSTRAINT golden_gate_holds_interval CHECK (opened_at <= closed_at),
    CONSTRAINT golden_gate_holds_status CHECK ((status IN ('OPEN', 'RAISED')) = (closed_at = '9999-12-31 23:59:59+00'))
);

COMMENT ON TABLE data_quality.golden_gate_holds IS
  'A source value a gating data quality rule kept out of the golden record. Open while the value is still held (OPEN, RAISED); closed when the source sends a passing value or stops being ahead (CLEARED), a person takes it as a manual value (ACCEPTED) or keeps the golden value (KEPT). Written by data_quality.sync_gate_holds and dq_gate_hold_decide only.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_golden_gate_holds_open
    ON data_quality.golden_gate_holds (entity_id, attribute_id, source_id, rule_id)
    WHERE closed_at = '9999-12-31 23:59:59+00';
CREATE INDEX IF NOT EXISTS idx_golden_gate_holds_rule
    ON data_quality.golden_gate_holds (rule_id, opened_at);
CREATE INDEX IF NOT EXISTS idx_golden_gate_holds_record
    ON data_quality.golden_gate_holds (entity_id, attribute_id, closed_at);

ALTER TABLE data_quality.golden_gate_holds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Gate holds readable per entity access" ON data_quality.golden_gate_holds;
CREATE POLICY "Gate holds readable per entity access" ON data_quality.golden_gate_holds
    FOR SELECT TO authenticated
    USING (tenancy.has_entity_access(entity_id, 'READ'));

REVOKE ALL ON data_quality.golden_gate_holds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON data_quality.golden_gate_holds TO authenticated;
GRANT ALL ON data_quality.golden_gate_holds TO service_role;

-- ============================================================
-- Does a value pass the gate?
-- ============================================================

-- Whether any active rule gates this attribute. The decision's fast path.
CREATE OR REPLACE FUNCTION data_quality.attribute_is_gated(p_attribute_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'data_quality', 'pg_temp'
AS $$
    SELECT EXISTS (
        SELECT 1 FROM data_quality.dq_rules r
        WHERE r.attribute_id = p_attribute_id AND r.gates_golden AND r.is_active
    );
$$;

-- The first gating rule this value fails on this record, or nothing. The rule
-- sees p_value for the gated attribute and, for a rule over other fields too,
-- their winning values through the shared reader, so a rule over two fields
-- checks the candidate against the others' current values. The caller passes
-- the record's entity type and client, which it has already read.
CREATE OR REPLACE FUNCTION data_quality.gate_failure(
    p_entity_id UUID,
    p_attribute_id UUID,
    p_domain_code TEXT,
    p_client_id UUID,
    p_value TEXT,
    OUT rule_id UUID,
    OUT rule_code TEXT,
    OUT message TEXT
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'data_quality', 'metadata_register', 'golden_master', 'pg_temp'
AS $$
DECLARE
    v_code TEXT;
    v_vals JSONB;
    v_others UUID[];
    v_rule RECORD;
    v_result JSONB;
BEGIN
    IF NOT data_quality.attribute_is_gated(p_attribute_id) THEN
        RETURN;
    END IF;

    SELECT lower(ar.attribute_code) INTO v_code
    FROM metadata_register.attribute_register ar WHERE ar.id = p_attribute_id;

    FOR v_rule IN
        SELECT r.id, r.rule_code, r.rule_description, r.compiled_sql
        FROM data_quality.dq_rules r
        WHERE r.attribute_id = p_attribute_id
          AND r.gates_golden
          AND r.is_active
          AND r.compiled_sql IS NOT NULL
          AND (r.domain_code IS NULL OR r.domain_code = p_domain_code)
          AND data_quality.rule_applies_to_client(r.id, p_client_id)
        ORDER BY r.rule_code
    LOOP
        -- The other fields this rule reads, by the names its compiled form uses.
        SELECT array_agg(DISTINCT ar.id) INTO v_others
        FROM regexp_matches(v_rule.compiled_sql, 'vals ->> ''([a-z0-9_]+)''', 'g') AS m
        JOIN metadata_register.attribute_register ar
          ON lower(ar.attribute_code) = m[1]
         AND (ar.client_id IS NULL OR ar.client_id = p_client_id)
        WHERE m[1] <> v_code;

        v_vals := jsonb_build_object(v_code, p_value);
        IF COALESCE(cardinality(v_others), 0) > 0 THEN
            SELECT v_vals || COALESCE(jsonb_object_agg(lower(ar.attribute_code), w.golden_value), '{}'::jsonb)
              INTO v_vals
            FROM golden_master.winning_attribute_values(ARRAY[p_entity_id], v_others, CURRENT_DATE, clock_timestamp(), TRUE) AS w
            JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id;
        END IF;

        v_result := data_quality.apply_compiled_rule(v_rule.id, v_vals, CURRENT_DATE);
        IF COALESCE((v_result ->> 'evaluated')::BOOLEAN, FALSE)
           AND NOT COALESCE((v_result ->> 'passed')::BOOLEAN, TRUE) THEN
            rule_id := v_rule.id;
            rule_code := v_rule.rule_code;
            message := COALESCE(NULLIF(v_result ->> 'message', ''), v_rule.rule_description, v_rule.rule_code);
            RETURN;
        END IF;
    END LOOP;
END;
$$;

-- ============================================================
-- The waterfall, gated. The one interpreter.
-- ============================================================
-- The decision gains two outputs, so it is dropped and made again. Its callers
-- (the value triggers, resolve_current_preference) read winner and tier by name.
DROP FUNCTION IF EXISTS golden_master.preference_decision(uuid, uuid, uuid, uuid, text, boolean);
CREATE FUNCTION golden_master.preference_decision(
    p_entity_id uuid,
    p_attribute_id uuid,
    p_exclude_id uuid,
    p_extra_source_id uuid,
    p_extra_value text,
    p_extra_open boolean,
    OUT winner uuid,
    OUT tier text,
    OUT held jsonb,
    OUT winner_value text
)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
DECLARE
  v_template_id uuid;
  v_template_chain jsonb;
  v_column_chain jsonb;
  v_metadata jsonb;
  v_attribute_chain jsonb;
  v_chain text[];
  v_calculated boolean;
  v_gated boolean := data_quality.attribute_is_gated(p_attribute_id);
  v_pin_source uuid;
  v_pin_value text;
  v_pin_value_id uuid;
  v_cand record;
  v_fail_rule uuid;
  v_fail_code text;
  v_fail_message text;
  v_sequence_tier text;
  v_domain text;
  v_client uuid;
BEGIN
  held := '[]'::jsonb;

  SELECT eav.source_id, eav.golden_value INTO winner, winner_value
  FROM golden_master.entity_attribute_values eav
  JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
  WHERE eav.entity_id = p_entity_id
    AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
    AND eav.attribute_id = p_attribute_id
    AND eav.id IS DISTINCT FROM p_exclude_id
    AND eav.valid_to = DATE '9999-12-31'
    AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    AND sr.source_code = 'MANUAL'
    AND eav.golden_value IS NOT NULL
    AND btrim(eav.golden_value) <> '';

  IF winner IS NULL AND p_extra_open AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '' THEN
    SELECT sr.id, p_extra_value INTO winner, winner_value
    FROM entity_instances.source_registry sr
    WHERE sr.id = p_extra_source_id
      AND sr.source_code = 'MANUAL';
  END IF;

  IF winner IS NOT NULL THEN
    tier := 'MANUAL_OVERRIDE';
    RETURN;
  END IF;

  -- The record's template, entity type and client, read once.
  SELECT me.template_id, me.domain_code, me.client_id INTO v_template_id, v_domain, v_client
  FROM entity_instances.master_entities me
  WHERE me.id = p_entity_id;

  -- A source pinned for this record and attribute wins next, while it holds a
  -- value that passes the gate. A pinned source with no value, or a held one,
  -- falls through to the sequence below.
  SELECT sp.source_id INTO v_pin_source
  FROM golden_master.source_pins sp
  WHERE sp.entity_id = p_entity_id
    AND sp.attribute_id = p_attribute_id
    AND sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

  IF v_pin_source IS NOT NULL THEN
    IF p_extra_open AND p_extra_source_id = v_pin_source
       AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '' THEN
      v_pin_value := p_extra_value;
    ELSE
      SELECT eav.golden_value, eav.id INTO v_pin_value, v_pin_value_id
      FROM golden_master.entity_attribute_values eav
      WHERE eav.entity_id = p_entity_id
        AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
        AND eav.attribute_id = p_attribute_id
        AND eav.source_id = v_pin_source
        AND eav.id IS DISTINCT FROM p_exclude_id
        AND eav.valid_to = DATE '9999-12-31'
        AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
        AND eav.golden_value IS NOT NULL
        AND btrim(eav.golden_value) <> ''
      ORDER BY eav.valid_from DESC
      LIMIT 1;
    END IF;

    IF v_pin_value IS NOT NULL THEN
      IF v_gated THEN
        SELECT f.rule_id, f.rule_code, f.message INTO v_fail_rule, v_fail_code, v_fail_message
        FROM data_quality.gate_failure(p_entity_id, p_attribute_id, v_domain, v_client, v_pin_value) AS f;
      END IF;
      IF v_fail_rule IS NULL THEN
        winner := v_pin_source;
        winner_value := v_pin_value;
        tier := 'PINNED_SOURCE';
        RETURN;
      END IF;
      held := held || jsonb_build_array(jsonb_build_object(
        'sourceId', v_pin_source, 'valueId', v_pin_value_id, 'value', v_pin_value,
        'ruleId', v_fail_rule, 'ruleCode', v_fail_code, 'message', v_fail_message, 'pinned', true));
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM metadata_register.calc_definitions cd
    WHERE cd.attribute_id = p_attribute_id
  ) INTO v_calculated;

  IF v_calculated THEN
    winner := NULL;
    SELECT eav.source_id, eav.golden_value INTO winner, winner_value
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = p_attribute_id
      AND eav.id IS DISTINCT FROM p_exclude_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND sr.source_code = 'DERIVED'
      AND eav.golden_value IS NOT NULL
      AND btrim(eav.golden_value) <> '';

    IF winner IS NULL AND p_extra_open AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '' THEN
      SELECT sr.id, p_extra_value INTO winner, winner_value
      FROM entity_instances.source_registry sr
      WHERE sr.id = p_extra_source_id
        AND sr.source_code = 'DERIVED';
    END IF;

    IF winner IS NOT NULL THEN
      tier := 'CALCULATED';
      RETURN;
    END IF;
  END IF;

  IF v_template_id IS NOT NULL THEN
    SELECT taa.default_precedence_chain INTO v_template_chain
    FROM metadata_register.template_attribute_assignments taa
    WHERE taa.template_id = v_template_id
      AND taa.attribute_id = p_attribute_id;
  END IF;

  v_chain := golden_master.source_codes(v_template_chain);
  IF COALESCE(array_length(v_chain, 1), 0) > 0 THEN
    v_sequence_tier := 'TEMPLATE_SEQUENCE';
  ELSE
    SELECT ar.default_precedence_chain, ar.metadata
      INTO v_column_chain, v_metadata
    FROM metadata_register.attribute_register ar
    WHERE ar.id = p_attribute_id;

    v_attribute_chain := CASE
      WHEN jsonb_typeof(v_column_chain) = 'array' AND jsonb_array_length(v_column_chain) > 0 THEN v_column_chain
      WHEN jsonb_typeof(v_metadata -> 'defaultPrecedenceChain') = 'array' THEN v_metadata -> 'defaultPrecedenceChain'
      ELSE '[]'::jsonb
    END;
    v_chain := golden_master.source_codes(v_attribute_chain);
    IF COALESCE(array_length(v_chain, 1), 0) > 0 THEN
      v_sequence_tier := 'ATTRIBUTE_SEQUENCE';
    ELSE
      SELECT COALESCE(array_agg(sr.source_code ORDER BY sr.precedence_rank, sr.source_code), ARRAY[]::text[])
        INTO v_chain
      FROM entity_instances.source_registry sr
      WHERE sr.is_active = true
        AND sr.source_code <> 'MANUAL';
      v_sequence_tier := 'DATA_SOURCE_SEQUENCE';
    END IF;
  END IF;
  tier := v_sequence_tier;

  IF NOT v_gated THEN
    -- No gating rule on this attribute: the first source in order wins, as before.
    SELECT picked.source_id, picked.value INTO winner, winner_value
    FROM (
      SELECT eav.source_id, eav.golden_value::text AS value,
        COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999)) AS sort_key
      FROM golden_master.entity_attribute_values eav
      JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
      WHERE eav.entity_id = p_entity_id
        AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
        AND eav.attribute_id = p_attribute_id
        AND eav.id IS DISTINCT FROM p_exclude_id
        AND eav.valid_to = DATE '9999-12-31'
        AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
        AND eav.golden_value IS NOT NULL
        AND btrim(eav.golden_value) <> ''
      UNION ALL
      SELECT sr.id, p_extra_value,
        COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999))
      FROM entity_instances.source_registry sr
      WHERE p_extra_open
        AND sr.id = p_extra_source_id
        AND p_extra_value IS NOT NULL
        AND btrim(p_extra_value) <> ''
    ) picked
    ORDER BY picked.sort_key, picked.source_id
    LIMIT 1;
    RETURN;
  END IF;

  -- Gated: walk the sources in order and take the first value that passes. A
  -- held pinned source is not tried twice.
  winner := NULL;
  FOR v_cand IN
    SELECT picked.source_id, picked.value_id, picked.value
    FROM (
      SELECT eav.source_id, eav.id AS value_id, eav.golden_value::text AS value,
        COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999)) AS sort_key
      FROM golden_master.entity_attribute_values eav
      JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
      WHERE eav.entity_id = p_entity_id
        AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
        AND eav.attribute_id = p_attribute_id
        AND eav.id IS DISTINCT FROM p_exclude_id
        AND eav.valid_to = DATE '9999-12-31'
        AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
        AND eav.golden_value IS NOT NULL
        AND btrim(eav.golden_value) <> ''
      UNION ALL
      SELECT sr.id, NULL::uuid, p_extra_value,
        COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999))
      FROM entity_instances.source_registry sr
      WHERE p_extra_open
        AND sr.id = p_extra_source_id
        AND p_extra_value IS NOT NULL
        AND btrim(p_extra_value) <> ''
    ) picked
    WHERE picked.source_id IS DISTINCT FROM v_pin_source OR v_pin_value IS NULL
    ORDER BY picked.sort_key, picked.source_id
  LOOP
    SELECT f.rule_id, f.rule_code, f.message INTO v_fail_rule, v_fail_code, v_fail_message
    FROM data_quality.gate_failure(p_entity_id, p_attribute_id, v_domain, v_client, v_cand.value) AS f;
    IF v_fail_rule IS NULL THEN
      winner := v_cand.source_id;
      winner_value := v_cand.value;
      RETURN;
    END IF;
    held := held || jsonb_build_array(jsonb_build_object(
      'sourceId', v_cand.source_id, 'valueId', v_cand.value_id, 'value', v_cand.value,
      'ruleId', v_fail_rule, 'ruleCode', v_fail_code, 'message', v_fail_message, 'pinned', false));
  END LOOP;

  -- Every source was held: the field is left blank rather than keep a value no source sends now.
  IF jsonb_array_length(held) > 0 THEN
    tier := 'HELD_AT_GATE';
  END IF;
END;
$function$;

COMMENT ON FUNCTION golden_master.preference_decision(uuid, uuid, uuid, uuid, text, boolean) IS
  'The golden-source waterfall: manual, pinned, calculated, then the sequence, skipping source values that fail a gating data quality rule. held lists the values skipped; winner_value is the winning value. The value triggers, explain_golden_source and data_quality.sync_gate_holds all read it.';

REVOKE ALL ON FUNCTION golden_master.preference_decision(uuid, uuid, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION data_quality.gate_failure(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION data_quality.attribute_is_gated(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION data_quality.attribute_is_gated(uuid) TO authenticated, service_role;

-- ============================================================
-- Keep the hold log level with the decision
-- ============================================================
CREATE OR REPLACE FUNCTION data_quality.sync_gate_holds(p_entity_id UUID, p_attribute_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'golden_master', 'entity_instances', 'pg_temp'
AS $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_now TIMESTAMPTZ := clock_timestamp();
    v_decision RECORD;
    v_won_value TEXT;
    v_manual_value TEXT;
    v_client UUID;
BEGIN
    -- Nothing gates the attribute and nothing is held: the common case, two index probes.
    IF NOT data_quality.attribute_is_gated(p_attribute_id)
       AND NOT EXISTS (
           SELECT 1 FROM data_quality.golden_gate_holds h
           WHERE h.entity_id = p_entity_id AND h.attribute_id = p_attribute_id AND h.closed_at = v_open
       ) THEN
        RETURN;
    END IF;

    SELECT d.winner, d.tier, d.held, d.winner_value INTO v_decision
    FROM golden_master.preference_decision(p_entity_id, p_attribute_id, NULL, NULL, NULL, FALSE) AS d;

    v_client := entity_instances.record_client_id(p_entity_id);
    v_won_value := v_decision.winner_value;
    IF v_decision.tier = 'MANUAL_OVERRIDE' THEN
        v_manual_value := v_won_value;
    END IF;

    -- Close the holds the decision no longer makes. One a person took as the
    -- manual value is ACCEPTED; any other is CLEARED.
    UPDATE data_quality.golden_gate_holds h
       SET status = CASE WHEN v_manual_value IS NOT NULL AND btrim(v_manual_value) = btrim(COALESCE(h.held_value, '')) THEN 'ACCEPTED' ELSE 'CLEARED' END,
           closed_at = v_now,
           closed_by = COALESCE(h.closed_by, auth.uid())
     WHERE h.entity_id = p_entity_id
       AND h.attribute_id = p_attribute_id
       AND h.closed_at = v_open
       AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(v_decision.held) AS x
           WHERE (x ->> 'sourceId')::UUID = h.source_id
             AND (x ->> 'ruleId')::UUID = h.rule_id
             AND (x ->> 'value') IS NOT DISTINCT FROM h.held_value
       );

    -- Keep the winner on the holds that stay open.
    UPDATE data_quality.golden_gate_holds h
       SET won_source_id = v_decision.winner, won_value = v_won_value
     WHERE h.entity_id = p_entity_id
       AND h.attribute_id = p_attribute_id
       AND h.closed_at = v_open
       AND (h.won_source_id IS DISTINCT FROM v_decision.winner OR h.won_value IS DISTINCT FROM v_won_value);

    -- Open a hold for each value newly held, unless a person already chose to
    -- keep the golden value over this same value.
    INSERT INTO data_quality.golden_gate_holds
        (client_id, entity_id, attribute_id, source_id, rule_id, value_id, held_value, message, pinned, won_source_id, won_value, opened_at)
    SELECT v_client, p_entity_id, p_attribute_id, (x ->> 'sourceId')::UUID, (x ->> 'ruleId')::UUID,
           (x ->> 'valueId')::UUID, x ->> 'value', x ->> 'message', COALESCE((x ->> 'pinned')::BOOLEAN, FALSE),
           v_decision.winner, v_won_value, v_now
    FROM jsonb_array_elements(v_decision.held) AS x
    WHERE NOT EXISTS (
        SELECT 1 FROM data_quality.golden_gate_holds h
        WHERE h.entity_id = p_entity_id
          AND h.attribute_id = p_attribute_id
          AND h.source_id = (x ->> 'sourceId')::UUID
          AND h.rule_id = (x ->> 'ruleId')::UUID
          AND (h.closed_at = v_open
               OR (h.status = 'KEPT' AND h.held_value IS NOT DISTINCT FROM x ->> 'value'))
    );
END;
$$;

REVOKE ALL ON FUNCTION data_quality.sync_gate_holds(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION data_quality.sync_gate_holds(UUID, UUID) TO service_role;

-- Re-deciding a field (pins, re-resolve, a moved row) keeps the log level too.
CREATE OR REPLACE FUNCTION golden_master.resolve_current_preference(p_entity_id uuid, p_attribute_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
DECLARE
  v_winner uuid;
  v_tier text;
BEGIN
  SELECT decision.winner, decision.tier
    INTO v_winner, v_tier
  FROM golden_master.preference_decision(p_entity_id, p_attribute_id, NULL, NULL, NULL, false) AS decision;

  PERFORM set_config('golden_master.resolving', '1', true);
  PERFORM set_config('golden_master.resolving_id', '', true);

  UPDATE golden_master.entity_attribute_values eav
  SET golden_source_id = v_winner,
      resolution_rule_applied = v_tier,
      resolved_at = now()
  WHERE eav.entity_id = p_entity_id
    AND eav.attribute_id = p_attribute_id
    AND eav.valid_to = DATE '9999-12-31'
    AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    AND (
      eav.golden_source_id IS DISTINCT FROM v_winner
      OR eav.resolution_rule_applied IS DISTINCT FROM v_tier
    );

  PERFORM set_config('golden_master.resolving', '0', true);
  PERFORM set_config('golden_master.resolving_id', '', true);

  PERFORM data_quality.sync_gate_holds(p_entity_id, p_attribute_id);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('golden_master.resolving', '0', true);
    PERFORM set_config('golden_master.resolving_id', '', true);
    RAISE;
END;
$function$;

-- A written value: after its siblings are stamped, the log follows the decision.
CREATE OR REPLACE FUNCTION golden_master.stamp_sibling_preference()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
BEGIN
  IF current_setting('golden_master.resolving', true) = '1' THEN
    RETURN NEW;
  END IF;

  PERFORM set_config('golden_master.resolving', '1', true);
  UPDATE golden_master.entity_attribute_values eav
  SET golden_source_id = NEW.golden_source_id,
      resolution_rule_applied = NEW.resolution_rule_applied,
      resolved_at = NEW.resolved_at
  WHERE eav.entity_id = NEW.entity_id
    AND eav.attribute_id = NEW.attribute_id
    AND eav.id <> NEW.id
    AND eav.valid_to = DATE '9999-12-31'
    AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    AND (
      eav.golden_source_id IS DISTINCT FROM NEW.golden_source_id
      OR eav.resolution_rule_applied IS DISTINCT FROM NEW.resolution_rule_applied
    );
  PERFORM set_config('golden_master.resolving', '0', true);

  IF TG_OP = 'UPDATE' AND (OLD.entity_id IS DISTINCT FROM NEW.entity_id OR OLD.attribute_id IS DISTINCT FROM NEW.attribute_id) THEN
    PERFORM golden_master.resolve_current_preference(OLD.entity_id, OLD.attribute_id);
  END IF;

  PERFORM data_quality.sync_gate_holds(NEW.entity_id, NEW.attribute_id);
  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('golden_master.resolving', '0', true);
    RAISE;
END;
$function$;

-- ============================================================
-- A rule that starts or stops gating, or changes while it gates
-- ============================================================

-- Re-decide the records a gating rule touches, and return how many. Those it
-- held a value on before (from the log, any status, so a kept value is
-- re-decided too), and with p_population every record the rule checks
-- (data_quality.scan_rule decides which, as for every evaluator).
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
        SELECT s.entity_id
        FROM data_quality.scan_rule(p_rule_id, NULL, FALSE) AS s
        WHERE p_population
    LOOP
        PERFORM golden_master.resolve_current_preference(v_entity, p_attribute_id);
        v_count := v_count + 1;
    END LOOP;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION data_quality.regate_rule(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION data_quality.regate_rule(UUID, UUID, UUID, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION data_quality.regate_on_rule_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'pg_temp'
AS $$
DECLARE
    v_gates_now BOOLEAN;
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- The rule is gone; its holds are still here until the cascade runs after this trigger.
        IF OLD.gates_golden THEN
            PERFORM data_quality.regate_rule(OLD.id, OLD.attribute_id, NULL, FALSE);
        END IF;
        RETURN NULL;
    END IF;
    v_gates_now := NEW.gates_golden AND NEW.is_active;
    IF TG_OP = 'INSERT' THEN
        IF v_gates_now THEN
            PERFORM data_quality.regate_rule(NEW.id, NEW.attribute_id, NULL, TRUE);
        END IF;
        RETURN NULL;
    END IF;
    IF (OLD.gates_golden AND OLD.is_active) OR v_gates_now THEN
        IF OLD.gates_golden IS DISTINCT FROM NEW.gates_golden
           OR OLD.is_active IS DISTINCT FROM NEW.is_active
           OR OLD.compiled_sql IS DISTINCT FROM NEW.compiled_sql
           OR OLD.attribute_id IS DISTINCT FROM NEW.attribute_id
           OR OLD.domain_code IS DISTINCT FROM NEW.domain_code THEN
            IF OLD.attribute_id IS DISTINCT FROM NEW.attribute_id THEN
                PERFORM data_quality.regate_rule(NEW.id, OLD.attribute_id, NULL, FALSE);
            END IF;
            PERFORM data_quality.regate_rule(NEW.id, NEW.attribute_id, NULL, v_gates_now);
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

-- After the rule is compiled (dq_rules_rebuild_compiled), and, on a delete,
-- before the foreign key's cascade removes its holds: row triggers fire in
-- name order, and "AA_" sorts before "RI_ConstraintTrigger".
DROP TRIGGER IF EXISTS "AA_dq_rules_regate" ON data_quality.dq_rules;
CREATE TRIGGER "AA_dq_rules_regate"
    AFTER INSERT OR UPDATE OR DELETE ON data_quality.dq_rules
    FOR EACH ROW EXECUTE FUNCTION data_quality.regate_on_rule_change();

-- A client switching a gating shared rule off or on re-decides its records.
CREATE OR REPLACE FUNCTION data_quality.regate_on_client_setting()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'pg_temp'
AS $$
DECLARE
    v_row data_quality.client_rule_settings;
    v_rule data_quality.dq_rules;
BEGIN
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    SELECT * INTO v_rule FROM data_quality.dq_rules WHERE id = v_row.rule_id;
    IF FOUND AND v_rule.gates_golden AND v_rule.is_active
       AND (TG_OP <> 'UPDATE' OR OLD.is_active IS DISTINCT FROM NEW.is_active) THEN
        PERFORM data_quality.regate_rule(v_rule.id, v_rule.attribute_id, v_row.client_id,
                                         data_quality.rule_applies_to_client(v_rule.id, v_row.client_id));
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS zz_client_rule_settings_regate ON data_quality.client_rule_settings;
CREATE TRIGGER zz_client_rule_settings_regate
    AFTER INSERT OR UPDATE OR DELETE ON data_quality.client_rule_settings
    FOR EACH ROW EXECUTE FUNCTION data_quality.regate_on_client_setting();

-- A client's copy of a gating shared rule gates too: the copy replaces the
-- shared rule for that client, so it keeps the shared rule's gate.
CREATE OR REPLACE FUNCTION data_quality.fork_keeps_gating()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'data_quality', 'pg_temp'
AS $$
BEGIN
    IF NEW.forked_from_rule_id IS NOT NULL AND NOT NEW.gates_golden AND NEW.attribute_id IS NOT NULL THEN
        NEW.gates_golden := COALESCE((SELECT s.gates_golden FROM data_quality.dq_rules s WHERE s.id = NEW.forked_from_rule_id), FALSE);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS dq_rules_fork_keeps_gating ON data_quality.dq_rules;
CREATE TRIGGER dq_rules_fork_keeps_gating
    BEFORE INSERT ON data_quality.dq_rules
    FOR EACH ROW EXECUTE FUNCTION data_quality.fork_keeps_gating();

-- ============================================================
-- Turning gating on or off for a rule
-- ============================================================
CREATE OR REPLACE FUNCTION public.dq_rule_set_gating(p_rule_id UUID, p_gates BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'metadata_register', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_rule data_quality.dq_rules;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to change a rule' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_rule FROM data_quality.dq_rules WHERE id = p_rule_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rule was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_rule.client_id IS NULL AND NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'A shared rule gates every client''s values, so only a tenant admin changes it. Make your own copy to gate your client''s values.' USING ERRCODE = '42501';
    END IF;
    IF v_rule.client_id IS NOT NULL AND NOT (tenancy.has_permission(v_rule.client_id, 'dq.manage') OR tenancy.is_tenant_admin()) THEN
        RAISE EXCEPTION 'Changing this client''s data quality rules needs dq.manage' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(p_gates, FALSE) AND v_rule.attribute_id IS NULL THEN
        RAISE EXCEPTION 'A gating rule checks one attribute''s source values. Choose the attribute it checks first.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(p_gates, FALSE) AND v_rule.compiled_sql IS NULL THEN
        RAISE EXCEPTION 'This rule''s expression is not checked automatically, so it cannot gate values.' USING ERRCODE = '22023';
    END IF;

    UPDATE data_quality.dq_rules
       SET gates_golden = COALESCE(p_gates, FALSE), updated_at = NOW()
     WHERE id = p_rule_id
       AND gates_golden IS DISTINCT FROM COALESCE(p_gates, FALSE)
    RETURNING * INTO v_rule;
    IF NOT FOUND THEN
        SELECT * INTO v_rule FROM data_quality.dq_rules WHERE id = p_rule_id;
    END IF;
    RETURN data_quality.rule_view(v_rule, v_rule.client_id);
END;
$$;

REVOKE ALL ON FUNCTION public.dq_rule_set_gating(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_set_gating(UUID, BOOLEAN) TO authenticated, service_role;

-- ============================================================
-- A person's decision on a hold
-- ============================================================
-- KEEP closes the hold and keeps the golden value: the gate still holds the
-- value, and the same value is not raised again. RAISE marks it as taken up
-- with the source and leaves it open. To accept the held value, save it as a
-- manual value: the next decision closes the hold as ACCEPTED.
CREATE OR REPLACE FUNCTION public.dq_gate_hold_decide(p_hold_id UUID, p_action TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'data_quality', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_hold data_quality.golden_gate_holds;
    v_action TEXT := upper(btrim(COALESCE(p_action, '')));
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
    SELECT * INTO v_hold FROM data_quality.golden_gate_holds WHERE id = p_hold_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Hold was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(v_hold.entity_id, 'WRITE');
    END IF;
    IF v_hold.closed_at <> '9999-12-31 23:59:59+00' THEN
        RAISE EXCEPTION 'This hold is already closed (%)', v_hold.status USING ERRCODE = '22023';
    END IF;

    IF v_action = 'KEEP' THEN
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the golden value is kept' USING ERRCODE = '22023';
        END IF;
        UPDATE data_quality.golden_gate_holds
           SET status = 'KEPT', closed_at = clock_timestamp(), closed_by = auth.uid(), note = v_note
         WHERE id = p_hold_id
        RETURNING * INTO v_hold;
    ELSIF v_action = 'RAISE' THEN
        UPDATE data_quality.golden_gate_holds
           SET status = 'RAISED', raised_by = auth.uid(), raised_at = clock_timestamp(), note = COALESCE(v_note, note)
         WHERE id = p_hold_id
        RETURNING * INTO v_hold;
    ELSE
        RAISE EXCEPTION 'A hold is kept (KEEP) or raised with its source (RAISE). To accept the held value, save it as a manual value.' USING ERRCODE = '22023';
    END IF;

    RETURN jsonb_build_object('id', v_hold.id, 'status', v_hold.status, 'note', v_hold.note);
END;
$$;

REVOKE ALL ON FUNCTION public.dq_gate_hold_decide(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_gate_hold_decide(UUID, TEXT, TEXT) TO authenticated, service_role;

-- ============================================================
-- Reading the holds: the Quality tab and the dashboard card
-- ============================================================

-- The holds the caller may read, open at the Knowledge date (now when NULL),
-- or opened or closed in the period. One row per hold with its rule and
-- record. Restricted values are masked.
CREATE OR REPLACE FUNCTION data_quality.readable_gate_holds(
    p_domain_code TEXT,
    p_from_date DATE,
    p_to_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_entity_id UUID,
    p_mine BOOLEAN,
    p_rule_id UUID
)
RETURNS TABLE(
    hold_id UUID, rule_id UUID, entity_id UUID, entity_code TEXT, entity_name TEXT, domain_code TEXT,
    attribute_id UUID, source_id UUID, held_value TEXT, message TEXT, pinned BOOLEAN,
    won_source_id UUID, won_value TEXT, status TEXT, opened_at TIMESTAMPTZ, closed_at TIMESTAMPTZ,
    note TEXT, raised_at TIMESTAMPTZ, open_at_knowledge BOOLEAN, opened_in_period BOOLEAN, closed_in_period BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'data_quality', 'entity_instances', 'golden_master', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_domain TEXT := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
    v_to DATE := COALESCE(p_to_date, CURRENT_DATE);
    v_from DATE := COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1);
    v_known TIMESTAMPTZ := COALESCE(p_knowledge_date, clock_timestamp());
BEGIN
    RETURN QUERY
    WITH candidate AS MATERIALIZED (
        SELECT h.*, me.entity_code AS e_code, me.entity_name AS e_name, me.domain_code AS e_domain
        FROM data_quality.golden_gate_holds h
        JOIN entity_instances.master_entities me ON me.id = h.entity_id
        WHERE h.opened_at <= v_known
          AND (h.closed_at > v_known
               OR (h.opened_at::DATE BETWEEN v_from AND v_to)
               OR (h.closed_at <= v_known AND h.closed_at::DATE BETWEEN v_from AND v_to))
          AND (p_rule_id IS NULL OR h.rule_id = p_rule_id)
          AND (v_domain IS NULL OR me.domain_code = v_domain)
          AND (p_entity_id IS NULL OR h.entity_id = p_entity_id)
          AND me.client_id IN (
              SELECT cid FROM tenancy.current_client_ids() AS cid
              WHERE tenancy.has_permission(cid, 'entity.read')
          )
    ),
    readable AS MATERIALIZED (
        SELECT c.*
        FROM candidate c
        WHERE tenancy.is_backend_caller() OR tenancy.has_entity_access(c.entity_id, 'READ')
    ),
    scoped AS MATERIALIZED (
        SELECT r.*
        FROM readable r
        WHERE NOT COALESCE(p_mine, FALSE)
           OR r.entity_id IN (
               SELECT unnest(data_quality.my_records(array_agg(x.entity_id), array_agg(x.e_domain::TEXT), array_agg(x.client_id)))
               FROM readable x
           )
    )
    SELECT s.id, s.rule_id, s.entity_id, s.e_code::TEXT, s.e_name::TEXT, s.e_domain::TEXT,
           s.attribute_id, s.source_id,
           CASE WHEN golden_master.restricted_value_readable(s.client_id, s.attribute_id) THEN s.held_value ELSE '[restricted]' END,  -- restricted
           s.message, s.pinned, s.won_source_id,
           CASE WHEN golden_master.restricted_value_readable(s.client_id, s.attribute_id) THEN s.won_value ELSE '[restricted]' END,  -- restricted
           s.status, s.opened_at,
           CASE WHEN s.closed_at > v_known THEN NULL ELSE s.closed_at END,
           s.note, s.raised_at,
           s.closed_at > v_known,
           s.opened_at::DATE BETWEEN v_from AND v_to,
           s.closed_at <= v_known AND s.closed_at::DATE BETWEEN v_from AND v_to
    FROM scoped s;
END;
$$;

REVOKE ALL ON FUNCTION data_quality.readable_gate_holds(TEXT, DATE, DATE, TIMESTAMPTZ, UUID, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;

-- What the gate held, by gating rule, for the Quality card and the Gated list.
CREATE OR REPLACE FUNCTION public.dq_gate_summary(
    p_domain_code TEXT DEFAULT NULL,
    p_from_date DATE DEFAULT NULL,
    p_to_date DATE DEFAULT NULL,
    p_knowledge_date TIMESTAMPTZ DEFAULT NULL,
    p_entity_id UUID DEFAULT NULL,
    p_mine BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_domain TEXT := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
    v_result JSONB;
BEGIN
    IF auth.uid() IS NULL AND NOT tenancy.is_backend_caller() THEN
        RAISE EXCEPTION 'Sign in to read data quality' USING ERRCODE = '42501';
    END IF;

    WITH holds AS MATERIALIZED (
        SELECT * FROM data_quality.readable_gate_holds(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_mine, NULL)
    ),
    -- Every gating rule in force for a client the caller works in, held or not.
    gating AS (
        SELECT r.id, r.rule_code, r.rule_name, r.rule_severity, r.domain_code, r.attribute_id, r.client_id, r.rule_description
        FROM data_quality.dq_rules r
        WHERE r.gates_golden AND r.is_active
          AND (v_domain IS NULL OR r.domain_code IS NULL OR r.domain_code = v_domain)
          AND EXISTS (
              SELECT 1 FROM tenancy.current_client_ids() AS cid
              WHERE data_quality.rule_applies_to_client(r.id, cid)
          )
        UNION
        SELECT r.id, r.rule_code, r.rule_name, r.rule_severity, r.domain_code, r.attribute_id, r.client_id, r.rule_description
        FROM data_quality.dq_rules r
        WHERE r.id IN (SELECT h.rule_id FROM holds h)
    ),
    by_source AS (
        SELECT h.rule_id, h.source_id, count(*) FILTER (WHERE h.open_at_knowledge) AS held
        FROM holds h
        GROUP BY h.rule_id, h.source_id
    ),
    won AS (
        SELECT h.rule_id, h.won_source_id, count(*) AS records
        FROM holds h
        WHERE h.open_at_knowledge
        GROUP BY h.rule_id, h.won_source_id
    ),
    per_rule AS (
        SELECT g.*,
               ar.attribute_code, ar.attribute_name,
               count(h.hold_id) FILTER (WHERE h.open_at_knowledge) AS held,
               count(h.hold_id) FILTER (WHERE h.open_at_knowledge AND h.status = 'RAISED') AS raised,
               count(DISTINCT h.entity_id) FILTER (WHERE h.open_at_knowledge) AS records,
               count(h.hold_id) FILTER (WHERE h.opened_in_period) AS opened,
               count(h.hold_id) FILTER (WHERE h.closed_in_period) AS cleared
        FROM gating g
        LEFT JOIN metadata_register.attribute_register ar ON ar.id = g.attribute_id
        LEFT JOIN holds h ON h.rule_id = g.id
        GROUP BY g.id, g.rule_code, g.rule_name, g.rule_severity, g.domain_code, g.attribute_id, g.client_id, g.rule_description,
                 ar.attribute_code, ar.attribute_name
    )
    SELECT jsonb_build_object(
        'held', COALESCE((SELECT count(*) FROM holds WHERE open_at_knowledge), 0),
        'records', COALESCE((SELECT count(DISTINCT entity_id) FROM holds WHERE open_at_knowledge), 0),
        'sources', COALESCE((SELECT count(DISTINCT source_id) FROM holds WHERE open_at_knowledge), 0),
        'raised', COALESCE((SELECT count(*) FROM holds WHERE open_at_knowledge AND status = 'RAISED'), 0),
        'opened', COALESCE((SELECT count(*) FROM holds WHERE opened_in_period), 0),
        'cleared', COALESCE((SELECT count(*) FROM holds WHERE closed_in_period), 0),
        'gatingRules', (SELECT count(*) FROM per_rule),
        'rules', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'ruleId', p.id,
                'ruleCode', p.rule_code,
                'ruleName', p.rule_name,
                'ruleDescription', p.rule_description,
                'severity', p.rule_severity,
                'domainCode', p.domain_code,
                'attributeCode', p.attribute_code,
                'attributeName', p.attribute_name,
                'shared', p.client_id IS NULL,
                'held', p.held,
                'raised', p.raised,
                'records', p.records,
                'opened', p.opened,
                'cleared', p.cleared,
                'sources', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'sourceCode', sr.source_code, 'sourceName', COALESCE(sr.source_name, sr.source_code),
                        'priority', sr.precedence_rank, 'held', bs.held
                    ) ORDER BY bs.held DESC, sr.precedence_rank, sr.source_code)
                    FROM by_source bs JOIN entity_instances.source_registry sr ON sr.id = bs.source_id
                    WHERE bs.rule_id = p.id AND bs.held > 0
                ), '[]'::jsonb),
                'wonInstead', COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                        'sourceCode', sr.source_code, 'sourceName', COALESCE(sr.source_name, sr.source_code, 'None, left blank'),
                        'records', w.records
                    ) ORDER BY w.records DESC, sr.source_code NULLS LAST)
                    FROM won w LEFT JOIN entity_instances.source_registry sr ON sr.id = w.won_source_id
                    WHERE w.rule_id = p.id
                ), '[]'::jsonb)
            ) ORDER BY p.held DESC, p.domain_code NULLS LAST, p.rule_name)
            FROM per_rule p
        ), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$$;

-- The holds of one gating rule, record by record, for the opened row.
CREATE OR REPLACE FUNCTION public.dq_gate_holds(
    p_rule_id UUID,
    p_domain_code TEXT DEFAULT NULL,
    p_from_date DATE DEFAULT NULL,
    p_to_date DATE DEFAULT NULL,
    p_knowledge_date TIMESTAMPTZ DEFAULT NULL,
    p_entity_id UUID DEFAULT NULL,
    p_mine BOOLEAN DEFAULT FALSE,
    p_limit INTEGER DEFAULT 100,
    p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_result JSONB;
BEGIN
    IF auth.uid() IS NULL AND NOT tenancy.is_backend_caller() THEN
        RAISE EXCEPTION 'Sign in to read data quality' USING ERRCODE = '42501';
    END IF;

    WITH holds AS MATERIALIZED (
        SELECT * FROM data_quality.readable_gate_holds(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_mine, p_rule_id)
    ),
    listed AS (
        SELECT h.*, ar.attribute_code, ar.attribute_name,
               src.source_code AS held_code, COALESCE(src.source_name, src.source_code) AS held_name, src.precedence_rank AS held_rank,
               won.source_code AS won_code, COALESCE(won.source_name, won.source_code) AS won_name
        FROM holds h
        JOIN metadata_register.attribute_register ar ON ar.id = h.attribute_id
        JOIN entity_instances.source_registry src ON src.id = h.source_id
        LEFT JOIN entity_instances.source_registry won ON won.id = h.won_source_id
    )
    SELECT jsonb_build_object(
        'total', (SELECT count(*) FROM listed),
        'holds', COALESCE((
            SELECT jsonb_agg(row ORDER BY ord_open DESC, ord_time DESC, ord_name)
            FROM (
                SELECT jsonb_build_object(
                    'id', l.hold_id,
                    'entityId', l.entity_id, 'entityCode', l.entity_code, 'entityName', l.entity_name, 'domainCode', l.domain_code,
                    'attributeCode', l.attribute_code, 'attributeName', l.attribute_name,
                    'sourceCode', l.held_code, 'sourceName', l.held_name, 'priority', l.held_rank, 'pinned', l.pinned,
                    'heldValue', l.held_value, 'message', l.message,
                    'wonSourceCode', l.won_code, 'wonSourceName', l.won_name, 'wonValue', l.won_value,
                    'status', CASE WHEN l.open_at_knowledge THEN l.status WHEN l.status IN ('OPEN', 'RAISED') THEN 'CLEARED' ELSE l.status END,
                    'open', l.open_at_knowledge,
                    'openedAt', l.opened_at, 'closedAt', l.closed_at, 'raisedAt', l.raised_at, 'note', l.note,
                    'openedInPeriod', l.opened_in_period, 'closedInPeriod', l.closed_in_period
                ) AS row,
                l.open_at_knowledge AS ord_open, l.opened_at AS ord_time, l.entity_name AS ord_name
                FROM listed l
                ORDER BY l.open_at_knowledge DESC, l.opened_at DESC, l.entity_name
                LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500) OFFSET GREATEST(COALESCE(p_offset, 0), 0)
            ) page
        ), '[]'::jsonb)
    ) INTO v_result;
    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.dq_gate_summary(TEXT, DATE, DATE, TIMESTAMPTZ, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_gate_holds(UUID, TEXT, DATE, DATE, TIMESTAMPTZ, UUID, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_gate_summary(TEXT, DATE, DATE, TIMESTAMPTZ, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_gate_holds(UUID, TEXT, DATE, DATE, TIMESTAMPTZ, UUID, BOOLEAN, INTEGER, INTEGER) TO authenticated, service_role;

-- ============================================================
-- The explanation says what the gate held
-- ============================================================
CREATE OR REPLACE FUNCTION golden_master.explain_golden_source(p_entity_id uuid, p_attribute_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_template_id UUID;
    v_decision RECORD;
    v_chain_version INTEGER;
    v_candidates JSONB;
    v_pin JSONB;
    v_held JSONB;
BEGIN
    -- The decision reads every row of the record, so the caller must be able to read the record.
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'READ');
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;

    SELECT d.winner, d.tier, d.held INTO v_decision
    FROM golden_master.preference_decision(p_entity_id, v_attribute_id, NULL, NULL, NULL, FALSE) AS d;

    SELECT me.template_id INTO v_template_id FROM entity_instances.master_entities me WHERE me.id = p_entity_id;
    IF v_decision.tier = 'TEMPLATE_SEQUENCE' AND v_template_id IS NOT NULL THEN
        SELECT taa.chain_version INTO v_chain_version
        FROM metadata_register.template_attribute_assignments taa
        WHERE taa.template_id = v_template_id AND taa.attribute_id = v_attribute_id;
    END IF;

    -- The pin in force, if any, and whether it decided the winner.
    SELECT jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sp.source_id,
               'reason', sp.reason,
               'pinnedBy', sp.pinned_by,
               'pinnedAt', sp.system_from,
               'inForce', v_decision.tier = 'PINNED_SOURCE',
               'heldBy', (SELECT x ->> 'ruleCode' FROM jsonb_array_elements(v_decision.held) AS x
                          WHERE (x ->> 'sourceId')::UUID = sp.source_id LIMIT 1)
           )
      INTO v_pin
    FROM golden_master.source_pins sp
    JOIN entity_instances.source_registry sr ON sr.id = sp.source_id
    WHERE sp.entity_id = p_entity_id
      AND sp.attribute_id = v_attribute_id
      AND sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

    -- The values the gate held, in the order the waterfall reached them.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sr.id,
               'value', x ->> 'value',
               'ruleCode', x ->> 'ruleCode',
               'message', x ->> 'message',
               'pinned', COALESCE((x ->> 'pinned')::BOOLEAN, FALSE)
           ) ORDER BY o.n), '[]'::jsonb)
      INTO v_held
    FROM jsonb_array_elements(v_decision.held) WITH ORDINALITY AS o(x, n)
    JOIN entity_instances.source_registry sr ON sr.id = (o.x ->> 'sourceId')::UUID;

    -- The current values that competed: the winner first, then by rank. A held one names its rule.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sr.id,
               'value', eav.golden_value,
               'rank', eav.precedence_rank,
               'wins', sr.id = v_decision.winner,
               'heldBy', (SELECT x ->> 'ruleCode' FROM jsonb_array_elements(v_decision.held) AS x
                          WHERE (x ->> 'sourceId')::UUID = sr.id LIMIT 1)
           ) ORDER BY (sr.id = v_decision.winner) DESC, eav.precedence_rank, sr.source_code), '[]'::jsonb)
      INTO v_candidates
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = v_attribute_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL;

    RETURN golden_master.mask_restricted(jsonb_build_object(  -- restricted
        'winningSourceId', v_decision.winner,
        'winningSource', (SELECT sr.source_code FROM entity_instances.source_registry sr WHERE sr.id = v_decision.winner),
        'tier', v_decision.tier,
        'chainVersion', COALESCE(v_chain_version, 0),
        'candidates', v_candidates,
        'pin', v_pin,
        'held', v_held
    ), p_attribute_code);  -- restricted
END;
$function$;

-- The open holds on one record, for the Sources panel.
CREATE OR REPLACE FUNCTION golden_master.record_gate_holds(p_entity_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE(attribute_code TEXT, source_code TEXT, held_value TEXT, rule_code TEXT, rule_name TEXT, message TEXT, status TEXT, held_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'golden_master', 'data_quality', 'entity_instances', 'metadata_register', 'pg_temp'
AS $$
    SELECT ar.attribute_code::TEXT, sr.source_code::TEXT,
           CASE WHEN golden_master.restricted_value_readable(h.client_id, h.attribute_id) THEN h.held_value ELSE '[restricted]' END,  -- restricted
           r.rule_code::TEXT, r.rule_name::TEXT, h.message, h.status, h.opened_at
    FROM data_quality.golden_gate_holds h
    JOIN metadata_register.attribute_register ar ON ar.id = h.attribute_id
    JOIN entity_instances.source_registry sr ON sr.id = h.source_id
    JOIN data_quality.dq_rules r ON r.id = h.rule_id
    WHERE h.entity_id = p_entity_id
      AND CASE
            WHEN p_knowledge IS NULL THEN h.closed_at = TIMESTAMPTZ '9999-12-31 23:59:59+00'
            ELSE h.opened_at <= p_knowledge AND h.closed_at > p_knowledge
          END;
$$;

REVOKE ALL ON FUNCTION golden_master.record_gate_holds(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.record_gate_holds(UUID, TIMESTAMPTZ) TO authenticated, service_role;
