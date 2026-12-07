-- Drop results for funds a rule no longer covers. A fund de-enrolled after its last
-- run (its threshold set to not applies, or removed from scope) keeps its old result, and
-- the stale indicator would flag it forever. The latest read now keeps only the results
-- whose anchor the rule still covers, from the newest run that scored it.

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
    WITH enrolled AS (
        SELECT r.id AS rule_id, a.entity_id
        FROM unnest(p_rule_ids) AS r(id)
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

REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM anon;
GRANT EXECUTE ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
