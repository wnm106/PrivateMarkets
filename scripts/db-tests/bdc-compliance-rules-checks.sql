-- See bdc-compliance-rules.ts: the checks, run after the seed in the same rolled-back transaction.
DO $checks$
DECLARE
    v_fund UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'BDCT-FUND');
    v_plain UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'BDCT-PLAIN');
    v_row RECORD;
    v_n INT;
    v_later TIMESTAMPTZ := now() + interval '2 days';

BEGIN
    -- Every BDC gets its own target for each rule; a fund that is not a BDC gets none.
    SELECT count(*) INTO v_n FROM compliance.rule_thresholds t JOIN compliance.rules r ON r.id = t.rule_id
    WHERE t.entity_id = v_fund AND r.metadata ? 'bdc_test';
    IF v_n <> 5 THEN RAISE EXCEPTION 'expected 5 targets for the BDC, found %', v_n; END IF;
    SELECT count(*) INTO v_n FROM compliance.rule_thresholds t JOIN compliance.rules r ON r.id = t.rule_id
    WHERE t.entity_id = v_plain AND r.metadata ? 'bdc_test';
    IF v_n <> 0 THEN RAISE EXCEPTION 'a fund that is not a BDC got % targets', v_n; END IF;
    SELECT t.hard_limit_value AS hard, t.soft_limit_value AS soft, t.limit_direction AS dir INTO v_row
    FROM compliance.rule_thresholds t JOIN compliance.rules r ON r.id = t.rule_id
    WHERE t.entity_id = v_fund AND r.metadata->>'bdc_test' = 'assetCoverage';
    IF v_row.hard <> 150 OR v_row.soft <> 175 OR v_row.dir <> 'MIN' THEN
        RAISE EXCEPTION 'asset coverage target should be 150 with a warning at 175, got % / % %', v_row.hard, v_row.soft, v_row.dir;
    END IF;
    SELECT t.hard_limit_value AS hard, t.soft_limit_value AS soft, t.limit_direction AS dir INTO v_row
    FROM compliance.rule_thresholds t JOIN compliance.rules r ON r.id = t.rule_id
    WHERE t.entity_id = v_fund AND r.metadata->>'bdc_test' = 'largestIssuer';
    IF v_row.hard <> 25 OR v_row.soft <> 20 OR v_row.dir <> 'MAX' THEN
        RAISE EXCEPTION 'largest issuer target should be at most 25 with a warning at 20, got % / % %', v_row.hard, v_row.soft, v_row.dir;
    END IF;

    -- The seed scored the BDC as of its quarter ends and today, known now: Q3 is not known yet,
    -- so today's result reads Q2.
    SELECT x.computed_value AS v, x.status INTO v_row
    FROM compliance.rule_evaluation_results x JOIN compliance.rules r ON r.id = x.rule_id
    WHERE x.anchor_entity_id = v_fund AND r.metadata->>'bdc_test' = 'qualifyingAssets' AND x.as_of_date = CURRENT_DATE;
    IF v_row.v IS DISTINCT FROM 82 OR v_row.status <> 'PASS' THEN
        RAISE EXCEPTION 'known today, qualifying assets should read Q2 (82, PASS), got % %', v_row.v, v_row.status;
    END IF;

    -- As of a day between the quarter ends, with Q3 known: still Q2, the latest quarter by then.
    PERFORM compliance.evaluate_rule(r.rule_code, DATE '2026-08-15', v_later, NULL, NULL, v_fund)
    FROM compliance.rules r WHERE r.metadata ? 'bdc_test' AND r.client_id IS NULL;
    SELECT x.computed_value AS v INTO v_row
    FROM compliance.rule_evaluation_results x JOIN compliance.rules r ON r.id = x.rule_id
    WHERE x.anchor_entity_id = v_fund AND r.metadata->>'bdc_test' = 'qualifyingAssets'
      AND x.as_of_date = DATE '2026-08-15' AND x.knowledge_date = v_later;
    IF v_row.v IS DISTINCT FROM 82 THEN RAISE EXCEPTION 'as of 2026-08-15 qualifying assets should read Q2 (82), got %', v_row.v; END IF;

    -- As of the Q3 quarter end, with Q3 known: each test reads Q3.
    PERFORM compliance.evaluate_rule(r.rule_code, DATE '2026-09-30', v_later, NULL, NULL, v_fund)
    FROM compliance.rules r WHERE r.metadata ? 'bdc_test' AND r.client_id IS NULL;
    FOR v_row IN
        SELECT r.metadata->>'bdc_test' AS key, round(x.computed_value, 4) AS v, x.status, x.denominator_value AS den
        FROM compliance.rule_evaluation_results x JOIN compliance.rules r ON r.id = x.rule_id
        WHERE x.anchor_entity_id = v_fund AND r.metadata ? 'bdc_test'
          AND x.as_of_date = DATE '2026-09-30' AND x.knowledge_date = v_later
    LOOP
        IF (v_row.key, v_row.v, v_row.status) NOT IN (
            -- (1000 + 1300 - 100) / (1300 - 100) = 183.33%: above 175, a pass.
            ('assetCoverage', 183.3333, 'PASS'),
            -- 72 is above the 70 minimum and inside the 75 warning.
            ('qualifyingAssets', 72, 'SOFT_BREACH'),
            ('goodIncome', 97, 'PASS'),
            ('diversified', 53, 'SOFT_BREACH'),
            -- 26 is over the 25 maximum.
            ('largestIssuer', 26, 'HARD_BREACH')
        ) THEN
            RAISE EXCEPTION 'as of 2026-09-30, % gave % %', v_row.key, v_row.v, v_row.status;
        END IF;
        v_n := v_n + 1;
    END LOOP;

    -- The page's read: the latest result on or before the As Of date, known by the Knowledge date.
    SELECT (e->>'computed_value')::NUMERIC AS v INTO v_row
    FROM jsonb_array_elements(compliance.latest_results_as_of(
        ARRAY(SELECT id FROM compliance.rules WHERE metadata->>'bdc_test' = 'largestIssuer'), DATE '2026-10-31', v_later)) e
    WHERE (e->>'anchor_entity_id')::UUID = v_fund;
    IF v_row.v IS DISTINCT FROM 26 THEN RAISE EXCEPTION 'latest result as of 2026-10-31 should be Q3''s 26, got %', v_row.v; END IF;
    SELECT (e->>'computed_value')::NUMERIC AS v INTO v_row
    FROM jsonb_array_elements(compliance.latest_results_as_of(
        ARRAY(SELECT id FROM compliance.rules WHERE metadata->>'bdc_test' = 'largestIssuer'), DATE '2026-10-31', now())) e
    WHERE (e->>'anchor_entity_id')::UUID = v_fund;
    IF v_row.v IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'known now, the latest result by 2026-10-31 should be Q2''s 10, got %', v_row.v; END IF;

    -- The seed is safe to run again: it writes no second target.
    RAISE NOTICE 'BDC compliance rules: targets, latest-quarter reads, statuses and the page read checked';
END
$checks$;
