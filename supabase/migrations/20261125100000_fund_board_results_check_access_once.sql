-- The Thresholds by fund tab failed for a signed-in user with "canceling
-- statement due to statement timeout". latest_fund_board_results read the
-- results table under row security, which calls tenancy.has_entity_access for
-- every row it scans: about 12,000 rows, 12 seconds, for 38 distinct funds.
-- The service role skips row security, so it took 0.05s there.
--
-- The function now finds the distinct anchors, checks access once for each,
-- and reads only those anchors' rows. It is SECURITY DEFINER so the read is
-- not repeated per row. The check mirrors the policies on the table: entity
-- READ access, or a tenant admin (the "writable" policy is FOR ALL, so it
-- also grants SELECT). A backend caller sees everything as before. Output is
-- unchanged.

CREATE OR REPLACE FUNCTION compliance.latest_fund_board_results(p_rule_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH anchors AS MATERIALIZED (
        SELECT DISTINCT result.anchor_entity_id
        FROM compliance.rule_evaluation_results AS result
        WHERE result.rule_id = ANY(p_rule_ids)
    ),
    readable AS MATERIALIZED (
        SELECT anchors.anchor_entity_id
        FROM anchors
        WHERE tenancy.is_backend_caller()
           OR tenancy.is_tenant_admin()
           OR tenancy.has_entity_access(anchors.anchor_entity_id, 'READ')
    ),
    scenario_runs AS (
        SELECT run.id
        FROM compliance.rule_evaluation_runs AS run
        WHERE run.rule_id = ANY(p_rule_ids)
          AND COALESCE(run.metadata->>'scenario_code', '') <> ''
    ),
    latest AS (
        SELECT DISTINCT ON (
            result.rule_id,
            result.anchor_entity_id,
            COALESCE(result.group_by_value, ''),
            result.rank_position
        )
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
        FROM compliance.rule_evaluation_results AS result
        WHERE result.rule_id = ANY(p_rule_ids)
          AND result.anchor_entity_id IN (SELECT readable.anchor_entity_id FROM readable)
          AND NOT EXISTS (
              SELECT 1
              FROM scenario_runs
              WHERE scenario_runs.id = result.run_id
          )
        ORDER BY
            result.rule_id,
            result.anchor_entity_id,
            COALESCE(result.group_by_value, ''),
            result.rank_position,
            result.evaluated_at DESC,
            result.id DESC
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(latest)), '[]'::jsonb)
    FROM latest;
$$;

REVOKE ALL ON FUNCTION compliance.latest_fund_board_results(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.latest_fund_board_results(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION compliance.latest_fund_board_results(uuid[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
