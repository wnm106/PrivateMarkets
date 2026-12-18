-- Rule conditions matched for many records at once give the same answer as
-- matching each record alone, the way the matcher did before
-- 20270715100000_match_conditions_for_many_records.
--
-- The reference below is the single-record matcher's loop, kept here as it was:
-- each condition answered by compliance.entity_condition_matches (its old
-- body), folded left to right within a group, any group matching. Every saved
-- rule version's BASE, ANCHOR and LINE conditions are checked over the sample
-- book's positions and funds, in one transaction that is rolled back.
BEGIN;

CREATE FUNCTION pg_temp.matches_one_by_one(p_entity_id uuid, p_conditions compliance.rule_conditions[], p_applies_to varchar, p_as_of date, p_knowledge timestamptz)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_group RECORD;
    v_cond compliance.rule_conditions;
    v_match BOOLEAN;
    v_result BOOLEAN;
    v_any BOOLEAN := FALSE;
    v_has BOOLEAN := FALSE;
BEGIN
    FOR v_group IN SELECT DISTINCT c.condition_group FROM unnest(p_conditions) c WHERE c.applies_to = p_applies_to LOOP
        v_has := TRUE;
        v_match := NULL;
        FOR v_cond IN SELECT c.* FROM unnest(p_conditions) c
                      WHERE c.applies_to = p_applies_to AND c.condition_group = v_group.condition_group
                      ORDER BY c.condition_order LOOP
            v_result := compliance.entity_condition_matches(p_entity_id, v_cond, p_as_of, p_knowledge, 'GOLDEN');
            IF v_match IS NULL THEN v_match := COALESCE(v_result, FALSE);
            ELSIF v_cond.logic_operator = 'OR' THEN v_match := v_match OR COALESCE(v_result, FALSE);
            ELSE v_match := v_match AND COALESCE(v_result, FALSE);
            END IF;
        END LOOP;
        IF v_match THEN v_any := TRUE; END IF;
    END LOOP;
    RETURN NOT v_has OR v_any;
END;
$$;

DO $$
DECLARE
    v_as_of CONSTANT date := DATE '2026-11-21';
    v_knowledge CONSTANT timestamptz := TIMESTAMPTZ '9999-12-31 23:59:59+00';
    v_set RECORD;
    v_ids uuid[];
    v_batch uuid[];
    v_single uuid[];
    v_reference uuid[];
    v_checked int := 0;
    v_matched int := 0;
BEGIN
    FOR v_set IN
        SELECT c.rule_version_id, c.applies_to,
               array_agg(c ORDER BY c.condition_group, c.condition_order) AS conditions
        FROM compliance.rule_conditions c
        GROUP BY c.rule_version_id, c.applies_to
    LOOP
        -- The records a condition set is usually asked about, and their client.
        SELECT array_agg(me.id ORDER BY me.id) INTO v_ids
        FROM (
            SELECT me.id FROM entity_instances.master_entities me
            WHERE me.domain_code = CASE WHEN v_set.applies_to = 'ANCHOR' THEN 'FUND' ELSE 'POSITION' END
            ORDER BY me.id
            LIMIT 120
        ) me;
        CONTINUE WHEN v_ids IS NULL;

        v_batch := compliance.entities_matching_conditions(v_ids, v_set.rule_version_id, v_set.applies_to, v_as_of, v_knowledge, 'GOLDEN');
        v_single := ARRAY(
            SELECT e FROM unnest(v_ids) WITH ORDINALITY AS z(e, ord)
            WHERE compliance.entity_matches_condition_set(e, v_set.conditions, v_set.applies_to, v_as_of, v_knowledge, 'GOLDEN')
            ORDER BY z.ord);
        v_reference := ARRAY(
            SELECT e FROM unnest(v_ids) WITH ORDINALITY AS z(e, ord)
            WHERE pg_temp.matches_one_by_one(e, v_set.conditions, v_set.applies_to, v_as_of, v_knowledge)
            ORDER BY z.ord);

        IF v_batch IS DISTINCT FROM v_reference THEN
            RAISE EXCEPTION 'Rule version % (%): % of % records matched at once, % one by one',
                v_set.rule_version_id, v_set.applies_to, cardinality(v_batch), cardinality(v_ids), cardinality(v_reference);
        END IF;
        IF v_single IS DISTINCT FROM v_reference THEN
            RAISE EXCEPTION 'Rule version % (%): the single-record matcher matched % of % records, the reference %',
                v_set.rule_version_id, v_set.applies_to, cardinality(v_single), cardinality(v_ids), cardinality(v_reference);
        END IF;
        v_checked := v_checked + 1;
        v_matched := v_matched + cardinality(v_reference);
    END LOOP;

    -- Groups and logic: (A OR B) in one group, C AND NOT C in another.
    DECLARE
        v_fund uuid;
        v_code text;
        v_conds compliance.rule_conditions[];
        v_out uuid[];
    BEGIN
        SELECT me.id, me.entity_code INTO v_fund, v_code FROM entity_instances.master_entities me WHERE me.domain_code = 'FUND' ORDER BY me.id LIMIT 1;
        IF v_fund IS NOT NULL THEN
            v_conds := ARRAY[
                jsonb_populate_record(NULL::compliance.rule_conditions, jsonb_build_object('applies_to', 'X', 'condition_group', 1, 'condition_order', 1, 'attribute_code', 'NO_SUCH_ATTRIBUTE', 'operator', 'is_not_null')),
                jsonb_populate_record(NULL::compliance.rule_conditions, jsonb_build_object('applies_to', 'X', 'condition_group', 1, 'condition_order', 2, 'logic_operator', 'OR', 'attribute_code', 'NO_SUCH_ATTRIBUTE', 'operator', 'is_null')),
                jsonb_populate_record(NULL::compliance.rule_conditions, jsonb_build_object('applies_to', 'X', 'condition_group', 2, 'condition_order', 1, 'attribute_code', 'NO_SUCH_ATTRIBUTE', 'operator', 'is_null')),
                jsonb_populate_record(NULL::compliance.rule_conditions, jsonb_build_object('applies_to', 'X', 'condition_group', 2, 'condition_order', 2, 'logic_operator', 'AND', 'attribute_code', 'NO_SUCH_ATTRIBUTE', 'operator', 'is_not_null'))
            ];
            v_out := compliance.entities_matching_condition_set(ARRAY[v_fund, v_fund], v_conds, 'X', v_as_of, v_knowledge, 'GOLDEN');
            IF v_out IS DISTINCT FROM ARRAY[v_fund, v_fund] THEN
                RAISE EXCEPTION 'An OR group should match every record, in order and once each: got %', v_out;
            END IF;
            v_out := compliance.entities_matching_condition_set(ARRAY[v_fund], v_conds[3:4], 'X', v_as_of, v_knowledge, 'GOLDEN');
            IF cardinality(v_out) <> 0 THEN
                RAISE EXCEPTION 'An AND group of a condition and its opposite should match nothing: got %', v_out;
            END IF;
            v_out := compliance.entities_matching_condition_set(ARRAY[v_fund], v_conds, 'NONE', v_as_of, v_knowledge, 'GOLDEN');
            IF v_out IS DISTINCT FROM ARRAY[v_fund] THEN
                RAISE EXCEPTION 'No conditions should match every record: got %', v_out;
            END IF;
        END IF;
    END;

    IF v_checked = 0 THEN
        RAISE EXCEPTION 'No saved condition set was checked; the sample book has no rule conditions';
    END IF;
    RAISE NOTICE 'Condition sets: % saved sets checked, % matches agree', v_checked, v_matched;
END;
$$;

ROLLBACK;
