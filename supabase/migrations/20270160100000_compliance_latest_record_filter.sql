-- A measure line can read the latest record on or before the As Of date.
--
-- Why: the RIC and BDC quarter-end tests (asset coverage, qualifying assets,
-- RIC qualifying income, the RIC 50% basket and the RIC largest issuer) are
-- scored for a fund from the BDC's filed quarters (BDC_QUARTER, a child of the
-- fund through BDCQ_FUND). A fund has many quarters; each test reads the one
-- whose quarter end is the latest on or before the As Of date. A line's
-- filters could only test each record on its own, so a line could not say
-- "the latest one".
--
-- Now a line filter with op latest picks from the set instead of testing each
-- record: of the records the line reaches, it keeps those whose date (the
-- filter's attribute, on the record or along the filter's path) is the latest
-- on or before the As Of date. A record whose date is blank or after the As
-- Of date is left out; ties are all kept. The records the line reaches, and
-- the dates and values read, follow the run's As Of and Knowledge dates as
-- every other read does, so a quarter filed after the Knowledge date is not
-- seen and the one before it is read instead.
--
-- Only compliance.clo_term_ids changes; every reader of a term's records
-- (evaluate_rule's composite path, result_line_records, the drill) calls it.
-- Filters before a latest filter narrow the set it picks from; filters after
-- it test what it kept. The rules that use it are records:
-- supabase/seed/bdc_compliance_rules.sql.

CREATE OR REPLACE FUNCTION compliance.clo_term_ids(
    p_anchor_id UUID,
    p_path JSONB,
    p_where JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR
) RETURNS UUID[]
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_ids UUID[];
    v_filter JSONB;
    v_expected TEXT;
    v_flagged UUID[];
    v_ours UUID[];
BEGIN
    IF p_path IS NULL OR jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) = 0 THEN
        v_ids := ARRAY[p_anchor_id];
    ELSE
        v_ids := compliance.walk_path_flexible(ARRAY[p_anchor_id], p_path, p_as_of_date, p_knowledge_date);
    END IF;

    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN '{}'::UUID[];
    END IF;

    -- Each filter over the whole set: walk to each record's subject (the
    -- first by id), read the attribute once, compare.
    IF p_where IS NOT NULL AND jsonb_typeof(p_where) = 'array' THEN
        FOR v_filter IN SELECT * FROM jsonb_array_elements(p_where) LOOP
            EXIT WHEN array_length(v_ids, 1) IS NULL;
            -- A latest filter picks from the set rather than testing each
            -- record: keep the records whose date (the filter's attribute, on
            -- the record or along its path) is the latest on or before the As
            -- Of date. A record with no date, or a date after the As Of date,
            -- is left out. Ties are all kept.
            IF lower(COALESCE(v_filter ->> 'op', '')) = 'latest' THEN
                WITH subj AS (
                    SELECT w.origin, (array_agg(w.subject ORDER BY w.subject))[1] AS subject
                    FROM compliance.walk_each(
                        v_ids,
                        CASE WHEN v_filter ? 'path' THEN v_filter -> 'path' ELSE '[]'::JSONB END,
                        p_as_of_date, p_knowledge_date) w
                    GROUP BY w.origin
                ),
                vals AS (
                    SELECT DISTINCT ON (t.entity_id) t.entity_id, t.val
                    FROM compliance.text_values(
                        ARRAY(SELECT DISTINCT s.subject FROM subj s),
                        v_filter ->> 'attribute', p_as_of_date, p_knowledge_date, p_source_scope) t
                ),
                dated AS (
                    SELECT k.id, k.ord, left(btrim(v.val), 10)::DATE AS d
                    FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
                    JOIN subj s ON s.origin = k.id
                    JOIN vals v ON v.entity_id = s.subject
                    WHERE btrim(v.val) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
                      AND left(btrim(v.val), 10)::DATE <= p_as_of_date
                )
                SELECT COALESCE(array_agg(d.id ORDER BY d.ord), '{}'::UUID[]) INTO v_ids
                FROM dated d
                WHERE d.d = (SELECT max(x.d) FROM dated x);
                CONTINUE;
            END IF;
            v_expected := compliance.clo_filter_expected(v_filter, p_anchor_id, p_as_of_date, p_knowledge_date, p_source_scope);

            WITH subj AS (
                SELECT w.origin, (array_agg(w.subject ORDER BY w.subject))[1] AS subject
                FROM compliance.walk_each(
                    v_ids,
                    CASE WHEN v_filter ? 'path' THEN v_filter -> 'path' ELSE '[]'::JSONB END,
                    p_as_of_date, p_knowledge_date) w
                GROUP BY w.origin
            ),
            vals AS (
                SELECT DISTINCT ON (t.entity_id) t.entity_id, t.val
                FROM compliance.text_values(
                    ARRAY(SELECT DISTINCT s.subject FROM subj s),
                    v_filter ->> 'attribute', p_as_of_date, p_knowledge_date, p_source_scope) t
            )
            SELECT COALESCE(array_agg(k.id ORDER BY k.ord), '{}'::UUID[]) INTO v_ids
            FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
            LEFT JOIN subj s ON s.origin = k.id
            LEFT JOIN vals v ON v.entity_id = s.subject
            WHERE compliance.clo_filter_holds(v_filter, COALESCE(v.val, v_filter ->> 'default'), v_expected);
        END LOOP;
    END IF;

    IF array_length(v_ids, 1) IS NULL THEN
        RETURN '{}'::UUID[];
    END IF;

    -- scenario_strict_include over the set: a hypothetical position counts
    -- only in its own scenario.
    SELECT array_agg(t.entity_id) INTO v_flagged
    FROM compliance.text_values(v_ids, 'POSITION_IS_HYPOTHETICAL', p_as_of_date, p_knowledge_date, p_source_scope) t
    WHERE lower(t.val) = 'true';
    IF v_flagged IS NULL THEN
        RETURN v_ids;
    END IF;
    IF p_scenario_code IS NOT NULL THEN
        SELECT array_agg(t.entity_id) INTO v_ours
        FROM compliance.text_values(v_flagged, 'POSITION_SCENARIO_CODE', p_as_of_date, p_knowledge_date, p_source_scope) t
        WHERE t.val = p_scenario_code;
        SELECT array_agg(f) INTO v_flagged
        FROM unnest(v_flagged) AS f
        WHERE NOT (f = ANY (COALESCE(v_ours, '{}'::UUID[])));
    END IF;
    SELECT COALESCE(array_agg(k.id ORDER BY k.ord), '{}'::UUID[]) INTO v_ids
    FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
    WHERE NOT (k.id = ANY (COALESCE(v_flagged, '{}'::UUID[])));
    RETURN v_ids;
END;
$$;

COMMENT ON FUNCTION compliance.clo_term_ids(UUID, JSONB, JSONB, DATE, TIMESTAMPTZ, VARCHAR, VARCHAR) IS
    'The records one composite term reads for an anchor: the path walked from the anchor, then each filter applied to the whole set. A filter with op latest keeps the records whose date attribute is the latest on or before the As Of date (a fund''s latest filed quarter). Hypothetical positions count only in their own scenario.';

NOTIFY pgrst, 'reload schema';
