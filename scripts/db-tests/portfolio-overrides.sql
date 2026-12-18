-- See portfolio-overrides.ts. Every check runs inside a transaction that is rolled back, after the CLO seeds
-- (clo_book.sql, clo_diversity_rule.sql) and supabase/seed/portfolio_overrides.sql have run.
--
-- 1. The industry attribute is open to overrides; the seed is rerunnable.
-- 2. The engine's group reader, given the industry rule's own path, puts one issuer's positions in the
--    manager's industry in that CLO only, and in no other CLO.
-- 3. The CLO's scored tests move with it (the industry concentration rule and the diversity score), and are
--    exactly as before once the override is cleared.
-- 4. Dates and history: before the start date, and as known before it was set, the global value reads.
-- 5. Refusals: a value not on the industry list, an attribute that is not open, a blank reason.

DO $$
DECLARE
    v_fund UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOB-GP-FUND');
    v_other UUID := (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-FUND');
    v_asof DATE := DATE '2026-09-30';
    v_path JSONB;
    v_pos UUID[];
    v_other_pos UUID[];
    v_subject UUID;
    v_old TEXT;
    v_new TEXT;
    v_n INT;
    v_stamp TIMESTAMPTZ;
BEGIN
    -- 1.
    IF NOT EXISTS (
        SELECT 1 FROM metadata_register.override_attributes oa
        JOIN metadata_register.attribute_register ar ON ar.id = oa.attribute_id
        WHERE ar.attribute_code = 'MOODYS_INDUSTRY_CODE'
    ) THEN RAISE EXCEPTION 'the industry attribute should be open to overrides'; END IF;

    -- 2.
    SELECT v.group_by_path INTO v_path FROM compliance.rule_versions v
    WHERE v.group_by_attribute_code = 'MOODYS_INDUSTRY_CODE' AND v.group_by_path IS NOT NULL LIMIT 1;
    IF v_path IS NULL THEN RAISE EXCEPTION 'expected a rule that groups by industry'; END IF;
    SELECT array_agg(r.parent_entity_id) INTO v_pos FROM entity_instances.entity_relationships r
    WHERE r.child_entity_id = v_fund AND r.relationship_code = 'POSITION_FUND' AND r.valid_from <= v_asof AND r.valid_to >= v_asof;
    SELECT array_agg(r.parent_entity_id) INTO v_other_pos FROM entity_instances.entity_relationships r
    WHERE r.child_entity_id = v_other AND r.relationship_code = 'POSITION_FUND' AND r.valid_from <= v_asof AND r.valid_to >= v_asof;
    IF coalesce(cardinality(v_pos), 0) < 5 THEN RAISE EXCEPTION 'expected Granite Peak positions, got %', coalesce(cardinality(v_pos), 0); END IF;

    CREATE TEMP TABLE t_g0 AS SELECT * FROM compliance.group_membership(v_pos, v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof, now(), NULL);
    CREATE TEMP TABLE t_o0 AS SELECT * FROM compliance.group_membership(coalesce(v_other_pos, '{}'), v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof, now(), NULL);
    SELECT subject_id, group_key INTO v_subject, v_old FROM t_g0 WHERE subject_id IS NOT NULL AND group_key <> '__UNASSIGNED__' ORDER BY base_id LIMIT 1;
    IF v_subject IS NULL THEN RAISE EXCEPTION 'expected an issuer with an industry'; END IF;
    SELECT lv.value_code INTO v_new
    FROM metadata_register.attribute_register ar
    JOIN metadata_register.reference_lists l ON l.list_code = ar.reference_list_code
    JOIN metadata_register.reference_list_values lv ON lv.list_id = l.id
    WHERE ar.attribute_code = 'MOODYS_INDUSTRY_CODE' AND lv.value_code <> v_old ORDER BY lv.value_code LIMIT 1;
    IF v_new IS NULL THEN RAISE EXCEPTION 'expected a second industry on the list'; END IF;

    CREATE TEMP TABLE t_p0 AS SELECT * FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, v_asof, now(), NULL, NULL);
    PERFORM pg_sleep(0.01);
    v_stamp := clock_timestamp();
    PERFORM pg_sleep(0.01);
    PERFORM public.set_portfolio_override(v_fund, v_subject, 'MOODYS_INDUSTRY_CODE', v_new, 'Manager view', v_asof - 30, 'Test');

    CREATE TEMP TABLE t_g1 AS SELECT * FROM compliance.group_membership(v_pos, v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof, clock_timestamp(), NULL);
    SELECT count(*) INTO v_n FROM t_g1 g JOIN t_g0 b USING (base_id) WHERE g.subject_id = v_subject AND g.group_key = v_new AND b.group_key = v_old;
    IF v_n = 0 THEN RAISE EXCEPTION 'the issuer''s positions should read the manager''s industry'; END IF;
    SELECT count(*) INTO v_n FROM t_g1 g JOIN t_g0 b USING (base_id) WHERE g.subject_id IS DISTINCT FROM v_subject AND g.group_key IS DISTINCT FROM b.group_key;
    IF v_n <> 0 THEN RAISE EXCEPTION 'only the overridden issuer''s positions should move, % others did', v_n; END IF;
    SELECT count(*) INTO v_n FROM compliance.group_membership(coalesce(v_other_pos, '{}'), v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof, clock_timestamp(), NULL) g
      JOIN t_o0 b USING (base_id) WHERE g.group_key IS DISTINCT FROM b.group_key;
    IF v_n <> 0 THEN RAISE EXCEPTION 'another CLO should not see the override, % positions moved', v_n; END IF;

    -- 3.
    CREATE TEMP TABLE t_p1 AS SELECT * FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, v_asof, clock_timestamp(), NULL, NULL);
    SELECT count(*) INTO v_n FROM t_p0 a FULL JOIN t_p1 b ON b.rule_code = a.rule_code AND b.group_by_value IS NOT DISTINCT FROM a.group_by_value
     WHERE a.computed_value IS DISTINCT FROM b.computed_value;
    IF v_n = 0 THEN RAISE EXCEPTION 'the scored tests should move with the override'; END IF;

    -- 4.
    SELECT count(*) INTO v_n FROM compliance.group_membership(v_pos, v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof - 60, clock_timestamp(), NULL) g
      JOIN t_g0 b USING (base_id) WHERE g.group_key IS DISTINCT FROM b.group_key;
    IF v_n <> 0 THEN RAISE EXCEPTION 'before the start date the global value should read, % differ', v_n; END IF;
    SELECT count(*) INTO v_n FROM compliance.group_membership(v_pos, v_path, 'MOODYS_INDUSTRY_CODE', '{}'::jsonb, v_asof, v_stamp, NULL) g
      JOIN t_g0 b USING (base_id) WHERE g.group_key IS DISTINCT FROM b.group_key;
    IF v_n <> 0 THEN RAISE EXCEPTION 'as known before it was set the global value should read, % differ', v_n; END IF;

    -- Clearing returns every test to what it was.
    PERFORM public.clear_portfolio_override(v_fund, v_subject, 'MOODYS_INDUSTRY_CODE', v_asof - 30, 'Test');
    CREATE TEMP TABLE t_p2 AS SELECT * FROM compliance.proforma_snapshot(v_fund, '[]'::jsonb, v_asof, clock_timestamp(), NULL, NULL);
    SELECT count(*) INTO v_n FROM t_p0 a FULL JOIN t_p2 b ON b.rule_code = a.rule_code AND b.group_by_value IS NOT DISTINCT FROM a.group_by_value
     WHERE a.computed_value IS DISTINCT FROM b.computed_value OR a.status IS DISTINCT FROM b.status;
    IF v_n <> 0 THEN RAISE EXCEPTION 'cleared, the tests should be as before, % rows differ', v_n; END IF;

    -- 5.
    BEGIN
        PERFORM public.set_portfolio_override(v_fund, v_subject, 'MOODYS_INDUSTRY_CODE', 'NOT_ON_THE_LIST', 'x', v_asof, 'Test');
        RAISE EXCEPTION 'a value not on the industry list should be refused';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    BEGIN
        PERFORM public.set_portfolio_override(v_fund, v_subject, 'FUNDED_PAR_AMOUNT', '1', 'x', v_asof, 'Test');
        RAISE EXCEPTION 'an attribute that is not open should be refused';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    BEGIN
        PERFORM public.set_portfolio_override(v_fund, v_subject, 'MOODYS_INDUSTRY_CODE', v_new, '  ', v_asof, 'Test');
        RAISE EXCEPTION 'a blank reason should be refused';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
END $$;
