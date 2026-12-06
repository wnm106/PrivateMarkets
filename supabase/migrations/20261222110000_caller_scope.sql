-- Decide who the caller is once per transaction (docs/SCALING.md 3.2).
--
-- Why: the value, record and link read policies each work out who the caller is
-- (current_client_ids, entity_open_client_ids, entity_grant_client_ids,
-- current_client_low, current_client_high, hidden_attribute_ids) once per
-- statement. golden_numeric reads one value per statement, so a figure that reads
-- 300 values pays for the caller 300 times: most of its 7 to 8 ms a call. On
-- hosted the identity functions cost about as much time as the figures they guard.
--
-- What changes: tenancy.caller_scope() works the answer out once and keeps it for
-- the rest of the transaction in a transaction-local setting (tenancy.scope),
-- stored after a key made of everything the answer depends on in the request:
-- request.jwt.claims, request.jwt.claim.sub, app.job_client_id and
-- request.headers. A later call with the same key reads the setting. A change of
-- claims (ops.act_as or ops.assume_user in a job), a new transaction, or a write
-- to any table the answer reads (tenancy.caller_scope_reset, a statement trigger)
-- works it out again. The answer is computed by the same functions as before, so
-- nothing about who may read what changes; only how often it is worked out.
--
-- The value, record and link read policies read caller_scope() in place of the
-- six functions. Their logic is otherwise unchanged.
--
-- Safety:
--   * Only tenancy.caller_scope and tenancy.caller_scope_reset set a tenancy.*
--     setting; npm run guard:db fails on any other function that does.
--   * A signed-in caller cannot set it: PostgREST sets only request.* settings,
--     and no exposed function passes caller input to set_config.
--   * A key that does not match is ignored, so a stale or copied value is never
--     trusted. The setting is local, so it ends with the transaction.
--   * Within one transaction the answer reflects the data as the first statement
--     saw it, unless a write here resets it. Another session's change to a
--     membership or permission takes effect from the caller's next transaction
--     (the next request), which is how a request already behaved for any single
--     statement.

CREATE TYPE tenancy.caller_scope_row AS (
    client_ids           UUID[],
    open_client_ids      UUID[],
    grant_client_ids     UUID[],
    client_low           UUID,
    client_high          UUID,
    hidden_attribute_ids UUID[],
    has_mfa              BOOLEAN
);

COMMENT ON TYPE tenancy.caller_scope_row IS
    'Who the caller is, worked out once per transaction by tenancy.caller_scope() (docs/SCALING.md 3.2).';

CREATE OR REPLACE FUNCTION tenancy.caller_scope()
RETURNS tenancy.caller_scope_row
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_key TEXT := md5(concat_ws(E'\x1f',
        current_setting('request.jwt.claims', TRUE),
        current_setting('request.jwt.claim.sub', TRUE),
        current_setting('app.job_client_id', TRUE),
        current_setting('request.headers', TRUE)));
    v_kept TEXT := current_setting('tenancy.scope', TRUE);
    v_scope tenancy.caller_scope_row;
BEGIN
    -- The setting is '<key>|<answer>'. An answer kept under another key is ignored.
    IF left(v_kept, 33) = v_key || '|' THEN
        RETURN substr(v_kept, 34)::tenancy.caller_scope_row;
    END IF;

    v_scope.client_ids := COALESCE(ARRAY(SELECT c FROM tenancy.current_client_ids() AS c ORDER BY c), '{}');
    v_scope.open_client_ids := COALESCE(ARRAY(SELECT c FROM tenancy.entity_open_client_ids() AS c ORDER BY c), '{}');
    v_scope.grant_client_ids := COALESCE(ARRAY(SELECT c FROM tenancy.entity_grant_client_ids() AS c ORDER BY c), '{}');
    v_scope.client_low := v_scope.client_ids[1];
    v_scope.client_high := v_scope.client_ids[cardinality(v_scope.client_ids)];
    v_scope.hidden_attribute_ids := COALESCE(golden_master.hidden_attribute_ids(), '{}');
    v_scope.has_mfa := COALESCE(tenancy.session_has_mfa(), FALSE);

    PERFORM set_config('tenancy.scope', v_key || '|' || v_scope::TEXT, TRUE);
    RETURN v_scope;
END;
$$;

COMMENT ON FUNCTION tenancy.caller_scope() IS
    'Who the caller is (clients, open and grant clients, the client range, hidden attributes, MFA), worked out once per transaction and kept in tenancy.scope. See docs/SCALING.md 3.2.';

REVOKE ALL ON FUNCTION tenancy.caller_scope() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.caller_scope() TO authenticated, service_role;

-- A write to anything the answer reads makes the next call work it out again.
CREATE OR REPLACE FUNCTION tenancy.caller_scope_reset()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    PERFORM set_config('tenancy.scope', '', TRUE);
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION tenancy.caller_scope_reset() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    v_table TEXT;
BEGIN
    FOREACH v_table IN ARRAY ARRAY[
        'tenancy.clients',
        'tenancy.client_users',
        'tenancy.profiles',
        'tenancy.client_auth_requirements',
        'tenancy.roles',
        'tenancy.user_roles',
        'tenancy.role_permissions',
        'tenancy.permissions',
        'tenancy.entity_grants',
        'tenancy.impersonation_sessions',
        'tenancy.session_clients',
        'tenancy.support_agent_accounts',
        'ops.workflow_service_accounts',
        'metadata_register.attribute_register'
    ] LOOP
        EXECUTE format(
            'CREATE TRIGGER trg_caller_scope_reset AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s '
            'FOR EACH STATEMENT EXECUTE FUNCTION tenancy.caller_scope_reset()', v_table);
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Values
-- ---------------------------------------------------------------------------
ALTER POLICY "Golden master readable per entity access" ON golden_master.entity_attribute_values
  USING (
    client_id = ANY ((SELECT (tenancy.caller_scope()).client_ids)::uuid[])
    AND (
         client_id = ANY ((SELECT (tenancy.caller_scope()).open_client_ids)::uuid[])
      OR (client_id = ANY ((SELECT (tenancy.caller_scope()).grant_client_ids)::uuid[])
          AND tenancy.has_entity_access(entity_id, 'READ'))
    )
    -- The client range lets the planner skip other clients' partitions.
    AND client_id >= (SELECT (tenancy.caller_scope()).client_low)
    AND client_id <= (SELECT (tenancy.caller_scope()).client_high)
  );

ALTER POLICY "Restricted values need their permission" ON golden_master.entity_attribute_values
  USING (
    attribute_id <> ALL ((SELECT (tenancy.caller_scope()).hidden_attribute_ids)::uuid[])
    OR golden_master.restricted_value_readable(client_id, attribute_id)
  )
  WITH CHECK (
    attribute_id <> ALL ((SELECT (tenancy.caller_scope()).hidden_attribute_ids)::uuid[])
    OR golden_master.restricted_value_readable(client_id, attribute_id)
  );

-- ---------------------------------------------------------------------------
-- Records
-- ---------------------------------------------------------------------------
ALTER POLICY "Master entities readable per tenant/ACL" ON entity_instances.master_entities
  USING (
    (
      client_id = ANY ((SELECT (tenancy.caller_scope()).client_ids)::uuid[])
      AND (
           client_id = ANY ((SELECT (tenancy.caller_scope()).open_client_ids)::uuid[])
        OR (client_id = ANY ((SELECT (tenancy.caller_scope()).grant_client_ids)::uuid[])
            AND tenancy.has_entity_access(id, 'READ'))
      )
    )
    OR (
      client_id IN (
        SELECT c.c
        FROM unnest((SELECT (tenancy.caller_scope()).client_ids)) AS c(c)
        WHERE tenancy.has_permission(c.c, 'entity.read')
           OR (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c.c)
      )
      AND NOT tenancy.is_entity_restricted(id)
    )
  );

ALTER POLICY master_entities_module_select ON entity_instances.master_entities
  USING (
    (NOT (SELECT tenancy.catalog_restricted()))
    OR domain_code::text IN (SELECT tenancy.enabled_grant_codes('domain'))
    OR domain_code::text IN (
      SELECT dt.domain_code
      FROM metadata_register.domain_types dt
      WHERE dt.client_id IS NOT NULL
        AND dt.client_id = ANY ((SELECT (tenancy.caller_scope()).client_ids)::uuid[])
    )
  );

-- ---------------------------------------------------------------------------
-- Links: the policy reads relationship_endpoint_ids, which now takes the
-- caller's clients from caller_scope(). Its logic is otherwise unchanged.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION tenancy.relationship_endpoint_ids(p_level text DEFAULT 'READ'::text)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'tenancy', 'entity_instances', 'pg_temp'
AS $function$
BEGIN
    IF EXISTS (SELECT 1 FROM tenancy.entity_grants) THEN
        RETURN QUERY
            SELECT me.id
            FROM entity_instances.master_entities me
            WHERE tenancy.has_entity_access(me.id, p_level);
        RETURN;
    END IF;

    -- No record is restricted, so has_entity_access turns on the client alone:
    -- membership, then support mode, access management, or the permission.
    RETURN QUERY
        SELECT me.id
        FROM entity_instances.master_entities me
        WHERE me.client_id IN (
            SELECT c FROM unnest((tenancy.caller_scope()).client_ids) AS c
            WHERE (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c)
               OR tenancy.has_permission(c, 'entity_access.manage')
               OR tenancy.has_permission(c, CASE WHEN p_level = 'WRITE' THEN 'entity.write' ELSE 'entity.read' END)
        );
END;
$function$;
