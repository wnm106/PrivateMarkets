-- The client a person entered decides which surfaces and modules they get.
--
-- A person in two clients (say their own and Harbor Lite) who entered Harbor Lite
-- saw the wrong sidebar, for two reasons:
--   * tenancy.surface_caller() counted every active membership, not the client the
--     session entered. With two memberships it found no single client, so a surface
--     built for named clients (Client Management, for Harbor Lite) was hidden.
--   * tenancy.catalog_restricted() gave a tenant admin the whole catalog unless they
--     were simulating a client, and tenancy.presentation_client_id() gave them the
--     catalog's own names and fields rather than the client's. Simulation was retired (20270130100000): staff enter a
--     client by membership, and every sign-in chooses a client. So a tenant admin in a
--     curated client saw every surface the client was never given, under shared names.
--
-- Now both follow tenancy.current_client_ids(), which already narrows to the entered
-- client (and to a job's client). A tenant admin who entered a client sees that
-- client's experience; they enter a full-catalog client to see the whole product.
-- A tenant admin with no entered client (server code, no session id) keeps the
-- whole catalog, as before.

CREATE OR REPLACE FUNCTION tenancy.surface_caller()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
  v_user UUID := auth.uid();
  v_admin BOOLEAN;
  v_impersonating UUID;
  v_members UUID[];
  v_client UUID;
  v_client_code TEXT;
  v_permissions JSONB;
BEGIN
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;

  v_admin := tenancy.is_tenant_admin();
  v_impersonating := tenancy.active_impersonation_client_id();

  IF v_impersonating IS NOT NULL THEN
    v_client := v_impersonating;
  ELSE
    -- The clients this session acts in: the entered client, else every membership
    -- (narrowed to a job's client under a job). Not the raw membership list.
    SELECT array_agg(DISTINCT ids) INTO v_members FROM tenancy.current_client_ids() AS ids;
    IF cardinality(v_members) = 1 THEN
      v_client := v_members[1];
    END IF;
  END IF;

  IF v_client IS NOT NULL THEN
    SELECT client_code INTO v_client_code FROM tenancy.clients WHERE id = v_client;
  END IF;

  IF v_impersonating IS NOT NULL AND v_admin THEN
    -- Matches tenancy.has_permission: an admin simulating a client holds every permission there.
    SELECT jsonb_agg(permission_code ORDER BY permission_code) INTO v_permissions
    FROM tenancy.permissions;
  ELSIF v_client IS NOT NULL THEN
    SELECT jsonb_agg(DISTINCT p.permission_code) INTO v_permissions
    FROM tenancy.user_roles ur
    JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
    JOIN tenancy.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = v_user AND ur.client_id = v_client;
  ELSE
    -- No single working client. Permissions are the union across the session's clients.
    SELECT jsonb_agg(DISTINCT p.permission_code) INTO v_permissions
    FROM tenancy.user_roles ur
    JOIN tenancy.current_client_ids() AS ids ON ids = ur.client_id
    JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
    JOIN tenancy.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = v_user;
  END IF;

  RETURN jsonb_build_object(
    'clientId', v_client,
    'clientCode', v_client_code,
    'permissions', COALESCE(v_permissions, '[]'::jsonb),
    -- While simulating a client the admin sees what that client sees.
    'isTenantAdmin', v_admin AND v_impersonating IS NULL,
    'impersonating', v_impersonating IS NOT NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenancy.catalog_restricted()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids()) THEN FALSE
    -- A tenant admin working outside any client (server code) sees the whole product.
    -- Once they enter a client, or simulate one, they see that client's experience.
    WHEN tenancy.is_tenant_admin()
         AND tenancy.active_impersonation_client_id() IS NULL
         AND tenancy.session_client_id() IS NULL THEN FALSE
    ELSE NOT EXISTS (
      SELECT 1
      FROM tenancy.clients AS c
      JOIN tenancy.current_client_ids() AS ids ON ids = c.id
      WHERE c.curated_modules = FALSE
    )
  END;
$$;

COMMENT ON FUNCTION tenancy.catalog_restricted() IS
  'TRUE when every client in this session is curated. FALSE when any current client uses the full catalog, and for a tenant admin who has neither entered nor is simulating a client.';

CREATE OR REPLACE FUNCTION tenancy.presentation_client_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
  v_ids UUID[];
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;
  -- Staff outside any client read the catalog's own names. Once they enter or simulate
  -- a client, they read that client's.
  IF tenancy.is_tenant_admin()
     AND tenancy.active_impersonation_client_id() IS NULL
     AND tenancy.session_client_id() IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(c) INTO v_ids FROM tenancy.current_client_ids() AS c;
  IF COALESCE(cardinality(v_ids), 0) = 1 THEN
    RETURN v_ids[1];
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION tenancy.presentation_client_id() IS
  'The one client this session is working in, whose names and hidden fields it reads. NULL for staff who have neither entered nor are simulating a client, and for a session in several clients.';
