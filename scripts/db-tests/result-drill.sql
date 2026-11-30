-- The drill into a compliance result says what the evaluator scored.
-- For the newest 150 results of rules built from amounts: each counted sum,
-- count or weighted average line's records add up to the amount the result stored, read at the result's dates and under its pro
-- forma; and the explanation's numerator and denominator are the stored ones.
-- For the newest 150 results of simple rules, the records add up to the
-- numerator, unless the rule has logic of its own.
-- Run by scripts/db-tests/result-drill.ts. Everything is rolled back; any
-- failed check raises. See supabase/migrations/20261126140000_result_drill.sql.
BEGIN;
DO $$
DECLARE
    v_res RECORD;
    v_x JSONB;
    v_line JSONB;
    v_recs NUMERIC;
    v_want NUMERIC;
    v_checked INTEGER := 0;
    v_lines INTEGER := 0;
BEGIN
    FOR v_res IN
        SELECT picked.* FROM (
            (SELECT res.id, res.numerator_value, res.denominator_value
             FROM compliance.rule_evaluation_results res
             WHERE res.status <> 'ERROR'
               AND EXISTS (SELECT 1 FROM compliance.rule_measure_lines l WHERE l.rule_version_id = res.rule_version_id)
             ORDER BY res.evaluated_at DESC LIMIT 150)
            UNION ALL
            (SELECT res.id, res.numerator_value, res.denominator_value
             FROM compliance.rule_evaluation_results res
             WHERE res.status <> 'ERROR'
               AND NOT EXISTS (SELECT 1 FROM compliance.rule_measure_lines l WHERE l.rule_version_id = res.rule_version_id)
             ORDER BY res.evaluated_at DESC LIMIT 150)
        ) AS picked
    LOOP
        v_x := compliance.explain_result(v_res.id);
        IF (v_x ->> 'numerator')::NUMERIC IS DISTINCT FROM v_res.numerator_value
           OR (v_x ->> 'denominator')::NUMERIC IS DISTINCT FROM v_res.denominator_value THEN
            RAISE EXCEPTION 'Result %: the explanation''s numerator or denominator is not the stored one', v_res.id;
        END IF;
        IF v_x ->> 'layout' NOT IN ('SUMMARY', 'REPORT') THEN
            RAISE EXCEPTION 'Result %: layout %', v_res.id, v_x ->> 'layout';
        END IF;
        FOR v_line IN SELECT * FROM jsonb_array_elements(v_x -> 'lines') LOOP
            CONTINUE WHEN NOT COALESCE((v_line ->> 'counted')::BOOLEAN, FALSE)
                OR NOT COALESCE((v_line ->> 'has_records')::BOOLEAN, FALSE)
                OR COALESCE(v_line ->> 'kind', 'SUM') NOT IN ('SUM', 'COUNT', 'WAVG')
                OR v_line ->> 'value' IS NULL;
            -- A simple rule counts its records' numerators only when it adds them up,
            -- and a rule with logic of its own works from more than its records.
            CONTINUE WHEN v_x ->> 'shape' = 'SIMPLE' AND (v_line ->> 'side' <> 'NUMERATOR' OR v_line ->> 'kind' <> 'SUM' OR v_x ? 'logic');
            SELECT SUM(rec.contribution) INTO v_recs
            FROM compliance.result_line_records(v_res.id, v_line ->> 'side', (v_line ->> 'order')::INTEGER) AS rec;
            v_want := CASE WHEN v_line ->> 'kind' = 'WAVG' THEN (v_line ->> 'value')::NUMERIC ELSE (v_line ->> 'contribution')::NUMERIC END;
            IF abs(COALESCE(v_recs, 0) - v_want) > greatest(0.000001, abs(v_want) * 0.000000001) THEN
                RAISE EXCEPTION 'Result %, line %: the records add up to %, the result stored %', v_res.id, v_line ->> 'label', v_recs, v_want;
            END IF;
            v_lines := v_lines + 1;
        END LOOP;
        v_checked := v_checked + 1;
    END LOOP;
    RAISE NOTICE 'Result drill: % results, % lines reconciled', v_checked, v_lines;
END;
$$;
ROLLBACK;
