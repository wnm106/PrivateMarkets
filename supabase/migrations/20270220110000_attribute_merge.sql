-- Merge one field into another, as records are merged: a client's own field into a
-- shared field, or into another of the client's own fields. The merged field's
-- current values, sources, aliases, saved maps, template places, pins and client
-- rules move to the kept field. Nothing recorded is rewritten: each current row of
-- the merged field is closed as known until now, and a copy under the kept field is
-- known from now with the same As Of dates. A report as Known before the merge
-- reads the two fields as they were. docs/NEW_FIELDS.md, "Merging fields".

ALTER TABLE metadata_register.attribute_register
  ADD COLUMN IF NOT EXISTS merged_into_id UUID REFERENCES metadata_register.attribute_register(id),
  ADD COLUMN IF NOT EXISTS merged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS merged_by UUID;

COMMENT ON COLUMN metadata_register.attribute_register.merged_into_id IS
  'The field this one was merged into. A merged field holds no current values and is hidden.';

CREATE TABLE IF NOT EXISTS metadata_register.attribute_merges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL,
  survivor_attribute_id UUID NOT NULL REFERENCES metadata_register.attribute_register(id),
  retired_attribute_id UUID NOT NULL REFERENCES metadata_register.attribute_register(id),
  survivor_code VARCHAR(100) NOT NULL,
  retired_code VARCHAR(100) NOT NULL,
  survivor_shared BOOLEAN NOT NULL,
  domain_code VARCHAR(50),
  keep TEXT NOT NULL CHECK (keep IN ('kept', 'merged')),
  reason TEXT,
  counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  merged_by UUID,
  merged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_attribute_merges_client ON metadata_register.attribute_merges (client_id, merged_at DESC);
CREATE INDEX IF NOT EXISTS idx_attribute_merges_retired ON metadata_register.attribute_merges (retired_attribute_id);

COMMENT ON TABLE metadata_register.attribute_merges IS
  'Each merge of a client''s field into another field: which was kept, which values won where both held one, why, who, when, and what moved.';

ALTER TABLE metadata_register.attribute_merges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attribute_merges_read ON metadata_register.attribute_merges;
CREATE POLICY attribute_merges_read ON metadata_register.attribute_merges
  FOR SELECT TO authenticated USING (tenancy.schema_row_visible(client_id));
GRANT SELECT ON metadata_register.attribute_merges TO authenticated;
GRANT ALL ON metadata_register.attribute_merges TO service_role;

-- A saved map's column list with one field's code swapped for another's.
CREATE OR REPLACE FUNCTION metadata_register.swap_attribute_code(p_items JSONB, p_key TEXT, p_from TEXT, p_to TEXT)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN p_items
    ELSE COALESCE((
      SELECT jsonb_agg(CASE
        WHEN jsonb_typeof(item) = 'object' AND upper(item ->> p_key) = upper(p_from) THEN jsonb_set(item, ARRAY[p_key], to_jsonb(p_to))
        ELSE item END ORDER BY ord)
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)), '[]'::jsonb)
  END;
$$;

-- Whether a saved list holds the code.
CREATE OR REPLACE FUNCTION metadata_register.items_name_code(p_items JSONB, p_key TEXT, p_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) AS item
    WHERE jsonb_typeof(item) = 'object' AND upper(item ->> p_key) = upper(p_code));
$$;

/*
 * What a merge of p_retired into p_survivor would do, and what stops it. Read
 * only. The merge runs the same check first and refuses while any blocker
 * stands.
 */
CREATE OR REPLACE FUNCTION metadata_register.attribute_merge_preview(p_survivor_id UUID, p_retired_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, golden_master, entity_instances, tenancy, pg_temp
AS $$
DECLARE
  v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
  v_s metadata_register.attribute_register%ROWTYPE;
  v_r metadata_register.attribute_register%ROWTYPE;
  v_client UUID;
  v_blockers JSONB := '[]'::jsonb;
  v_numeric CONSTANT TEXT[] := ARRAY['DECIMAL', 'NUMBER', 'NUMERIC', 'INTEGER', 'CURRENCY'];
  v_rows INT := 0; v_entities INT := 0; v_conflicts INT := 0; v_sources INT := 0; v_inter INT := 0;
  v_aliases INT := 0; v_maps INT := 0; v_xmaps INT := 0; v_templates INT := 0; v_pins INT := 0; v_rules INT := 0;
  v_n INT;
  v_list TEXT;
BEGIN
  IF p_survivor_id IS NULL OR p_retired_id IS NULL OR p_survivor_id = p_retired_id THEN
    RAISE EXCEPTION 'Choose two different fields.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_s FROM metadata_register.attribute_register WHERE id = p_survivor_id;
  SELECT * INTO v_r FROM metadata_register.attribute_register WHERE id = p_retired_id;
  IF v_s.id IS NULL OR v_r.id IS NULL THEN
    RAISE EXCEPTION 'That field was not found.' USING ERRCODE = 'P0002';
  END IF;
  v_client := v_r.client_id;
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'A shared field cannot be merged into another. Merge a client''s own field into it instead.' USING ERRCODE = '22023';
  END IF;
  IF NOT metadata_register.field_candidate_caller_ok(v_client) THEN
    RAISE EXCEPTION 'That field was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_s.client_id IS NOT NULL AND v_s.client_id <> v_client THEN
    RAISE EXCEPTION 'That field was not found.' USING ERRCODE = 'P0002';
  END IF;

  -- What stops the merge.
  IF NOT metadata_register.field_scope_writable(v_client, 'client') THEN
    v_blockers := v_blockers || jsonb_build_array('You cannot change this client''s fields.');
  END IF;
  IF v_r.merged_into_id IS NOT NULL THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s is already merged.', v_r.attribute_name));
  END IF;
  IF v_s.merged_into_id IS NOT NULL THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s is merged into another field. Merge into that one.', v_s.attribute_name));
  END IF;
  IF COALESCE(upper(v_s.domain_code), '') <> COALESCE(upper(v_r.domain_code), '') THEN
    v_blockers := v_blockers || jsonb_build_array(format('The fields are on different record types (%s and %s).', COALESCE(v_s.domain_code, 'none'), COALESCE(v_r.domain_code, 'none')));
  END IF;
  IF upper(COALESCE(v_s.data_type, '')) <> upper(COALESCE(v_r.data_type, ''))
     AND NOT (upper(v_s.data_type) = ANY (v_numeric) AND upper(v_r.data_type) = ANY (v_numeric)) THEN
    v_blockers := v_blockers || jsonb_build_array(format('The fields hold different kinds of value (%s and %s).', lower(v_s.data_type), lower(v_r.data_type)));
  END IF;
  IF COALESCE(v_r.is_derived, FALSE) OR EXISTS (SELECT 1 FROM metadata_register.calc_definitions WHERE attribute_id = v_r.id) THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s is worked out by a calculation. Remove the calculation first.', v_r.attribute_name));
  END IF;
  SELECT string_agg(DISTINCT ar.attribute_name, ', ') INTO v_list
  FROM metadata_register.calc_inputs ci
  JOIN metadata_register.calc_definitions cd ON cd.id = ci.calc_definition_id
  JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
  WHERE upper(ci.attribute_code) = upper(v_r.attribute_code);
  IF v_list IS NOT NULL THEN
    v_blockers := v_blockers || jsonb_build_array(format('Calculations read it: %s. Change them first.', v_list));
  END IF;
  SELECT count(DISTINCT rule_version_id) INTO v_n FROM (
    SELECT rule_version_id FROM compliance.rule_conditions
    WHERE upper(attribute_code) = upper(v_r.attribute_code) OR upper(compare_attribute_code) = upper(v_r.attribute_code)
    UNION ALL
    SELECT rule_version_id FROM compliance.rule_measure_lines
    WHERE upper(v_r.attribute_code) IN (upper(attribute_code), upper(weight_attribute_code), upper(price_attribute_code), upper(pct_attribute_code))
  ) AS used;
  IF v_n > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s compliance rule version(s) read it. Change them first.', v_n));
  END IF;
  SELECT count(*) INTO v_n FROM (
    SELECT id FROM metadata_register.precedence_rules WHERE upper(attribute_code) = upper(v_r.attribute_code)
    UNION ALL
    SELECT id FROM metadata_register.precedence_rule_conditions WHERE upper(attribute_code) = upper(v_r.attribute_code)
  ) AS used;
  IF v_n > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s source-order rule(s) name it. Change them first.', v_n));
  END IF;
  SELECT string_agg(attribute_name, ', ') INTO v_list FROM metadata_register.attribute_register
  WHERE id <> v_r.id AND (upper(weight_attribute_code) = upper(v_r.attribute_code) OR upper(controlling_attribute_code) = upper(v_r.attribute_code));
  IF v_list IS NOT NULL THEN
    v_blockers := v_blockers || jsonb_build_array(format('Other fields are weighted or controlled by it: %s.', v_list));
  END IF;
  SELECT count(DISTINCT b.id) INTO v_n
  FROM entity_instances.load_batch_values v
  JOIN entity_instances.load_batches b ON b.id = v.batch_id
  WHERE b.client_id = v_client AND b.status IN ('STAGED', 'PROMOTING')
    AND (v.attribute_id = v_r.id OR upper(v.attribute_code) = upper(v_r.attribute_code));
  IF v_n > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(format('%s staged load(s) hold values for it. Load or discard them first.', v_n));
  END IF;
  IF EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE attribute_id = v_r.id AND client_id IS NULL AND is_active) THEN
    v_blockers := v_blockers || jsonb_build_array('A shared data quality rule checks it.');
  END IF;

  -- What moves.
  SELECT count(*), count(DISTINCT r.entity_id),
         count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM golden_master.entity_attribute_values s
           WHERE s.client_id = v_client AND s.attribute_id = v_s.id AND s.entity_id = r.entity_id
             AND s.system_to = v_open_ts
             AND daterange(s.valid_from, s.valid_to) && daterange(r.valid_from, r.valid_to)))
    INTO v_rows, v_entities, v_conflicts
  FROM golden_master.entity_attribute_values r
  WHERE r.client_id = v_client AND r.attribute_id = v_r.id AND r.system_to = v_open_ts;
  SELECT count(*) INTO v_sources
  FROM entity_instances.source_attribute_values sv
  WHERE sv.attribute_id = v_r.id AND sv.system_to = v_open_ts
    AND entity_instances.record_client_id(sv.entity_id) = v_client;
  SELECT count(*) INTO v_inter
  FROM golden_master.intersection_attribute_values iv
  JOIN entity_instances.intersection_instances ii ON ii.id = iv.intersection_id AND ii.client_id = v_client
  WHERE iv.attribute_id = v_r.id AND iv.system_to = v_open_ts;
  SELECT count(*) INTO v_aliases FROM metadata_register.attribute_aliases
  WHERE attribute_id = v_r.id AND is_active AND client_id = v_client;
  SELECT count(*) INTO v_maps FROM entity_instances.feed_maps
  WHERE client_id = v_client AND COALESCE(is_active, TRUE)
    AND (metadata_register.items_name_code(column_mappings -> 'assignments', 'attributeCode', v_r.attribute_code)
      OR metadata_register.items_name_code(assignment_template, 'attributeCode', v_r.attribute_code));
  SELECT count(*) INTO v_xmaps FROM entity_instances.extraction_maps
  WHERE client_id = v_client AND COALESCE(is_active, TRUE)
    AND metadata_register.items_name_code(rules -> 'lines', 'code', v_r.attribute_code);
  SELECT count(*) INTO v_templates FROM metadata_register.template_attribute_assignments WHERE attribute_id = v_r.id;
  SELECT count(*) INTO v_pins FROM golden_master.source_pins
  WHERE client_id = v_client AND attribute_id = v_r.id AND system_to = v_open_ts;
  SELECT count(*) INTO v_rules FROM data_quality.dq_rules WHERE attribute_id = v_r.id AND client_id = v_client;

  RETURN jsonb_build_object(
    'survivor', jsonb_build_object('id', v_s.id, 'code', v_s.attribute_code, 'name', v_s.attribute_name, 'dataType', v_s.data_type, 'shared', v_s.client_id IS NULL),
    'retired', jsonb_build_object('id', v_r.id, 'code', v_r.attribute_code, 'name', v_r.attribute_name, 'dataType', v_r.data_type, 'shared', FALSE),
    'clientId', v_client,
    'domainCode', v_r.domain_code,
    'values', v_rows, 'records', v_entities, 'conflicts', v_conflicts,
    'sources', v_sources, 'intersectionValues', v_inter,
    'aliases', v_aliases, 'maps', v_maps, 'extractionMaps', v_xmaps,
    'templates', v_templates, 'pins', v_pins, 'dqRules', v_rules,
    'blockers', v_blockers);
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.attribute_merge_preview(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.attribute_merge_preview(UUID, UUID) TO authenticated, service_role;

/*
 * Merge p_retired into p_survivor for the retired field's client. p_keep says
 * which value stands where both fields hold one for the same record and dates:
 * 'kept' (the kept field's, the default) or 'merged' (the merged field's).
 */
CREATE OR REPLACE FUNCTION metadata_register.merge_attributes(
  p_survivor_id UUID, p_retired_id UUID, p_keep TEXT DEFAULT 'kept', p_reason TEXT DEFAULT NULL, p_actor UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, golden_master, entity_instances, tenancy, pg_temp
SET client_min_messages = warning
AS $$
DECLARE
  v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
  v_preview JSONB;
  v_s metadata_register.attribute_register%ROWTYPE;
  v_r metadata_register.attribute_register%ROWTYPE;
  v_client UUID;
  v_keep TEXT := lower(COALESCE(NULLIF(btrim(p_keep), ''), 'kept'));
  v_actor UUID := COALESCE(auth.uid(), CASE WHEN tenancy.is_backend_caller() THEN p_actor END);
  v_stamp TEXT := to_char(NOW(), 'YYYYMMDDHH24MISS');
  v_why TEXT;
  v_merge_id UUID := gen_random_uuid();
  v_note JSONB;
  v_values INT := 0; v_dropped INT := 0; v_replaced INT := 0; v_sources INT := 0; v_inter INT := 0;
  v_aliases INT := 0; v_maps INT := 0; v_xmaps INT := 0; v_templates INT := 0; v_pins INT := 0; v_rules INT := 0;
  v_alias RECORD;
  v_code TEXT;
  v_n INT;
BEGIN
  IF v_keep NOT IN ('kept', 'merged') THEN
    RAISE EXCEPTION 'Say which value stands where both fields hold one: kept or merged.' USING ERRCODE = '22023';
  END IF;
  v_preview := metadata_register.attribute_merge_preview(p_survivor_id, p_retired_id);
  IF jsonb_array_length(v_preview -> 'blockers') > 0 THEN
    RAISE EXCEPTION '%', (SELECT string_agg(b, ' ') FROM jsonb_array_elements_text(v_preview -> 'blockers') AS b)
      USING ERRCODE = CASE WHEN NOT metadata_register.field_scope_writable((v_preview ->> 'clientId')::uuid, 'client') THEN '42501' ELSE '22023' END;
  END IF;
  SELECT * INTO v_s FROM metadata_register.attribute_register WHERE id = p_survivor_id FOR UPDATE;
  SELECT * INTO v_r FROM metadata_register.attribute_register WHERE id = p_retired_id FOR UPDATE;
  v_client := v_r.client_id;
  v_why := format('Merged %s into %s', v_r.attribute_code, v_s.attribute_code) || COALESCE(': ' || NULLIF(btrim(p_reason), ''), '');
  v_note := jsonb_build_object('merged_from_attribute_id', v_r.id, 'merged_from_attribute_code', v_r.attribute_code, 'attribute_merge_id', v_merge_id);

  -- Sources first, so each copied value can name its copied source.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.attribute_merge_sources (old_id UUID PRIMARY KEY, new_id UUID NOT NULL) ON COMMIT DROP;
  DELETE FROM pg_temp.attribute_merge_sources;
  INSERT INTO pg_temp.attribute_merge_sources (old_id, new_id)
  SELECT sv.id, gen_random_uuid()
  FROM entity_instances.source_attribute_values sv
  WHERE sv.attribute_id = v_r.id AND sv.system_to = v_open_ts
    AND entity_instances.record_client_id(sv.entity_id) = v_client
    -- Where the kept field's value stands, the merged field's sources stay with the merged field's history.
    AND (v_keep = 'merged' OR NOT EXISTS (
      SELECT 1 FROM golden_master.entity_attribute_values s
      WHERE s.client_id = v_client AND s.attribute_id = v_s.id AND s.entity_id = sv.entity_id AND s.system_to = v_open_ts
        AND daterange(s.valid_from, s.valid_to) && daterange(sv.valid_from, sv.valid_to)));
  INSERT INTO entity_instances.source_attribute_values (
    id, entity_id, attribute_id, source_id, feed_lineage_id, attribute_value, value_as_jsonb, value_as_numeric,
    value_as_date, value_as_timestamp, value_as_boolean, raw_value, confidence_score, is_override, override_reason,
    valid_from, valid_to, system_from, system_to, created_by)
  SELECT m.new_id, sv.entity_id, v_s.id, sv.source_id, sv.feed_lineage_id, sv.attribute_value, sv.value_as_jsonb, sv.value_as_numeric,
    sv.value_as_date, sv.value_as_timestamp, sv.value_as_boolean, sv.raw_value, sv.confidence_score, sv.is_override,
    COALESCE(sv.override_reason, v_why), sv.valid_from, sv.valid_to, NOW(), v_open_ts, v_actor
  FROM entity_instances.source_attribute_values sv
  JOIN pg_temp.attribute_merge_sources m ON m.old_id = sv.id;
  GET DIAGNOSTICS v_sources = ROW_COUNT;
  UPDATE entity_instances.source_attribute_values sv SET system_to = NOW()
  WHERE sv.attribute_id = v_r.id AND sv.system_to = v_open_ts
    AND entity_instances.record_client_id(sv.entity_id) = v_client;

  -- Values. Where both fields hold one for the same record and dates, p_keep decides.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.attribute_merge_values ON COMMIT DROP AS
    SELECT * FROM golden_master.entity_attribute_values WITH NO DATA;
  DELETE FROM pg_temp.attribute_merge_values;
  INSERT INTO pg_temp.attribute_merge_values
  SELECT r.* FROM golden_master.entity_attribute_values r
  WHERE r.client_id = v_client AND r.attribute_id = v_r.id AND r.system_to = v_open_ts;

  IF v_keep = 'merged' THEN
    UPDATE golden_master.entity_attribute_values s SET system_to = NOW()
    WHERE s.client_id = v_client AND s.attribute_id = v_s.id AND s.system_to = v_open_ts
      AND EXISTS (
        SELECT 1 FROM pg_temp.attribute_merge_values r
        WHERE r.entity_id = s.entity_id AND daterange(s.valid_from, s.valid_to) && daterange(r.valid_from, r.valid_to));
    GET DIAGNOSTICS v_replaced = ROW_COUNT;
  ELSE
    DELETE FROM pg_temp.attribute_merge_values r
    WHERE EXISTS (
      SELECT 1 FROM golden_master.entity_attribute_values s
      WHERE s.client_id = v_client AND s.attribute_id = v_s.id AND s.entity_id = r.entity_id AND s.system_to = v_open_ts
        AND daterange(s.valid_from, s.valid_to) && daterange(r.valid_from, r.valid_to));
    GET DIAGNOSTICS v_dropped = ROW_COUNT;
  END IF;

  UPDATE golden_master.entity_attribute_values SET system_to = NOW()
  WHERE client_id = v_client AND attribute_id = v_r.id AND system_to = v_open_ts;

  INSERT INTO golden_master.entity_attribute_values (
    entity_id, client_id, attribute_id, source_id, source_value_id,
    golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date, golden_value_timestamp, golden_value_boolean,
    valid_from, valid_to, precedence_rank, confidence_score, is_manual_override, override_reason, competing_values,
    resolution_rule_applied, metadata, created_by, golden_source_id, resolution_version, resolved_at,
    period_grain, statement_basis, last_received_at, load_batch_id)
  SELECT r.entity_id, r.client_id, v_s.id, r.source_id, COALESCE(m.new_id, r.source_value_id),
    r.golden_value, r.golden_value_jsonb, r.golden_value_numeric, r.golden_value_date, r.golden_value_timestamp, r.golden_value_boolean,
    r.valid_from, r.valid_to, r.precedence_rank, r.confidence_score, r.is_manual_override, r.override_reason, r.competing_values,
    COALESCE(r.resolution_rule_applied, 'ATTRIBUTE_MERGE'), COALESCE(r.metadata, '{}'::jsonb) || v_note, v_actor,
    r.golden_source_id, r.resolution_version, r.resolved_at,
    r.period_grain, r.statement_basis, r.last_received_at, r.load_batch_id
  FROM pg_temp.attribute_merge_values r
  LEFT JOIN pg_temp.attribute_merge_sources m ON m.old_id = r.source_value_id;
  GET DIAGNOSTICS v_values = ROW_COUNT;

  -- Values on intersections (a record pair's own values), the same way.
  IF v_keep = 'merged' THEN
    UPDATE golden_master.intersection_attribute_values s SET system_to = NOW()
    FROM entity_instances.intersection_instances ii
    WHERE ii.id = s.intersection_id AND ii.client_id = v_client AND s.attribute_id = v_s.id AND s.system_to = v_open_ts
      AND EXISTS (
        SELECT 1 FROM golden_master.intersection_attribute_values r
        WHERE r.intersection_id = s.intersection_id AND r.attribute_id = v_r.id AND r.system_to = v_open_ts
          AND daterange(s.valid_from, s.valid_to) && daterange(r.valid_from, r.valid_to));
  END IF;
  INSERT INTO golden_master.intersection_attribute_values (
    intersection_id, attribute_id, source_id, golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
    golden_value_timestamp, golden_value_boolean, valid_from, valid_to, precedence_rank, confidence_score,
    is_manual_override, override_reason, competing_values, resolution_rule_applied, metadata, created_by)
  SELECT r.intersection_id, v_s.id, r.source_id, r.golden_value, r.golden_value_jsonb, r.golden_value_numeric, r.golden_value_date,
    r.golden_value_timestamp, r.golden_value_boolean, r.valid_from, r.valid_to, r.precedence_rank, r.confidence_score,
    r.is_manual_override, r.override_reason, r.competing_values, COALESCE(r.resolution_rule_applied, 'ATTRIBUTE_MERGE'),
    COALESCE(r.metadata, '{}'::jsonb) || v_note, v_actor
  FROM golden_master.intersection_attribute_values r
  JOIN entity_instances.intersection_instances ii ON ii.id = r.intersection_id AND ii.client_id = v_client
  WHERE r.attribute_id = v_r.id AND r.system_to = v_open_ts
    AND (v_keep = 'merged' OR NOT EXISTS (
      SELECT 1 FROM golden_master.intersection_attribute_values s
      WHERE s.intersection_id = r.intersection_id AND s.attribute_id = v_s.id AND s.system_to = v_open_ts
        AND daterange(s.valid_from, s.valid_to) && daterange(r.valid_from, r.valid_to)));
  GET DIAGNOSTICS v_inter = ROW_COUNT;
  UPDATE golden_master.intersection_attribute_values r SET system_to = NOW()
  FROM entity_instances.intersection_instances ii
  WHERE ii.id = r.intersection_id AND ii.client_id = v_client AND r.attribute_id = v_r.id AND r.system_to = v_open_ts;

  -- Pins: a record pinned to a source for the merged field is pinned for the kept one, unless it already is.
  INSERT INTO golden_master.source_pins (client_id, entity_id, attribute_id, source_id, reason, pinned_by)
  SELECT p.client_id, p.entity_id, v_s.id, p.source_id, COALESCE(p.reason, '') || CASE WHEN p.reason IS NULL THEN '' ELSE ' · ' END || v_why, v_actor
  FROM golden_master.source_pins p
  WHERE p.client_id = v_client AND p.attribute_id = v_r.id AND p.system_to = v_open_ts
    AND NOT EXISTS (
      SELECT 1 FROM golden_master.source_pins o
      WHERE o.entity_id = p.entity_id AND o.attribute_id = v_s.id AND o.system_to = v_open_ts);
  GET DIAGNOSTICS v_pins = ROW_COUNT;
  UPDATE golden_master.source_pins SET system_to = NOW(), unpinned_by = v_actor, unpin_reason = v_why
  WHERE client_id = v_client AND attribute_id = v_r.id AND system_to = v_open_ts;

  -- Aliases: each of the client's words for the merged field, and its own name and code, read as the kept field from now on.
  FOR v_alias IN
    SELECT label, domain_code, template_id, match_kind, confidence FROM (
      SELECT alias_label AS label, domain_code, template_id, match_kind, confidence, 0 AS ord
      FROM metadata_register.attribute_aliases
      WHERE attribute_id = v_r.id AND is_active AND client_id = v_client
      UNION ALL SELECT v_r.attribute_name, v_r.domain_code, NULL::uuid, 'manual', 1, 1
      UNION ALL SELECT v_r.attribute_code, v_r.domain_code, NULL::uuid, 'manual', 1, 2
    ) AS words ORDER BY ord
  LOOP
    v_code := metadata_register.alias_code_for(v_alias.label);
    CONTINUE WHEN v_code IS NULL OR v_code = '';
    -- The merged field's own row with this code closes, and keeps its history under a code that says so.
    UPDATE metadata_register.attribute_aliases
    SET is_active = FALSE, known_to = COALESCE(known_to, NOW()), retired_reason = COALESCE(retired_reason, v_why), updated_at = NOW(),
        alias_code = left(alias_code, 70) || '_MERGED_' || v_stamp
    WHERE attribute_id = v_r.id AND client_id = v_client AND alias_code = v_code
      AND COALESCE(domain_code, '') = COALESCE(v_alias.domain_code, '')
      AND template_id IS NOT DISTINCT FROM v_alias.template_id;
    CONTINUE WHEN metadata_register.alias_phrase(v_alias.label) = metadata_register.alias_phrase(v_s.attribute_name);
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM metadata_register.attribute_aliases
      WHERE alias_code = v_code AND COALESCE(domain_code, '') = COALESCE(v_alias.domain_code, '')
        AND template_id IS NOT DISTINCT FROM v_alias.template_id AND is_active
        AND (client_id = v_client OR client_id IS NULL));
    UPDATE metadata_register.attribute_aliases
    SET alias_code = left(alias_code, 70) || '_RETIRED_' || to_char(COALESCE(known_to, NOW()), 'YYYYMMDDHH24MISS')
    WHERE alias_code = v_code AND COALESCE(domain_code, '') = COALESCE(v_alias.domain_code, '')
      AND template_id IS NOT DISTINCT FROM v_alias.template_id AND NOT is_active AND client_id = v_client;
    INSERT INTO metadata_register.attribute_aliases (
      attribute_id, alias_label, alias_code, domain_code, template_id, match_kind, confidence, is_active, client_id, known_from, added_by)
    VALUES (v_s.id, left(v_alias.label, 300), v_code, v_alias.domain_code, v_alias.template_id,
      COALESCE(v_alias.match_kind, 'manual'), COALESCE(v_alias.confidence, 1), TRUE, v_client, NOW(), v_actor);
    v_aliases := v_aliases + 1;
  END LOOP;
  -- Any of the merged field's aliases left (another template's, say) close too.
  UPDATE metadata_register.attribute_aliases
  SET is_active = FALSE, known_to = COALESCE(known_to, NOW()), retired_reason = COALESCE(retired_reason, v_why), updated_at = NOW()
  WHERE attribute_id = v_r.id AND client_id = v_client AND is_active;

  -- Saved maps: a column that went to the merged field goes to the kept one, as a new version of the map.
  UPDATE entity_instances.feed_maps
  SET column_mappings = CASE WHEN column_mappings ? 'assignments'
        THEN jsonb_set(column_mappings, '{assignments}', metadata_register.swap_attribute_code(column_mappings -> 'assignments', 'attributeCode', v_r.attribute_code, v_s.attribute_code))
        ELSE column_mappings END,
      assignment_template = metadata_register.swap_attribute_code(assignment_template, 'attributeCode', v_r.attribute_code, v_s.attribute_code),
      changed_by = v_actor, change_reason = v_why, change_token = gen_random_uuid(), updated_at = NOW()
  WHERE client_id = v_client
    AND (metadata_register.items_name_code(column_mappings -> 'assignments', 'attributeCode', v_r.attribute_code)
      OR metadata_register.items_name_code(assignment_template, 'attributeCode', v_r.attribute_code));
  GET DIAGNOSTICS v_maps = ROW_COUNT;
  UPDATE entity_instances.extraction_maps
  SET rules = jsonb_set(rules, '{lines}', metadata_register.swap_attribute_code(rules -> 'lines', 'code', v_r.attribute_code, v_s.attribute_code)),
      changed_by = v_actor, change_reason = v_why, change_token = gen_random_uuid(), updated_at = NOW()
  WHERE client_id = v_client AND metadata_register.items_name_code(rules -> 'lines', 'code', v_r.attribute_code);
  GET DIAGNOSTICS v_xmaps = ROW_COUNT;

  -- Forms: the kept field takes the merged field's place on each template that lacks it.
  INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order, display_label, validation_overrides, default_precedence_chain, section_id)
  SELECT a.template_id, v_s.id, a.is_required, a.precedence_rank, a.display_order, NULL, a.validation_overrides, a.default_precedence_chain, a.section_id
  FROM metadata_register.template_attribute_assignments a
  WHERE a.attribute_id = v_r.id
    AND NOT EXISTS (SELECT 1 FROM metadata_register.template_attribute_assignments o WHERE o.template_id = a.template_id AND o.attribute_id = v_s.id);
  DELETE FROM metadata_register.template_attribute_assignments WHERE attribute_id = v_r.id;
  GET DIAGNOSTICS v_templates = ROW_COUNT;

  -- The client's own data quality rules check the kept field.
  UPDATE data_quality.dq_rules SET attribute_id = v_s.id, updated_at = NOW()
  WHERE attribute_id = v_r.id AND client_id = v_client;
  GET DIAGNOSTICS v_rules = ROW_COUNT;

  -- Wordings decided into the merged field now name the kept one.
  UPDATE metadata_register.field_candidates SET decided_attribute_id = v_s.id, updated_at = NOW()
  WHERE client_id = v_client AND decided_attribute_id = v_r.id;
  DELETE FROM metadata_register.attribute_cards WHERE attribute_id = v_r.id;

  UPDATE metadata_register.attribute_register
  SET merged_into_id = v_s.id, merged_at = NOW(), merged_by = v_actor, is_visible = FALSE, updated_at = NOW(),
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('merged_into_code', v_s.attribute_code, 'attribute_merge_id', v_merge_id)
  WHERE id = v_r.id;

  INSERT INTO metadata_register.attribute_merges (
    id, client_id, survivor_attribute_id, retired_attribute_id, survivor_code, retired_code, survivor_shared, domain_code,
    keep, reason, counts, merged_by)
  VALUES (v_merge_id, v_client, v_s.id, v_r.id, v_s.attribute_code, v_r.attribute_code, v_s.client_id IS NULL, v_r.domain_code,
    v_keep, NULLIF(btrim(p_reason), ''),
    jsonb_build_object('values', v_values, 'valuesNotMoved', v_dropped, 'keptValuesReplaced', v_replaced, 'sources', v_sources,
      'intersectionValues', v_inter, 'aliases', v_aliases, 'maps', v_maps, 'extractionMaps', v_xmaps,
      'templates', v_templates, 'pins', v_pins, 'dqRules', v_rules),
    v_actor);

  RETURN jsonb_build_object(
    'mergeId', v_merge_id, 'survivorId', v_s.id, 'retiredId', v_r.id, 'survivorCode', v_s.attribute_code, 'retiredCode', v_r.attribute_code,
    'keep', v_keep, 'values', v_values, 'valuesNotMoved', v_dropped, 'keptValuesReplaced', v_replaced, 'sources', v_sources,
    'intersectionValues', v_inter, 'aliases', v_aliases, 'maps', v_maps, 'extractionMaps', v_xmaps,
    'templates', v_templates, 'pins', v_pins, 'dqRules', v_rules);
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.merge_attributes(UUID, UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.merge_attributes(UUID, UUID, TEXT, TEXT, UUID) TO authenticated, service_role;

SELECT kept.watch('metadata_register.attribute_merges');

NOTIFY pgrst, 'reload schema';
