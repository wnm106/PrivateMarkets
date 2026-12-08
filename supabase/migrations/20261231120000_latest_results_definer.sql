-- The compliance page failed for every signed-in user: "permission denied for
-- function get_anchor_entities".
--
-- 20261228160000_drop_orphaned_results made compliance.latest_results_as_of keep
-- only results whose fund the rule still covers, by asking
-- compliance.get_anchor_entities. latest_results_as_of runs with the caller's
-- rights, and 20261120101000_function_lockdown took get_anchor_entities away from
-- signed-in callers (a helper only other functions call; 04_compliance checks it
-- stays that way). So the read stopped at the first rule.
--
-- latest_results_as_of now runs as its owner and does the access checks itself:
--   - only rules the caller can read (the compliance.rules policy: shared, one of
--     the caller's clients, or an admin who sees all);
--   - only funds get_anchor_entities returns, which for a signed-in caller are
--     the ones that caller can read (tenancy.readable_among), the same rule the
--     results policy applies.
-- Server code (tenancy.is_backend_caller) sees every rule, as before.

CREATE OR REPLACE FUNCTION compliance.latest_results_as_of(
    p_rule_ids uuid[],
    p_as_of_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH visible_rule AS (
        SELECT rule.id
        FROM compliance.rules AS rule
        WHERE rule.id = ANY(p_rule_ids)
          AND (
                tenancy.is_backend_caller()
                OR rule.client_id IS NULL
                OR rule.client_id IN (SELECT tenancy.current_client_ids())
                OR tenancy.schema_admin_sees_all()
          )
    ),
    enrolled AS MATERIALIZED (
        SELECT r.id AS rule_id, a.entity_id
        FROM visible_rule AS r
        CROSS JOIN LATERAL compliance.get_anchor_entities(
            r.id, COALESCE(p_as_of_date, CURRENT_DATE), COALESCE(p_knowledge_date, now())
        ) AS a(entity_id)
    ),
    latest_run AS (
        SELECT DISTINCT ON (result.rule_id, result.anchor_entity_id)
            result.rule_id,
            result.anchor_entity_id,
            result.run_id
        FROM compliance.rule_evaluation_results AS result
        JOIN compliance.rule_evaluation_runs AS run ON run.id = result.run_id
        JOIN enrolled AS en ON en.rule_id = result.rule_id AND en.entity_id = result.anchor_entity_id
        WHERE result.rule_id = ANY(p_rule_ids)
          AND COALESCE(run.metadata->>'scenario_code', '') = ''
          AND (p_as_of_date IS NULL OR result.as_of_date <= p_as_of_date)
          AND (p_knowledge_date IS NULL OR result.knowledge_date <= p_knowledge_date)
        ORDER BY
            result.rule_id,
            result.anchor_entity_id,
            result.as_of_date DESC,
            result.knowledge_date DESC,
            run.started_at DESC,
            run.id DESC
    ),
    latest AS (
        SELECT
            result.id,
            result.run_id,
            result.rule_id,
            result.rule_version_id,
            result.anchor_entity_id,
            result.group_by_value,
            result.as_of_date,
            result.knowledge_date,
            result.source_scope,
            result.numerator_value,
            result.denominator_value,
            result.computed_value,
            result.limit_direction,
            result.soft_limit_value,
            result.hard_limit_value,
            result.status,
            result.breach_amount,
            result.contributing_count,
            result.rank_position,
            result.evaluated_at
        FROM latest_run
        JOIN compliance.rule_evaluation_results AS result
            ON result.rule_id = latest_run.rule_id
           AND result.anchor_entity_id = latest_run.anchor_entity_id
           AND result.run_id = latest_run.run_id
    )
    SELECT COALESCE(jsonb_agg(
        to_jsonb(latest) || jsonb_build_object(
            'anchor_entity_code', entity.entity_code,
            'anchor_entity_name', entity.entity_name,
            'anchor_domain_code', entity.domain_code
        )
    ), '[]'::jsonb)
    FROM latest
    LEFT JOIN entity_instances.master_entities AS entity
        ON entity.id = latest.anchor_entity_id;
$$;

REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
