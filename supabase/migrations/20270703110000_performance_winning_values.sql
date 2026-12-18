-- Faster reads of current winning values.
--
-- Most compliance and record-page reads ask for the winning value of a small set
-- of attributes across many records at LATEST_KNOWN (all system rows open). The
-- old per-source lookup probed the value table once per source in the registry
-- and touched every entity's other attributes through the wrong index. A current
-- row index on (entity_id, attribute_id, source_id, valid_from, system_from) with
-- the output columns covered makes one index-only range find the live rows, and
-- reading both allocation-lock attributes in one call removes a second pass.
--
-- Including id on the existing client_id index lets the tenancy helpers read a
-- client's record ids from the index instead of fetching every row from the heap.

CREATE INDEX IF NOT EXISTS idx_eav_current_winning
    ON golden_master.entity_attribute_values USING btree
    (entity_id, attribute_id, source_id, valid_from DESC, system_from DESC)
    INCLUDE (client_id, precedence_rank, golden_value, golden_value_numeric, golden_value_date, golden_value_timestamp, valid_to, system_to)
    WHERE system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

DROP INDEX IF EXISTS entity_instances.idx_master_entities_client;
CREATE INDEX IF NOT EXISTS idx_master_entities_client
    ON entity_instances.master_entities (client_id) INCLUDE (id);

CREATE OR REPLACE FUNCTION golden_master.winning_attribute_values(p_entity_ids uuid[], p_attribute_ids uuid[], p_as_of date, p_knowledge timestamp with time zone, p_require_text boolean DEFAULT false)
 RETURNS TABLE(entity_id uuid, attribute_id uuid, source_id uuid, precedence_rank integer, golden_value text, golden_value_numeric numeric, golden_value_date date, golden_value_timestamp timestamp with time zone, valid_from date, valid_to date)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_low uuid;
  v_high uuid;
BEGIN
  -- The records' clients, once: bounding client_id by them lets the value table
  -- skip every other client's partition, also for callers row security does not narrow.
  SELECT (array_agg(c ORDER BY c))[1], (array_agg(c ORDER BY c DESC))[1]
    INTO v_low, v_high
  FROM entity_instances.record_client_id(p_entity_ids) AS c;
  IF v_low IS NULL THEN
    RETURN;
  END IF;

  -- For a knowledge date at the open system time, only the open system rows can
  -- match; the current-row covering index answers the whole lookup.
  IF p_knowledge >= TIMESTAMPTZ '9999-12-31 00:00:00+00'
     AND p_knowledge <= TIMESTAMPTZ '9999-12-31 23:59:59+00' THEN
    RETURN QUERY
    SELECT DISTINCT ON (s.entity_id, s.attribute_id)
           s.entity_id, s.attribute_id, s.source_id, s.precedence_rank,
           s.golden_value, s.golden_value_numeric, s.golden_value_date,
           s.golden_value_timestamp, s.valid_from, s.valid_to
    FROM (
      SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, eav.source_id)
             eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
             eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
             eav.golden_value_timestamp, eav.valid_from, eav.valid_to
      FROM golden_master.entity_attribute_values eav
      WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
        AND eav.client_id >= v_low AND eav.client_id <= v_high
        AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
        AND eav.valid_from <= p_as_of
        AND eav.valid_to >= p_as_of
        AND eav.system_from <= p_knowledge
        AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      ORDER BY eav.entity_id, eav.attribute_id, eav.source_id, eav.valid_from DESC, eav.system_from DESC
    ) s
    WHERE NOT p_require_text
       OR (s.golden_value IS NOT NULL AND s.golden_value <> '')
    ORDER BY s.entity_id, s.attribute_id, s.precedence_rank;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (s.entity_id, s.attribute_id)
         s.entity_id, s.attribute_id, s.source_id, s.precedence_rank,
         s.golden_value, s.golden_value_numeric, s.golden_value_date,
         s.golden_value_timestamp, s.valid_from, s.valid_to
  FROM (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, eav.source_id)
           eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
           eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
           eav.golden_value_timestamp, eav.valid_from, eav.valid_to
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
      AND eav.client_id >= v_low AND eav.client_id <= v_high
      AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_from <= p_knowledge
      AND eav.system_to >= p_knowledge
    ORDER BY eav.entity_id, eav.attribute_id, eav.source_id, eav.valid_from DESC, eav.system_from DESC
  ) s
  WHERE NOT p_require_text
     OR (s.golden_value IS NOT NULL AND s.golden_value <> '')
  ORDER BY s.entity_id, s.attribute_id, s.precedence_rank;
END;
$function$;

COMMENT ON FUNCTION golden_master.winning_attribute_values(uuid[], uuid[], date, timestamptz, boolean) IS
  'As-of golden values: one read of the live rows for the requested records and attributes, keeping the newest row per source and then the lowest precedence_rank. p_require_text drops blank sources before that choice, matching reporting.grid.';

CREATE OR REPLACE FUNCTION compliance.without_allocation_locks(
    p_ids UUID[],
    p_as_of DATE,
    p_knowledge TIMESTAMPTZ,
    p_source VARCHAR,
    p_scenario VARCHAR DEFAULT NULL
) RETURNS UUID[]
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_attr_ids UUID[];
    v_role_id UUID;
    v_code_id UUID;
    v_out UUID[];
BEGIN
    IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
        RETURN COALESCE(p_ids, '{}'::UUID[]);
    END IF;

    SELECT array_agg(ar.id) FILTER (WHERE ar.id IS NOT NULL),
           (array_agg(ar.id) FILTER (WHERE ar.attribute_code = 'POSITION_ALLOCATION_ROLE'))[1],
           (array_agg(ar.id) FILTER (WHERE ar.attribute_code = 'POSITION_SCENARIO_CODE'))[1]
      INTO v_attr_ids, v_role_id, v_code_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code IN ('POSITION_ALLOCATION_ROLE', 'POSITION_SCENARIO_CODE');

    IF p_source IS NULL OR p_source = 'GOLDEN' THEN
        WITH vals AS (
            SELECT w.entity_id,
                   max(w.golden_value) FILTER (WHERE w.attribute_id = v_role_id) AS role_val,
                   max(w.golden_value) FILTER (WHERE w.attribute_id = v_code_id) AS code_val
            FROM golden_master.winning_attribute_values(
                p_ids, COALESCE(v_attr_ids, '{}'::UUID[]), p_as_of, p_knowledge, false
            ) w
            GROUP BY w.entity_id
        )
        SELECT compliance.legs_alone_ids(
            COALESCE(array_agg(e.id ORDER BY e.ord), '{}'::UUID[]), p_scenario, p_as_of, p_knowledge, p_source
        ) INTO v_out
        FROM unnest(COALESCE(p_ids, '{}'::UUID[])) WITH ORDINALITY AS e(id, ord)
        LEFT JOIN vals r ON r.entity_id = e.id
        WHERE CASE
            WHEN upper(COALESCE(r.role_val, '')) = 'LOCK' THEN FALSE
            WHEN r.code_val IS NULL OR r.code_val = '' THEN TRUE
            WHEN position('#' IN r.code_val) > 0 THEN r.code_val IS NOT DISTINCT FROM p_scenario
            WHEN p_scenario IS NOT NULL
                 AND position('#' IN p_scenario) > 0
                 AND split_part(p_scenario, '#', 1) = r.code_val THEN FALSE
            ELSE TRUE
        END;
        RETURN v_out;
    END IF;

    WITH roles AS (
        SELECT t.entity_id, t.val
        FROM compliance.text_values(p_ids, 'POSITION_ALLOCATION_ROLE', p_as_of, p_knowledge, p_source) t
    ),
    codes AS (
        SELECT t.entity_id, t.val
        FROM compliance.text_values(p_ids, 'POSITION_SCENARIO_CODE', p_as_of, p_knowledge, p_source) t
    )
    SELECT compliance.legs_alone_ids(COALESCE(array_agg(e.id ORDER BY e.ord), '{}'::UUID[]), p_scenario, p_as_of, p_knowledge, p_source)
    INTO v_out
    FROM unnest(COALESCE(p_ids, '{}'::UUID[])) WITH ORDINALITY AS e(id, ord)
    LEFT JOIN roles r ON r.entity_id = e.id
    LEFT JOIN codes c ON c.entity_id = e.id
    WHERE CASE
        WHEN upper(COALESCE(r.val, '')) = 'LOCK' THEN FALSE
        WHEN c.val IS NULL OR c.val = '' THEN TRUE
        WHEN position('#' IN c.val) > 0 THEN c.val IS NOT DISTINCT FROM p_scenario
        WHEN p_scenario IS NOT NULL
             AND position('#' IN p_scenario) > 0
             AND split_part(p_scenario, '#', 1) = c.val THEN FALSE
        ELSE TRUE
    END;
    RETURN v_out;
END;
$$;
