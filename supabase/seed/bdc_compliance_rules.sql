-- BDC rule library: the RIC and BDC quarter-end tests as compliance rules. Safe to run again.
--
-- Needs migrations 20261220100000_bdc_model (the BDC_QUARTER record and its BDCQ_* figures) and
-- 20270160100000_compliance_latest_record_filter (a line reads the latest quarter on or before
-- the As Of date). Run after supabase/seed/bdc_book.sql when the sample BDCs should be scored.
--
-- Each test is a shared rule anchored on the fund. It reads the BDC's latest filed quarter on or
-- before the As Of date (BDC_QUARTER under the fund through BDCQ_FUND, picked by BDCQ_PERIOD_END)
-- as it was known at the Knowledge date, and is scored against the fund's own target in
-- compliance.rule_thresholds, so it has a status, history, breaches, the compliance watch and
-- the Compliance page like every other rule. The BDC surface's Tax & RIC tab reads the results
-- (packages/graphql/src/lib/bdc-book-store.ts) and finds the rules by metadata.bdc_test.
--
--   BDC_ASSET_COVERAGE      1940 Act sections 18 and 61. (Net assets + debt - SBA debentures +
--                           preferred) / (debt - SBA debentures), as a percent. SBA debentures are
--                           left out under the SEC's exemptive relief. Minimum: the fund's
--                           BDC_MIN_ASSET_COVERAGE_PCT (150 or 200) when the target is written.
--   BDC_QUALIFYING_ASSETS   1940 Act section 55(a): qualifying assets as reported, at least 70%.
--   BDC_RIC_GOOD_INCOME     Code section 851(b)(2): qualifying income as reported, at least 90%.
--   BDC_RIC_DIVERSIFIED     Code section 851(b)(3)(A): the 50% basket as reported, at least 50%.
--   BDC_RIC_LARGEST_ISSUER  Code section 851(b)(3)(B): the largest issuer as reported, at most 25%.
--
-- The four reported tests read the percentage the BDC filed for the quarter. Working them out
-- from positions is a later step (it needs position values, an eligible portfolio company flag on
-- issuers and income by type).
--
-- Enrollment: every fund whose FUND_STRUCTURE is PUBLIC_BDC gets its own target row for each rule
-- it lacks: the statutory limit, and a warning a few points inside it (the BDC page used to call
-- these "near"). A fund with no asset coverage minimum gets no asset coverage row. A row already
-- there is left alone, so targets edited on the Compliance page stay as edited.
--
-- History: each BDC is scored as of each of its quarter ends and as of today, known now, for every
-- date it has no result yet. A Knowledge date before this seed ran sees no result: the rules were
-- not known then.

DO $$
DECLARE
    v_missing TEXT;
    v_rule UUID;
    v_version UUID;
    v_line UUID;
    v_def RECORD;
    v_fund RECORD;
    v_date DATE;
    v_min NUMERIC;
    v_runs INT := 0;
    v_targets INT := 0;
    v_up_to_fund CONSTANT JSONB := '[{"direction":"UP","recursive":false,"relationship_code":"BDCQ_FUND"}]';
BEGIN
    SELECT string_agg(code, ', ') INTO v_missing
    FROM unnest(ARRAY['BDCQ_PERIOD_END', 'BDCQ_NET_ASSETS', 'BDCQ_QUALIFYING_ASSETS_PCT']) AS code
    WHERE NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register a WHERE a.attribute_code = code);
    IF v_missing IS NOT NULL THEN
        RAISE NOTICE 'Skipping the BDC rule library: % missing (migration 20261220100000 not applied)', v_missing;
        RETURN;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'compliance' AND p.proname = 'clo_term_ids'
          AND pg_get_functiondef(p.oid) LIKE '%''latest''%'
    ) THEN
        RAISE NOTICE 'Skipping the BDC rule library: migration 20270160100000_compliance_latest_record_filter not applied';
        RETURN;
    END IF;

    DROP TABLE IF EXISTS t_bdc_rule;
    CREATE TEMP TABLE t_bdc_rule (
        ord INT, code TEXT, key TEXT, name TEXT, category TEXT, direction TEXT,
        hard NUMERIC, warn_points NUMERIC, statute TEXT, description TEXT, attr TEXT, line_label TEXT
    ) ON COMMIT DROP;
    INSERT INTO t_bdc_rule VALUES
        (1, 'BDC_ASSET_COVERAGE', 'assetCoverage', 'BDC Asset Coverage', 'COVERAGE', 'MIN', NULL, 25,
         '1940 Act sections 18 and 61',
         'Senior securities covered at least the fund''s minimum (150% or 200%) after any borrowing: net assets plus debt less SBA debentures plus preferred stock, over debt less SBA debentures, from the latest quarter the BDC filed on or before the As Of date. SBA debentures are left out under the SEC''s exemptive relief.',
         NULL, NULL),
        (2, 'BDC_QUALIFYING_ASSETS', 'qualifyingAssets', 'BDC Qualifying Assets', 'FORTY_ACT', 'MIN', 70, 5,
         '1940 Act section 55(a)',
         'At least 70% of total assets in qualifying assets before buying any other asset, as the BDC reported it for the latest quarter filed on or before the As Of date.',
         'BDCQ_QUALIFYING_ASSETS_PCT', 'Qualifying assets, % of total assets (reported)'),
        (3, 'BDC_RIC_GOOD_INCOME', 'goodIncome', 'RIC Qualifying Income', 'ELIGIBILITY', 'MIN', 90, 2,
         'Internal Revenue Code section 851(b)(2)',
         'At least 90% of gross income from dividends, interest, gains and other qualifying sources for the tax year to date, as the BDC reported it for the latest quarter filed on or before the As Of date.',
         'BDCQ_RIC_GOOD_INCOME_PCT', 'Qualifying income, % of gross income (reported)'),
        (4, 'BDC_RIC_DIVERSIFIED', 'diversified', 'RIC 50% Basket', 'DIVERSIFICATION', 'MIN', 50, 5,
         'Internal Revenue Code section 851(b)(3)(A)',
         'At least 50% of total assets in cash, government securities, other RICs and issuers each under 5% of assets and 10% of their voting stock, at each quarter end, as the BDC reported it for the latest quarter filed on or before the As Of date.',
         'BDCQ_RIC_DIVERSIFIED_PCT', '50% basket, % of total assets (reported)'),
        (5, 'BDC_RIC_LARGEST_ISSUER', 'largestIssuer', 'RIC Largest Issuer', 'CONCENTRATION', 'MAX', 25, 5,
         'Internal Revenue Code section 851(b)(3)(B)',
         'No more than 25% of total assets in one issuer (other than government securities and other RICs) at each quarter end, as the BDC reported it for the latest quarter filed on or before the As Of date.',
         'BDCQ_RIC_LARGEST_ISSUER_PCT', 'Largest issuer, % of total assets (reported)');

    FOR v_def IN SELECT * FROM t_bdc_rule ORDER BY ord LOOP
        -- ---------- the rule ----------
        SELECT id INTO v_rule FROM compliance.rules WHERE rule_code = v_def.code AND client_id IS NULL;
        IF v_rule IS NULL THEN
            INSERT INTO compliance.rules (rule_code, rule_name, rule_category, anchor_domain_code, applies_to_all, is_active, description, metadata)
            VALUES (v_def.code, v_def.name, v_def.category, 'FUND', TRUE, TRUE, v_def.description, '{}'::jsonb)
            RETURNING id INTO v_rule;
        END IF;
        UPDATE compliance.rules
        SET rule_name = v_def.name, rule_category = v_def.category, anchor_domain_code = 'FUND',
            is_active = TRUE, applies_to_all = TRUE, description = v_def.description,
            metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                'family', 'BDC', 'bdc_test', v_def.key, 'bdc_order', v_def.ord, 'statute', v_def.statute,
                'warning_points', v_def.warn_points)
        WHERE id = v_rule;

        SELECT id INTO v_version FROM compliance.rule_versions WHERE rule_id = v_rule AND version_number = 1;
        IF v_version IS NULL THEN
            -- The version's numbers are the rule builder's preview limit only; each fund is scored
            -- against its own target row.
            INSERT INTO compliance.rule_versions (
                rule_id, version_number, valid_from, rule_name, description, base_domain_code,
                numerator_attribute_code, numerator_aggregation, denominator_scope, denominator_source,
                limit_direction, hard_limit_value, soft_limit_value, result_unit, metadata, is_active, change_reason)
            VALUES (v_rule, 1, DATE '2020-01-01', v_def.name, v_def.description, 'BDC_QUARTER',
                    COALESCE(v_def.attr, 'BDCQ_NET_ASSETS'), 'VALUE', 'SAME_GROUP', 'BASE',
                    v_def.direction, COALESCE(v_def.hard, 150),
                    CASE WHEN v_def.direction = 'MIN' THEN COALESCE(v_def.hard, 150) + v_def.warn_points ELSE v_def.hard - v_def.warn_points END,
                    'PERCENTAGE', '{}'::jsonb, TRUE, 'BDC rule library')
            RETURNING id INTO v_version;
        END IF;

        -- Lines and conditions are rewritten each run.
        DELETE FROM compliance.rule_conditions WHERE rule_version_id = v_version;
        DELETE FROM compliance.rule_measure_lines WHERE rule_version_id = v_version;

        -- Only a BDC is scored.
        INSERT INTO compliance.rule_conditions (rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator, filter_role)
        VALUES (v_version, 'ANCHOR', 1, 1, 'FUND_STRUCTURE', 'equals', 'PUBLIC_BDC', 'AND', 'WHERE');

        IF v_def.attr IS NOT NULL THEN
            INSERT INTO compliance.rule_measure_lines (rule_version_id, side, line_order, label, kind, attribute_code, path, required)
            VALUES (v_version, 'NUMERATOR', 1, v_def.line_label, 'VALUE', v_def.attr, v_up_to_fund, TRUE)
            RETURNING id INTO v_line;
            INSERT INTO compliance.rule_conditions (rule_version_id, measure_line_id, applies_to, filter_role, condition_group, condition_order, attribute_code, operator, value, logic_operator)
            VALUES (v_version, v_line, 'LINE', 'WHERE', 1, 1, 'BDCQ_PERIOD_END', 'latest', NULL, 'AND');
        ELSE
            -- Asset coverage: every line reads the same latest quarter.
            FOR v_line IN
                INSERT INTO compliance.rule_measure_lines (rule_version_id, side, line_order, label, kind, sign, attribute_code, path, required)
                VALUES
                    (v_version, 'NUMERATOR', 1, 'Net assets', 'VALUE', 1, 'BDCQ_NET_ASSETS', v_up_to_fund, TRUE),
                    (v_version, 'NUMERATOR', 2, 'Debt outstanding', 'VALUE', 1, 'BDCQ_DEBT_OUTSTANDING', v_up_to_fund, TRUE),
                    (v_version, 'NUMERATOR', 3, 'SBA debentures', 'VALUE', -1, 'BDCQ_SBA_DEBT', v_up_to_fund, FALSE),
                    (v_version, 'NUMERATOR', 4, 'Preferred stock', 'VALUE', 1, 'BDCQ_PREFERRED', v_up_to_fund, FALSE),
                    (v_version, 'DENOMINATOR', 1, 'Debt outstanding', 'VALUE', 1, 'BDCQ_DEBT_OUTSTANDING', v_up_to_fund, TRUE),
                    (v_version, 'DENOMINATOR', 2, 'SBA debentures', 'VALUE', -1, 'BDCQ_SBA_DEBT', v_up_to_fund, FALSE)
                RETURNING id
            LOOP
                INSERT INTO compliance.rule_conditions (rule_version_id, measure_line_id, applies_to, filter_role, condition_group, condition_order, attribute_code, operator, value, logic_operator)
                VALUES (v_version, v_line, 'LINE', 'WHERE', 1, 1, 'BDCQ_PERIOD_END', 'latest', NULL, 'AND');
            END LOOP;
        END IF;

        -- ---------- enrollment: each BDC's own target ----------
        FOR v_fund IN
            SELECT me.id
            FROM entity_instances.master_entities me
            WHERE me.domain_code = 'FUND' AND me.is_active
              AND compliance.get_text_value(me.id, 'FUND_STRUCTURE', CURRENT_DATE, now(), 'GOLDEN') = 'PUBLIC_BDC'
        LOOP
            CONTINUE WHEN EXISTS (
                SELECT 1 FROM compliance.rule_thresholds x
                WHERE x.rule_id = v_rule AND x.entity_id = v_fund.id
                  AND x.group_value IS NULL AND x.rank_from IS NULL AND x.rank_to IS NULL
            );
            v_min := v_def.hard;
            IF v_min IS NULL THEN
                SELECT g.val INTO v_min
                FROM compliance.get_numeric_values(ARRAY[v_fund.id], 'BDC_MIN_ASSET_COVERAGE_PCT', CURRENT_DATE, now(), 'GOLDEN') g
                LIMIT 1;
            END IF;
            CONTINUE WHEN v_min IS NULL;
            INSERT INTO compliance.rule_thresholds
                (rule_id, entity_id, hard_limit_value, soft_limit_value, limit_direction, applies, notes, valid_from)
            VALUES (
                v_rule, v_fund.id, v_min,
                CASE WHEN v_def.direction = 'MIN' THEN v_min + v_def.warn_points ELSE v_min - v_def.warn_points END,
                v_def.direction, TRUE,
                format('BDC rule library: %s %s %s%%, warning %s points inside it.',
                       v_def.statute, CASE WHEN v_def.direction = 'MIN' THEN 'minimum' ELSE 'maximum' END, trim_scale(v_min), trim_scale(v_def.warn_points))
                    || CASE WHEN v_def.hard IS NULL THEN ' Written from the fund''s Minimum Asset Coverage.' ELSE '' END,
                DATE '2020-01-01');
            v_targets := v_targets + 1;
        END LOOP;
    END LOOP;

    -- ---------- history: each BDC as of each quarter end and today ----------
    FOR v_def IN SELECT * FROM t_bdc_rule ORDER BY ord LOOP
        SELECT id INTO v_rule FROM compliance.rules WHERE rule_code = v_def.code AND client_id IS NULL;
        FOR v_fund IN
            SELECT DISTINCT t.entity_id AS id
            FROM compliance.rule_thresholds t
            WHERE t.rule_id = v_rule AND t.applies AND t.valid_to >= CURRENT_DATE
        LOOP
            FOR v_date IN
                SELECT DISTINCT d FROM (
                    SELECT left(compliance.get_text_value(q, 'BDCQ_PERIOD_END', CURRENT_DATE, now(), 'GOLDEN'), 10)::DATE AS d
                    FROM unnest(compliance.walk_path_flexible(ARRAY[v_fund.id], v_up_to_fund, CURRENT_DATE, now())) AS q
                    UNION SELECT CURRENT_DATE
                ) x
                WHERE d IS NOT NULL AND d <= CURRENT_DATE
                ORDER BY d
            LOOP
                CONTINUE WHEN EXISTS (
                    SELECT 1 FROM compliance.rule_evaluation_results r
                    WHERE r.rule_id = v_rule AND r.anchor_entity_id = v_fund.id AND r.as_of_date = v_date
                );
                PERFORM compliance.evaluate_rule(v_def.code, v_date, now(), NULL, NULL, v_fund.id);
                v_runs := v_runs + 1;
            END LOOP;
        END LOOP;
    END LOOP;

    RAISE NOTICE 'bdc_compliance_rules: 5 rules, % targets written, % runs scored', v_targets, v_runs;
END $$;

NOTIFY pgrst, 'reload schema';
