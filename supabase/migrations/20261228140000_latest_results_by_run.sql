-- The "latest" reads used to keep the newest row per (rule, fund, group, rank), so a group
-- whose value changed between runs (a label normalised to a code, or a code renamed) surfaced
-- twice: the stale group from the older run and the corrected group from the newer one.
--
-- They now keep the newest RUN per rule and fund, and return every result of that run. A group
-- that was present in an earlier run but is absent from the newest run no longer pulls through.
-- The newest run is the one with the greatest as_of_date, then knowledge_date, then started_at:
-- a run scored for today beats a later re-run of a historical date.

-- ---------------------------------------------------------------------------
-- latest_fund_board_results (no dates): the fund board's own read, SECURITY
-- DEFINER with the access check done once per anchor (20261125100000).
-- ---------------------------------------------------------------------------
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
    latest_run AS (
        SELECT DISTINCT ON (result.rule_id, result.anchor_entity_id)
            result.rule_id,
            result.anchor_entity_id,
            result.run_id
        FROM compliance.rule_evaluation_results AS result
        JOIN compliance.rule_evaluation_runs AS run ON run.id = result.run_id
        WHERE result.rule_id = ANY(p_rule_ids)
          AND result.anchor_entity_id IN (SELECT readable.anchor_entity_id FROM readable)
          AND COALESCE(run.metadata->>'scenario_code', '') = ''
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
    SELECT COALESCE(jsonb_agg(to_jsonb(latest)), '[]'::jsonb)
    FROM latest;
$$;

REVOKE ALL ON FUNCTION compliance.latest_fund_board_results(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.latest_fund_board_results(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION compliance.latest_fund_board_results(uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- latest_results_as_of (dates): the compliance dashboard's read, SECURITY
-- INVOKER, starting from the non-scenario runs (20261126150000).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION compliance.latest_results_as_of(
    p_rule_ids uuid[],
    p_as_of_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    WITH latest_run AS (
        SELECT DISTINCT ON (result.rule_id, result.anchor_entity_id)
            result.rule_id,
            result.anchor_entity_id,
            result.run_id
        FROM compliance.rule_evaluation_results AS result
        JOIN compliance.rule_evaluation_runs AS run ON run.id = result.run_id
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

REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM anon;
GRANT EXECUTE ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
