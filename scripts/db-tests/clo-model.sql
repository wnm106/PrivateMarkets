-- See clo-model.ts. Every check runs inside a transaction that is rolled back, after the CLO seeds
-- (clo_book.sql, clo_diversity_rule.sql, clo_model_sample.sql) have run.
--
-- 1. Legs alone parity: Granite Peak's book scored by compliance.proforma_snapshot equals the
--    same holdings sent as legs to compliance.proforma_snapshot_alone (the book left out), rule by
--    rule, value and status. The same legs added to the book (the ordinary pro forma) differ, so
--    the check can tell.
-- 2. The legs-alone setting is off again after the call, and on the error path.
-- 3. Without the setting, the scenario gates return what they did.
-- 4. The Cedar Point model reads as known: 42 targets, two dropped at the reshape, one target
--    ACTIVE before it and DROPPED after; 18 fills, four in the warehouse fund.

CREATE TEMP TABLE t_legs AS
WITH fund AS (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOB-GP-FUND'),
pos AS (
  SELECT r.parent_entity_id AS pid FROM entity_instances.entity_relationships r, fund
  WHERE r.child_entity_id = fund.id AND r.relationship_code = 'POSITION_FUND'
    AND r.valid_from <= DATE '2026-09-30' AND r.valid_to >= DATE '2026-09-30'
), sec AS (
  SELECT p.pid, r.child_entity_id AS sid FROM pos p
  JOIN entity_instances.entity_relationships r ON r.parent_entity_id = p.pid AND r.relationship_code = 'POSITION_SECURITY'
)
SELECT jsonb_build_object('security_id', s.sid,
  'par', compliance.get_numeric_value(s.pid, 'FUNDED_PAR_AMOUNT', DATE '2026-09-30', now(), NULL),
  'attributes', (SELECT jsonb_object_agg(a, compliance.get_text_value(s.pid, a, DATE '2026-09-30', now(), NULL))
                 FROM unnest(ARRAY['FAIR_MARKET_PRICE','CLO_EXPECTED_INTEREST','CLO_IS_DISCOUNT_OBLIGATION','CLO_DEFAULT_CARRY_VALUE',
                                   'CLO_DISCOUNT_HAIRCUT','CLO_IS_CREDIT_RISK','CLO_ACQUISITION_DATE','CLO_REINVESTMENT_ELIGIBLE','CLO_IS_UNSETTLED']) a
                 WHERE compliance.get_text_value(s.pid, a, DATE '2026-09-30', now(), NULL) IS NOT NULL)) AS leg
FROM sec s WHERE compliance.get_numeric_value(s.pid, 'FUNDED_PAR_AMOUNT', DATE '2026-09-30', now(), NULL) > 0;

DO $$
DECLARE
    v_fund UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOB-GP-FUND');
    v_legs JSONB := (SELECT jsonb_agg(leg) FROM t_legs);
    v_rows INT;
    v_differ INT;
    v_added INT;
    v_ids UUID[];
    v_cp UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-FUND');
    v_n INT;
BEGIN
    IF jsonb_array_length(coalesce(v_legs, '[]')) < 10 THEN RAISE EXCEPTION 'expected Granite Peak holdings as legs, got %', jsonb_array_length(coalesce(v_legs, '[]')); END IF;

    -- 1. Parity.
    CREATE TEMP TABLE t_book AS SELECT * FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, DATE '2026-09-30', now(), NULL, NULL);
    CREATE TEMP TABLE t_alone AS SELECT * FROM compliance.proforma_snapshot_alone(v_fund, v_legs, DATE '2026-09-30', now(), NULL, NULL);
    CREATE TEMP TABLE t_added AS SELECT * FROM compliance.proforma_snapshot(v_fund, v_legs, DATE '2026-09-30', now(), NULL, NULL);
    SELECT count(*) INTO v_rows FROM t_book;
    IF v_rows < 20 THEN RAISE EXCEPTION 'expected Granite Peak to be scored on its CLO rules, got % rows', v_rows; END IF;
    SELECT count(*) INTO v_differ FROM t_book b FULL JOIN t_alone a ON a.rule_code = b.rule_code AND a.group_by_value IS NOT DISTINCT FROM b.group_by_value
     WHERE b.computed_value IS DISTINCT FROM a.computed_value OR b.status IS DISTINCT FROM a.status;
    IF v_differ <> 0 THEN RAISE EXCEPTION 'legs alone: % of % rows differ from the book', v_differ, v_rows; END IF;
    SELECT count(*) INTO v_added FROM t_book b JOIN t_added d ON d.rule_code = b.rule_code AND d.group_by_value IS NOT DISTINCT FROM b.group_by_value
     WHERE b.computed_value IS DISTINCT FROM d.computed_value;
    IF v_added = 0 THEN RAISE EXCEPTION 'the book plus the same legs should differ from the book'; END IF;

    -- 2. The setting is off after the call, and after a refused call.
    IF coalesce(current_setting('compliance.legs_alone', true), '') NOT IN ('', 'off') THEN RAISE EXCEPTION 'legs alone left on after the call'; END IF;
    BEGIN
        PERFORM * FROM compliance.proforma_snapshot_alone(v_fund, '[]'::jsonb, DATE '2026-09-30', now(), NULL, NULL);
        RAISE EXCEPTION 'proforma_snapshot_alone with no legs should be refused';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM LIKE '%should be refused%' THEN RAISE; END IF;
    END;
    IF coalesce(current_setting('compliance.legs_alone', true), '') NOT IN ('', 'off') THEN RAISE EXCEPTION 'legs alone left on after a refused call'; END IF;

    -- 3. Without the setting the gate hands back what it was given.
    v_ids := ARRAY[v_fund, gen_random_uuid()];
    IF compliance.legs_alone_ids(v_ids, 'PF-anything', DATE '2026-09-30', now(), NULL) IS DISTINCT FROM v_ids THEN
        RAISE EXCEPTION 'legs_alone_ids changed the ids without the setting';
    END IF;

    -- 4. The Cedar Point model as known.
    IF v_cp IS NULL THEN RAISE EXCEPTION 'clo_model_sample.sql did not write CLOM-CP-FUND'; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities WHERE entity_code LIKE 'CLOM-CP-TGT-%';
    IF v_n <> 42 THEN RAISE EXCEPTION 'expected 42 targets, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities e
     WHERE e.entity_code LIKE 'CLOM-CP-TGT-%' AND compliance.get_text_value(e.id, 'TARGET_STATUS', DATE '2026-12-14', now(), NULL) = 'DROPPED';
    IF v_n <> 2 THEN RAISE EXCEPTION 'expected 2 dropped targets now, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities e
     WHERE e.entity_code LIKE 'CLOM-CP-TGT-%' AND compliance.get_text_value(e.id, 'TARGET_STATUS', DATE '2026-10-01', TIMESTAMPTZ '2026-10-01 12:00+00', NULL) = 'DROPPED';
    IF v_n <> 0 THEN RAISE EXCEPTION 'expected no dropped targets as known on 2026-10-01, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities e
     WHERE e.entity_code LIKE 'CLOM-CP-TGT-%' AND compliance.get_numeric_value(e.id, 'TARGET_PAR', DATE '2026-10-01', TIMESTAMPTZ '2026-10-01 12:00+00', NULL) > 0;
    IF v_n <> 40 THEN RAISE EXCEPTION 'expected 40 targets known on 2026-10-01 (two added at the reshape), got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.master_entities WHERE entity_code LIKE 'CLOM-CP-POS-%';
    IF v_n <> 18 THEN RAISE EXCEPTION 'expected 18 fills, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.entity_relationships r
      JOIN entity_instances.master_entities p ON p.id = r.parent_entity_id AND p.entity_code LIKE 'CLOM-CP-POS-%'
      JOIN entity_instances.master_entities f ON f.id = r.child_entity_id AND f.entity_code = 'CLOM-CP-WH'
     WHERE r.relationship_code = 'POSITION_FUND';
    IF v_n <> 4 THEN RAISE EXCEPTION 'expected 4 fills in the warehouse fund, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM entity_instances.entity_relationships r
      JOIN entity_instances.master_entities c ON c.id = r.parent_entity_id AND c.entity_code = 'CLOM-CP-FUND'
      JOIN entity_instances.master_entities w ON w.id = r.child_entity_id AND w.entity_code = 'CLOM-CP-WH'
     WHERE r.relationship_code = 'CLO_WAREHOUSE_FUND';
    IF v_n <> 1 THEN RAISE EXCEPTION 'expected the warehouse fund linked to the CLO once, got %', v_n; END IF;
END;
$$;

-- 5. Reshaping (20270370100000): resize and reprice a target, drop one and add an unplanned
--    name from a date, with a reason; the old values stay as they were before the date. A second
--    active target on a security and a change with no reason are refused. A baseline labels the
--    model as known now.
DO $$
DECLARE
    v_fund UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-FUND');
    t1 UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-TGT-01');
    t2 UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-TGT-02');
    v_sec UUID;
    v_model UUID;
    r JSONB;
    b JSONB;
    v_n INT;
BEGIN
    v_model := compliance.clo_live_model(v_fund, DATE '2026-12-14');
    IF v_model IS NULL THEN RAISE EXCEPTION 'clo_live_model found no model for Cedar Point'; END IF;
    -- The unplanned fill's security: held by a Cedar Point position, on no target.
    SELECT s.entity_id INTO v_sec
    FROM compliance.walk_relationship(ARRAY(SELECT id FROM entity_instances.master_entities WHERE entity_code LIKE 'CLOM-CP-POS-%'), 'POSITION_SECURITY', 'DOWN', FALSE, DATE '2026-12-14', now()) s
    WHERE NOT EXISTS (
        SELECT 1 FROM compliance.walk_relationship(ARRAY(SELECT w.entity_id FROM compliance.walk_relationship(ARRAY[v_model], 'TARGET_MODEL', 'UP', FALSE, DATE '2026-12-14', now()) w),
                                                   'TARGET_SECURITY', 'DOWN', FALSE, DATE '2026-12-14', now()) x WHERE x.entity_id = s.entity_id)
    LIMIT 1;
    IF v_sec IS NULL THEN RAISE EXCEPTION 'expected an unplanned fill in the sample'; END IF;

    r := public.clo_reshape_model(v_fund, jsonb_build_array(
            jsonb_build_object('targetId', t1, 'par', 12000000, 'price', 99.75),
            jsonb_build_object('targetId', t2, 'status', 'DROPPED'),
            jsonb_build_object('securityId', v_sec, 'par', 6000000, 'price', 99.5, 'name', 'Added at the desk')),
         DATE '2026-12-14', 'Desk rebalance', 'REBALANCE');
    IF (r ->> 'changed')::INT <> 2 OR (r ->> 'added')::INT <> 1 THEN RAISE EXCEPTION 'reshape reported %', r; END IF;
    IF compliance.get_numeric_value(t1, 'TARGET_PAR', DATE '2026-12-14', now(), NULL) <> 12000000
       OR compliance.get_numeric_value(t1, 'TARGET_PAR', DATE '2026-12-13', now(), NULL) = 12000000 THEN
        RAISE EXCEPTION 'resize should apply from 2026-12-14 only';
    END IF;
    IF compliance.get_text_value(t2, 'TARGET_STATUS', DATE '2026-12-14', now(), NULL) <> 'DROPPED' THEN RAISE EXCEPTION 'drop not written'; END IF;
    IF compliance.get_text_value(t1, 'TARGET_CHANGE_REASON', DATE '2026-12-14', now(), NULL) <> 'REBALANCE' THEN RAISE EXCEPTION 'reason code not written'; END IF;
    SELECT count(*) INTO v_n FROM compliance.walk_relationship(ARRAY[v_model], 'TARGET_MODEL', 'UP', FALSE, DATE '2026-12-14', now());
    IF v_n <> 43 THEN RAISE EXCEPTION 'expected 43 targets after the add, got %', v_n; END IF;
    BEGIN
        PERFORM public.clo_reshape_model(v_fund, jsonb_build_array(jsonb_build_object('securityId', v_sec, 'par', 1000000)), DATE '2026-12-14', 'again', 'OTHER');
        RAISE EXCEPTION 'a second active target on one security should be refused';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        PERFORM public.clo_reshape_model(v_fund, jsonb_build_array(jsonb_build_object('targetId', t1, 'par', 1)), DATE '2026-12-14', ' ', 'OTHER');
        RAISE EXCEPTION 'a change with no reason should be refused';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    b := public.clo_save_model_baseline(v_fund, 'After desk rebalance', DATE '2026-12-14');
    IF compliance.get_text_value((b ->> 'baselineId')::UUID, 'BASELINE_LABEL', DATE '2026-12-14', now(), NULL) <> 'After desk rebalance' THEN
        RAISE EXCEPTION 'baseline label not written';
    END IF;
    SELECT count(*) INTO v_n FROM compliance.walk_relationship(ARRAY[v_model], 'BASELINE_MODEL', 'UP', FALSE, DATE '2026-12-14', now());
    IF v_n <> 2 THEN RAISE EXCEPTION 'expected 2 baselines on the model, got %', v_n; END IF;
END;
$$;
