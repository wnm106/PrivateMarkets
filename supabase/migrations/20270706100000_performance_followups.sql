-- Follow-up performance fixes:
--  * Let the CLO matrix reader call the shared golden helpers it already owns
--    (security invoker helpers stay subject to row security).
--  * Give the persisted-winner read a covering index instead of fetching the
--    whole current row from the heap, and read its record clients once.
--  * Index the posting-rule lookup used by every accounting book setup.
--  * Cover the entity id display fields used when relationship rows name their
--    parent or child record.

REVOKE ALL ON FUNCTION golden_master.related_one(uuid, text, text[], date, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.related_one(uuid, text, text[], date, timestamp with time zone) TO authenticated, service_role;

REVOKE ALL ON FUNCTION golden_master.golden_literal(uuid, character varying, date, integer, timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.golden_literal(uuid, character varying, date, integer, timestamp with time zone) TO authenticated, service_role;

DROP INDEX IF EXISTS golden_master.idx_eav_persisted_winner;
CREATE INDEX IF NOT EXISTS idx_eav_persisted_winner
    ON golden_master.entity_attribute_values USING btree
    (entity_id, attribute_id, valid_from DESC, system_from DESC)
    INCLUDE (client_id, source_id, golden_source_id, precedence_rank, golden_value, golden_value_numeric, golden_value_date, golden_value_timestamp, valid_to, system_to)
    WHERE source_id = golden_source_id;

CREATE OR REPLACE FUNCTION golden_master.persisted_attribute_values(p_entity_ids uuid[], p_attribute_ids uuid[], p_as_of date, p_knowledge timestamp with time zone)
 RETURNS TABLE(entity_id uuid, attribute_id uuid, source_id uuid, precedence_rank integer, golden_value text, golden_value_numeric numeric, golden_value_date date, golden_value_timestamp timestamp with time zone, valid_from date, valid_to date)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_low uuid;
  v_high uuid;
BEGIN
  SELECT (array_agg(c ORDER BY c))[1], (array_agg(c ORDER BY c DESC))[1]
    INTO v_low, v_high
  FROM entity_instances.record_client_id(p_entity_ids) AS c;
  IF v_low IS NULL THEN
    RETURN;
  END IF;

  IF p_knowledge >= TIMESTAMPTZ '9999-12-31 00:00:00+00'
     AND p_knowledge <= TIMESTAMPTZ '9999-12-31 23:59:59+00' THEN
    RETURN QUERY
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
           eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
           eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
           eav.golden_value_timestamp, eav.valid_from, eav.valid_to
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
      AND eav.client_id >= v_low AND eav.client_id <= v_high
      AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND eav.source_id = eav.golden_source_id
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_from <= p_knowledge
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND eav.golden_value IS NOT NULL
      AND eav.golden_value <> ''
    ORDER BY eav.entity_id, eav.attribute_id, eav.valid_from DESC, eav.system_from DESC;
    RETURN;
  END IF;

  IF p_knowledge IS NOT NULL AND p_knowledge >= now() THEN
    RETURN QUERY
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
           eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
           eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
           eav.golden_value_timestamp, eav.valid_from, eav.valid_to
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
      AND eav.client_id >= v_low AND eav.client_id <= v_high
      AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND eav.source_id = eav.golden_source_id
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_from <= p_knowledge
      AND eav.system_to >= p_knowledge
      AND eav.golden_value IS NOT NULL
      AND eav.golden_value <> ''
    ORDER BY eav.entity_id, eav.attribute_id, eav.valid_from DESC, eav.system_from DESC;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
         eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
         eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
         eav.golden_value_timestamp, eav.valid_from, eav.valid_to
  FROM golden_master.entity_attribute_values eav
  WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
    AND eav.client_id >= v_low AND eav.client_id <= v_high
    AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
    AND eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge)
    AND eav.valid_from <= p_as_of
    AND eav.valid_to >= p_as_of
    AND eav.system_from <= p_knowledge
    AND eav.system_to >= p_knowledge
    AND eav.golden_value IS NOT NULL
    AND eav.golden_value <> ''
  ORDER BY eav.entity_id, eav.attribute_id, eav.valid_from DESC, eav.system_from DESC;
END;
$function$;

COMMENT ON FUNCTION golden_master.persisted_attribute_values(uuid[], uuid[], date, timestamp with time zone) IS
  'The persisted golden winner per record and attribute as of the dates: the newest valid row of the recorded golden source, read from the persisted-winner index.';

CREATE INDEX IF NOT EXISTS idx_accounting_posting_rules_client_event
    ON accounting.posting_rules (client_id, event_type, basis_code);

CREATE INDEX IF NOT EXISTS idx_master_entities_id_display
    ON entity_instances.master_entities (id) INCLUDE (client_id, domain_code, entity_code, entity_name);
