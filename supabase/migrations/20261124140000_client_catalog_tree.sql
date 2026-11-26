-- A client's catalog, managed as a tree, and a client's own name for a field.
--
-- 20261124120000 let a client name an entity type and hide a shared field, set
-- one entity type at a time by someone working in that client. This adds what
-- the Clients, Users & Roles screen needs to manage it for any client in one
-- tree, and the one thing a client still could not do: call a field by its own
-- name.
--
--   client_domain_settings.is_hidden        a whole entity type the client turns off
--   client_attribute_settings.display_name  the client's name for a field
--
-- Both are display only, like the settings before them. A type that is turned
-- off leaves the client's menus, search, lists and import targets; its records
-- stay stored and compliance and calculations still read them. The public views
-- apply both: domain_types.is_active is false for a type the session's client
-- turned off, and attribute_register.attribute_name is the client's name where
-- it has one. The catalog's own values are catalog_is_active and
-- catalog_attribute_name, and the catalog is written in metadata_register.
--
-- Every change now names the client it is for (public.client_set_*), so staff
-- can manage a client without simulating it. The functions that act on the
-- session's own client stay, and call these.

-- ============================================================
-- 1. Settings
-- ============================================================
ALTER TABLE metadata_register.client_domain_settings
  ALTER COLUMN display_name DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE metadata_register.client_attribute_settings
  ADD COLUMN IF NOT EXISTS display_name VARCHAR(200),
  ALTER COLUMN is_hidden SET DEFAULT FALSE;

-- A row says something: a name, or hidden, or both.
ALTER TABLE metadata_register.client_domain_settings
  DROP CONSTRAINT IF EXISTS client_domain_settings_says_something;
ALTER TABLE metadata_register.client_domain_settings
  ADD CONSTRAINT client_domain_settings_says_something CHECK (display_name IS NOT NULL OR is_hidden);
ALTER TABLE metadata_register.client_attribute_settings
  DROP CONSTRAINT IF EXISTS client_attribute_settings_says_something,
  DROP CONSTRAINT IF EXISTS client_attribute_settings_name_not_blank;
ALTER TABLE metadata_register.client_attribute_settings
  ADD CONSTRAINT client_attribute_settings_says_something CHECK (display_name IS NOT NULL OR is_hidden),
  ADD CONSTRAINT client_attribute_settings_name_not_blank CHECK (display_name IS NULL OR btrim(display_name) <> '');

COMMENT ON COLUMN metadata_register.client_domain_settings.is_hidden IS
  'The client turned this entity type off. It leaves the client''s menus, search, lists and import targets. Its records are still stored and read by compliance and calculations.';
COMMENT ON COLUMN metadata_register.client_attribute_settings.display_name IS
  'What the client calls this field. The code and the catalog name do not change.';

CREATE OR REPLACE FUNCTION metadata_register.guard_client_attribute_setting()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, pg_temp
AS $$
DECLARE
  v_attribute_client UUID;
  v_required BOOLEAN;
  v_name TEXT;
BEGIN
  SELECT client_id, COALESCE(is_required, FALSE), attribute_name
    INTO v_attribute_client, v_required, v_name
  FROM metadata_register.attribute_register
  WHERE id = NEW.attribute_id;

  IF v_attribute_client IS NOT NULL AND v_attribute_client IS DISTINCT FROM NEW.client_id THEN
    RAISE EXCEPTION 'Attribute belongs to a different client' USING ERRCODE = '42501';
  END IF;
  IF NEW.is_hidden AND v_required THEN
    RAISE EXCEPTION '% is required on every record, so it cannot be hidden', v_name USING ERRCODE = '23514';
  END IF;
  NEW.display_name := NULLIF(btrim(NEW.display_name), '');
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ============================================================
-- 2. Readers for one client, and for the session's client
-- ============================================================
CREATE OR REPLACE FUNCTION metadata_register.client_domain_labels(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = metadata_register, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(s.domain_code, s.display_name), '{}'::jsonb)
  FROM metadata_register.client_domain_settings AS s
  WHERE s.client_id = p_client_id AND s.display_name IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION metadata_register.client_hidden_domain_codes(p_client_id UUID)
RETURNS TEXT[]
LANGUAGE sql
STABLE
SET search_path = metadata_register, pg_temp
AS $$
  SELECT COALESCE(array_agg(s.domain_code::text), '{}'::text[])
  FROM metadata_register.client_domain_settings AS s
  WHERE s.client_id = p_client_id AND s.is_hidden;
$$;

CREATE OR REPLACE FUNCTION metadata_register.client_attribute_labels(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = metadata_register, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(s.attribute_id::text, s.display_name), '{}'::jsonb)
  FROM metadata_register.client_attribute_settings AS s
  WHERE s.client_id = p_client_id AND s.display_name IS NOT NULL;
$$;

COMMENT ON FUNCTION metadata_register.client_hidden_domain_codes(UUID) IS
  'The entity types this client turned off. Server code only; a session reads session_hidden_domain_codes.';
COMMENT ON FUNCTION metadata_register.client_attribute_labels(UUID) IS
  'Attribute id to the name this client gives the field. Server code only; a session reads session_attribute_labels.';

REVOKE ALL ON FUNCTION metadata_register.client_hidden_domain_codes(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION metadata_register.client_attribute_labels(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION metadata_register.client_hidden_domain_codes(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION metadata_register.client_attribute_labels(UUID) TO service_role;

CREATE OR REPLACE FUNCTION metadata_register.session_hidden_domain_codes()
RETURNS TEXT[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT metadata_register.client_hidden_domain_codes(tenancy.presentation_client_id());
$$;

CREATE OR REPLACE FUNCTION metadata_register.session_attribute_labels()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT metadata_register.client_attribute_labels(tenancy.presentation_client_id());
$$;

COMMENT ON FUNCTION metadata_register.session_hidden_domain_codes() IS
  'The entity types turned off for the client this session is working in. Empty when it is working in none or several.';
COMMENT ON FUNCTION metadata_register.session_attribute_labels() IS
  'Attribute id to field name, for the client this session is working in. Empty when it is working in none or several.';

REVOKE ALL ON FUNCTION metadata_register.session_hidden_domain_codes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION metadata_register.session_attribute_labels() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.session_hidden_domain_codes() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION metadata_register.session_attribute_labels() TO authenticated, service_role;

-- ============================================================
-- 3. The public views apply them
-- ============================================================
CREATE OR REPLACE VIEW public.domain_types WITH (security_invoker = on) AS
SELECT
  dt.id,
  dt.domain_code,
  COALESCE(
    (SELECT metadata_register.session_domain_labels()) ->> dt.domain_code,
    dt.domain_name
  )::VARCHAR(200) AS domain_name,
  dt.description,
  (dt.is_active AND NOT (dt.domain_code::text = ANY ((SELECT metadata_register.session_hidden_domain_codes())::TEXT[]))) AS is_active,
  dt.created_at,
  dt.updated_at,
  dt.temporal_model,
  dt.as_of_date_granularity,
  dt.as_of_date_label,
  dt.client_id,
  dt.group_id,
  dt.parent_domain_code,
  dt.is_core,
  dt.display_order,
  dt.enabled_for_search,
  dt.domain_name AS catalog_domain_name,
  dt.is_active AS catalog_is_active,
  (dt.domain_code::text = ANY ((SELECT metadata_register.session_hidden_domain_codes())::TEXT[])) AS hidden_for_client
FROM metadata_register.domain_types AS dt;

COMMENT ON VIEW public.domain_types IS
  'Entity types as this session reads them. domain_name is the session client''s name for the type where it has one, and is_active is false for a type that client turned off. catalog_domain_name and catalog_is_active are the catalog''s. Write the catalog in metadata_register.domain_types.';

CREATE OR REPLACE VIEW public.attribute_register WITH (security_invoker = on) AS
SELECT
  ar.id, ar.attribute_code,
  COALESCE(
    (SELECT metadata_register.session_attribute_labels()) ->> ar.id::text,
    ar.attribute_name
  )::VARCHAR(200) AS attribute_name,
  ar.data_type, ar.description, ar.unit_of_measure,
  ar.validation_regex, ar.is_required, ar.is_multi_valued, ar.reference_domain_code,
  ar.default_precedence_rank, ar.metadata, ar.created_at, ar.updated_at, ar.is_derived,
  ar.display_format, ar.list_values, ar.validation_rules, ar.default_value, ar.display_section,
  ar.display_group, ar.is_editable,
  (ar.is_visible AND NOT (ar.id = ANY ((SELECT metadata_register.session_hidden_attribute_ids())::UUID[]))) AS is_visible,
  ar.derivation_formula, ar.derivation_dependencies,
  ar.derivation_type, ar.formula_language, ar.aggregation_type, ar.weight_attribute_code,
  ar.numeric_precision, ar.domain_code, ar.reference_list_code, ar.is_time_varying, ar.time_dimension,
  ar.client_id, ar.reporting_grain, ar.period_alignment, ar.period_rollup,
  ar.display_span_columns, ar.display_span_rows,
  ar.reference_list_level, ar.controlling_attribute_code,
  ar.is_visible AS catalog_is_visible,
  (ar.id = ANY ((SELECT metadata_register.session_hidden_attribute_ids())::UUID[])) AS hidden_for_client,
  ar.attribute_name AS catalog_attribute_name
FROM metadata_register.attribute_register AS ar;

COMMENT ON VIEW public.attribute_register IS
  'Attributes as this session reads them. attribute_name is the session client''s name for the field where it has one, and is_visible is false for a field that client hides. catalog_attribute_name and catalog_is_visible are the catalog''s. Write the catalog in metadata_register.attribute_register.';

CREATE OR REPLACE FUNCTION public.get_attributes_with_aggregation(p_domain_code character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'metadata_register', 'pg_temp'
AS $function$
DECLARE
  v_result JSONB;
BEGIN
  SELECT COALESCE(
    (
      SELECT jsonb_agg(attr_obj)
      FROM (
        SELECT jsonb_build_object(
          'id', id,
          'attribute_code', attribute_code,
          'attribute_name', attribute_name,
          'data_type', data_type,
          'description', description,
          'unit_of_measure', unit_of_measure,
          'is_required', is_required,
          'is_multi_valued', is_multi_valued,
          'reference_domain_code', reference_domain_code,
          'reference_list_code', reference_list_code,
          'reference_list_level', reference_list_level,
          'controlling_attribute_code', controlling_attribute_code,
          'domain_code', domain_code,
          'client_id', client_id,
          'default_precedence_rank', default_precedence_rank,
          'is_derived', is_derived,
          'derivation_type', derivation_type,
          'derivation_formula', derivation_formula,
          'derivation_dependencies', derivation_dependencies,
          'display_format', display_format,
          'list_values', list_values,
          'validation_rules', validation_rules,
          'default_value', default_value,
          'display_section', display_section,
          'display_group', display_group,
          'display_span_columns', display_span_columns,
          'display_span_rows', display_span_rows,
          'is_editable', is_editable,
          'is_visible', is_visible,
          'aggregation_type', COALESCE(aggregation_type, 'NONE'),
          'weight_attribute_code', weight_attribute_code,
          'numeric_precision', numeric_precision
        ) || jsonb_build_object(
          'catalog_is_visible', catalog_is_visible,
          'hidden_for_client', hidden_for_client,
          'catalog_attribute_name', catalog_attribute_name
        ) AS attr_obj
        FROM public.attribute_register
        WHERE (p_domain_code IS NULL OR domain_code = p_domain_code)
        ORDER BY attribute_code
      ) sub
    ),
    '[]'::jsonb
  )
  INTO v_result;
  RETURN v_result;
END;
$function$;

-- ============================================================
-- 4. The words a client uses now include its field names
-- ============================================================
-- As 20261124130000, with three additions: the name a client gives a field is a
-- word for that field (and the catalog name stays one), the answer lists the
-- entity types the client turned off, and it carries the client's field names.
CREATE OR REPLACE FUNCTION metadata_register.alias_words(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = metadata_register, pg_temp
AS $$
  WITH labels AS (
    SELECT s.domain_code, s.display_name, dt.domain_name AS catalog_name
    FROM metadata_register.client_domain_settings AS s
    JOIN metadata_register.domain_types AS dt ON dt.domain_code = s.domain_code
    WHERE s.client_id = p_client_id AND s.display_name IS NOT NULL
  ),
  client_types AS (
    SELECT a.domain_code, a.alias_label::text AS alias_label, a.alias_code::text AS alias_code
    FROM metadata_register.domain_aliases AS a
    WHERE a.is_active AND a.client_id = p_client_id
    UNION ALL
    SELECT l.domain_code, l.display_name::text, metadata_register.alias_code_for(l.display_name)
    FROM labels AS l
  ),
  kept_catalog AS (
    SELECT l.domain_code, l.catalog_name::text AS alias_label, metadata_register.alias_code_for(l.catalog_name) AS alias_code
    FROM labels AS l
    WHERE NOT EXISTS (
      SELECT 1 FROM client_types AS c
      WHERE metadata_register.alias_phrase(c.alias_label) = metadata_register.alias_phrase(l.catalog_name)
    )
  ),
  shared_types AS (
    SELECT a.domain_code, a.alias_label::text AS alias_label, a.alias_code::text AS alias_code
    FROM metadata_register.domain_aliases AS a
    WHERE a.is_active AND a.client_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM client_types AS c
        WHERE metadata_register.alias_phrase(c.alias_label) = metadata_register.alias_phrase(a.alias_label)
      )
  ),
  types AS (
    SELECT domain_code, alias_label, alias_code, TRUE AS client FROM client_types
    UNION ALL
    SELECT domain_code, alias_label, alias_code, TRUE FROM kept_catalog
    UNION ALL
    SELECT domain_code, alias_label, alias_code, FALSE FROM shared_types
  ),
  client_names AS (
    SELECT n.domain_code, n.alias_label::text AS alias_label, n.alias_code::text AS alias_code
    FROM metadata_register.entity_name_aliases AS n
    WHERE n.is_active AND n.client_id = p_client_id
    UNION ALL
    SELECT c.domain_code, c.alias_label || ' name', left(c.alias_code, 95) || '_NAME'
    FROM client_types AS c
  ),
  shared_names AS (
    SELECT n.domain_code, n.alias_label::text AS alias_label, n.alias_code::text AS alias_code
    FROM metadata_register.entity_name_aliases AS n
    WHERE n.is_active AND n.client_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM client_names AS c
        WHERE metadata_register.alias_phrase(c.alias_label) = metadata_register.alias_phrase(n.alias_label)
      )
  ),
  names AS (
    SELECT domain_code, alias_label, alias_code, TRUE AS client FROM client_names
    UNION ALL
    SELECT domain_code, alias_label, alias_code, FALSE FROM shared_names
  ),
  field_names AS (
    SELECT s.attribute_id, s.display_name::text AS display_name, ar.attribute_name::text AS catalog_name, ar.domain_code
    FROM metadata_register.client_attribute_settings AS s
    JOIN metadata_register.attribute_register AS ar ON ar.id = s.attribute_id
    WHERE s.client_id = p_client_id AND s.display_name IS NOT NULL
  ),
  client_attributes AS (
    SELECT aa.attribute_id, aa.alias_label::text AS alias_label, aa.alias_code::text AS alias_code, aa.domain_code
    FROM metadata_register.attribute_aliases AS aa
    WHERE aa.is_active AND aa.client_id = p_client_id
    UNION ALL
    SELECT f.attribute_id, f.display_name, metadata_register.alias_code_for(f.display_name), f.domain_code
    FROM field_names AS f
    UNION ALL
    SELECT f.attribute_id, f.catalog_name, metadata_register.alias_code_for(f.catalog_name), f.domain_code
    FROM field_names AS f
  ),
  shared_attributes AS (
    SELECT aa.attribute_id, aa.alias_label::text AS alias_label, aa.alias_code::text AS alias_code, aa.domain_code
    FROM metadata_register.attribute_aliases AS aa
    JOIN metadata_register.attribute_register AS ar ON ar.id = aa.attribute_id
    WHERE aa.is_active AND aa.client_id IS NULL
      AND (p_client_id IS NULL OR ar.client_id IS NULL OR ar.client_id = p_client_id)
      AND NOT EXISTS (
        SELECT 1 FROM client_attributes AS c
        WHERE metadata_register.alias_phrase(c.alias_label) = metadata_register.alias_phrase(aa.alias_label)
          AND COALESCE(c.domain_code, '') = COALESCE(aa.domain_code, '')
      )
  ),
  attributes AS (
    SELECT attribute_id, alias_label, alias_code, domain_code, TRUE AS client FROM client_attributes
    UNION ALL
    SELECT attribute_id, alias_label, alias_code, domain_code, FALSE FROM shared_attributes
  )
  SELECT jsonb_build_object(
    'client_id', p_client_id,
    'labels', COALESCE((SELECT jsonb_object_agg(l.domain_code, l.display_name) FROM labels AS l), '{}'::jsonb),
    'attribute_labels', COALESCE((SELECT jsonb_object_agg(f.attribute_id::text, f.display_name) FROM field_names AS f), '{}'::jsonb),
    'types', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'domain_code', t.domain_code, 'alias_label', t.alias_label, 'alias_code', t.alias_code, 'client', t.client)
        ORDER BY t.client DESC, t.domain_code, t.alias_label)
      FROM types AS t), '[]'::jsonb),
    'names', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'domain_code', n.domain_code, 'alias_label', n.alias_label, 'alias_code', n.alias_code, 'client', n.client)
        ORDER BY n.client DESC, n.domain_code, n.alias_label)
      FROM names AS n), '[]'::jsonb),
    'attributes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'attribute_id', a.attribute_id, 'alias_label', a.alias_label, 'alias_code', a.alias_code,
        'domain_code', a.domain_code, 'client', a.client)
        ORDER BY a.client DESC, a.alias_label)
      FROM attributes AS a), '[]'::jsonb),
    'hidden_attribute_ids', COALESCE((
      SELECT jsonb_agg(s.attribute_id)
      FROM metadata_register.client_attribute_settings AS s
      WHERE s.client_id = p_client_id AND s.is_hidden), '[]'::jsonb),
    'hidden_domain_codes', COALESCE((
      SELECT jsonb_agg(s.domain_code)
      FROM metadata_register.client_domain_settings AS s
      WHERE s.client_id = p_client_id AND s.is_hidden), '[]'::jsonb)
  );
$$;

-- ============================================================
-- 5. Changing one named client's settings
-- ============================================================
-- Who may change a client's catalog settings: staff who are not simulating a
-- client, or someone in that client who may edit its entities.
CREATE OR REPLACE FUNCTION metadata_register.assert_client_catalog_editor(p_client_id UUID)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SET search_path = metadata_register, tenancy, pg_temp
AS $$
BEGIN
  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'Choose one client to change its catalog settings' USING ERRCODE = '42501';
  END IF;
  IF NOT tenancy.can_write_schema_row(p_client_id) THEN
    RAISE EXCEPTION 'You cannot change this client''s catalog settings' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION metadata_register.assert_client_catalog_editor(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.assert_client_catalog_editor(UUID) TO authenticated, service_role;

-- What a client calls an entity type. A blank name, or the catalog's own, clears it.
CREATE OR REPLACE FUNCTION public.client_set_domain_label(p_client_id UUID, p_domain_code TEXT, p_display_name TEXT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_name TEXT := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_catalog_name TEXT;
  v_taken TEXT;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);

  SELECT dt.domain_name INTO v_catalog_name
  FROM metadata_register.domain_types AS dt
  WHERE dt.domain_code = p_domain_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown entity type %', p_domain_code USING ERRCODE = 'P0002';
  END IF;

  IF v_name IS NULL OR lower(v_name) = lower(btrim(v_catalog_name)) THEN
    UPDATE metadata_register.client_domain_settings
    SET display_name = NULL, updated_by = auth.uid()
    WHERE client_id = p_client_id AND domain_code = p_domain_code AND is_hidden;
    DELETE FROM metadata_register.client_domain_settings
    WHERE client_id = p_client_id AND domain_code = p_domain_code AND NOT is_hidden;
    RETURN;
  END IF;
  IF char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'A name can be at most 200 characters' USING ERRCODE = '22001';
  END IF;

  -- The name must not already mean another entity type this client sees.
  SELECT dt.domain_code INTO v_taken
  FROM metadata_register.domain_types AS dt
  LEFT JOIN metadata_register.client_domain_settings AS s
    ON s.client_id = p_client_id AND s.domain_code = dt.domain_code
  WHERE dt.domain_code <> p_domain_code
    AND (dt.client_id IS NULL OR dt.client_id = p_client_id)
    AND lower(btrim(COALESCE(s.display_name, dt.domain_name))) = lower(v_name)
  LIMIT 1;
  IF v_taken IS NOT NULL THEN
    RAISE EXCEPTION 'Another entity type is already called %', v_name USING ERRCODE = '23505';
  END IF;

  INSERT INTO metadata_register.client_domain_settings (client_id, domain_code, display_name, updated_by)
  VALUES (p_client_id, p_domain_code, v_name, auth.uid())
  ON CONFLICT (client_id, domain_code)
  DO UPDATE SET display_name = EXCLUDED.display_name, updated_by = EXCLUDED.updated_by;
END;
$$;

-- Turn whole entity types off or on for a client.
CREATE OR REPLACE FUNCTION public.client_set_domains_hidden(p_client_id UUID, p_domain_codes TEXT[], p_hidden BOOLEAN)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);

  IF COALESCE(p_hidden, FALSE) THEN
    INSERT INTO metadata_register.client_domain_settings (client_id, domain_code, is_hidden, updated_by)
    SELECT p_client_id, dt.domain_code, TRUE, auth.uid()
    FROM metadata_register.domain_types AS dt
    WHERE dt.domain_code = ANY (COALESCE(p_domain_codes, '{}'::text[]))
      AND (dt.client_id IS NULL OR dt.client_id = p_client_id)
    ON CONFLICT (client_id, domain_code)
    DO UPDATE SET is_hidden = TRUE, updated_by = EXCLUDED.updated_by;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  ELSE
    UPDATE metadata_register.client_domain_settings
    SET is_hidden = FALSE, updated_by = auth.uid()
    WHERE client_id = p_client_id
      AND domain_code = ANY (COALESCE(p_domain_codes, '{}'::text[]))
      AND is_hidden
      AND display_name IS NOT NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    WITH gone AS (
      DELETE FROM metadata_register.client_domain_settings
      WHERE client_id = p_client_id
        AND domain_code = ANY (COALESCE(p_domain_codes, '{}'::text[]))
        AND is_hidden
        AND display_name IS NULL
      RETURNING 1
    )
    SELECT v_count + count(*) INTO v_count FROM gone;
  END IF;
  RETURN v_count;
END;
$$;

-- Hide or show fields for a client. A required field cannot be hidden.
CREATE OR REPLACE FUNCTION public.client_set_attributes_hidden(p_client_id UUID, p_attribute_ids UUID[], p_hidden BOOLEAN)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);

  IF COALESCE(p_hidden, FALSE) THEN
    INSERT INTO metadata_register.client_attribute_settings (client_id, attribute_id, is_hidden, updated_by)
    SELECT p_client_id, ar.id, TRUE, auth.uid()
    FROM metadata_register.attribute_register AS ar
    WHERE ar.id = ANY (COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND (ar.client_id IS NULL OR ar.client_id = p_client_id)
    ON CONFLICT (client_id, attribute_id)
    DO UPDATE SET is_hidden = TRUE, updated_by = EXCLUDED.updated_by;
    GET DIAGNOSTICS v_count = ROW_COUNT;
  ELSE
    UPDATE metadata_register.client_attribute_settings
    SET is_hidden = FALSE, updated_by = auth.uid()
    WHERE client_id = p_client_id
      AND attribute_id = ANY (COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND is_hidden
      AND display_name IS NOT NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    WITH gone AS (
      DELETE FROM metadata_register.client_attribute_settings
      WHERE client_id = p_client_id
        AND attribute_id = ANY (COALESCE(p_attribute_ids, '{}'::uuid[]))
        AND is_hidden
        AND display_name IS NULL
      RETURNING 1
    )
    SELECT v_count + count(*) INTO v_count FROM gone;
  END IF;
  RETURN v_count;
END;
$$;

-- What a client calls a field. A blank name, or the catalog's own, clears it.
CREATE OR REPLACE FUNCTION public.client_set_attribute_label(p_client_id UUID, p_attribute_id UUID, p_display_name TEXT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_name TEXT := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_catalog_name TEXT;
  v_domain TEXT;
  v_attribute_client UUID;
  v_taken TEXT;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);

  SELECT ar.attribute_name, ar.domain_code, ar.client_id INTO v_catalog_name, v_domain, v_attribute_client
  FROM metadata_register.attribute_register AS ar
  WHERE ar.id = p_attribute_id;
  IF NOT FOUND OR (v_attribute_client IS NOT NULL AND v_attribute_client IS DISTINCT FROM p_client_id) THEN
    RAISE EXCEPTION 'Unknown field' USING ERRCODE = 'P0002';
  END IF;

  IF v_name IS NULL OR lower(v_name) = lower(btrim(v_catalog_name)) THEN
    UPDATE metadata_register.client_attribute_settings
    SET display_name = NULL, updated_by = auth.uid()
    WHERE client_id = p_client_id AND attribute_id = p_attribute_id AND is_hidden;
    DELETE FROM metadata_register.client_attribute_settings
    WHERE client_id = p_client_id AND attribute_id = p_attribute_id AND NOT is_hidden;
    RETURN;
  END IF;
  IF char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'A name can be at most 200 characters' USING ERRCODE = '22001';
  END IF;

  -- Two fields of one entity type do not share a name for the client.
  SELECT ar.attribute_code INTO v_taken
  FROM metadata_register.attribute_register AS ar
  LEFT JOIN metadata_register.client_attribute_settings AS s
    ON s.client_id = p_client_id AND s.attribute_id = ar.id
  WHERE ar.id <> p_attribute_id
    AND ar.domain_code IS NOT DISTINCT FROM v_domain
    AND (ar.client_id IS NULL OR ar.client_id = p_client_id)
    AND lower(btrim(COALESCE(s.display_name, ar.attribute_name))) = lower(v_name)
  LIMIT 1;
  IF v_taken IS NOT NULL THEN
    RAISE EXCEPTION 'Another field of this entity type is already called %', v_name USING ERRCODE = '23505';
  END IF;

  INSERT INTO metadata_register.client_attribute_settings (client_id, attribute_id, is_hidden, display_name, updated_by)
  VALUES (p_client_id, p_attribute_id, FALSE, v_name, auth.uid())
  ON CONFLICT (client_id, attribute_id)
  DO UPDATE SET display_name = EXCLUDED.display_name, updated_by = EXCLUDED.updated_by;
END;
$$;

-- One of a client's own words for an entity type. Returns the alias id.
CREATE OR REPLACE FUNCTION public.client_add_domain_alias(p_client_id UUID, p_domain_code TEXT, p_label TEXT)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_label TEXT := btrim(COALESCE(p_label, ''));
  v_phrase TEXT := metadata_register.alias_phrase(p_label);
  v_code TEXT := metadata_register.alias_code_for(p_label);
  v_taken TEXT;
  v_id UUID;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);
  IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types AS dt WHERE dt.domain_code = p_domain_code) THEN
    RAISE EXCEPTION 'Unknown entity type %', p_domain_code USING ERRCODE = 'P0002';
  END IF;
  IF v_phrase = '' OR v_code = '' THEN
    RAISE EXCEPTION 'A word needs at least one letter or digit' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_label) > 200 THEN
    RAISE EXCEPTION 'A word can be at most 200 characters' USING ERRCODE = '22001';
  END IF;

  SELECT dt.domain_code INTO v_taken
  FROM metadata_register.domain_types AS dt
  LEFT JOIN metadata_register.client_domain_settings AS s
    ON s.client_id = p_client_id AND s.domain_code = dt.domain_code
  WHERE dt.domain_code <> p_domain_code
    AND (dt.client_id IS NULL OR dt.client_id = p_client_id)
    AND metadata_register.alias_phrase(COALESCE(s.display_name, dt.domain_name)) = v_phrase
  LIMIT 1;
  IF v_taken IS NULL THEN
    SELECT a.domain_code INTO v_taken
    FROM metadata_register.domain_aliases AS a
    WHERE a.client_id = p_client_id
      AND a.domain_code <> p_domain_code
      AND (a.alias_code = v_code OR metadata_register.alias_phrase(a.alias_label) = v_phrase)
    LIMIT 1;
  END IF;
  IF v_taken IS NOT NULL THEN
    RAISE EXCEPTION '% is already a word this client uses for %', v_label, v_taken USING ERRCODE = '23505';
  END IF;

  INSERT INTO metadata_register.domain_aliases (domain_code, alias_label, alias_code, client_id)
  VALUES (p_domain_code, v_label, v_code, p_client_id)
  ON CONFLICT (client_id, alias_code) WHERE client_id IS NOT NULL
  DO UPDATE SET alias_label = EXCLUDED.alias_label, is_active = TRUE, updated_at = NOW()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.client_remove_domain_alias(p_client_id UUID, p_alias_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM metadata_register.assert_client_catalog_editor(p_client_id);
  DELETE FROM metadata_register.domain_aliases
  WHERE id = p_alias_id AND client_id = p_client_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.client_set_domain_label(UUID, TEXT, TEXT) IS
  'Sets what a client calls an entity type. A blank name, or the catalog''s own, clears it.';
COMMENT ON FUNCTION public.client_set_domains_hidden(UUID, TEXT[], BOOLEAN) IS
  'Turns whole entity types off or on for a client. Returns how many settings changed.';
COMMENT ON FUNCTION public.client_set_attributes_hidden(UUID, UUID[], BOOLEAN) IS
  'Hides or shows fields for a client. Returns how many settings changed. A required field cannot be hidden.';
COMMENT ON FUNCTION public.client_set_attribute_label(UUID, UUID, TEXT) IS
  'Sets what a client calls a field. A blank name, or the catalog''s own, clears it.';
COMMENT ON FUNCTION public.client_add_domain_alias(UUID, TEXT, TEXT) IS
  'Adds a word a client uses for an entity type and returns its id. It wins over a shared alias with the same words.';
COMMENT ON FUNCTION public.client_remove_domain_alias(UUID, UUID) IS
  'Removes one of a client''s own words for an entity type. A shared alias is not touched.';

-- The functions that act on the session's own client now call the ones above.
CREATE OR REPLACE FUNCTION public.set_client_domain_label(p_domain_code TEXT, p_display_name TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
BEGIN
  PERFORM public.client_set_domain_label(tenancy.presentation_client_id(), p_domain_code, p_display_name);
  RETURN public.client_catalog_settings(p_domain_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_client_attributes_hidden(p_attribute_ids UUID[], p_hidden BOOLEAN)
RETURNS INTEGER
LANGUAGE sql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT public.client_set_attributes_hidden(tenancy.presentation_client_id(), p_attribute_ids, p_hidden);
$$;

CREATE OR REPLACE FUNCTION public.add_client_domain_alias(p_domain_code TEXT, p_label TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
BEGIN
  PERFORM public.client_add_domain_alias(tenancy.presentation_client_id(), p_domain_code, p_label);
  RETURN public.client_catalog_settings(p_domain_code);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_client_domain_alias(p_alias_id UUID)
RETURNS INTEGER
LANGUAGE sql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT public.client_remove_domain_alias(tenancy.presentation_client_id(), p_alias_id);
$$;

-- What the session's client calls a field, set from the field's own editor.
CREATE OR REPLACE FUNCTION public.set_client_attribute_label(p_attribute_id UUID, p_display_name TEXT)
RETURNS VOID
LANGUAGE sql
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT public.client_set_attribute_label(tenancy.presentation_client_id(), p_attribute_id, p_display_name);
$$;

-- The client this session is working in, and whether the caller may change its settings.
CREATE OR REPLACE FUNCTION public.session_catalog_client()
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT jsonb_build_object(
    'client_id', c.id,
    'can_edit', c.id IS NOT NULL AND tenancy.can_write_schema_row(c.id))
  FROM (SELECT tenancy.presentation_client_id() AS id) AS c;
$$;

COMMENT ON FUNCTION public.set_client_attribute_label(UUID, TEXT) IS
  'Sets what the session''s client calls a field. A blank name clears it.';
COMMENT ON FUNCTION public.session_catalog_client() IS
  'The one client this session is working in, and whether the caller may change its catalog settings. client_id is null when there is no single client.';

-- ============================================================
-- 6. One client's catalog as a tree
-- ============================================================
-- Every entity type the client can have, what the client calls each, and what
-- it turned off, with how many of its fields are hidden or renamed. Asked for
-- one entity type, it also returns that type's sections and fields, so the tree
-- loads a type's fields when the type is opened. Runs as its owner so staff and
-- a client's own people read the same tree; it checks first that the caller may
-- see that client, and returns only global definitions and that client's own.
CREATE OR REPLACE FUNCTION public.client_catalog_tree(p_client_id UUID, p_domain_code TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_curated BOOLEAN;
  v_types JSONB;
BEGIN
  IF p_client_id IS NULL OR NOT tenancy.schema_row_visible(p_client_id) THEN
    RAISE EXCEPTION 'You cannot see this client''s catalog' USING ERRCODE = '42501';
  END IF;
  SELECT c.curated_modules INTO v_curated FROM tenancy.clients AS c WHERE c.id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You cannot see this client''s catalog' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'domain_code', dt.domain_code,
      'catalog_name', dt.domain_name,
      'display_name', s.display_name,
      'hidden', COALESCE(s.is_hidden, FALSE),
      'catalog_is_active', COALESCE(dt.is_active, TRUE),
      'client_owned', dt.client_id IS NOT NULL,
      -- A curated client reads only the types its modules turned on (20261120160000).
      'in_modules', NOT v_curated OR dt.client_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM tenancy.client_module_grants AS mg
        WHERE mg.client_id = p_client_id AND mg.kind = 'domain' AND mg.code = dt.domain_code),
      'group_code', g.group_code,
      'group_name', g.group_name,
      'group_order', COALESCE(g.display_order, 100000),
      'display_order', COALESCE(dt.display_order, 0),
      'parent_domain_code', dt.parent_domain_code,
      'aliases', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', a.id, 'label', a.alias_label, 'client', a.client_id IS NOT NULL)
                         ORDER BY (a.client_id IS NOT NULL) DESC, a.alias_label)
        FROM metadata_register.domain_aliases AS a
        WHERE a.domain_code = dt.domain_code AND a.is_active
          AND (a.client_id IS NULL OR a.client_id = p_client_id)), '[]'::jsonb),
      'field_count', (
        SELECT count(*) FROM metadata_register.attribute_register AS ar
        WHERE ar.domain_code = dt.domain_code AND (ar.client_id IS NULL OR ar.client_id = p_client_id)),
      'hidden_field_count', (
        SELECT count(*) FROM metadata_register.client_attribute_settings AS fs
        JOIN metadata_register.attribute_register AS ar ON ar.id = fs.attribute_id
        WHERE fs.client_id = p_client_id AND fs.is_hidden AND ar.domain_code = dt.domain_code),
      'renamed_field_count', (
        SELECT count(*) FROM metadata_register.client_attribute_settings AS fs
        JOIN metadata_register.attribute_register AS ar ON ar.id = fs.attribute_id
        WHERE fs.client_id = p_client_id AND fs.display_name IS NOT NULL AND ar.domain_code = dt.domain_code),
      'fields_loaded', p_domain_code IS NOT NULL,
      'sections', CASE WHEN p_domain_code IS NULL THEN '[]'::jsonb ELSE COALESCE((
        SELECT jsonb_agg(jsonb_build_object('section_name', sec.section_name, 'display_order', sec.display_order)
                         ORDER BY sec.display_order, sec.section_name)
        FROM metadata_register.attribute_sections AS sec
        WHERE sec.domain_code = dt.domain_code
          AND (sec.client_id IS NULL OR sec.client_id = p_client_id)), '[]'::jsonb) END,
      'fields', CASE WHEN p_domain_code IS NULL THEN '[]'::jsonb ELSE COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'attribute_id', ar.id,
            'attribute_code', ar.attribute_code,
            'catalog_name', ar.attribute_name,
            'display_name', fs.display_name,
            'section_name', COALESCE(NULLIF(btrim(ar.display_section), ''), 'General'),
            'sort_order', COALESCE(ar.display_group, 0),
            'is_required', COALESCE(ar.is_required, FALSE),
            'is_derived', COALESCE(ar.is_derived, FALSE),
            'catalog_is_visible', COALESCE(ar.is_visible, TRUE),
            'hidden', COALESCE(fs.is_hidden, FALSE))
          ORDER BY COALESCE(ar.display_group, 0), ar.attribute_name)
        FROM metadata_register.attribute_register AS ar
        LEFT JOIN metadata_register.client_attribute_settings AS fs
          ON fs.client_id = p_client_id AND fs.attribute_id = ar.id
        WHERE ar.domain_code = dt.domain_code
          AND (ar.client_id IS NULL OR ar.client_id = p_client_id)), '[]'::jsonb) END
    ) ORDER BY COALESCE(g.display_order, 100000), COALESCE(dt.display_order, 0), dt.domain_name), '[]'::jsonb)
  INTO v_types
  FROM metadata_register.domain_types AS dt
  LEFT JOIN metadata_register.domain_groups AS g ON g.id = dt.group_id
  LEFT JOIN metadata_register.client_domain_settings AS s
    ON s.client_id = p_client_id AND s.domain_code = dt.domain_code
  WHERE (dt.client_id IS NULL OR dt.client_id = p_client_id)
    AND (p_domain_code IS NULL OR dt.domain_code = p_domain_code);

  RETURN jsonb_build_object(
    'client_id', p_client_id,
    'can_edit', tenancy.can_write_schema_row(p_client_id),
    -- True when the caller's own session is working in this client, so counts it reads are this client's.
    'session_client', tenancy.presentation_client_id() IS NOT DISTINCT FROM p_client_id,
    'types', v_types);
END;
$$;

COMMENT ON FUNCTION public.client_catalog_tree(UUID, TEXT) IS
  'One client''s catalog as a tree: each entity type, what the client calls it, whether it is turned off, and how many of its fields are hidden or renamed. With an entity type, that type only, with its sections and fields. Checks that the caller may see the client.';

REVOKE ALL ON FUNCTION public.client_set_domain_label(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_set_domains_hidden(UUID, TEXT[], BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_set_attributes_hidden(UUID, UUID[], BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_set_attribute_label(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_add_domain_alias(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_remove_domain_alias(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_client_attribute_label(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.session_catalog_client() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_catalog_tree(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_set_domain_label(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_set_domains_hidden(UUID, TEXT[], BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_set_attributes_hidden(UUID, UUID[], BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_set_attribute_label(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_add_domain_alias(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_remove_domain_alias(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_client_attribute_label(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.session_catalog_client() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_catalog_tree(UUID, TEXT) TO authenticated, service_role;

-- ============================================================
-- 7. Grid column headings use the client's field names
-- ============================================================
-- reporting.field_meta as 20261122220001 left it, with one change: a column is
-- headed by the name the session's client gives the field, where it has one.
CREATE OR REPLACE FUNCTION reporting.field_meta(p_field text, p_lookups jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $fn$
DECLARE
    v_alias text;
    v_code text;
    v_src text;
    v_src_name text;
    v_lk jsonb;
    ar record;
    v_name text;
BEGIN
    IF position('.' in p_field) > 0 THEN
        v_alias := split_part(p_field, '.', 1);
        v_code := substr(p_field, position('.' in p_field) + 1);
        SELECT x INTO v_lk FROM jsonb_array_elements(COALESCE(p_lookups, '[]'::jsonb)) x WHERE x->>'alias' = v_alias LIMIT 1;
        IF v_lk IS NULL THEN RAISE EXCEPTION 'Unknown lookup "%" in field %', v_alias, p_field; END IF;
        IF v_code IN ('entity_id', 'entity_code', 'entity_name') THEN
            RETURN jsonb_build_object('kind', 'text', 'agg', 'NONE', 'builtin', true, 'lookup', v_alias, 'code', v_code,
                'name', COALESCE(v_lk->>'label', v_alias) || ' · '
                        || CASE v_code WHEN 'entity_id' THEN 'Id' WHEN 'entity_code' THEN 'Code' ELSE 'Name' END);
        END IF;
    ELSE
        v_code := p_field;
    END IF;

    IF position('@' in v_code) > 0 THEN
        v_src := substr(v_code, position('@' in v_code) + 1);
        v_code := split_part(v_code, '@', 1);
        IF v_src !~ '^[A-Za-z0-9_-]+$' THEN RAISE EXCEPTION 'Unknown source in field %', p_field; END IF;
        SELECT sr.source_name INTO v_src_name FROM entity_instances.source_registry sr WHERE sr.source_code = v_src;
        IF NOT FOUND THEN RAISE EXCEPTION 'Unknown source "%" in field %', v_src, p_field; END IF;
    END IF;

    SELECT * INTO ar FROM metadata_register.attribute_register WHERE attribute_code = v_code;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown attribute(s): %', p_field; END IF;
    -- The name the session's client gives the field, where it has one.
    v_name := COALESCE((SELECT metadata_register.session_attribute_labels()) ->> ar.id::text, ar.attribute_name);

    RETURN jsonb_build_object(
        'kind', CASE WHEN upper(ar.data_type) IN ('NUMBER','CURRENCY','PERCENTAGE','INTEGER','DECIMAL','FLOAT','NUMERIC') THEN 'num'
                     WHEN upper(ar.data_type) IN ('DATE','TIMESTAMP','DATETIME') THEN 'date' ELSE 'text' END,
        'agg', COALESCE(ar.aggregation_type, 'NONE'),
        'weight', CASE WHEN ar.weight_attribute_code IS NULL THEN NULL
                       WHEN v_lk IS NULL THEN ar.weight_attribute_code
                       ELSE v_alias || '.' || ar.weight_attribute_code END,
        'precision', ar.numeric_precision,
        'name', CASE WHEN v_lk IS NULL THEN v_name
                     ELSE COALESCE(v_lk->>'label', v_alias) || ' · ' || v_name END
                || CASE WHEN v_src IS NULL THEN '' ELSE ' (' || COALESCE(v_src_name, v_src) || ')' END,
        'unit', ar.unit_of_measure,
        'lookup', v_alias, 'code', v_code, 'source', v_src);
END;
$fn$;

NOTIFY pgrst, 'reload schema';
