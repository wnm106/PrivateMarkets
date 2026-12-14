-- See clo-ratings.ts. Reads use clock_timestamp() as the Known instant: calculated values written
-- in this transaction are stamped when written, after now() (the transaction's start). Runs inside a transaction that is rolled back, after clo_book.sql,
-- clo_diversity_rule.sql and clo_matrix.sql (twice) have run.
--
-- 1. List properties: rating scales carry ordinal, rating_factor and ccc_bucket; codes match
--    case-insensitively; agencies line up by ordinal.
-- 2. The writer keeps history: a new factor from a date reads from that date, the old value
--    before it, and a Known read before the write still sees the old value. The change queues
--    the securities that read it, and their factor follows.
-- 3. Ratings used: every sample security's derived factor, ordinals and CCC flag match its
--    rating used; a downgrade on 2025-10-01 shows as Caa1 after and B2 before.
-- 4. Matrix: every sample CLO has a sound grid whose point in force is a cell. Choosing a point
--    moves the WARF, WAS and diversity targets from the date (the day before keeps the old
--    limit) and writes the point on the deal; a point off the grid and a missing reason fail.

DO $$
DECLARE
    v_n INT;
    v_before TIMESTAMPTZ := now() - INTERVAL '1 microsecond';
    v_b2 UUID;
    v_sec UUID;
    v_out JSONB;
    v_fund UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOB-GP-FUND');
    v_txn UUID;
    v_matrix JSONB;
    v_limit NUMERIC;
    v_failed BOOLEAN;
BEGIN
    -- 1 ---------------------------------------------------------------------------------
    IF metadata_register.list_property('MOODYS_RATING_SCALE', 'b2', 'rating_factor', CURRENT_DATE, NULL)::NUMERIC <> 2720 THEN
        RAISE EXCEPTION 'B2 rating factor is not 2720';
    END IF;
    IF metadata_register.list_property('MOODYS_RATING_SCALE', 'Caa1', 'ordinal', CURRENT_DATE, NULL)
       IS DISTINCT FROM metadata_register.list_property('SP_RATING_SCALE', 'CCC+', 'ordinal', CURRENT_DATE, NULL) THEN
        RAISE EXCEPTION 'Caa1 and CCC+ are not at the same ordinal';
    END IF;
    IF metadata_register.list_property('SP_RATING_SCALE', 'CCC+', 'ccc_bucket', CURRENT_DATE, NULL) <> 'true'
       OR metadata_register.list_property('SP_RATING_SCALE', 'B-', 'ccc_bucket', CURRENT_DATE, NULL) <> 'false' THEN
        RAISE EXCEPTION 'CCC bucket flags are wrong';
    END IF;

    -- 3 (before 2 changes a factor) -----------------------------------------------------
    SELECT count(*) INTO v_n
    FROM entity_instances.master_entities s
    WHERE s.entity_code LIKE 'CLOB-SEC-%'
      AND compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL) IS NOT NULL
      AND (compliance.get_numeric_value(s.id, 'CLO_MOODYS_RATING_FACTOR', CURRENT_DATE, clock_timestamp(), NULL)
             IS DISTINCT FROM metadata_register.list_property('MOODYS_RATING_SCALE',
                 compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL), 'rating_factor', CURRENT_DATE, NULL)::NUMERIC
        OR compliance.get_numeric_value(s.id, 'CLO_MOODYS_RATING_ORDINAL', CURRENT_DATE, clock_timestamp(), NULL)
             IS DISTINCT FROM metadata_register.list_property('MOODYS_RATING_SCALE',
                 compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL), 'ordinal', CURRENT_DATE, NULL)::NUMERIC);
    IF v_n > 0 THEN RAISE EXCEPTION '% securities have a factor or ordinal that does not match their rating used', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities s
    WHERE s.entity_code LIKE 'CLOB-SEC-%' AND compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL) IS NOT NULL;
    IF v_n < 100 THEN RAISE EXCEPTION 'Only % sample securities have a Moody''s rating used', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities s
    WHERE s.entity_code LIKE 'CLOB-SEC-%'
      AND lower(COALESCE(compliance.get_text_value(s.id, 'CLO_IS_CCC', CURRENT_DATE, clock_timestamp(), NULL), 'false')) IN ('true', 't')
        <> (COALESCE(metadata_register.list_property('MOODYS_RATING_SCALE', compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL), 'ccc_bucket', CURRENT_DATE, NULL), 'false') = 'true'
         OR COALESCE(metadata_register.list_property('SP_RATING_SCALE', compliance.get_text_value(s.id, 'CLO_SP_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL), 'ccc_bucket', CURRENT_DATE, NULL), 'false') = 'true');
    IF v_n > 0 THEN RAISE EXCEPTION '% securities have a CCC flag that does not follow their ratings used', v_n; END IF;
    v_sec := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOB-SEC-052');
    IF compliance.get_text_value(v_sec, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL) <> 'Caa1'
       OR compliance.get_text_value(v_sec, 'CLO_MOODYS_DERIVED_RATING', DATE '2025-06-30', clock_timestamp(), NULL) <> 'B2' THEN
        RAISE EXCEPTION 'CLOB-SEC-052 rating used is not B2 then Caa1';
    END IF;
    IF (public.explain_calc(v_sec, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, NULL) -> 'detail' ->> 'value') IS DISTINCT FROM 'Caa1' THEN
        RAISE EXCEPTION 'explain_calc does not explain the rating used';
    END IF;

    -- 2 ---------------------------------------------------------------------------------
    SELECT rlv.id INTO v_b2
    FROM metadata_register.reference_list_values rlv JOIN metadata_register.reference_lists rl ON rl.id = rlv.list_id
    WHERE rl.list_code = 'MOODYS_RATING_SCALE' AND rlv.value_code = 'B2';
    PERFORM public.set_list_value_property(v_b2, 'rating_factor', '2800', DATE '2026-06-01', 'db test');
    IF metadata_register.list_property('MOODYS_RATING_SCALE', 'B2', 'rating_factor', DATE '2026-05-31', NULL)::NUMERIC <> 2720
       OR metadata_register.list_property('MOODYS_RATING_SCALE', 'B2', 'rating_factor', DATE '2026-07-01', NULL)::NUMERIC <> 2800
       OR metadata_register.list_property('MOODYS_RATING_SCALE', 'B2', 'rating_factor', DATE '2026-07-01', v_before)::NUMERIC <> 2720 THEN
        RAISE EXCEPTION 'The dated B2 factor does not read as it applied and as it was known';
    END IF;
    BEGIN
        PERFORM public.set_list_value_property(v_b2, 'rating_factor', 'abc', NULL, 'db test');
        v_failed := FALSE;
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A text rating factor was accepted'; END IF;
    LOOP
        v_out := golden_master.process_calc_invalidations_each(2000, NULL);
        EXIT WHEN (v_out ->> 'pending')::INT = 0 OR (v_out ->> 'processed')::INT + (v_out ->> 'failed')::INT = 0;
    END LOOP;
    SELECT s.id INTO v_sec FROM entity_instances.master_entities s
    WHERE s.entity_code LIKE 'CLOB-SEC-%' AND compliance.get_text_value(s.id, 'CLO_MOODYS_DERIVED_RATING', CURRENT_DATE, clock_timestamp(), NULL) = 'B2'
    LIMIT 1;
    IF compliance.get_numeric_value(v_sec, 'CLO_MOODYS_RATING_FACTOR', CURRENT_DATE, clock_timestamp(), NULL) <> 2800
       OR compliance.get_numeric_value(v_sec, 'CLO_MOODYS_RATING_FACTOR', DATE '2026-05-31', clock_timestamp(), NULL) <> 2720 THEN
        RAISE EXCEPTION 'A B2 security''s factor did not follow the list';
    END IF;

    -- 4 ---------------------------------------------------------------------------------
    SELECT count(*) INTO v_n
    FROM entity_instances.master_entities f
    CROSS JOIN LATERAL compliance.clo_matrix(f.id, CURRENT_DATE, NULL) m
    WHERE f.entity_code IN ('CLOB-GP-FUND')
      AND (compliance.clo_matrix_problem(m.matrix) IS NOT NULL OR compliance.clo_matrix_cell(m.matrix, m.diversity, m.spread_bps) IS NULL);
    IF v_n > 0 THEN RAISE EXCEPTION 'A sample CLO''s matrix is unsound or its point is off the grid'; END IF;
    SELECT m.transaction_id, m.matrix INTO v_txn, v_matrix FROM compliance.clo_matrix(v_fund, CURRENT_DATE, NULL) m;
    v_out := public.clo_choose_matrix_point(v_fund, (v_matrix -> 'diversity' ->> 0)::NUMERIC, (v_matrix -> 'spread_bps' ->> 0)::NUMERIC, DATE '2026-12-01', 'db test');
    IF jsonb_array_length(v_out -> 'targets') <> 3 THEN RAISE EXCEPTION 'Choosing a point moved % targets, not 3', jsonb_array_length(v_out -> 'targets'); END IF;
    SELECT hard_limit_value INTO v_limit
    FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, DATE '2026-12-01', clock_timestamp(), 'GOLDEN', ARRAY['CLO_WARF']);
    IF v_limit IS DISTINCT FROM (v_out ->> 'warf')::NUMERIC THEN RAISE EXCEPTION 'The WARF limit is %, not the cell %', v_limit, v_out ->> 'warf'; END IF;
    SELECT hard_limit_value INTO v_limit
    FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, DATE '2026-11-30', clock_timestamp(), 'GOLDEN', ARRAY['CLO_WARF']);
    IF v_limit IS NOT DISTINCT FROM (v_out ->> 'warf')::NUMERIC THEN RAISE EXCEPTION 'The day before still scores against the new point'; END IF;
    IF compliance.get_numeric_value(v_txn, 'CLO_MAX_WARF', DATE '2026-12-01', clock_timestamp(), NULL) IS DISTINCT FROM (v_out ->> 'warf')::NUMERIC
       OR compliance.get_numeric_value(v_txn, 'CLO_MOODYS_MATRIX_ROW', DATE '2026-12-01', clock_timestamp(), NULL) IS DISTINCT FROM (v_matrix -> 'diversity' ->> 0)::NUMERIC THEN
        RAISE EXCEPTION 'The point and its WARF were not written on the deal';
    END IF;
    BEGIN
        PERFORM public.clo_choose_matrix_point(v_fund, 9999, 1, DATE '2026-12-01', 'db test');
        v_failed := FALSE;
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A point off the grid was accepted'; END IF;
    BEGIN
        PERFORM public.clo_choose_matrix_point(v_fund, (v_matrix -> 'diversity' ->> 0)::NUMERIC, (v_matrix -> 'spread_bps' ->> 0)::NUMERIC, DATE '2026-12-01', ' ');
        v_failed := FALSE;
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A point with no reason was accepted'; END IF;
END
$$;
