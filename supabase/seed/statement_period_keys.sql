-- Every statement period gets the period type and basis its key needs. Safe to run again.
--
-- 20261203150000_statement_period_key.sql makes a statement known by its issuer, period end,
-- period type (STATEMENT_PERIOD_TYPE) and basis (STATEMENT_BASIS). The statements already on
-- file were all kept by quarter, and only budgets and forecasts carried a basis. So:
--
--   a statement with no period type is a Quarter;
--   a statement with no basis that is linked to its issuer as reported (STATEMENT_ISSUER) is Actual.
--
-- A plan statement (STATEMENT_PLAN_ISSUER) already carries Budget or Forecast. One with no basis
-- is left without it and listed, for a person to say which. Nothing is overwritten. Values are
-- dated as the statements' other values are (from 2020-01-01), and recorded from the start of the
-- day the seed runs, so a reader at that day's knowledge date sees them. No client, borrower or
-- statement is named: the rule finds them. Run after forecast_quarters_as_plans.sql.

DO $$
DECLARE
    v_src uuid;
    v_at CONSTANT timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    v_open CONSTANT timestamptz := TIMESTAMPTZ '9999-12-31 23:59:59+00';
    v_type uuid;
    v_basis uuid;
    v_typed int;
    v_based int;
    v_unknown int;
BEGIN
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT id INTO v_type FROM metadata_register.attribute_register WHERE attribute_code = 'STATEMENT_PERIOD_TYPE';
    SELECT id INTO v_basis FROM metadata_register.attribute_register WHERE attribute_code = 'STATEMENT_BASIS';
    IF v_src IS NULL OR v_type IS NULL OR v_basis IS NULL THEN
        RAISE NOTICE 'Skipping statement period keys: the source or a key field is missing. Apply 20261203150000 first.';
        RETURN;
    END IF;

    -- Kept by quarter.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT s.id, s.client_id, v_type, v_src, 'QUARTER',
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"statementKey": true}'::jsonb, v_at
    FROM entity_instances.master_entities s
    WHERE s.domain_code = 'STATEMENT_PERIOD'
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values v
          WHERE v.entity_id = s.id AND v.attribute_id = v_type AND v.system_to = v_open
      );
    GET DIAGNOSTICS v_typed = ROW_COUNT;

    -- Reported, so Actual.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT s.id, s.client_id, v_basis, v_src, 'ACTUAL',
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"statementKey": true}'::jsonb, v_at
    FROM entity_instances.master_entities s
    WHERE s.domain_code = 'STATEMENT_PERIOD'
      AND EXISTS (
          SELECT 1 FROM entity_instances.entity_relationships r
          WHERE r.parent_entity_id = s.id AND r.relationship_code = 'STATEMENT_ISSUER' AND r.system_to = v_open
      )
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values v
          WHERE v.entity_id = s.id AND v.attribute_id = v_basis AND v.system_to = v_open
      );
    GET DIAGNOSTICS v_based = ROW_COUNT;

    SELECT count(*) INTO v_unknown
    FROM entity_instances.master_entities s
    WHERE s.domain_code = 'STATEMENT_PERIOD'
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values v
          WHERE v.entity_id = s.id AND v.attribute_id = v_basis AND v.system_to = v_open
      );

    RAISE NOTICE 'Statement period keys: % given Quarter, % given Actual, % still without a basis', v_typed, v_based, v_unknown;
END $$;
