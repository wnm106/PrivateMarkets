-- The diversity score came out two ways from run to run when an obligor group held equal par in two
-- industries: the industry it counted in was whichever row came first. The tie now goes to the first
-- industry code, so the same book always scores the same. Only that ORDER BY changes; the rest of
-- compliance.clo_diversity_rows is as 20261129140000_clo_diversity_term left it.

CREATE OR REPLACE FUNCTION compliance.clo_diversity_rows(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR,
    p_ids UUID[] DEFAULT NULL
) RETURNS TABLE (industry TEXT, obligors INTEGER, par NUMERIC, units NUMERIC, score NUMERIC)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_ids UUID[];
    v_weight_attr TEXT := COALESCE(NULLIF(p_term ->> 'weight_attribute', ''), 'FUNDED_PAR_AMOUNT');
    v_industry_attr TEXT := COALESCE(NULLIF(p_term ->> 'attribute', ''), 'MOODYS_INDUSTRY_CODE');
    v_group_attr TEXT := COALESCE(NULLIF(p_term ->> 'group_attribute', ''), 'OBLIGOR_GROUP_ID');
    v_table TEXT := COALESCE(NULLIF(p_term ->> 'table_list', ''), 'MOODYS_DIVERSITY_TABLE');
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := COALESCE(p_ids, compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code));
    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH holdings AS (
        SELECT g.entity_id AS holding, g.val AS par
        FROM compliance.get_numeric_values(v_ids, v_weight_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g
        WHERE g.val > 0
    ), placed AS (
        -- The obligor each holding is a claim on, and its group and industry.
        SELECT h.holding, h.par, o.obligor
        FROM holdings h
        LEFT JOIN LATERAL (
            SELECT CASE
                WHEN jsonb_typeof(p_term -> 'value_path') = 'array' AND jsonb_array_length(p_term -> 'value_path') > 0
                THEN (compliance.walk_path_flexible(ARRAY[h.holding], p_term -> 'value_path', p_as_of_date, p_knowledge_date))[1]
                ELSE h.holding
            END AS obligor
        ) o ON TRUE
    ), keyed AS (
        SELECT p.par,
               COALESCE(NULLIF(btrim(compliance.get_text_value(p.obligor, v_group_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source)), ''),
                        p.obligor::TEXT, p.holding::TEXT) AS obligor_key,
               NULLIF(btrim(compliance.get_text_value(p.obligor, v_industry_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source)), '') AS industry
        FROM placed p
    ), by_obligor AS (
        -- An obligor group in more than one industry is counted in the industry of most of its par;
        -- on a tie, the first industry code, so the score is the same on every run.
        SELECT k.obligor_key, SUM(k.par) AS par,
               (array_agg(k.industry ORDER BY k.industry IS NULL, k.par DESC, k.industry))[1] AS industry
        FROM keyed k
        GROUP BY k.obligor_key
    ), average AS (
        SELECT SUM(b.par) / NULLIF(COUNT(*), 0) AS par FROM by_obligor b
    ), by_industry AS (
        SELECT b.industry, COUNT(*)::INTEGER AS obligors, SUM(b.par) AS par,
               SUM(LEAST(1, b.par / NULLIF(a.par, 0))) AS units
        FROM by_obligor b CROSS JOIN average a
        GROUP BY b.industry
    ), diversity_table AS (
        SELECT (v.metadata ->> 'units')::NUMERIC AS u, (v.metadata ->> 'score')::NUMERIC AS s
        FROM metadata_register.reference_lists l
        JOIN metadata_register.reference_list_values v ON v.list_id = l.id
        WHERE l.list_code = v_table
          AND v.metadata ? 'units' AND v.metadata ? 'score'
    )
    SELECT i.industry, i.obligors, i.par, i.units,
           CASE
               WHEN i.industry IS NULL OR NOT EXISTS (SELECT 1 FROM diversity_table) THEN 0::NUMERIC
               -- Above the table's last row the last score holds.
               WHEN i.units >= (SELECT MAX(t.u) FROM diversity_table t)
                   THEN (SELECT t.s FROM diversity_table t ORDER BY t.u DESC LIMIT 1)
               ELSE (
                   -- Linear between the rows on either side.
                   SELECT lo.s + CASE WHEN hi.u = lo.u THEN 0 ELSE (i.units - lo.u) / (hi.u - lo.u) * (hi.s - lo.s) END
                   FROM (SELECT t.u, t.s FROM diversity_table t WHERE t.u <= i.units ORDER BY t.u DESC LIMIT 1) lo,
                        (SELECT t.u, t.s FROM diversity_table t WHERE t.u >= i.units ORDER BY t.u ASC LIMIT 1) hi
               )
           END
    FROM by_industry i;
END;
$$;

COMMENT ON FUNCTION compliance.clo_diversity_rows(UUID, JSONB, DATE, TIMESTAMPTZ, VARCHAR, VARCHAR, UUID[]) IS
    'Moody''s diversity score by industry for the holdings a term selects: par by obligor group, units of min(1, par / average obligor par), each industry''s units through the diversity table. The score is the sum of the rows. The one interpreter of the score: the DIVERSITY term kind and the breakdown both read it.';

NOTIFY pgrst, 'reload schema';
