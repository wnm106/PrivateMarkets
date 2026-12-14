-- CLO ratings and the Moody's matrix: rule tags, sample matrices, and the first
-- run of the rating calculations.
--
-- Run after clo_book.sql, clo_diversity_rule.sql and clo_model_sample.sql (and
-- after the migrations 20270350100000 to 20270350120000). Safe to run again.
--
-- 1. The rules the matrix sets say which axis they are held to
--    (compliance.rules.metadata.clo_matrix_axis), so public.clo_choose_matrix_point
--    finds them by data, not by code.
-- 2. Every sample CLO gets a Moody's matrix around the limits it has today: six
--    diversity rows by six spread columns, the cell at its current diversity and
--    spread holding its current maximum WARF; a cell rises 10 per diversity point
--    and 4 per spread basis point. The point in force is that cell, so no test
--    changes. Only records tagged as samples (cloBookSample, cloModelSample,
--    cloSample) and CLOS-TXN are touched, and only where no matrix is on file.
-- 3. The rating calculations (20270350110000) are queued for every security that
--    holds a rating and run, so each sample security has its ratings used,
--    rating factor, scale positions and CCC flag worked out. Seeds write values
--    with the calculation triggers off, so this is how they get them.
-- 4. The samples' typed factor, scale positions and CCC flag are retired where the
--    calculation now gives one, so the calculated value is the one read.

-- 1. Rule tags -------------------------------------------------------------------
UPDATE compliance.rules r
SET metadata = COALESCE(r.metadata, '{}'::jsonb) || jsonb_build_object('clo_matrix_axis', v.axis)
FROM (VALUES ('CLO_WARF', 'WARF'), ('CLO_WAS', 'WAS'), ('CLO_DIVERSITY', 'DIVERSITY')) AS v(code, axis)
WHERE r.rule_code = v.code
  AND r.client_id IS NULL
  AND COALESCE(r.metadata ->> 'clo_matrix_axis', '') <> v.axis;

-- 2. Sample matrices ----------------------------------------------------------------
DO $matrix$
DECLARE
    v_txn RECORD;
    v_source UUID := (SELECT id FROM entity_instances.source_registry WHERE source_code = 'INTERNAL');
    v_attr UUID;
    v_rows NUMERIC[];
    v_cols NUMERIC[];
    v_cells JSONB;
    v_row JSONB;
    v_r NUMERIC;
    v_c NUMERIC;
    v_n INT := 0;
BEGIN
    FOR v_txn IN
        SELECT me.id, me.entity_code,
               golden_master.golden_numeric(me.id, 'CLO_MAX_WARF', CURRENT_DATE) AS warf,
               golden_master.golden_numeric(me.id, 'CLO_MIN_WAS_BPS', CURRENT_DATE) AS was,
               golden_master.golden_numeric(me.id, 'CLO_MIN_DIVERSITY_SCORE', CURRENT_DATE) AS ds,
               COALESCE((SELECT MIN(v.valid_from) FROM golden_master.entity_attribute_values v
                         JOIN metadata_register.attribute_register a ON a.id = v.attribute_id
                         WHERE v.entity_id = me.id AND a.attribute_code = 'CLO_MAX_WARF'), DATE '2020-01-01') AS since
        FROM entity_instances.master_entities me
        WHERE me.domain_code = 'CLO_TRANSACTION'
          AND (me.entity_code = 'CLOS-TXN'
               OR me.metadata ? 'cloBookSample' OR me.metadata ? 'cloModelSample' OR me.metadata ? 'cloSample')
    LOOP
        IF v_txn.warf IS NULL OR v_txn.was IS NULL OR v_txn.ds IS NULL THEN
            CONTINUE;
        END IF;
        IF golden_master.golden_literal(v_txn.id, 'CLO_MOODYS_MATRIX', CURRENT_DATE) <> 'null'::jsonb THEN
            CONTINUE;
        END IF;

        SELECT array_agg(v_txn.ds + 5 * k ORDER BY k) INTO v_rows FROM generate_series(-2, 3) k WHERE v_txn.ds + 5 * k > 0;
        SELECT array_agg(v_txn.was + 20 * k ORDER BY k) INTO v_cols FROM generate_series(-2, 3) k;
        v_cells := '[]'::jsonb;
        FOREACH v_r IN ARRAY v_rows LOOP
            v_row := '[]'::jsonb;
            FOREACH v_c IN ARRAY v_cols LOOP
                v_row := v_row || to_jsonb(v_txn.warf + 10 * (v_r - v_txn.ds) + 4 * (v_c - v_txn.was));
            END LOOP;
            v_cells := v_cells || jsonb_build_array(v_row);
        END LOOP;

        FOR v_attr, v_r IN
            SELECT ar.id, x.n
            FROM (VALUES ('CLO_MOODYS_MATRIX', NULL::NUMERIC), ('CLO_MOODYS_MATRIX_ROW', v_txn.ds), ('CLO_MOODYS_MATRIX_COLUMN', v_txn.was)) AS x(code, n)
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = x.code
        LOOP
            PERFORM golden_master.write_value(
                v_txn.id, v_attr, v_source, v_txn.since,
                CASE WHEN v_r IS NULL
                     THEN jsonb_build_object('golden_value', jsonb_build_object(
                              'diversity', to_jsonb(v_rows), 'spread_bps', to_jsonb(v_cols), 'warf', v_cells)::TEXT)
                     ELSE jsonb_build_object('golden_value', trim_scale(v_r)::TEXT, 'golden_value_numeric', v_r) END,
                NULL);
        END LOOP;
        v_n := v_n + 1;
    END LOOP;
    RAISE NOTICE 'CLO matrix: % sample matrices written', v_n;
END
$matrix$;

-- 3. First run of the rating calculations ----------------------------------------------
DO $ratings$
DECLARE
    v_queued INT := 0;
    v_left INT := 0;
    v_entity UUID;
    v_out JSONB;
    v_calcs UUID[];
BEGIN
    v_queued := golden_master.enqueue_list_dependents('MOODYS_RATING_SCALE', DATE '1900-01-01', 'seed clo_matrix.sql')
              + golden_master.enqueue_list_dependents('SP_RATING_SCALE', DATE '1900-01-01', 'seed clo_matrix.sql');
    -- Only the records these calculations were queued on are run, so other work waiting
    -- in the queue is left to its own worker.
    SELECT array_agg(d.attribute_id) INTO v_calcs
    FROM metadata_register.calc_definitions d WHERE d.calc_kind IN ('RATING', 'LIST_PROPERTY');
    FOR v_entity IN
        SELECT DISTINCT i.entity_id FROM golden_master.calc_invalidations i
        WHERE i.status = 'PENDING' AND i.calc_attribute_id = ANY(v_calcs)
    LOOP
        LOOP
            v_out := golden_master.process_calc_invalidations_each(50, v_entity);
            EXIT WHEN (v_out ->> 'pending')::INT = 0 OR (v_out ->> 'processed')::INT + (v_out ->> 'failed')::INT = 0;
        END LOOP;
    END LOOP;
    SELECT count(*) INTO v_left FROM golden_master.calc_invalidations i
    WHERE i.status = 'PENDING' AND i.calc_attribute_id = ANY(v_calcs);
    RAISE NOTICE 'CLO ratings: % calculations queued, % left pending', v_queued, v_left;
END
$ratings$;

-- 4. Retire the values the sample seeds typed for what is now worked out ----------------
-- The samples were seeded with a rating factor, scale positions and CCC flag on each
-- security (INTERNAL, or MANUAL for the rule-library sample). Those attributes are now
-- calculated, and a typed value ties with the calculated one when a past date is read.
-- Where the calculation has a value, the typed rows are ended now in system time: a
-- Known date before this run still reads them, as they were on file.
DO $retire$
DECLARE
    v_n INT;
    v_pair RECORD;
BEGIN
    DROP TABLE IF EXISTS t_retired;
    CREATE TEMP TABLE t_retired ON COMMIT DROP AS
    SELECT DISTINCT v.entity_id, v.attribute_id
    FROM golden_master.entity_attribute_values v
    JOIN metadata_register.attribute_register a ON a.id = v.attribute_id
    JOIN entity_instances.master_entities me ON me.id = v.entity_id
    JOIN entity_instances.source_registry sr ON sr.id = v.source_id
    WHERE a.attribute_code IN ('CLO_MOODYS_RATING_FACTOR', 'CLO_MOODYS_RATING_ORDINAL', 'CLO_SP_RATING_ORDINAL', 'CLO_IS_CCC')
      AND sr.source_code <> 'DERIVED'
      AND v.system_to >= TIMESTAMPTZ '9999-01-01'
      AND (me.metadata ? 'cloBookSample' OR me.metadata ? 'cloModelSample' OR me.metadata ? 'cloSample')
      AND EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values d
          JOIN entity_instances.source_registry ds ON ds.id = d.source_id AND ds.source_code = 'DERIVED'
          WHERE d.entity_id = v.entity_id AND d.attribute_id = v.attribute_id
            AND d.system_to >= TIMESTAMPTZ '9999-01-01'
      );
    UPDATE golden_master.entity_attribute_values v
    SET system_to = clock_timestamp()
    FROM t_retired r, entity_instances.source_registry sr
    WHERE v.entity_id = r.entity_id AND v.attribute_id = r.attribute_id
      AND sr.id = v.source_id AND sr.source_code <> 'DERIVED'
      AND v.system_to >= TIMESTAMPTZ '9999-01-01';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    FOR v_pair IN SELECT * FROM t_retired LOOP
        PERFORM golden_master.resolve_current_preference(v_pair.entity_id, v_pair.attribute_id);
    END LOOP;
    DROP TABLE t_retired;
    RAISE NOTICE 'CLO ratings: % typed values retired in favour of the calculation', v_n;
END
$retire$;
