-- The Data quality page's stale values, without per-row lookups (docs/PERFORMANCE_TESTS.md, page budgets).
--
-- Why: stale_attributes read 174k buffers and took 1.1 to 1.6 s signed in on hosted
-- (2026-12-08), opening the Data quality page. Of that, about 1.4 s was two calls made
-- for each of the 43k current values: golden_master.received_at() (a lookup in
-- value_receipts) and golden_master.golden_source_at() (plpgsql, which returns the
-- current golden source unless a past Knowledge date is asked for). The winners sort
-- also spilled to disk.
--
-- What changes, nothing else:
--   * value_receipts is joined once (its key is value_id, so at most one row a value),
--     and received_at is GREATEST(last_received_at, receipt) as received_at() works it out;
--   * golden_source_at() is called only for a past Knowledge date; otherwise its answer,
--     the current golden source, is read from the row;
--   * work_mem is raised for the call, as data_quality_dashboard does.
-- Checked on hosted, signed in: the same result as before for eight argument sets
-- (every type, one type, a past As Of, past Knowledge dates, My records, one record).

CREATE OR REPLACE FUNCTION public.stale_attributes(p_domain_code text DEFAULT NULL::text, p_older_than_days integer DEFAULT 30, p_as_of_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_days integer := LEAST(GREATEST(COALESCE(p_older_than_days, 30), 1), 3650);
  v_as_of date := COALESCE(p_as_of_date, CURRENT_DATE);
  v_cutoff timestamptz := NOW() - make_interval(days => v_days);
  v_known timestamptz := COALESCE(p_knowledge_date, clock_timestamp());
  v_result jsonb;
BEGIN
  PERFORM set_config('statement_timeout', '45000', true);
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  PERFORM set_config('enable_nestloop', 'off', true);
  -- The winners sort is about 4 MB on hosted; the default spills it to disk.
  PERFORM set_config('work_mem', '32MB', true);

  WITH readable AS MATERIALIZED (
    SELECT me.client_id, me.id, me.entity_code, me.entity_name, me.domain_code
    FROM entity_instances.master_entities me
    WHERE me.is_active IS TRUE
      AND me.client_id IN (
        SELECT cid
        FROM tenancy.current_client_ids() AS cid
        WHERE tenancy.has_permission(cid, 'entity.read')
      )
      AND CASE
        WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
          THEN tenancy.has_entity_access(me.id, 'READ')
        ELSE TRUE
      END
      AND (v_domain IS NULL OR me.domain_code = v_domain)
      AND (p_entity_id IS NULL OR me.id = p_entity_id)
  ),
  -- "My records": only the ones the caller is accountable for.
  scoped AS MATERIALIZED (
    SELECT r.*
    FROM readable r
    WHERE NOT COALESCE(p_mine, FALSE)
       OR r.id IN (
         SELECT unnest(data_quality.my_records(array_agg(x.id), array_agg(x.domain_code::text), array_agg(x.client_id)))
         FROM readable x
       )
  ),
  winners AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
      eav.entity_id,
      eav.attribute_id,
      eav.source_id,
      NULLIF(btrim(eav.golden_value), '') AS golden_value,
      -- golden_master.received_at(), joined once rather than looked up per row.
      COALESCE(GREATEST(eav.last_received_at, vr.received_at), eav.system_from) AS received_at
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
    LEFT JOIN golden_master.value_receipts vr ON vr.value_id = eav.id
    WHERE (
      (p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59')
      OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)
    )
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
    ORDER BY eav.entity_id, eav.attribute_id,
      -- golden_source_at() answers the current golden source for today's records; only a
      -- past Knowledge date needs its history, so only then is it called per row.
      COALESCE(eav.source_id = CASE
        WHEN p_knowledge_date IS NULL OR p_knowledge_date >= now() THEN eav.golden_source_id
        ELSE golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge_date)
      END, FALSE) DESC,
      eav.precedence_rank ASC,
      eav.valid_from DESC
  ),
  stale AS MATERIALIZED (
    SELECT
      s.id AS entity_id,
      s.entity_code,
      s.entity_name,
      s.domain_code,
      ar.attribute_code,
      ar.attribute_name,
      sr.source_code,
      sr.source_name,
      w.golden_value,
      w.received_at,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - w.received_at)) / 86400))::int AS age_days
    FROM winners w
    JOIN scoped s ON s.id = w.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id
    JOIN entity_instances.source_registry sr ON sr.id = w.source_id
    WHERE w.received_at < v_cutoff
      AND sr.source_code NOT IN ('DERIVED', 'CALCULATED')
  )
  SELECT jsonb_build_object(
    'olderThanDays', v_days,
    'asOfDate', v_as_of,
    'count', (SELECT count(*)::int FROM stale),
    'attributes', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'entityId', row.entity_id,
          'entityCode', row.entity_code,
          'entityName', row.entity_name,
          'domainCode', row.domain_code,
          'attributeCode', row.attribute_code,
          'attributeName', row.attribute_name,
          'sourceCode', row.source_code,
          'sourceName', row.source_name,
          'value', row.golden_value,
          'receivedAt', row.received_at,
          'ageDays', row.age_days
        )
        ORDER BY row.received_at ASC, row.entity_name, row.attribute_name
      )
      FROM (
        SELECT * FROM stale
        ORDER BY received_at ASC, entity_name, attribute_name
        LIMIT 200
      ) row
    ), '[]'::jsonb)
  )
  INTO v_result;

  RETURN golden_master.mask_restricted(v_result);  -- restricted
END;
$function$;
