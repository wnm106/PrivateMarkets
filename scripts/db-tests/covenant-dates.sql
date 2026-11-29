-- See covenant-dates.ts. Every check runs inside a transaction that is rolled back.
-- A covenant quarter is read with the definition and level of its quarter end and the statement
-- figures on file on the As Of date. The stored value, the test, its history and the statement's
-- Covenant section give the same figure, and the test calls a stored value behind only when
-- recalculating would change it.
BEGIN;

CREATE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value TEXT, p_from DATE, p_to DATE DEFAULT DATE '9999-12-31', p_source TEXT DEFAULT 'INTERNAL')
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_attr metadata_register.attribute_register%ROWTYPE;
    v_source UUID;
BEGIN
    SELECT * INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = p_code;
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = p_source;
    IF v_attr.id IS NULL OR v_source IS NULL THEN RAISE EXCEPTION 'unknown attribute % or source %', p_code, p_source; END IF;
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric, golden_value_date,
        valid_from, valid_to, precedence_rank
    ) VALUES (
        p_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = p_entity), v_attr.id, v_source, p_value,
        CASE WHEN v_attr.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN p_value::NUMERIC END,
        CASE WHEN v_attr.data_type = 'DATE' THEN p_value::DATE END,
        p_from, p_to, COALESCE(v_attr.default_precedence_rank, 100)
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

-- The stored value, the test, the statement's section and the history at one As Of date.
CREATE FUNCTION pg_temp.expect(p_covenant UUID, p_statement UUID, p_as_of DATE, p_value NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_test JSONB := golden_master.covenant_summary(p_covenant, p_as_of, 8);
    v_section NUMERIC := golden_master.golden_numeric(p_statement, 'STATEMENT_COV_TOTAL_LEVERAGE'::varchar, p_as_of, 0);
    v_history NUMERIC;
BEGIN
    SELECT (point->>'value')::NUMERIC INTO v_history
    FROM jsonb_array_elements(v_test->'history') AS point WHERE point->>'testDate' = '2025-09-30';
    IF (v_test->>'value')::NUMERIC IS DISTINCT FROM p_value
       OR (v_test->>'stored')::NUMERIC IS DISTINCT FROM p_value
       OR (v_test->>'recalculated')::NUMERIC IS DISTINCT FROM p_value
       OR v_section IS DISTINCT FROM p_value
       OR (p_as_of >= DATE '2025-09-30' AND v_history IS DISTINCT FROM p_value) THEN
        RAISE EXCEPTION 'as of %, expected %: value %, stored %, recalculated %, statement %, history %',
            p_as_of, p_value, v_test->>'value', v_test->>'stored', v_test->>'recalculated', v_section, v_history;
    END IF;
END;
$$;

DO $$
DECLARE
    v_client UUID;
    v_deal UUID;
    v_issuer UUID;
    v_covenant UUID;
    v_debt_line UUID;
    v_revenue_line UUID;
    v_statement UUID;
    v_latest UUID;
    v_march UUID;
    v_attr UUID;
    v_end DATE;
    v_test JSONB;
    v_known TIMESTAMPTZ;
    v_next DATE;
BEGIN
    SELECT id INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = 'COVENANT_CURRENT';
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('COVENANT_DATES_TEST', 'Covenant dates test') RETURNING id INTO v_client;
    v_deal := pg_temp.record(v_client, 'DEAL', 'CD-DEAL');
    v_issuer := pg_temp.record(v_client, 'ISSUER', 'CD-ISSUER');
    v_covenant := pg_temp.record(v_client, 'DEAL_COVENANT', 'CD-COVENANT');
    v_debt_line := pg_temp.record(v_client, 'COVENANT_COMPONENT', 'CD-DEBT');
    v_revenue_line := pg_temp.record(v_client, 'COVENANT_COMPONENT', 'CD-REVENUE');
    PERFORM pg_temp.link(v_deal, v_issuer, 'DEAL_ISSUER');
    PERFORM pg_temp.link(v_covenant, v_deal, 'COVENANT_DEAL');
    PERFORM pg_temp.link(v_debt_line, v_covenant, 'COMPONENT_COVENANT');
    PERFORM pg_temp.link(v_revenue_line, v_covenant, 'COMPONENT_COVENANT');

    PERFORM pg_temp.put(v_covenant, 'COVENANT_METRIC', 'TOTAL_LEVERAGE', DATE '2024-01-01');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_DIRECTION', 'MAX', DATE '2024-01-01');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_FIRST_TEST', '2024-12-31', DATE '2024-01-01');
    -- The level steps down after the September quarter ends.
    PERFORM pg_temp.put(v_covenant, 'COVENANT_LEVEL', '4', DATE '2024-01-01', DATE '2025-10-14');
    PERFORM pg_temp.put(v_covenant, 'COVENANT_LEVEL', '3.5', DATE '2025-10-15');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_SIDE', 'NUMERATOR', DATE '2024-01-01');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_LINE', 'STATEMENT_DEBT', DATE '2024-01-01');
    PERFORM pg_temp.put(v_debt_line, 'COMPONENT_MEASURE', 'POINT', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_SIDE', 'DENOMINATOR', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_LINE', 'STATEMENT_REVENUE', DATE '2024-01-01');
    PERFORM pg_temp.put(v_revenue_line, 'COMPONENT_MEASURE', 'LTM', DATE '2024-01-01');

    -- Four quarters of 25 revenue and 300 debt. The March quarter is dated the 30th.
    FOREACH v_end IN ARRAY ARRAY[DATE '2024-12-31', DATE '2025-03-30', DATE '2025-06-30', DATE '2025-09-30'] LOOP
        v_statement := pg_temp.record(v_client, 'STATEMENT_PERIOD', 'CD-' || v_end);
        PERFORM pg_temp.link(v_statement, v_issuer, 'STATEMENT_ISSUER');
        PERFORM pg_temp.put(v_statement, 'STATEMENT_END', v_end::TEXT, DATE '2024-01-01');
        PERFORM pg_temp.put(v_statement, 'STATEMENT_REVENUE', '25', DATE '2024-01-01');
        PERFORM pg_temp.put(v_statement, 'STATEMENT_DEBT', '300', DATE '2024-01-01');
        IF v_end = DATE '2025-03-30' THEN v_march := v_statement; END IF;
        v_latest := v_statement;
    END LOOP;

    PERFORM golden_master.enqueue_calc(v_attr, v_covenant, DATE '2024-01-01', DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, v_covenant);
    PERFORM golden_master.refresh_statement_covenants(s.id)
    FROM entity_instances.master_entities s WHERE s.client_id = v_client AND s.domain_code = 'STATEMENT_PERIOD';
    -- The borrower's certificate sits beside the calculation from the September quarter end.
    PERFORM pg_temp.put(v_covenant, 'COVENANT_CURRENT', '3.2', DATE '2025-09-30', DATE '9999-12-31', 'BORROWER_CERTIFICATE');
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-09-30', 3);
    PERFORM pg_temp.expect(v_covenant, v_latest, CURRENT_DATE, 3);
    RAISE NOTICE 'ok: the stored value, the test, its history and the statement section agree';

    -- A correction to the September debt, dated six weeks after the quarter ends.
    v_known := clock_timestamp();
    PERFORM pg_temp.put(v_latest, 'STATEMENT_DEBT', '280', DATE '2025-11-14', DATE '9999-12-31', 'MANUAL');
    v_test := golden_master.covenant_summary(v_covenant, DATE '2025-11-14', 0);
    IF (v_test->>'value')::NUMERIC <> 2.8 OR (v_test->>'stored')::NUMERIC <> 3 OR (v_test->>'recalculated')::NUMERIC <> 2.8 THEN
        RAISE EXCEPTION 'before recalculating, the stored value should be behind: %', v_test - 'components' - 'history';
    END IF;
    -- The jobs the edit queued store it from its own date.
    PERFORM golden_master.process_calc_invalidations(500, v_covenant);
    PERFORM golden_master.process_calc_invalidations(500, v_latest);
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-09-30', 3);
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-11-13', 3);
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-11-14', 2.8);
    RAISE NOTICE 'ok: a figure dated after the quarter end counts from its date, and an earlier As Of does not see it';
    -- Beside a certificate, the past periods written again still read as the golden value.
    IF golden_master.golden_numeric(v_covenant, 'COVENANT_CURRENT'::varchar, DATE '2025-09-30', 0) IS DISTINCT FROM 3
       OR golden_master.golden_numeric(v_covenant, 'COVENANT_CURRENT'::varchar, DATE '2025-11-13', 0) IS DISTINCT FROM 3
       OR golden_master.golden_numeric(v_covenant, 'COVENANT_CURRENT'::varchar, DATE '2025-11-14', 0) IS DISTINCT FROM 2.8
       OR golden_master.golden_numeric(v_covenant, 'COVENANT_CURRENT'::varchar, DATE '2026-06-30', 0) IS DISTINCT FROM 2.8 THEN
        RAISE EXCEPTION 'a certificate blanked the golden value on a past date';
    END IF;
    RAISE NOTICE 'ok: beside a certificate, past dates still read the calculation as golden';

    -- Recalculating writes the same periods the queued jobs did.
    PERFORM golden_master.enqueue_calc(v_attr, v_covenant, DATE '2024-01-01', DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, v_covenant);
    PERFORM golden_master.refresh_statement_covenants(v_latest);
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-11-13', 3);
    PERFORM pg_temp.expect(v_covenant, v_latest, DATE '2025-11-14', 2.8);
    PERFORM pg_temp.expect(v_covenant, v_latest, CURRENT_DATE, 2.8);
    RAISE NOTICE 'ok: recalculating leaves nothing behind';

    -- The level is the quarter end's, not the one stepped down to since.
    v_test := golden_master.covenant_summary(v_covenant, DATE '2025-11-14', 0);
    IF (v_test->>'level')::NUMERIC <> 4
       OR golden_master.golden_numeric(v_latest, 'STATEMENT_COV_TOTAL_LEVERAGE_LIMIT'::varchar, DATE '2025-11-14', 0) <> 4 THEN
        RAISE EXCEPTION 'the level is not the quarter end''s: %', v_test->>'level';
    END IF;
    RAISE NOTICE 'ok: the definition and level are the quarter end''s';

    -- An earlier quarter tested with the figures on file on a later date.
    IF (golden_master.covenant_summary(v_covenant, DATE '2025-11-14', 0, DATE '2025-09-30')->>'value')::NUMERIC <> 2.8
       OR (golden_master.covenant_summary(v_covenant, DATE '2025-11-13', 0, DATE '2025-09-30')->>'value')::NUMERIC <> 3 THEN
        RAISE EXCEPTION 'a quarter asked for does not use the figures of the As Of date';
    END IF;
    v_test := golden_master.covenant_summary(v_covenant, DATE '2025-03-31', 1);
    IF v_test->>'definitionDate' <> '2025-03-30'
       OR (v_test->'history'->0->>'value')::NUMERIC IS DISTINCT FROM golden_master.golden_numeric(v_march, 'STATEMENT_COV_TOTAL_LEVERAGE'::varchar, DATE '2025-03-31', 0) THEN
        RAISE EXCEPTION 'a quarter dated the 30th does not agree with its statement: %', v_test - 'components';
    END IF;
    RAISE NOTICE 'ok: an earlier quarter, and a quarter dated the 30th, agree';

    -- Stored values keep what was known before the correction. This reads the statement's value,
    -- which has one source: inside one transaction golden_source_at answers with today's marker.
    IF (golden_master.golden_literal(v_latest, 'STATEMENT_COV_TOTAL_LEVERAGE'::varchar, DATE '2025-11-14', 0, v_known) #>> '{}')::NUMERIC <> 3 THEN
        RAISE EXCEPTION 'an earlier knowledge date does not read the value known then';
    END IF;
    RAISE NOTICE 'ok: an earlier knowledge date reads the value known then';

    -- A change inside the open quarter is stored at once and runs again at the quarter end.
    PERFORM golden_master.enqueue_calc(v_attr, v_covenant, CURRENT_DATE, DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, v_covenant);
    v_next := golden_master.next_calc_date((SELECT id FROM metadata_register.calc_definitions WHERE attribute_id = v_attr), CURRENT_DATE);
    IF v_next > CURRENT_DATE AND NOT EXISTS (
        SELECT 1 FROM golden_master.calc_invalidations
        WHERE calc_attribute_id = v_attr AND entity_id = v_covenant AND status = 'PENDING' AND not_before = v_next
    ) THEN
        RAISE EXCEPTION 'the run at % was not kept', v_next;
    END IF;
    PERFORM pg_temp.expect(v_covenant, v_latest, CURRENT_DATE, 2.8);
    RAISE NOTICE 'ok: a change in the open quarter is stored now and kept for the quarter end';

    -- A statement whose figures are old but whose link starts today.
    v_statement := pg_temp.record(v_client, 'STATEMENT_PERIOD', 'CD-LINKED-TODAY');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_END', '2025-10-31', DATE '2024-01-01');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_REVENUE', '25', DATE '2024-01-01');
    PERFORM pg_temp.put(v_statement, 'STATEMENT_DEBT', '200', DATE '2024-01-01');
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    VALUES (v_statement, v_issuer, 'STATEMENT_ISSUER', 'STATEMENT_ISSUER', CURRENT_DATE);
    PERFORM golden_master.enqueue_calc(v_attr, v_covenant, DATE '2024-01-01', DATE '9999-12-31', NULL, NULL, NULL);
    PERFORM golden_master.process_calc_invalidations(500, v_covenant);
    v_test := golden_master.covenant_summary(v_covenant, CURRENT_DATE, 0);
    IF (v_test->>'value')::NUMERIC <> 2 OR (v_test->>'stored')::NUMERIC <> 2 OR (v_test->>'recalculated')::NUMERIC <> 2 THEN
        RAISE EXCEPTION 'a statement linked today is not stored: %', v_test - 'components' - 'history';
    END IF;
    RAISE NOTICE 'ok: recalculating stores a statement linked since the last figure changed';
END $$;
ROLLBACK;
