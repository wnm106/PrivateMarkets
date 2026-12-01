-- A background job runs in its own client, whatever the person behind it has open.
--
-- A job or workflow step acts as the person who owns it: ops.assume_user and
-- the workflow_worker_* checks set that person's claims, and row security then
-- reads tenancy.current_client_ids() and tenancy.active_impersonation_client_id().
-- Both followed the person's live screen. A tenant admin in support mode for
-- one client had every job for another client refused ("no longer belongs to
-- this client"), even a client they are a member of: a member of client A who
-- opened support mode for client B lost their client A morning brief until the
-- support session expired. And a person in two clients could own no job at
-- all, because the job could not tell which client's rows it might read.
--
-- Now the person's claims are set in one place, ops.act_as, which also pins
-- the transaction to the job's client (app.job_client_id, transaction-local,
-- read only under a server session's claims). Under the pin:
--   * current_client_ids() is the person's memberships narrowed to that one
--     client, so a person in several clients owns jobs in each, and every
--     read stays in the job's client;
--   * a support session counts only when it is for that same client, so a
--     tenant admin can still run jobs in the client they are supporting, and
--     a support session elsewhere no longer gets in the way. Support mode
--     still grants nothing once it expires.
-- The pin only narrows what the person can reach. It never widens it.
--
-- tenancy.surface_caller() narrows its union across memberships the same way.
-- Interactive sessions are unchanged: without a server session's claims the
-- pin is ignored.

-- The client a background job is pinned to, or NULL outside a job.
CREATE OR REPLACE FUNCTION tenancy.job_client_id()
RETURNS UUID
LANGUAGE sql STABLE
SET search_path = pg_temp
AS $$
    SELECT CASE
        WHEN NULLIF(current_setting('app.job_client_id', TRUE), '') IS NULL THEN NULL
        WHEN COALESCE(NULLIF(current_setting('request.jwt.claims', TRUE), '')::jsonb ->> 'server_session', '') = 'true'
            THEN current_setting('app.job_client_id', TRUE)::uuid
    END;
$$;

COMMENT ON FUNCTION tenancy.job_client_id() IS
    'The client a background job is pinned to by ops.act_as, for this transaction. NULL in an interactive session.';

-- Act as a person, in one client, for the rest of this transaction.
CREATE OR REPLACE FUNCTION ops.act_as(p_user_id UUID, p_client_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = pg_temp
AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user_id::text, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config(
        'request.jwt.claims',
        jsonb_build_object('sub', p_user_id, 'role', 'authenticated', 'server_session', TRUE)::text,
        TRUE
    );
    PERFORM set_config('app.job_client_id', COALESCE(p_client_id::text, ''), TRUE);
END;
$$;

REVOKE ALL ON FUNCTION ops.act_as(UUID, UUID) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION ops.act_as(UUID, UUID) IS
    'Sets a person''s claims as a server session and pins the transaction to one client. Every job and workflow check that acts as a person goes through it.';

-- As in 20261120100000, a support session counts in a job only for the job's client.
CREATE OR REPLACE FUNCTION tenancy.active_impersonation_client_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT s.client_id
    FROM tenancy.impersonation_sessions s
    WHERE s.admin_user_id = auth.uid()
      AND s.ended_at IS NULL
      AND s.expires_at > NOW()
      AND tenancy.is_tenant_admin()
      AND (tenancy.job_client_id() IS NULL OR s.client_id = tenancy.job_client_id())
    ORDER BY s.started_at DESC
    LIMIT 1;
$$;

-- As in 20261120100000, memberships narrowed to the job's client in a job.
CREATE OR REPLACE FUNCTION tenancy.current_client_ids()
RETURNS SETOF UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_impersonating UUID;
    v_job UUID := tenancy.job_client_id();
BEGIN
    v_impersonating := tenancy.active_impersonation_client_id();

    IF v_impersonating IS NOT NULL THEN
        -- While impersonating, scope strictly to the impersonated client only
        -- (don't leak the admin's own memberships into the simulated view).
        RETURN QUERY SELECT v_impersonating;
    ELSE
        RETURN QUERY
            SELECT cu.client_id
            FROM tenancy.client_users cu
            WHERE cu.user_id = auth.uid()
              AND cu.is_active = TRUE
              AND (v_job IS NULL OR cu.client_id = v_job)
              AND tenancy.profile_is_active()
              AND tenancy.client_session_ok(cu.client_id);
    END IF;
END;
$$;

-- As in 20261118100000, the union across memberships narrowed to the job's client in a job.
CREATE OR REPLACE FUNCTION tenancy.surface_caller()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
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
  v_job UUID := tenancy.job_client_id();
BEGIN
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;

  v_admin := tenancy.is_tenant_admin();
  v_impersonating := tenancy.active_impersonation_client_id();

  IF v_impersonating IS NOT NULL THEN
    v_client := v_impersonating;
  ELSE
    SELECT array_agg(client_id) INTO v_members
    FROM tenancy.client_users
    WHERE user_id = v_user AND is_active = TRUE
      AND (v_job IS NULL OR client_id = v_job);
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
    -- No single working client. Permissions are the union across active memberships.
    SELECT jsonb_agg(DISTINCT p.permission_code) INTO v_permissions
    FROM tenancy.user_roles ur
    JOIN tenancy.client_users cu
      ON cu.client_id = ur.client_id AND cu.user_id = ur.user_id AND cu.is_active = TRUE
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

-- As in 20261114200000, acting through ops.act_as. Under the pin the person is in
-- at most one client, so a person in several clients owns jobs in each.
CREATE OR REPLACE FUNCTION ops.assume_user(p_user_id UUID, p_client_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
BEGIN
    IF p_client_id IS NULL THEN
        RAISE EXCEPTION 'This job needs a client' USING ERRCODE = '22023';
    END IF;
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'This job has no owner to run as. Queue it from a schedule or from the Jobs page.' USING ERRCODE = '22023';
    END IF;

    PERFORM ops.act_as(p_user_id, p_client_id);

    IF NOT (p_client_id IN (SELECT tenancy.current_client_ids())) THEN
        RAISE EXCEPTION 'The person who scheduled this job no longer belongs to this client' USING ERRCODE = '42501';
    END IF;
    IF NOT tenancy.has_permission(p_client_id, 'entity.read') THEN
        RAISE EXCEPTION 'The person who scheduled this job can no longer read this client''s records' USING ERRCODE = '42501';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION ops.assume_user(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- As in 20261120107000, acting through ops.act_as.
CREATE OR REPLACE FUNCTION public.workflow_worker_member(p_user_id UUID, p_client_id UUID, p_permission TEXT)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
BEGIN
    IF p_user_id IS NULL THEN
        RETURN 'This step has no person to run as.';
    END IF;
    PERFORM ops.act_as(p_user_id, p_client_id);

    IF p_client_id IS NULL OR NOT (p_client_id IN (SELECT tenancy.current_client_ids())) THEN
        RETURN 'The person this step runs as no longer belongs to this client.';
    END IF;
    IF NOT tenancy.has_permission(p_client_id, p_permission) THEN
        RETURN 'The person this step runs as does not hold ' || p_permission || ' for this client.';
    END IF;
    RETURN NULL;
END;
$$;

-- As in 20261120107000, acting through ops.act_as.
CREATE OR REPLACE FUNCTION public.workflow_worker_person(p_user_id UUID, p_client_id UUID, p_permissions TEXT[])
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_name TEXT;
    v_permission TEXT;
    v_admin BOOLEAN;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('problem', 'This step has no person behind it. Start the run from the app, or from a schedule someone owns.');
    END IF;
    PERFORM ops.act_as(p_user_id, p_client_id);

    SELECT display_name INTO v_name FROM tenancy.profiles WHERE id = p_user_id AND is_active;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('problem', 'The person behind this step is no longer an active user.');
    END IF;

    v_admin := tenancy.is_tenant_admin();
    IF NOT v_admin THEN
        IF NOT (p_client_id IN (SELECT tenancy.current_client_ids())) THEN
            RETURN jsonb_build_object('problem', 'The person behind this step no longer belongs to this client.');
        END IF;
        FOREACH v_permission IN ARRAY COALESCE(p_permissions, ARRAY[]::TEXT[]) LOOP
            IF NOT tenancy.has_permission(p_client_id, v_permission) THEN
                RETURN jsonb_build_object('problem', 'The person behind this step does not hold ' || v_permission || ' for this client.');
            END IF;
        END LOOP;
    END IF;
    RETURN jsonb_build_object('name', v_name, 'tenantAdmin', v_admin);
END;
$$;

-- As in 20261120107000, acting through ops.act_as.
CREATE OR REPLACE FUNCTION public.workflow_worker_entity_access(p_user_id UUID, p_client_id UUID, p_level TEXT, p_entity_ids UUID[], p_entity_codes TEXT[])
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, entity_instances, pg_temp
AS $$
DECLARE
    v_level TEXT := upper(COALESCE(p_level, 'READ'));
    v_denied INTEGER;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('problem', 'This step has no person behind it.');
    END IF;
    IF v_level NOT IN ('READ', 'WRITE') THEN
        RAISE EXCEPTION 'p_level must be READ or WRITE' USING ERRCODE = '22023';
    END IF;

    PERFORM ops.act_as(p_user_id, p_client_id);

    SELECT count(*) INTO v_denied
    FROM (
        SELECT id AS entity_id FROM unnest(COALESCE(p_entity_ids, ARRAY[]::UUID[])) AS id
        UNION
        SELECT e.id
        FROM entity_instances.master_entities e
        WHERE e.client_id = p_client_id
          AND e.entity_code = ANY (COALESCE(p_entity_codes, ARRAY[]::TEXT[]))
    ) named
    WHERE NOT EXISTS (
            SELECT 1 FROM entity_instances.master_entities e
            WHERE e.id = named.entity_id AND e.client_id = p_client_id
          )
       OR NOT COALESCE(tenancy.has_entity_access(named.entity_id, v_level), FALSE);

    RETURN jsonb_build_object('denied', v_denied);
END;
$$;

NOTIFY pgrst, 'reload schema';
