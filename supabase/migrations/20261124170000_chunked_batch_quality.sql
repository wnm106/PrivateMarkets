-- The data quality check of a staged batch runs on the records the batch
-- changes, a chunk at a time, and its answer is kept with the batch.
--
-- Measured on the hosted database (apps/web/scripts/measure-import-scale.ts):
-- every rule ran twice on every record of the batch in one statement. A
-- 1,000-row reload and a 5,000-row reload were both cut off by the API's 8
-- second statement limit at staging, and a 30,000-row first load would be too.
--
-- 1. Only the records the batch changes are checked: new records, and matched
--    records with a value added, changed or corrected here. A record whose
--    staged values are all unchanged stands the same before and after the
--    batch, so it can bring no new failure and clear none; what it already
--    fails is on the data quality page. The answer says how many were left
--    out (unchangedRecords).
-- 2. p_after and p_limit check the records a chunk at a time, by id, each
--    call well inside the limit. lastRecordId is where the next chunk starts.
--    With neither, every changed record is checked in one call, as before.
--    The as-of date is the batch's, whatever the chunk.
-- 3. load_batches.quality keeps the answer, so showing a staged batch does
--    not run the rules again. A correction clears it; promote checks afresh.
--
-- The rules are still interpreted by data_quality.apply_compiled_rule.

DROP FUNCTION IF EXISTS public.load_batch_quality(uuid, uuid);

CREATE FUNCTION public.load_batch_quality(p_batch_id uuid, p_client_id uuid, p_after uuid DEFAULT NULL, p_limit integer DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $$
DECLARE
  v_batch entity_instances.load_batches%ROWTYPE;
  v_as_of DATE;
  v_result JSONB;
BEGIN
    -- A signed-in caller may check only their own client's batches.
    IF NOT tenancy.is_backend_caller()
       AND NOT COALESCE(p_client_id IN (SELECT tenancy.current_client_ids()), FALSE) THEN
        RAISE EXCEPTION 'Batch not found';
    END IF;
  SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id AND client_id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found';
  END IF;
  SELECT GREATEST(v_batch.as_of_date, COALESCE(max(valid_from), v_batch.as_of_date))
    INTO v_as_of
  FROM entity_instances.load_batch_values WHERE batch_id = p_batch_id;

  WITH recs AS MATERIALIZED (
    SELECT r.id, r.domain_code, r.file_code, r.action, r.entity_id,
           COALESCE(me.entity_name, r.entity_name, r.file_code) AS entity_name,
           COALESCE(me.template_id, r.template_id) AS template_id
    FROM (
      -- The records this batch changes, a chunk at a time by id: new records, and
      -- matched records with a value added, changed or corrected here. A record
      -- whose staged values are all unchanged stands the same before and after,
      -- so it can bring no new failure and clear none.
      SELECT r0.*
      FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id
        AND (p_after IS NULL OR r0.id > p_after)
        AND (r0.entity_id IS NULL OR EXISTS (
              SELECT 1 FROM entity_instances.load_batch_values v0
              WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
                AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL)))
      ORDER BY r0.id
      LIMIT p_limit
    ) r
    LEFT JOIN entity_instances.master_entities me ON me.id = r.entity_id
  ),
  live AS MATERIALIZED (
    SELECT DISTINCT ON (r.id, eav.attribute_id)
           r.id AS record_id, eav.attribute_id,
           NULLIF(btrim(eav.golden_value), '') AS value,
           eav.precedence_rank, eav.valid_from
    FROM recs r
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = r.entity_id
    WHERE eav.system_to = '9999-12-31 23:59:59'
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
    ORDER BY r.id, eav.attribute_id, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  staged AS MATERIALIZED (
    SELECT DISTINCT ON (v.record_id, v.attribute_id)
           v.id AS value_id, v.record_id, v.attribute_id,
           NULLIF(btrim(COALESCE(v.edited_value, v.proposed_value)), '') AS value,
           v.precedence_rank, v.valid_from,
           (v.origin_row IS NOT NULL AND v.origin_column IS NOT NULL) AS editable
    FROM entity_instances.load_batch_values v
    WHERE v.batch_id = p_batch_id
      AND v.record_id IN (SELECT id FROM recs)
      AND v.valid_from <= v_as_of
    ORDER BY v.record_id, v.attribute_id, v.valid_from DESC
  ),
  merged AS MATERIALIZED (
    SELECT DISTINCT ON (u.record_id, u.attribute_id)
           u.record_id, u.attribute_id, u.value, u.from_batch
    FROM (
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, TRUE AS from_batch FROM staged
      UNION ALL
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, FALSE FROM live
    ) u
    ORDER BY u.record_id, u.attribute_id, u.precedence_rank ASC, u.valid_from DESC, u.from_batch DESC
  ),
  after_map AS MATERIALIZED (
    SELECT m.record_id, jsonb_object_agg(lower(ar.attribute_code), m.value) AS vals
    FROM merged m
    JOIN metadata_register.attribute_register ar ON ar.id = m.attribute_id
    WHERE m.value IS NOT NULL
    GROUP BY m.record_id
  ),
  before_map AS MATERIALIZED (
    SELECT l.record_id, jsonb_object_agg(lower(ar.attribute_code), l.value) AS vals
    FROM live l
    JOIN metadata_register.attribute_register ar ON ar.id = l.attribute_id
    WHERE l.value IS NOT NULL
    GROUP BY l.record_id
  ),
  outranked AS (
    SELECT s.value_id, s.record_id, s.attribute_id, s.value AS proposed, m.value AS winning
    FROM staged s
    JOIN merged m ON m.record_id = s.record_id AND m.attribute_id = s.attribute_id
    WHERE m.from_batch IS FALSE
      AND s.value IS DISTINCT FROM m.value
  ),
  active_rules AS (
    SELECT r.id, r.rule_code, r.rule_name, r.domain_code, r.rule_severity,
           ar.id AS attribute_id, ar.attribute_code, ar.attribute_name,
           (ar.attribute_code IS NOT NULL AND r.rule_expression ~* ('^' || ar.attribute_code || '[[:space:]]+IS[[:space:]]+NULL[[:space:]]+OR[[:space:]]')) AS passes_when_blank,
           data_quality.apply_compiled_rule(r.id, '{}'::jsonb, v_as_of) AS probe
    FROM data_quality.dq_rules r
    LEFT JOIN metadata_register.attribute_register ar ON ar.id = r.attribute_id
    WHERE r.is_active IS TRUE
      AND (r.domain_code IS NULL OR r.domain_code IN (SELECT domain_code FROM recs))
  ),
  scope AS MATERIALIZED (
    SELECT aru.*, r.id AS record_id, r.entity_id
    FROM active_rules aru
    JOIN recs r ON aru.domain_code IS NULL OR aru.domain_code = r.domain_code
    WHERE COALESCE((aru.probe->>'evaluated')::boolean, false)
  ),
  accepted AS (
    SELECT DISTINCT ex.rule_id, ex.entity_id
    FROM data_quality.dq_exceptions ex
    WHERE ex.status IN ('WAIVED', 'FALSE_POSITIVE')
      AND ex.valid_from <= v_as_of
      AND ex.valid_to >= v_as_of
      AND ex.entity_id IN (SELECT entity_id FROM recs WHERE entity_id IS NOT NULL)
  ),
  checks AS MATERIALIZED (
    SELECT c.record_id, c.entity_id, c.id AS rule_id, c.rule_code, c.rule_name, c.rule_severity,
           c.attribute_id, c.attribute_code, c.attribute_name,
           COALESCE((c.after_result->>'passed')::boolean, false) AS after_passed,
           c.after_result->>'message' AS message,
           c.after_result->>'actualValue' AS actual_value,
           CASE WHEN c.before_result IS NULL THEN NULL
                ELSE COALESCE((c.before_result->>'passed')::boolean, false) END AS before_passed
    FROM (
      SELECT s.*,
             CASE
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(am.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(am.vals, '{}'::jsonb), v_as_of)
             END AS after_result,
             CASE
               WHEN s.entity_id IS NULL THEN NULL
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(bm.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(bm.vals, '{}'::jsonb), v_as_of)
             END AS before_result
      FROM scope s
      LEFT JOIN after_map am ON am.record_id = s.record_id
      LEFT JOIN before_map bm ON bm.record_id = s.record_id
      WHERE NOT EXISTS (
        SELECT 1 FROM accepted ax WHERE ax.rule_id = s.id AND ax.entity_id = s.entity_id
      )
      OFFSET 0
    ) c
  ),
  failures AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN c.before_passed IS FALSE THEN 'EXISTING' ELSE 'NEW' END AS state,
           st.value_id, COALESCE(st.editable, false) AS editable, st.value AS staged_value
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    LEFT JOIN staged st ON st.record_id = c.record_id AND st.attribute_id = c.attribute_id
    WHERE NOT c.after_passed
  ),
  cleared AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    WHERE c.after_passed AND c.before_passed IS FALSE
  ),
  required_attr AS (
    SELECT r.id AS record_id, ar.id AS attribute_id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = r.template_id AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar ON ar.id = taa.attribute_id
    WHERE r.template_id IS NOT NULL
    UNION
    SELECT r.id, ar.id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = r.domain_code AND ar.is_required IS TRUE
    WHERE r.template_id IS NULL
  ),
  missing AS (
    SELECT ra.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN r.entity_id IS NULL THEN 'NEW' ELSE 'EXISTING' END AS state
    FROM required_attr ra
    JOIN recs r ON r.id = ra.record_id
    LEFT JOIN merged m
      ON m.record_id = ra.record_id AND m.attribute_id = ra.attribute_id AND m.value IS NOT NULL
    WHERE m.record_id IS NULL
  )
  SELECT jsonb_build_object(
    'batchId', p_batch_id,
    'asOf', v_as_of,
    'recordCount', (SELECT count(*) FROM recs),
    'lastRecordId', (SELECT id FROM recs ORDER BY id DESC LIMIT 1),
    -- Told once, with the first chunk.
    'unchangedRecords', CASE WHEN p_after IS NOT NULL THEN 0 ELSE (
      SELECT count(*) FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id AND r0.entity_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_instances.load_batch_values v0
          WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
            AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL))) END,
    'ruleCount', (SELECT count(*) FROM active_rules WHERE COALESCE((probe->>'evaluated')::boolean, false)),
    'summary', jsonb_build_object(
      'newFailures', (SELECT count(*) FROM failures WHERE state = 'NEW'),
      'existingFailures', (SELECT count(*) FROM failures WHERE state = 'EXISTING'),
      'cleared', (SELECT count(*) FROM cleared),
      'missingRequired', (SELECT count(*) FROM missing),
      'blocking', (SELECT count(*) FROM failures WHERE state = 'NEW' AND rule_severity = 'CRITICAL'),
      'outranked', (SELECT count(*) FROM outranked)
    ),
    'failures', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', f.record_id, 'entityId', f.entity_id, 'domainCode', f.domain_code,
        'fileCode', f.file_code, 'entityName', f.entity_name, 'recordAction', f.action,
        'ruleCode', f.rule_code, 'ruleName', f.rule_name, 'severity', f.rule_severity,
        'attributeCode', f.attribute_code, 'attributeName', f.attribute_name,
        'message', f.message, 'actualValue', f.actual_value, 'state', f.state,
        'valueId', f.value_id, 'editable', f.editable, 'stagedValue', f.staged_value
      ) ORDER BY (f.state = 'NEW') DESC,
                 array_position(ARRAY['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']::text[], f.rule_severity::text),
                 f.entity_name, f.rule_code)
      FROM (SELECT * FROM failures ORDER BY (state = 'NEW') DESC, entity_name LIMIT 500) f
    ), '[]'::jsonb),
    'cleared', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', c.record_id, 'domainCode', c.domain_code, 'fileCode', c.file_code,
        'entityName', c.entity_name, 'ruleCode', c.rule_code, 'ruleName', c.rule_name,
        'attributeCode', c.attribute_code
      ) ORDER BY c.entity_name, c.rule_code)
      FROM (SELECT * FROM cleared ORDER BY entity_name LIMIT 200) c
    ), '[]'::jsonb),
    'missing', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', m.record_id, 'domainCode', m.domain_code, 'fileCode', m.file_code,
        'entityName', m.entity_name, 'recordAction', m.action,
        'attributeCode', m.attribute_code, 'attributeName', m.attribute_name, 'state', m.state
      ) ORDER BY m.entity_name, m.attribute_code)
      FROM (SELECT * FROM missing ORDER BY entity_name LIMIT 500) m
    ), '[]'::jsonb),
    'outranked', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'valueId', o.value_id, 'recordId', o.record_id, 'fileCode', r.file_code,
        'entityName', r.entity_name, 'attributeCode', ar.attribute_code,
        'attributeName', ar.attribute_name, 'proposed', o.proposed, 'winning', o.winning
      ) ORDER BY r.entity_name, ar.attribute_code)
      FROM (SELECT * FROM outranked LIMIT 200) o
      JOIN recs r ON r.id = o.record_id
      JOIN metadata_register.attribute_register ar ON ar.id = o.attribute_id
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.load_batch_quality(uuid, uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.load_batch_quality(uuid, uuid, uuid, integer) TO authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_load_batch_records_batch_id
    ON entity_instances.load_batch_records (batch_id, id);

ALTER TABLE entity_instances.load_batches
    ADD COLUMN IF NOT EXISTS quality JSONB,
    ADD COLUMN IF NOT EXISTS quality_checked_at TIMESTAMPTZ;

COMMENT ON COLUMN entity_instances.load_batches.quality IS
    'The data quality answer for a staged batch, kept so showing the batch does not run the rules again. Cleared when a staged value is corrected.';

NOTIFY pgrst, 'reload schema';
