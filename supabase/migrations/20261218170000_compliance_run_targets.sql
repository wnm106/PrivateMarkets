-- A compliance run can be aimed at some entity types, and at some records of them.
--
-- The compliance page runs one type's rules, and a deal's allocation touches only the
-- funds that hold it. Until now a queued run scored every anchor of every rule it was
-- given: all funds, and every other entity type. That writes results nobody changed.
--
-- compliance.evaluate_rule already scores only the anchors named in the
-- compliance.anchor_ids setting (evaluate_rules_for_funds sets it). This adds one
-- entry point for a queued run: it names the client a rule belongs to and, optionally,
-- the exact anchors to score. With no anchors it scores every anchor the caller can
-- see, exactly as evaluate_rule_for_client does. The worker passes the run's entity
-- types as a filter on which rules run, and its entity ids as p_anchor_ids.

CREATE OR REPLACE FUNCTION compliance.evaluate_rule_scoped(
    p_rule_code character varying,
    p_as_of_date date,
    p_knowledge_date timestamp with time zone DEFAULT now(),
    p_client_id uuid DEFAULT NULL,
    p_anchor_ids uuid[] DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_run uuid;
    v_prev_ids text := current_setting('compliance.anchor_ids', TRUE);
    v_prev_client text := current_setting('compliance.client_id', TRUE);
BEGIN
    IF p_client_id IS NOT NULL THEN
        PERFORM set_config('compliance.client_id', p_client_id::text, TRUE);
    END IF;
    -- Empty means every anchor; a set means only those. evaluate_rule reads it.
    PERFORM set_config(
        'compliance.anchor_ids',
        CASE WHEN p_anchor_ids IS NOT NULL AND cardinality(p_anchor_ids) > 0 THEN p_anchor_ids::text ELSE '' END,
        TRUE
    );
    BEGIN
        v_run := compliance.evaluate_rule(p_rule_code, p_as_of_date, p_knowledge_date);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('compliance.anchor_ids', COALESCE(v_prev_ids, ''), TRUE);
        PERFORM set_config('compliance.client_id', COALESCE(v_prev_client, ''), TRUE);
        RAISE;
    END;
    PERFORM set_config('compliance.anchor_ids', COALESCE(v_prev_ids, ''), TRUE);
    PERFORM set_config('compliance.client_id', COALESCE(v_prev_client, ''), TRUE);
    RETURN v_run;
END;
$$;

COMMENT ON FUNCTION compliance.evaluate_rule_scoped(character varying, date, timestamp with time zone, uuid, uuid[]) IS
    'Runs one rule for the rule''s client, scoring only p_anchor_ids when given and every visible anchor otherwise. A queued compliance run names the entity types and records to score; this passes them to evaluate_rule. Not for signed-in callers.';

-- Server code only: it can name any client. The worker runs as the service role.
REVOKE ALL ON FUNCTION compliance.evaluate_rule_scoped(character varying, date, timestamp with time zone, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION compliance.evaluate_rule_scoped(character varying, date, timestamp with time zone, uuid, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
