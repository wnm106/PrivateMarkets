-- set_portfolio_override found the portfolio and the record through master_entities directly, which guard:db
-- refuses. They are now found through entity_instances.record_client_id, the helper the value writers use (it
-- runs as the caller, so a record the caller cannot see reads as not found). The body is otherwise as it was in
-- 20270550100000_portfolio_overrides, which was already applied.

CREATE OR REPLACE FUNCTION public.set_portfolio_override(
  p_fund_id UUID, p_entity_id UUID, p_attribute_code TEXT, p_value TEXT, p_reason TEXT,
  p_valid_from DATE DEFAULT CURRENT_DATE, p_by_name TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SET search_path = compliance, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
  v_attr UUID;
  v_list TEXT;
  v_client UUID;
  v_value TEXT := btrim(COALESCE(p_value, ''));
  v_reason TEXT := btrim(COALESCE(p_reason, ''));
  v_now TIMESTAMPTZ := clock_timestamp();
  v_id UUID;
BEGIN
  IF v_value = '' THEN RAISE EXCEPTION 'An override needs a value.' USING ERRCODE = '22023'; END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'An override needs a reason.' USING ERRCODE = '22023'; END IF;
  IF p_valid_from IS NULL THEN RAISE EXCEPTION 'An override needs a start date.' USING ERRCODE = '22023'; END IF;

  SELECT ar.id, ar.reference_list_code INTO v_attr, v_list
  FROM metadata_register.attribute_register ar
  JOIN metadata_register.override_attributes oa ON oa.attribute_id = ar.id
  WHERE ar.attribute_code = p_attribute_code;
  IF v_attr IS NULL THEN
    RAISE EXCEPTION '% is not open to overrides.', p_attribute_code USING ERRCODE = '22023';
  END IF;
  IF v_list IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM metadata_register.reference_lists l
    JOIN metadata_register.reference_list_values lv ON lv.list_id = l.id
    WHERE l.list_code = v_list AND lv.value_code = v_value AND lv.is_active IS DISTINCT FROM FALSE
  ) THEN
    RAISE EXCEPTION '% is not a value on the % list.', v_value, v_list USING ERRCODE = '22023';
  END IF;

  v_client := entity_instances.record_client_id(p_fund_id);
  IF v_client IS NULL THEN RAISE EXCEPTION 'That portfolio was not found.' USING ERRCODE = '42501'; END IF;
  IF entity_instances.record_client_id(p_entity_id) IS NULL THEN
    RAISE EXCEPTION 'That record was not found.' USING ERRCODE = '42501';
  END IF;

  -- End every override that reaches this date or later, and keep the earlier part of one that started before it.
  WITH ended AS (
    UPDATE compliance.portfolio_overrides o
       SET system_to = v_now, ended_by_name = p_by_name
     WHERE o.fund_id = p_fund_id AND o.entity_id = p_entity_id AND o.attribute_id = v_attr
       AND o.system_to = '9999-12-31 23:59:59' AND o.valid_to >= p_valid_from AND o.system_from < v_now
    RETURNING o.*
  )
  INSERT INTO compliance.portfolio_overrides
    (client_id, fund_id, entity_id, attribute_id, value, reason, valid_from, valid_to, system_from, created_by, created_by_name)
  SELECT e.client_id, e.fund_id, e.entity_id, e.attribute_id, e.value, e.reason, e.valid_from, p_valid_from - 1, v_now, e.created_by, e.created_by_name
  FROM ended e
  WHERE e.valid_from < p_valid_from;

  INSERT INTO compliance.portfolio_overrides
    (client_id, fund_id, entity_id, attribute_id, value, reason, valid_from, system_from, created_by, created_by_name)
  VALUES (v_client, p_fund_id, p_entity_id, v_attr, v_value, v_reason, p_valid_from, v_now, auth.uid(), p_by_name)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
COMMENT ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) IS
  'Set a portfolio''s value for a record''s attribute from a date, with a reason. Only an attribute in metadata_register.override_attributes, and only a value on its reference list. Runs as the caller, so row security keeps it to their clients.';
REVOKE ALL ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
