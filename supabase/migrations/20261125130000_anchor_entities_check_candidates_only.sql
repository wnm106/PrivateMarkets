-- The deal's Allocation tab timed out ("canceling statement due to statement
-- timeout"). compliance.deal_capacity_observations evaluates every rule for
-- every fund the deal could go to, twice, and each evaluation asks
-- compliance.get_anchor_entities which funds it covers. For a signed-in caller
-- that call listed every record the caller can read (tenancy.readable_entity_ids,
-- about 9,500 rows, 20ms) to test a few dozen fund candidates against it. That
-- was 45% of the call: 1.0s of 2.2s for 4 funds, so 41 funds ran past the
-- 20s cap the function sets.
--
-- tenancy.readable_among answers the same question for a given list of ids, and
-- get_anchor_entities now asks it only about its candidates. The access rule is
-- the one readable_entity_ids applies; an id it does not return is not readable.

CREATE OR REPLACE FUNCTION tenancy.readable_among(p_ids uuid[])
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'tenancy', 'entity_instances', 'pg_temp'
AS $function$
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM tenancy.entity_grants) THEN
    RETURN QUERY
      SELECT me.id
      FROM entity_instances.master_entities me
      WHERE me.id = ANY (p_ids)
        AND me.client_id IN (
          SELECT c FROM tenancy.current_client_ids() c
          WHERE tenancy.has_permission(c, 'entity.read')
             OR (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c)
        );
    RETURN;
  END IF;

  RETURN QUERY
    SELECT me.id
    FROM entity_instances.master_entities me
    WHERE me.id = ANY (p_ids)
      AND tenancy.has_entity_access(me.id, 'READ');
END;
$function$;

COMMENT ON FUNCTION tenancy.readable_among(uuid[]) IS
    'The ids in the list that the caller can read. The same rule as tenancy.readable_entity_ids, without listing every readable record.';
REVOKE ALL ON FUNCTION tenancy.readable_among(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.readable_among(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION compliance.get_anchor_entities(p_rule_id uuid, p_as_of_date date, p_knowledge_date timestamp with time zone)
 RETURNS TABLE(entity_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'compliance', 'entity_instances', 'tenancy', 'pg_temp'
AS $$
#variable_conflict use_column
DECLARE
    v_rule compliance.rules;
    v_backend BOOLEAN := tenancy.is_backend_caller();
BEGIN
    SELECT * INTO v_rule FROM compliance.rules WHERE id = p_rule_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH include_direct AS (
        SELECT sa.entity_id
        FROM compliance.rule_scope_assignments sa
        WHERE sa.rule_id = p_rule_id AND sa.scope_type = 'INCLUDE'
    ),
    include_cascaded AS (
        SELECT d.entity_id
        FROM compliance.rule_scope_assignments sa
        CROSS JOIN LATERAL compliance.descendants_of(sa.entity_id, p_as_of_date, p_knowledge_date) d
        WHERE sa.rule_id = p_rule_id AND sa.scope_type = 'INCLUDE' AND sa.include_children = TRUE
    ),
    exclude_direct AS (
        SELECT sa.entity_id
        FROM compliance.rule_scope_assignments sa
        WHERE sa.rule_id = p_rule_id AND sa.scope_type = 'EXCLUDE'
    ),
    exclude_cascaded AS (
        SELECT d.entity_id
        FROM compliance.rule_scope_assignments sa
        CROSS JOIN LATERAL compliance.descendants_of(sa.entity_id, p_as_of_date, p_knowledge_date) d
        WHERE sa.rule_id = p_rule_id AND sa.scope_type = 'EXCLUDE' AND sa.include_children = TRUE
    ),
    scoped AS MATERIALIZED (
        SELECT me.id AS entity_id
        FROM entity_instances.master_entities me
        WHERE me.domain_code = v_rule.anchor_domain_code
          AND me.is_active = TRUE
          AND (
                v_rule.applies_to_all = TRUE
                OR me.id IN (SELECT entity_id FROM include_direct)
                OR me.id IN (SELECT entity_id FROM include_cascaded)
          )
    ),
    candidate AS (
        -- A signed-in caller's run covers only the funds that caller can read.
        SELECT s.entity_id
        FROM scoped s
        WHERE v_backend
           OR s.entity_id IN (SELECT tenancy.readable_among(ARRAY(SELECT x.entity_id FROM scoped x)))
    )
    SELECT c.entity_id
    FROM candidate c
    WHERE c.entity_id NOT IN (SELECT entity_id FROM exclude_direct)
      AND c.entity_id NOT IN (SELECT entity_id FROM exclude_cascaded);
END;
$$;
