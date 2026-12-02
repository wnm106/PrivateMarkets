-- Which of a few given records a set of population conditions selects.
--
-- Global search tags a hit outside the person's view scope ("Outside your
-- scope") and lists the in-scope hits first (docs/VIEW_SCOPES.md). It has a
-- handful of hits, so it asks about those records only, instead of matching
-- every record of the type as public.entity_master_matching does for a list.
--
-- Matching is compliance.entity_matches_condition_set, the one matcher, as of
-- the given dates. Read under the caller's own row security: a record they
-- cannot read is never returned.

CREATE OR REPLACE FUNCTION public.entity_ids_matching(
    p_ids UUID[],
    p_conditions JSONB,
    p_as_of_date DATE DEFAULT NULL,
    p_knowledge_date TIMESTAMPTZ DEFAULT NULL
) RETURNS UUID[]
LANGUAGE plpgsql
STABLE
SET search_path = public, compliance, pg_temp
AS $$
DECLARE
    v_conditions compliance.rule_conditions[] := compliance.condition_rows_from_json(p_conditions);
    v_as_of DATE := COALESCE(p_as_of_date, current_date);
    v_know TIMESTAMPTZ := COALESCE(p_knowledge_date, now());
    v_out UUID[];
BEGIN
    IF cardinality(v_conditions) = 0 THEN
        RAISE EXCEPTION 'entity_ids_matching needs at least one condition.' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(cardinality(p_ids), 0) > 200 THEN
        RAISE EXCEPTION 'entity_ids_matching takes at most 200 records; narrow a list with entity_master_matching.' USING ERRCODE = '22023';
    END IF;
    SELECT COALESCE(array_agg(em.entity_id), ARRAY[]::UUID[]) INTO v_out
    FROM public.entity_master em
    WHERE em.entity_id = ANY (COALESCE(p_ids, ARRAY[]::UUID[]))
      AND compliance.entity_matches_condition_set(em.entity_id, v_conditions, 'BASE', v_as_of, v_know, 'GOLDEN');
    RETURN v_out;
END;
$$;
COMMENT ON FUNCTION public.entity_ids_matching(UUID[], JSONB, DATE, TIMESTAMPTZ) IS
    'Which of up to 200 given records a set of population conditions selects, with the evaluator''s own matcher, under the caller''s row security. For tagging search hits by view scope.';

REVOKE ALL ON FUNCTION public.entity_ids_matching(UUID[], JSONB, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entity_ids_matching(UUID[], JSONB, DATE, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
