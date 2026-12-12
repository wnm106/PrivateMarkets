-- A page's records, links and values for many ids in one call each (docs/PERFORMANCE_TESTS.md, page budgets).
--
-- Why: PostgREST takes ids in the request's address and returns at most 1,000 rows,
-- so the surface stores (fund-surface.ts) read 100 ids at a time, one batch after
-- another, and values 40 records at a time. The Operations book reads about 2,400
-- records: some 25 calls for their names, about 10 for each link from positions, and
-- some 60 for their values, each a round trip and a Worker subrequest. On hosted
-- (2026-12-08) one call for all of their values reads in 0.25 s.
--
-- What they are: the same reads, gathered into one JSON array, so neither the row cap
-- nor the address length applies (ids go in the request body). SECURITY INVOKER over
-- the same security-invoker views and reader, so the caller's row security applies
-- exactly as before. Only the columns the app reads are returned.

CREATE OR REPLACE FUNCTION public.entity_rows_json(p_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', me.id, 'entity_code', me.entity_code, 'entity_name', me.entity_name,
               'domain_code', me.domain_code, 'client_id', me.client_id) ORDER BY me.id), '[]'::jsonb)
    FROM public.master_entities me
    WHERE me.id = ANY (p_ids);
$$;

COMMENT ON FUNCTION public.entity_rows_json(uuid[]) IS
    'The records with these ids the caller can read (id, code, name, entity type, client), as one JSON array: loadEntities() in one call.';

-- Every version of the links of one relationship type from or to these records, known
-- or not: the caller filters to those in force, as links() always has.
CREATE OR REPLACE FUNCTION public.relationship_rows_json(p_relationship_code text, p_column text, p_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rows jsonb;
BEGIN
    IF p_column = 'parent_entity_id' THEN
        SELECT jsonb_agg(jsonb_build_object(
                   'parent_entity_id', r.parent_entity_id, 'child_entity_id', r.child_entity_id,
                   'valid_from', r.valid_from, 'valid_to', r.valid_to,
                   'system_from', r.system_from, 'system_to', r.system_to) ORDER BY r.id)
        INTO v_rows
        FROM public.entity_relationships r
        WHERE r.relationship_code = p_relationship_code AND r.parent_entity_id = ANY (p_ids);
    ELSIF p_column = 'child_entity_id' THEN
        SELECT jsonb_agg(jsonb_build_object(
                   'parent_entity_id', r.parent_entity_id, 'child_entity_id', r.child_entity_id,
                   'valid_from', r.valid_from, 'valid_to', r.valid_to,
                   'system_from', r.system_from, 'system_to', r.system_to) ORDER BY r.id)
        INTO v_rows
        FROM public.entity_relationships r
        WHERE r.relationship_code = p_relationship_code AND r.child_entity_id = ANY (p_ids);
    ELSE
        RAISE EXCEPTION 'relationship_rows_json: p_column must be parent_entity_id or child_entity_id, not %', p_column;
    END IF;
    RETURN COALESCE(v_rows, '[]'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.relationship_rows_json(text, text, uuid[]) IS
    'Every version of the links of one relationship type whose parent (or child) is one of these records, as one JSON array: links() in one call.';

REVOKE ALL ON FUNCTION public.entity_rows_json(uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.relationship_rows_json(text, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entity_rows_json(uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.relationship_rows_json(text, text, uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION golden_master.winning_attribute_values_json(
    p_entity_ids uuid[],
    p_attribute_ids uuid[],
    p_as_of date,
    p_knowledge timestamptz,
    p_require_text boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = golden_master, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'entity_id', w.entity_id,
               'attribute_id', w.attribute_id,
               'golden_value', w.golden_value,
               'golden_value_numeric', w.golden_value_numeric,
               'valid_from', w.valid_from,
               'valid_to', w.valid_to)), '[]'::jsonb)
    FROM golden_master.winning_attribute_values(p_entity_ids, p_attribute_ids, p_as_of, p_knowledge, p_require_text) AS w;
$$;

COMMENT ON FUNCTION golden_master.winning_attribute_values_json(uuid[], uuid[], date, timestamptz, boolean) IS
    'winning_attribute_values() as one JSON array (entity_id, attribute_id, golden_value, golden_value_numeric, valid_from, valid_to), so a page reads many records in one call, past the PostgREST row cap.';

REVOKE ALL ON FUNCTION golden_master.winning_attribute_values_json(uuid[], uuid[], date, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.winning_attribute_values_json(uuid[], uuid[], date, timestamptz, boolean) TO authenticated, service_role;
