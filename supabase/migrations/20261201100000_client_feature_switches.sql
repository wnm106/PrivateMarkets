-- Every surface, tool, workflow and entity type a curated client has off can be
-- turned back on one at a time.
--
-- Before this, a curated client's grants (20261120160000) were only ever a copy of
-- the modules a tenant admin saved. A surface no module carried (CLO, Performance)
-- could never be turned on, and turning one module's tool off meant losing the
-- whole module. Now a tenant admin can also switch a single item on or off. Each
-- such choice is kept in client_feature_choices, so saving the client's modules
-- again keeps it: the grants are always the saved modules' contents, plus the
-- items switched on, less the items switched off.
--
-- Compliance (Compliance Rules and Fund Thresholds) becomes a tool a curated
-- client can have on or off, like Data Quality. The one curated client keeps it.

CREATE TABLE IF NOT EXISTS tenancy.client_feature_choices (
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('domain', 'surface', 'workflow', 'tool')),
  code TEXT NOT NULL CHECK (btrim(code) <> ''),
  is_on BOOLEAN NOT NULL,
  chosen_by UUID,
  chosen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, kind, code)
);

COMMENT ON TABLE tenancy.client_feature_choices IS
  'One item a tenant admin switched on or off for a curated client, apart from its modules. Saving modules keeps these.';

ALTER TABLE tenancy.client_feature_choices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_feature_choices_read ON tenancy.client_feature_choices;
CREATE POLICY client_feature_choices_read ON tenancy.client_feature_choices
  FOR SELECT TO authenticated
  USING (tenancy.is_tenant_admin() OR client_id IN (SELECT tenancy.current_client_ids()));
GRANT SELECT ON tenancy.client_feature_choices TO authenticated, service_role;

-- ------------------------------------------------------------
-- The one place a curated client's grants are worked out
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION tenancy.rebuild_client_grants(p_client_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
  DELETE FROM tenancy.client_module_grants WHERE client_id = p_client_id;

  IF NOT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = p_client_id AND curated_modules) THEN
    RETURN;
  END IF;

  INSERT INTO tenancy.client_module_grants (client_id, kind, code)
  SELECT DISTINCT p_client_id, item.kind, item.code
  FROM tenancy.client_modules AS cm
  JOIN tenancy.module_catalog AS catalog ON catalog.module_code = cm.module_code
  CROSS JOIN LATERAL (
    SELECT 'domain'::TEXT AS kind, domain_code AS code FROM unnest(catalog.domain_codes) AS domain_code
    UNION ALL
    SELECT 'surface', surface_code FROM unnest(catalog.surface_codes) AS surface_code
    UNION ALL
    SELECT 'workflow', workflow_code FROM unnest(catalog.workflow_codes) AS workflow_code
    UNION ALL
    SELECT 'tool', tool_href FROM unnest(catalog.tool_hrefs) AS tool_href
  ) AS item
  WHERE cm.client_id = p_client_id
    AND item.code IS NOT NULL AND btrim(item.code) <> ''
  ON CONFLICT DO NOTHING;

  INSERT INTO tenancy.client_module_grants (client_id, kind, code)
  SELECT p_client_id, choice.kind, choice.code
  FROM tenancy.client_feature_choices AS choice
  WHERE choice.client_id = p_client_id AND choice.is_on
  ON CONFLICT DO NOTHING;

  DELETE FROM tenancy.client_module_grants AS g
  USING tenancy.client_feature_choices AS choice
  WHERE g.client_id = p_client_id
    AND choice.client_id = p_client_id
    AND NOT choice.is_on
    AND choice.kind = g.kind
    AND choice.code = g.code;
END;
$$;

COMMENT ON FUNCTION tenancy.rebuild_client_grants(UUID) IS
  'Server code only. A curated client''s grants: its saved modules'' contents, plus items switched on, less items switched off. A full-catalog client has none.';

REVOKE ALL ON FUNCTION tenancy.rebuild_client_grants(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.rebuild_client_grants(UUID) TO service_role;

-- Saving modules now goes through the same rebuild, so single choices survive it.
-- Going back to the full catalog clears them: everything is on again.
CREATE OR REPLACE FUNCTION tenancy.set_client_modules(
  p_client_id UUID,
  p_curated BOOLEAN,
  p_module_codes TEXT[]
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
  v_unknown TEXT;
BEGIN
  IF NOT tenancy.is_tenant_admin() THEN
    RAISE EXCEPTION 'Only a tenant admin can choose a client''s experience' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = p_client_id) THEN
    RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT chosen.code INTO v_unknown
  FROM unnest(COALESCE(p_module_codes, ARRAY[]::TEXT[])) AS chosen(code)
  WHERE NOT EXISTS (
    SELECT 1 FROM tenancy.module_catalog AS catalog WHERE catalog.module_code = chosen.code
  )
  LIMIT 1;
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown module %', v_unknown USING ERRCODE = '22023';
  END IF;

  UPDATE tenancy.clients
  SET curated_modules = COALESCE(p_curated, FALSE)
  WHERE id = p_client_id;

  DELETE FROM tenancy.client_modules WHERE client_id = p_client_id;
  IF COALESCE(p_curated, FALSE) THEN
    INSERT INTO tenancy.client_modules (client_id, module_code)
    SELECT DISTINCT p_client_id, chosen.code
    FROM unnest(COALESCE(p_module_codes, ARRAY[]::TEXT[])) AS chosen(code);
  ELSE
    DELETE FROM tenancy.client_feature_choices WHERE client_id = p_client_id;
  END IF;

  PERFORM tenancy.rebuild_client_grants(p_client_id);
END;
$$;

COMMENT ON FUNCTION tenancy.set_client_modules(UUID, BOOLEAN, TEXT[]) IS
  'Tenant-admin-only. Turns curated mode on or off and replaces that client''s saved modules. Items switched on or off one at a time are kept while the client stays curated.';

REVOKE ALL ON FUNCTION tenancy.set_client_modules(UUID, BOOLEAN, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.set_client_modules(UUID, BOOLEAN, TEXT[]) TO authenticated, service_role;

-- ------------------------------------------------------------
-- One item on or off
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION tenancy.set_client_feature(
  p_client_id UUID,
  p_kind TEXT,
  p_code TEXT,
  p_on BOOLEAN
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
  v_curated BOOLEAN;
BEGIN
  IF NOT tenancy.is_tenant_admin() THEN
    RAISE EXCEPTION 'Only a tenant admin can turn a client''s features on or off' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('domain', 'surface', 'workflow', 'tool') THEN
    RAISE EXCEPTION 'Unknown kind %', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_code IS NULL OR btrim(p_code) = '' OR p_on IS NULL THEN
    RAISE EXCEPTION 'Say which item, and whether it is on' USING ERRCODE = '22023';
  END IF;
  SELECT curated_modules INTO v_curated FROM tenancy.clients WHERE id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client was not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_curated THEN
    RAISE EXCEPTION 'This client uses the full catalog, so everything is on. Choose a curated experience on the Clients tab first.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on, chosen_by, chosen_at)
  VALUES (p_client_id, p_kind, btrim(p_code), p_on, auth.uid(), now())
  ON CONFLICT (client_id, kind, code) DO UPDATE
    SET is_on = EXCLUDED.is_on, chosen_by = EXCLUDED.chosen_by, chosen_at = EXCLUDED.chosen_at;

  PERFORM tenancy.rebuild_client_grants(p_client_id);
END;
$$;

COMMENT ON FUNCTION tenancy.set_client_feature(UUID, TEXT, TEXT, BOOLEAN) IS
  'Tenant-admin-only. Switches one entity type, surface, workflow or tool on or off for a curated client, apart from its modules.';

REVOKE ALL ON FUNCTION tenancy.set_client_feature(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.set_client_feature(UUID, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

-- ------------------------------------------------------------
-- What the switches show
-- ------------------------------------------------------------

-- The client's grants, its single choices and the shared workflows it could have.
-- The surfaces and tools themselves are listed by the app, which defines them.
CREATE OR REPLACE FUNCTION tenancy.client_features(p_client_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = tenancy, ops, pg_temp
AS $$
DECLARE
  v_curated BOOLEAN;
BEGIN
  IF p_client_id IS NULL OR NOT (tenancy.is_tenant_admin() OR p_client_id IN (SELECT tenancy.current_client_ids())) THEN
    RAISE EXCEPTION 'You cannot see this client''s features' USING ERRCODE = '42501';
  END IF;
  SELECT curated_modules INTO v_curated FROM tenancy.clients WHERE id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You cannot see this client''s features' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'client_id', p_client_id,
    'curated', v_curated,
    'can_edit', tenancy.is_tenant_admin(),
    'grants', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', g.kind, 'code', g.code) ORDER BY g.kind, g.code)
      FROM tenancy.client_module_grants AS g WHERE g.client_id = p_client_id), '[]'::jsonb),
    'choices', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', c.kind, 'code', c.code, 'on', c.is_on) ORDER BY c.kind, c.code)
      FROM tenancy.client_feature_choices AS c WHERE c.client_id = p_client_id), '[]'::jsonb),
    'workflows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', w.workflow_code, 'name', w.workflow_name) ORDER BY w.workflow_name)
      FROM ops.workflows AS w WHERE w.client_id IS NULL AND w.is_active), '[]'::jsonb)
  );
END;
$$;

COMMENT ON FUNCTION tenancy.client_features(UUID) IS
  'A client''s curated flag, grants, single on/off choices and the shared workflows, for the feature switches. Staff, or someone in that client.';

REVOKE ALL ON FUNCTION tenancy.client_features(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.client_features(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- Compliance becomes a switchable tool
-- ------------------------------------------------------------

INSERT INTO tenancy.module_catalog (module_code, module_name, description, display_order, tool_hrefs)
VALUES ('compliance', 'Compliance', 'Compliance rules and each fund''s thresholds.', 105, ARRAY['/admin/compliance'])
ON CONFLICT (module_code) DO NOTHING;

-- The sidebar did not hide Compliance from a curated client until now, so a curated
-- client keeps it as a choice of its own.
INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on)
SELECT c.id, 'tool', '/admin/compliance', TRUE
FROM tenancy.clients AS c
WHERE c.curated_modules
ON CONFLICT DO NOTHING;

SELECT tenancy.rebuild_client_grants(c.id) FROM tenancy.clients AS c WHERE c.curated_modules;

NOTIFY pgrst, 'reload schema';
