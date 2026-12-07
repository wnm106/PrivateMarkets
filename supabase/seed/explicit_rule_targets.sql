-- Every target is an explicit threshold row.
--
-- Until 20261218100000_targets_are_thresholds_only a rule could be scored
-- against limits that were not a threshold row on the record:
--   * a blank row on a rule that reads its limit from an attribute on the
--     record (NAV, a single-issuer cap), from a limit line (a CLO deal's
--     indenture caps and note triggers) or from a limit_term;
--   * a rule that scores every anchor (metadata.score_all_anchors: deals,
--     credit facilities, statement periods) used the rule version's numbers,
--     or the attribute, for every record without a row.
--
-- This writes what each of those resolved to today into the record's own
-- threshold row, so nothing changes result when the engine stops reading
-- anything else. Run it before the migration. It reads values the same way the
-- evaluator did (compliance.evaluate_rule, 20261127100000) and changes no row
-- that already has a number. A record whose limit resolves to nothing gets no
-- row: it had no limit before and is no longer scored.
--
-- Limits that moved with the data (an attribute, a limit line) are now fixed
-- at today's value. Each written row's notes say where its number came from.

DO $backfill$
DECLARE
    v_as_of DATE := CURRENT_DATE;
    v_rule RECORD;
    v_anchor RECORD;
    v_row RECORD;
    v_meta JSONB;
    v_scope VARCHAR;
    v_soft NUMERIC;
    v_hard NUMERIC;
    v_val NUMERIC;
    v_from TEXT;
    v_filled INT := 0;
    v_added INT := 0;
    v_skipped INT := 0;
BEGIN
    FOR v_rule IN
        SELECT r.id AS rule_id, r.rule_code, r.is_active AS rule_active, v.*
        FROM compliance.rules r
        CROSS JOIN LATERAL compliance.resolve_rule_version(r.id, v_as_of, now()) v
        WHERE v.id IS NOT NULL
    LOOP
        v_meta := compliance.overlay_measure_lines(v_rule.id, COALESCE(v_rule.metadata, '{}'::jsonb));
        v_scope := COALESCE(v_rule.default_source_scope, 'GOLDEN');

        FOR v_anchor IN
            SELECT a.entity_id FROM compliance.get_anchor_entities(v_rule.rule_id, v_as_of, now()) a
        LOOP
            -- Who is scored today: a record with its own applying row, or every
            -- anchor of a rule that scores every anchor.
            IF NOT EXISTS (
                SELECT 1 FROM compliance.rule_thresholds t
                WHERE t.rule_id = v_rule.rule_id AND t.entity_id = v_anchor.entity_id
                  AND t.valid_from <= v_as_of AND t.valid_to >= v_as_of
            ) AND NOT COALESCE((v_meta->>'score_all_anchors')::BOOLEAN, FALSE) THEN
                CONTINUE;
            END IF;
            IF NOT compliance.entity_matches_conditions(v_anchor.entity_id, v_rule.id, 'ANCHOR', v_as_of, now(), v_scope) THEN
                CONTINUE;
            END IF;

            -- The limit as the evaluator worked it out with no row of numbers.
            v_hard := v_rule.hard_limit_value;
            v_soft := v_rule.soft_limit_value;
            v_from := 'the rule''s own limit';
            IF v_rule.hard_limit_attribute_code IS NOT NULL THEN
                v_val := NULL;
                SELECT g.val INTO v_val
                FROM compliance.get_numeric_values(ARRAY[v_anchor.entity_id], v_rule.hard_limit_attribute_code, v_as_of, now(), v_scope) g
                LIMIT 1;
                IF v_val IS NOT NULL THEN
                    v_hard := v_val;
                    v_soft := CASE WHEN v_rule.soft_limit_factor IS NOT NULL THEN v_val * v_rule.soft_limit_factor END;
                    v_from := COALESCE(compliance.attribute_label(v_rule.hard_limit_attribute_code, NULL), v_rule.hard_limit_attribute_code)
                              || ' on the record as of ' || v_as_of;
                END IF;
            END IF;
            IF v_meta ? 'limit_term' THEN
                v_val := compliance.eval_clo_term(v_anchor.entity_id, v_meta->'limit_term', v_as_of, now(), v_scope, NULL);
                IF v_val IS NOT NULL THEN
                    v_hard := v_val;
                    v_soft := CASE WHEN v_rule.soft_limit_factor IS NOT NULL THEN v_val * v_rule.soft_limit_factor END;
                    v_from := 'the rule''s limit line as of ' || v_as_of;
                END IF;
            END IF;

            -- Blank applying rows of a rule whose limit came from the record
            -- took that limit. Fill them in.
            IF v_rule.hard_limit_attribute_code IS NOT NULL OR v_meta ? 'limit_term' THEN
                FOR v_row IN
                    SELECT t.id FROM compliance.rule_thresholds t
                    WHERE t.rule_id = v_rule.rule_id AND t.entity_id = v_anchor.entity_id
                      AND t.valid_from <= v_as_of AND t.valid_to >= v_as_of
                      AND t.applies AND t.soft_limit_value IS NULL AND t.hard_limit_value IS NULL
                LOOP
                    IF v_soft IS NULL AND v_hard IS NULL THEN
                        v_skipped := v_skipped + 1;
                        CONTINUE;
                    END IF;
                    UPDATE compliance.rule_thresholds t
                    SET soft_limit_value = v_soft,
                        hard_limit_value = v_hard,
                        limit_direction = COALESCE(v_rule.limit_direction, t.limit_direction),
                        notes = concat_ws(' ', NULLIF(t.notes, ''), 'Set from ' || v_from || ' when targets became explicit.'),
                        updated_at = now()
                    WHERE t.id = v_row.id;
                    v_filled := v_filled + 1;
                END LOOP;
            END IF;

            -- A record scored without a row of its own gets one.
            IF v_rule.rule_active AND COALESCE((v_meta->>'score_all_anchors')::BOOLEAN, FALSE) AND NOT EXISTS (
                SELECT 1 FROM compliance.rule_thresholds t
                WHERE t.rule_id = v_rule.rule_id AND t.entity_id = v_anchor.entity_id
                  AND t.group_value IS NULL AND t.rank_from IS NULL AND t.rank_to IS NULL
                  AND t.valid_from <= v_as_of AND t.valid_to >= v_as_of
            ) THEN
                IF v_soft IS NULL AND v_hard IS NULL THEN
                    v_skipped := v_skipped + 1;
                    CONTINUE;
                END IF;
                INSERT INTO compliance.rule_thresholds
                    (rule_id, entity_id, soft_limit_value, hard_limit_value, applies, limit_direction, notes)
                VALUES
                    (v_rule.rule_id, v_anchor.entity_id, v_soft, v_hard, TRUE, COALESCE(v_rule.limit_direction, 'MAX'),
                     'Set from ' || v_from || ' when targets became explicit.');
                v_added := v_added + 1;
            END IF;
        END LOOP;
    END LOOP;

    RAISE NOTICE 'explicit_rule_targets: % blank rows filled, % rows added, % left with no limit', v_filled, v_added, v_skipped;
END
$backfill$;
