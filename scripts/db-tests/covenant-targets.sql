-- See covenant-targets.ts. Every check runs inside a transaction that is rolled back.
-- Storing a statement's covenant limits writes its targets in compliance.rule_thresholds, from the
-- rule's target_from metadata, so the quarter is scored without anyone typing one. A restated limit
-- updates the row and its notes keep the old numbers; a blank limit writes no row; a queued
-- calculation that stores a new quarter's limit writes its target too.
BEGIN;

CREATE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value TEXT, p_from DATE, p_to DATE DEFAULT DATE '9999-12-31', p_source TEXT DEFAULT 'INTERNAL')
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_attr metadata_register.attribute_register%ROWTYPE;
    v_source UUID;
    v_rank INT;
BEGIN
    SELECT * INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = p_code;
    SELECT id, precedence_rank INTO v_source, v_rank FROM entity_instances.source_registry WHERE source_code = p_source;
    IF v_attr.id IS NULL OR v_source IS NULL THEN RAISE EXCEPTION 'unknown attribute % or source %', p_code, p_source; END IF;
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric, golden_value_date,
        valid_from, valid_to, precedence_rank
    ) VALUES (
        p_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = p_entity), v_attr.id, v_source, p_value,
        CASE WHEN v_attr.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN p_value::NUMERIC END,
        CASE WHEN v_attr.data_type = 'DATE' THEN p_value::DATE END,
        p_from, p_to, COALESCE(v_rank, v_attr.default_precedence_rank, 100)
    );
END;
$$;

CREATE FUNCTION pg_temp.record(p_client UUID, p_domain TEXT, p_code TEXT)
RETURNS UUID
LANGUAGE sql
AS $$
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (p_client, p_domain, p_code, p_code)
    RETURNING id;
$$;

CREATE FUNCTION pg_temp.link(p_parent UUID, p_child UUID, p_code TEXT)
RETURNS VOID
LANGUAGE sql
AS $$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    VALUES (p_parent, p_child, p_code, p_code, DATE '2024-01-01');
$$;

CREATE FUNCTION pg_temp.statement(p_client UUID, p_issuer UUID, p_end DATE)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_statement UUID := pg_temp.record(p_client, 'STATEMENT_PERIOD', 'CT-' || p_end);
BEGIN
    PERFORM pg_temp.link(v_statement, p_issuer, 'STATEMENT_ISSUER');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_END', p_end::TEXT, DATE '2024-01-01');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_REVENUE', '25', DATE '2024-01-01');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_DEBT', '300', DATE '2024-01-01');
    RETURN v_statement;
END;
$$;

-- What public.recalculate_covenant does once it has checked the caller may write the covenant (this
-- test runs with no signed-in user): name the load for the targets' notes, store the covenant, then
-- the borrower's statements.
CREATE FUNCTION pg_temp.load(p_covenant UUID, p_set_by TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM set_config('compliance.target_set_by', p_set_by, true);
    PERFORM golden_master.enqueue_calc(
        (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'COVENANT_CURRENT'),
        p_covenant, DATE '2024-01-01', DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, p_covenant);
    PERFORM golden_master.refresh_statement_covenants(s.id)
    FROM unnest(golden_master.related_ids(
        p_covenant, 'DOWN', ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'], CURRENT_DATE
    )) AS s(id);
    PERFORM set_config('compliance.target_set_by', '', true);
END;
$$;

DO $$
DECLARE
    v_limit_code CONSTANT TEXT := 'STATEMENT_COV_TOTAL_LEVERAGE_LIMIT';
    v_rule compliance.rules%ROWTYPE;
    v_share NUMERIC;
    v_client UUID;
    v_deal UUID;
    v_issuer UUID;
    v_covenant UUID;
    v_debt_line UUID;
    v_revenue_line UUID;
    v_before_first UUID;
    v_latest UUID;
    v_new UUID;
    v_end DATE;
    v_row compliance.rule_thresholds%ROWTYPE;
    v_count INT;
    v_run UUID;
    v_result compliance.rule_evaluation_results%ROWTYPE;
BEGIN
    -- The rule that reads this limit. Give it target_from as the seed does, if the database has no seed.
    SELECT r.* INTO v_rule
    FROM compliance.rules r
    CROSS JOIN LATERAL compliance.resolve_rule_version(r.id, CURRENT_DATE, now()) v
    WHERE v.id IS NOT NULL AND v.hard_limit_attribute_code = v_limit_code AND r.client_id IS NULL
    LIMIT 1;
    IF v_rule.id IS NULL THEN RAISE EXCEPTION 'no rule reads %', v_limit_code; END IF;
    UPDATE compliance.rule_versions v
    SET metadata = COALESCE(v.metadata, '{}'::jsonb) || jsonb_build_object('target_from',
            jsonb_build_object('attribute', v_limit_code, 'warning_share', 0.9))
    WHERE v.rule_id = v_rule.id AND v.system_to > now() AND NOT (COALESCE(v.metadata, '{}'::jsonb) ? 'target_from');
    SELECT NULLIF(v.metadata #>> '{target_from,warning_share}', '')::NUMERIC INTO v_share
    FROM compliance.resolve_rule_version(v_rule.id, CURRENT_DATE, clock_timestamp()) v;

    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('COVENANT_TARGETS_TEST', 'Covenant targets test') RETURNING id INTO v_client;
    v_deal := pg_temp.record(v_client, 'DEAL', 'CT-DEAL');
    v_issuer := pg_temp.record(v_client, 'ISSUER', 'CT-ISSUER');
    v_covenant := pg_temp.record(v_client, 'DEAL_COVENANT', 'CT-COVENANT');
    v_debt_line := pg_temp.record(v_client, 'COVENANT_COMPONENT', 'CT-DEBT');
    v_revenue_line := pg_temp.record(v_client, 'COVENANT_COMPONENT', 'CT-REVENUE');
    PERFORM pg_temp.link(v_deal, v_issuer, 'DEAL_ISSUER');
    PERFORM pg_temp.link(v_covenant, v_deal, 'COVENANT_DEAL');
    PERFORM pg_temp.link(v_debt_line, v_covenant, 'COMPONENT_COVENANT');
    PERFORM pg_temp.link(v_revenue_line, v_covenant, 'COMPONENT_COVENANT');

    PERFORM pg_temp.put(v_covenant, 'COVENANT_METRIC', 'TOTAL_LEVERAGE', DATE '2024-01-01');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_DIRECTION', 'MAX', DATE '2024-01-01');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_FIRST_TEST', '2024-12-31', DATE '2024-01-01');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_LEVEL', '4', DATE '2024-01-01');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_SIDE', 'NUMERATOR', DATE '2024-01-01');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_LINE', 'STATEMENT_DEBT', DATE '2024-01-01');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_MEASURE', 'POINT', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_SIDE', 'DENOMINATOR', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_LINE', 'STATEMENT_REVENUE', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_MEASURE', 'LTM', DATE '2024-01-01');

    -- A quarter before the first test, then four tested quarters of 25 revenue and 300 debt.
    v_before_first := pg_temp.statement(v_client, v_issuer, DATE '2024-09-30');
    FOREACH v_end IN ARRAY ARRAY[DATE '2024-12-31', DATE '2025-03-31', DATE '2025-06-30', DATE '2025-09-30'] LOOP
        v_latest := pg_temp.statement(v_client, v_issuer, v_end);
    END LOOP;

    -- The load: the covenant and the borrower's statements are stored again.
    PERFORM pg_temp.load(v_covenant, 'the test certificate for 2025-09-30');

    SELECT * INTO v_row FROM compliance.rule_thresholds WHERE rule_id = v_rule.id AND entity_id = v_latest;
    IF v_row.id IS NULL THEN
        RAISE EXCEPTION 'loading the quarter wrote no target';
    END IF;
    IF v_row.hard_limit_value <> 4 OR v_row.soft_limit_value IS DISTINCT FROM 4 * v_share
       OR v_row.limit_direction <> 'MAX' OR NOT v_row.applies
       OR v_row.group_value IS NOT NULL OR v_row.rank_from IS NOT NULL THEN
        RAISE EXCEPTION 'the target is not the limit: hard %, warning %, direction %, applies %',
            v_row.hard_limit_value, v_row.soft_limit_value, v_row.limit_direction, v_row.applies;
    END IF;
    IF v_row.notes NOT LIKE '%the test certificate for 2025-09-30%' THEN
        RAISE EXCEPTION 'the notes do not name the certificate: %', v_row.notes;
    END IF;
    SELECT count(*) INTO v_count FROM compliance.rule_thresholds t
    JOIN entity_instances.master_entities me ON me.id = t.entity_id
    WHERE t.rule_id = v_rule.id AND me.client_id = v_client;
    IF v_count <> 4 THEN
        RAISE EXCEPTION 'expected a target on each of the 4 tested quarters, found %', v_count;
    END IF;
    RAISE NOTICE 'ok: loading writes each tested quarter''s target from its limit, with the certificate in its notes';

    IF EXISTS (SELECT 1 FROM compliance.rule_thresholds WHERE entity_id = v_before_first) THEN
        RAISE EXCEPTION 'a quarter with a blank limit got a target';
    END IF;
    RAISE NOTICE 'ok: a blank limit writes no target';

    -- The quarter is scored against its own row.
    v_run := compliance.evaluate_rule(v_rule.rule_code, CURRENT_DATE, clock_timestamp(), NULL, NULL, v_latest);
    SELECT * INTO v_result FROM compliance.rule_evaluation_results WHERE run_id = v_run AND anchor_entity_id = v_latest;
    IF v_result.id IS NULL OR v_result.hard_limit_value IS DISTINCT FROM 4 OR v_result.computed_value IS DISTINCT FROM 3 THEN
        RAISE EXCEPTION 'the quarter was not scored against its target: value %, limit %, status %',
            v_result.computed_value, v_result.hard_limit_value, v_result.status;
    END IF;
    RAISE NOTICE 'ok: the loaded quarter is scored (% against %)', v_result.computed_value, v_result.hard_limit_value;

    -- Loading again with nothing changed leaves the row as it was.
    PERFORM pg_temp.load(v_covenant, 'a second load');
    IF (SELECT notes FROM compliance.rule_thresholds WHERE id = v_row.id) IS DISTINCT FROM v_row.notes THEN
        RAISE EXCEPTION 'an unchanged limit rewrote the target';
    END IF;
    RAISE NOTICE 'ok: an unchanged limit leaves the target alone';

    -- A restated certificate: the level is 3.5 from the start.
    PERFORM pg_temp.put(v_covenant, 'COVENANT_LEVEL', '3.5', DATE '2024-01-01', DATE '9999-12-31', 'IMPORT');
    PERFORM pg_temp.load(v_covenant, 'the restated certificate for 2025-09-30');
    SELECT * INTO v_row FROM compliance.rule_thresholds WHERE id = v_row.id;
    IF v_row.hard_limit_value <> 3.5 OR v_row.soft_limit_value IS DISTINCT FROM 3.5 * v_share THEN
        RAISE EXCEPTION 'the restated limit did not update the target: hard %, warning %', v_row.hard_limit_value, v_row.soft_limit_value;
    END IF;
    IF v_row.notes NOT LIKE '%the restated certificate for 2025-09-30%' OR v_row.notes NOT LIKE '%Was 4%' THEN
        RAISE EXCEPTION 'the notes do not say what restated it and what it was: %', v_row.notes;
    END IF;
    SELECT count(*) INTO v_count FROM compliance.rule_thresholds WHERE rule_id = v_rule.id AND entity_id = v_latest;
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'a restatement added a row instead of updating it: % rows', v_count;
    END IF;
    RAISE NOTICE 'ok: a restated limit updates the row in place and its notes keep the old numbers';

    -- A new quarter whose limit is stored by a queued calculation, not a recalculation.
    v_new := pg_temp.statement(v_client, v_issuer, DATE '2025-12-31');
    PERFORM golden_master.enqueue_calc(
        (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = v_limit_code),
        v_new, DATE '2020-01-01', DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, v_new);
    SELECT * INTO v_row FROM compliance.rule_thresholds WHERE rule_id = v_rule.id AND entity_id = v_new;
    IF v_row.id IS NULL OR v_row.hard_limit_value <> 3.5 THEN
        RAISE EXCEPTION 'a limit stored by a queued calculation wrote no target: %', v_row.hard_limit_value;
    END IF;
    RAISE NOTICE 'ok: a limit stored by a queued calculation writes the target';
END $$;
ROLLBACK;
