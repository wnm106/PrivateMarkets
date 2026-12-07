-- The attributes a rule reads, so a screen can say how stale its results are and a
-- watch can re-run only the rules a change touches. Everything here comes from the
-- rule's own definition (version, measure lines, conditions), never from a hand list.
--
--   compliance.rule_referenced_attributes  the attribute codes one rule references
--   compliance.rule_stale_watermarks        the latest write (created_at) across those
--                                           attributes' values for one client, per rule

CREATE OR REPLACE FUNCTION compliance.rule_referenced_attributes(p_rule_id uuid)
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH terms AS (
        SELECT t.term
        FROM compliance.rule_versions AS rv
        CROSS JOIN LATERAL jsonb_array_elements(
            compliance.measure_line_terms(rv.id, 'NUMERATOR')
            || compliance.measure_line_terms(rv.id, 'DENOMINATOR')
        ) AS t(term)
        WHERE rv.rule_id = p_rule_id
    ),
    filter_attrs AS (
        SELECT f ->> 'attribute' AS attr FROM terms, jsonb_array_elements(COALESCE(term -> 'where', '[]'::jsonb)) AS f
        UNION ALL
        SELECT f ->> 'value_attribute' FROM terms, jsonb_array_elements(COALESCE(term -> 'where', '[]'::jsonb)) AS f
        UNION ALL
        SELECT f ->> 'attribute' FROM terms, jsonb_array_elements(COALESCE(term -> 'total_where', '[]'::jsonb)) AS f
        UNION ALL
        SELECT f ->> 'value_attribute' FROM terms, jsonb_array_elements(COALESCE(term -> 'total_where', '[]'::jsonb)) AS f
    ),
    all_attrs AS (
        SELECT rv.group_by_attribute_code AS attr FROM compliance.rule_versions AS rv WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT rv.numerator_attribute_code FROM compliance.rule_versions AS rv WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT rv.denominator_attribute_code FROM compliance.rule_versions AS rv WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT rv.hard_limit_attribute_code FROM compliance.rule_versions AS rv WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT c.attribute_code
        FROM compliance.rule_versions AS rv
        JOIN compliance.rule_conditions AS c ON c.rule_version_id = rv.id
        WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT c.compare_attribute_code
        FROM compliance.rule_versions AS rv
        JOIN compliance.rule_conditions AS c ON c.rule_version_id = rv.id
        WHERE rv.rule_id = p_rule_id
        UNION ALL
        SELECT term ->> 'attribute' FROM terms
        UNION ALL
        SELECT term ->> 'weight_attribute' FROM terms
        UNION ALL
        SELECT term ->> 'price_attribute' FROM terms
        UNION ALL
        SELECT term -> 'pct_term' ->> 'attribute' FROM terms
        UNION ALL
        SELECT attr FROM filter_attrs
    )
    SELECT DISTINCT attr
    FROM all_attrs
    WHERE attr IS NOT NULL AND btrim(attr) <> '';
$$;

COMMENT ON FUNCTION compliance.rule_referenced_attributes(uuid) IS
    'The attribute codes one rule reads: its group and limit attributes, every measure line''s own, weight, price and pct attributes and the attributes its WHERE and TOTAL filters test, and its population conditions. For the staleness watermark and the compliance watch.';

-- The latest write across one client's values of each rule's referenced attributes.
-- Used to flag a result stale when the data changed after the run that produced it.
CREATE OR REPLACE FUNCTION compliance.rule_stale_watermarks(p_rule_ids uuid[], p_client_id uuid)
RETURNS TABLE(rule_id uuid, latest_change timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH rule_attrs AS (
        SELECT r.id AS rule_id, ra.attr
        FROM unnest(p_rule_ids) AS r(id)
        CROSS JOIN LATERAL compliance.rule_referenced_attributes(r.id) AS ra(attr)
    ),
    latest AS (
        SELECT ra.rule_id, max(v.created_at) AS latest_change
        FROM rule_attrs AS ra
        JOIN metadata_register.attribute_register AS a ON a.attribute_code = ra.attr
        JOIN golden_master.entity_attribute_values AS v ON v.attribute_id = a.id
        WHERE v.client_id = p_client_id
        GROUP BY ra.rule_id
    )
    SELECT latest.rule_id, latest.latest_change FROM latest;
$$;

COMMENT ON FUNCTION compliance.rule_stale_watermarks(uuid[], uuid) IS
    'For each rule, the latest created_at of any value of the attributes it references, for one client. A result scored before that instant is stale.';

REVOKE ALL ON FUNCTION compliance.rule_referenced_attributes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.rule_referenced_attributes(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION compliance.rule_stale_watermarks(uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.rule_stale_watermarks(uuid[], uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
