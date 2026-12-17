-- A sample underwritten case for each sample borrower. Safe to run again.
--
-- Our underwritten case is a set of plan statements with basis UNDERWRITTEN
-- (20270430100000_underwritten_statements.sql). The sample borrowers have reported
-- quarters and the borrower's forecast but no case of ours, so a deal's Financials
-- tab has nothing to set the quarters against. This writes one.
--
-- Every borrower with reported quarterly statements gets a case for each quarter
-- it has a statement for, reported or forecast. Its first quarter is the base and
-- matches what was reported. After that the case is a little more hopeful than
-- what happened: revenue runs ahead of the reported figure by 1% a quarter more
-- each quarter, costs by 0.4%, and debt is paid down 1% of the reported balance a
-- quarter faster. Other balances are as reported. Calculated lines (EBITDA,
-- margins, leverage) are not stored: the tab works them out from these.
--
-- The case is dated 45 days after the base quarter, when the base was known
-- (STATEMENT_CASE_DATE). No client, borrower or statement is named: the rule finds
-- them. Records are tagged metadata underwrittenSample. A statement already in the
-- case (same code) is left as it is.

DO $$
DECLARE
    v_src uuid;
    v_at CONSTANT timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    v_open CONSTANT timestamptz := TIMESTAMPTZ '9999-12-31 23:59:59+00';
    v_plan_type text;
    v_made int;
BEGIN
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT relationship_name INTO v_plan_type FROM metadata_register.relationship_types WHERE relationship_code = 'STATEMENT_PLAN_ISSUER';
    IF v_src IS NULL OR v_plan_type IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'STATEMENT_CASE_DATE')
       OR NOT EXISTS (
           SELECT 1 FROM metadata_register.reference_list_values v
           JOIN metadata_register.reference_lists l ON l.id = v.list_id
           WHERE l.list_code = 'STATEMENT_BASIS' AND v.value_code = 'UNDERWRITTEN') THEN
        RAISE NOTICE 'Skipping the underwritten case sample: run 20270430100000_underwritten_statements first';
        RETURN;
    END IF;

    -- The current value of each key field on every statement, read once.
    CREATE TEMP TABLE t_key ON COMMIT DROP AS
    SELECT DISTINCT ON (v.entity_id, a.attribute_code) v.entity_id, a.attribute_code, v.golden_value
    FROM golden_master.entity_attribute_values v
    JOIN metadata_register.attribute_register a ON a.id = v.attribute_id
    JOIN entity_instances.master_entities s ON s.id = v.entity_id AND s.domain_code = 'STATEMENT_PERIOD'
    WHERE a.attribute_code IN ('STATEMENT_END', 'STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS')
      AND v.system_to > now()
    ORDER BY v.entity_id, a.attribute_code, v.valid_from DESC, v.precedence_rank;

    -- Each borrower's quarterly statements now on file, reported or its forecast, by quarter end.
    CREATE TEMP TABLE t_quarter ON COMMIT DROP AS
    SELECT DISTINCT ON (r.child_entity_id, e.golden_value::date)
           s.id AS statement_id, s.client_id, s.template_id, s.entity_code, s.entity_name,
           r.child_entity_id AS issuer_id,
           e.golden_value::date AS period_end,
           r.relationship_code = 'STATEMENT_ISSUER' AS reported
    FROM entity_instances.entity_relationships r
    JOIN entity_instances.master_entities s ON s.id = r.parent_entity_id AND s.domain_code = 'STATEMENT_PERIOD' AND s.is_active
    JOIN t_key e ON e.entity_id = s.id AND e.attribute_code = 'STATEMENT_END' AND e.golden_value ~ '^\d{4}-\d{2}-\d{2}'
    LEFT JOIN t_key pt ON pt.entity_id = s.id AND pt.attribute_code = 'STATEMENT_PERIOD_TYPE'
    LEFT JOIN t_key b ON b.entity_id = s.id AND b.attribute_code = 'STATEMENT_BASIS'
    WHERE r.relationship_code IN ('STATEMENT_ISSUER', 'STATEMENT_PLAN_ISSUER')
      AND r.system_to = v_open
      AND COALESCE(pt.golden_value, 'QUARTER') = 'QUARTER'
      AND (r.relationship_code = 'STATEMENT_ISSUER' OR b.golden_value = 'FORECAST')
    -- A reported quarter wins over its forecast.
    ORDER BY r.child_entity_id, e.golden_value::date, (r.relationship_code = 'STATEMENT_ISSUER') DESC;

    -- Only borrowers that have reported, counted from their first reported quarter.
    CREATE TEMP TABLE t_case ON COMMIT DROP AS
    SELECT q.*,
           (SELECT count(*) FROM t_quarter b WHERE b.issuer_id = q.issuer_id AND b.period_end < q.period_end)::int AS step,
           (SELECT min(b.period_end) FROM t_quarter b WHERE b.issuer_id = q.issuer_id AND b.reported) + 45 AS case_date,
           regexp_replace(q.entity_code, '-FORECAST$', '') || '-UNDERWRITTEN' AS case_code,
           regexp_replace(q.entity_name, ' forecast$', '') || ' underwritten' AS case_name
    FROM t_quarter q
    WHERE q.period_end >= (SELECT min(b.period_end) FROM t_quarter b WHERE b.issuer_id = q.issuer_id AND b.reported);

    DELETE FROM t_case c
    WHERE EXISTS (SELECT 1 FROM entity_instances.master_entities e WHERE e.entity_code = c.case_code AND e.client_id = c.client_id);

    ALTER TABLE t_case ADD COLUMN case_id uuid DEFAULT gen_random_uuid();

    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, template_id, entity_name, description, is_active, client_id, metadata)
    SELECT c.case_id, c.case_code, 'STATEMENT_PERIOD', c.template_id, c.case_name,
           'Our underwritten case for the quarter (sample).', TRUE, c.client_id, '{"underwrittenSample": true}'::jsonb
    FROM t_case c;
    GET DIAGNOSTICS v_made = ROW_COUNT;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary,
        valid_from, valid_to, system_from, system_to, metadata
    )
    SELECT c.case_id, c.issuer_id, v_plan_type, 'STATEMENT_PLAN_ISSUER', TRUE,
           DATE '2020-01-01', DATE '9999-12-31', v_at, v_open, '{"underwrittenSample": true}'::jsonb
    FROM t_case c;

    -- The key and the case date.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT c.case_id, c.client_id, a.id, v_src, k.value,
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"underwrittenSample": true}'::jsonb, v_at
    FROM t_case c
    CROSS JOIN LATERAL (VALUES
        ('STATEMENT_END', c.period_end::text),
        ('STATEMENT_PERIOD_TYPE', 'QUARTER'),
        ('STATEMENT_BASIS', 'UNDERWRITTEN'),
        ('STATEMENT_CASE_DATE', c.case_date::text)
    ) AS k(code, value)
    JOIN metadata_register.attribute_register a ON a.attribute_code = k.code;

    -- The figures: every stored statement line of the quarter, as the case had it, from the value in use
    -- today (a restated quarter is valid from its restatement, not from the quarter end).
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT DISTINCT ON (c.case_id, a.id) c.case_id, c.client_id, a.id, v_src,
           round(v.golden_value::numeric * CASE
               WHEN a.attribute_code = 'STATEMENT_REVENUE' THEN 1 + 0.01 * c.step
               WHEN a.attribute_code = 'STATEMENT_DEBT' THEN greatest(0, 1 - 0.01 * c.step)
               WHEN a.display_section = 'Income statement' THEN 1 + 0.004 * c.step
               ELSE 1 END, 2)::text,
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"underwrittenSample": true}'::jsonb, v_at
    FROM t_case c
    JOIN golden_master.entity_attribute_values v
      ON v.entity_id = c.statement_id
     AND v.system_to > now()
     AND v.valid_from <= current_date AND (v.valid_to IS NULL OR v.valid_to > current_date)
    JOIN metadata_register.attribute_register a
      ON a.id = v.attribute_id
     AND a.domain_code = 'STATEMENT_PERIOD'
     AND a.validation_rules ? 'statementLine'
     AND a.derivation_formula IS NULL
     AND a.data_type IN ('CURRENCY', 'NUMBER', 'DECIMAL', 'INTEGER')
    WHERE v.golden_value ~ '^-?\d+(\.\d+)?$'
    ORDER BY c.case_id, a.id, v.valid_from DESC, v.precedence_rank;

    RAISE NOTICE 'Underwritten case sample: % statements for % borrowers', v_made, (SELECT count(DISTINCT issuer_id) FROM t_case);
END $$;
