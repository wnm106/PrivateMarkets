-- The compliance dashboard timed out (statement timeout) once deal scoring had
-- kept tens of thousands of scenario results. latest_results_as_of read every
-- result of the dashboard's rules and then dropped the scenario ones.
--
-- It now starts from the runs that are not scenarios (a few hundred) and
-- reads only their results through idx_compliance_results_run. A result's
-- run_id is never null and its run scores the same rule, so the rows returned
-- are the same.

CREATE INDEX IF NOT EXISTS idx_compliance_runs_book_rule
    ON compliance.rule_evaluation_runs (rule_id)
    WHERE COALESCE(metadata->>'scenario_code', '') = '';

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
    WITH book_runs AS (
        SELECT run.id
        FROM compliance.rule_evaluation_runs AS run
        WHERE run.rule_id = ANY(p_rule_ids)
          AND COALESCE(run.metadata->>'scenario_code', '') = ''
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
        FROM book_runs
        JOIN compliance.rule_evaluation_results AS result
            ON result.run_id = book_runs.id
        WHERE result.rule_id = ANY(p_rule_ids)
          AND (p_as_of_date IS NULL OR result.as_of_date <= p_as_of_date)
          AND (p_knowledge_date IS NULL OR result.knowledge_date <= p_knowledge_date)
        ORDER BY
            result.rule_id,
            result.anchor_entity_id,
            COALESCE(result.group_by_value, ''),
            result.rank_position,
            result.as_of_date DESC,
            result.evaluated_at DESC,
            result.id DESC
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

COMMENT ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) IS
    'Newest non-scenario evaluation row for each rule, entity, group and rank at an as-of date and knowledge instant, with the scored entity''s code, name and type. Reads only the results of runs that are not scenarios. The compliance dashboard reads this.';

REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) FROM anon;
GRANT EXECUTE ON FUNCTION compliance.latest_results_as_of(uuid[], date, timestamptz) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
