-- Pin a source for one value.
--
-- The golden-source waterfall (golden_master.preference_decision) takes an open
-- manual value, then a calculated one, then the first source with a value in
-- the template, attribute or registry sequence. A person who knows one source
-- is right for one record's field had only a manual override: a typed copy of
-- the value that hides every later correction until someone clears it.
--
-- A pin names a source, not a value. While it is in force the pinned source
-- wins for that record and attribute whatever the sequence says, and each new
-- value it sends is golden as it arrives. Order of the waterfall:
--
--   1. MANUAL_OVERRIDE  an open manual value (unchanged)
--   2. PINNED_SOURCE    the pinned source, while it holds a current value
--   3. CALCULATED       the calculation's value (unchanged)
--   4. the sequences    (unchanged)
--
-- A pinned source with no current value does not blank the field: the
-- decision falls through to the tiers below, and explain_golden_source says
-- the pin is not in force. A pin belongs to the record, so it is the record's
-- client's alone.
--
-- golden_master.source_pins keeps one row per pin over system time: unpinning
-- or pinning another source closes the row (system_to) and never deletes it.
-- Pins are written only through golden_master.pin_golden_source and
-- golden_master.unpin_golden_source, which need write access to the record and
-- re-decide the winner at once. The new stamp is kept in
-- golden_source_history, so a read at an earlier Knowledge date still sees the
-- winner known then.

CREATE TABLE IF NOT EXISTS golden_master.source_pins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL,
    entity_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    attribute_id UUID NOT NULL REFERENCES metadata_register.attribute_register(id) ON DELETE CASCADE,
    source_id UUID NOT NULL REFERENCES entity_instances.source_registry(id),
    reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
    pinned_by UUID DEFAULT auth.uid(),
    system_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    system_to TIMESTAMPTZ NOT NULL DEFAULT '9999-12-31 23:59:59+00',
    unpinned_by UUID,
    unpin_reason TEXT,
    CONSTRAINT source_pins_interval CHECK (system_from <= system_to)
);

-- At most one pin in force per record and attribute. The decision reads it by this index.
CREATE UNIQUE INDEX IF NOT EXISTS uq_source_pins_open
    ON golden_master.source_pins (entity_id, attribute_id)
    WHERE system_to = '9999-12-31 23:59:59+00';
CREATE INDEX IF NOT EXISTS idx_source_pins_history
    ON golden_master.source_pins (entity_id, attribute_id, system_from);

COMMENT ON TABLE golden_master.source_pins IS
  'A source pinned for one record''s attribute: it wins the golden-source decision after a manual value while it holds a value. Written by pin_golden_source and unpin_golden_source.';

ALTER TABLE golden_master.source_pins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Source pins readable per entity access" ON golden_master.source_pins;
CREATE POLICY "Source pins readable per entity access" ON golden_master.source_pins
    FOR SELECT TO authenticated
    USING (tenancy.has_entity_access(entity_id, 'READ'));

REVOKE ALL ON golden_master.source_pins FROM PUBLIC, anon, authenticated;
GRANT SELECT ON golden_master.source_pins TO authenticated;
GRANT ALL ON golden_master.source_pins TO service_role;

-- ============================================================
-- The decision: a pinned source wins after an open manual value
-- ============================================================
CREATE OR REPLACE FUNCTION golden_master.preference_decision(p_entity_id uuid, p_attribute_id uuid, p_exclude_id uuid, p_extra_source_id uuid, p_extra_value text, p_extra_open boolean, OUT winner uuid, OUT tier text)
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
BEGIN
  SELECT eav.source_id INTO winner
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
    SELECT sr.id INTO winner
    FROM entity_instances.source_registry sr
    WHERE sr.id = p_extra_source_id
      AND sr.source_code = 'MANUAL';
  END IF;

  IF winner IS NOT NULL THEN
    tier := 'MANUAL_OVERRIDE';
    RETURN;
  END IF;

  -- A source pinned for this record and attribute wins next, while it holds a
  -- value. A pinned source with no value falls through to the sequence below.
  SELECT sp.source_id INTO winner
  FROM golden_master.source_pins sp
  WHERE sp.entity_id = p_entity_id
    AND sp.attribute_id = p_attribute_id
    AND sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    AND (
      EXISTS (
        SELECT 1
        FROM golden_master.entity_attribute_values eav
        WHERE eav.entity_id = p_entity_id
          AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND eav.attribute_id = p_attribute_id
          AND eav.source_id = sp.source_id
          AND eav.id IS DISTINCT FROM p_exclude_id
          AND eav.valid_to = DATE '9999-12-31'
          AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
          AND eav.golden_value IS NOT NULL
          AND btrim(eav.golden_value) <> ''
      )
      OR (p_extra_open AND p_extra_source_id = sp.source_id
          AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '')
    );

  IF winner IS NOT NULL THEN
    tier := 'PINNED_SOURCE';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM metadata_register.calc_definitions cd
    WHERE cd.attribute_id = p_attribute_id
  ) INTO v_calculated;

  IF v_calculated THEN
    winner := NULL;
    SELECT eav.source_id INTO winner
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
      SELECT sr.id INTO winner
      FROM entity_instances.source_registry sr
      WHERE sr.id = p_extra_source_id
        AND sr.source_code = 'DERIVED';
    END IF;

    IF winner IS NOT NULL THEN
      tier := 'CALCULATED';
      RETURN;
    END IF;
  END IF;

  SELECT me.template_id INTO v_template_id
  FROM entity_instances.master_entities me
  WHERE me.id = p_entity_id;

  IF v_template_id IS NOT NULL THEN
    SELECT taa.default_precedence_chain INTO v_template_chain
    FROM metadata_register.template_attribute_assignments taa
    WHERE taa.template_id = v_template_id
      AND taa.attribute_id = p_attribute_id;
  END IF;

  v_chain := golden_master.source_codes(v_template_chain);
  IF COALESCE(array_length(v_chain, 1), 0) > 0 THEN
    tier := 'TEMPLATE_SEQUENCE';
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
      tier := 'ATTRIBUTE_SEQUENCE';
    ELSE
      SELECT COALESCE(array_agg(sr.source_code ORDER BY sr.precedence_rank, sr.source_code), ARRAY[]::text[])
        INTO v_chain
      FROM entity_instances.source_registry sr
      WHERE sr.is_active = true
        AND sr.source_code <> 'MANUAL';
      tier := 'DATA_SOURCE_SEQUENCE';
    END IF;
  END IF;

  SELECT picked.source_id INTO winner
  FROM (
    SELECT eav.source_id,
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
    SELECT sr.id,
      COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999))
    FROM entity_instances.source_registry sr
    WHERE p_extra_open
      AND sr.id = p_extra_source_id
      AND p_extra_value IS NOT NULL
      AND btrim(p_extra_value) <> ''
  ) picked
  ORDER BY picked.sort_key, picked.source_id
  LIMIT 1;
END;
$function$;

-- ============================================================
-- The explanation carries the pin, in force or not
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
BEGIN
    -- preference_decision reads every row of the record, so the caller must be able to read the record.
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'READ');
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;

    SELECT d.winner, d.tier INTO v_decision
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
               'inForce', v_decision.tier = 'PINNED_SOURCE'
           )
      INTO v_pin
    FROM golden_master.source_pins sp
    JOIN entity_instances.source_registry sr ON sr.id = sp.source_id
    WHERE sp.entity_id = p_entity_id
      AND sp.attribute_id = v_attribute_id
      AND sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

    -- The current values that competed: the winner first, then by rank.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sr.id,
               'value', eav.golden_value,
               'rank', eav.precedence_rank,
               'wins', sr.id = v_decision.winner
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
        'pin', v_pin
    ), p_attribute_code);  -- restricted
END;
$function$;

-- ============================================================
-- Pin and unpin
-- ============================================================
CREATE OR REPLACE FUNCTION golden_master.pin_golden_source(
    p_entity_id UUID,
    p_attribute_code TEXT,
    p_source_code TEXT,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_attribute_id UUID;
    v_source_id UUID;
    v_source_code TEXT;
    v_client_id UUID;
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'WRITE');
    END IF;
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Say why this source is pinned' USING ERRCODE = '22023';
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;
    IF NOT golden_master.restricted_value_readable_for_record(p_entity_id, v_attribute_id) THEN
        RAISE EXCEPTION 'You may not read %, so you may not pin its source', p_attribute_code USING ERRCODE = '42501';
    END IF;

    SELECT sr.id, sr.source_code INTO v_source_id, v_source_code
    FROM entity_instances.source_registry sr
    WHERE upper(sr.source_code) = upper(btrim(p_source_code));
    IF v_source_id IS NULL THEN
        RAISE EXCEPTION 'Unknown source %', p_source_code USING ERRCODE = 'P0002';
    END IF;
    IF v_source_code = 'MANUAL' THEN
        RAISE EXCEPTION 'A manual value already wins while it is open. Pin a source that sends values.' USING ERRCODE = '22023';
    END IF;

    -- The source must hold a current value: the explanation lists the values that compete now.
    IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(golden_master.explain_golden_source(p_entity_id, p_attribute_code) -> 'candidates', '[]'::jsonb)) AS c
        WHERE c ->> 'sourceId' = v_source_id::TEXT
    ) THEN
        RAISE EXCEPTION '% has no current value for % on this record', v_source_code, p_attribute_code USING ERRCODE = '22023';
    END IF;
    v_client_id := entity_instances.record_client_id(p_entity_id);

    -- Pinning the source already pinned changes nothing.
    IF NOT EXISTS (
        SELECT 1 FROM golden_master.source_pins sp
        WHERE sp.entity_id = p_entity_id AND sp.attribute_id = v_attribute_id
          AND sp.system_to = v_open AND sp.source_id = v_source_id
    ) THEN
        UPDATE golden_master.source_pins sp
        SET system_to = v_now, unpinned_by = auth.uid(), unpin_reason = 'Pinned ' || v_source_code
        WHERE sp.entity_id = p_entity_id AND sp.attribute_id = v_attribute_id AND sp.system_to = v_open;

        INSERT INTO golden_master.source_pins (client_id, entity_id, attribute_id, source_id, reason, pinned_by, system_from)
        VALUES (v_client_id, p_entity_id, v_attribute_id, v_source_id, btrim(p_reason), auth.uid(), v_now);

        PERFORM golden_master.resolve_current_preference(p_entity_id, v_attribute_id);
    END IF;

    RETURN golden_master.explain_golden_source(p_entity_id, p_attribute_code);
END;
$$;

CREATE OR REPLACE FUNCTION golden_master.unpin_golden_source(
    p_entity_id UUID,
    p_attribute_code TEXT,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $$
DECLARE
    v_attribute_id UUID;
BEGIN
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'WRITE');
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;

    UPDATE golden_master.source_pins sp
    SET system_to = clock_timestamp(), unpinned_by = auth.uid(), unpin_reason = NULLIF(btrim(COALESCE(p_reason, '')), '')
    WHERE sp.entity_id = p_entity_id
      AND sp.attribute_id = v_attribute_id
      AND sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

    IF FOUND THEN
        PERFORM golden_master.resolve_current_preference(p_entity_id, v_attribute_id);
    END IF;

    RETURN golden_master.explain_golden_source(p_entity_id, p_attribute_code);
END;
$$;

-- The pins on one record known at a Knowledge date (now when NULL), for the sources panel.
CREATE OR REPLACE FUNCTION golden_master.record_source_pins(p_entity_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE(attribute_code TEXT, source_code TEXT, reason TEXT, pinned_by UUID, pinned_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $$
    SELECT ar.attribute_code::TEXT, sr.source_code::TEXT, sp.reason, sp.pinned_by, sp.system_from
    FROM golden_master.source_pins sp
    JOIN metadata_register.attribute_register ar ON ar.id = sp.attribute_id
    JOIN entity_instances.source_registry sr ON sr.id = sp.source_id
    WHERE sp.entity_id = p_entity_id
      AND CASE
            WHEN p_knowledge IS NULL THEN sp.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
            ELSE sp.system_from <= p_knowledge AND sp.system_to > p_knowledge
          END;
$$;

REVOKE ALL ON FUNCTION golden_master.pin_golden_source(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.unpin_golden_source(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.record_source_pins(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.pin_golden_source(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.unpin_golden_source(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.record_source_pins(UUID, TIMESTAMPTZ) TO authenticated, service_role;
