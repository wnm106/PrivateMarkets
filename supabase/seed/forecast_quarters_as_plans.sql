-- Forecast quarters stored as reported quarters become plans. Safe to run again.
--
-- A borrower cannot report a quarter before it ends. A statement linked to its borrower as
-- reported (STATEMENT_ISSUER) whose period end is after the day that link was recorded is the
-- borrower's forecast, not its report: the borrower statements seed stored each sample borrower's
-- quarters from December 2026 to September 2027 that way. Each becomes a plan statement of the
-- borrower (STATEMENT_PLAN_ISSUER, STATEMENT_PLAN_BASIS = FORECAST), as the financial package
-- reader keeps a forecast it reads (docs/FINANCIAL_PACKAGES.md). The Financials tab and the
-- borrower review show a borrower's forecast after its last reported quarter.
--
-- Nothing is deleted. The reported link is ended and the plan link starts at the same instant, so
-- a knowledge date before it still reads them as they were. Figures, capital structures and other
-- links are kept. The instant is the start of the day the seed runs, so a reader at that day's
-- knowledge date sees the change. No client, borrower or statement is named: the rule finds them.

DO $$
DECLARE
    v_src uuid;
    v_at CONSTANT timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    v_open CONSTANT timestamptz := TIMESTAMPTZ '9999-12-31 23:59:59+00';
    v_basis uuid;
    v_plan_type text;
    v_moved int;
BEGIN
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT id INTO v_basis FROM metadata_register.attribute_register WHERE attribute_code = 'STATEMENT_PLAN_BASIS';
    SELECT relationship_name INTO v_plan_type FROM metadata_register.relationship_types WHERE relationship_code = 'STATEMENT_PLAN_ISSUER';
    IF v_src IS NULL OR v_basis IS NULL OR v_plan_type IS NULL THEN
        RAISE NOTICE 'Skipping forecast quarters as plans: the source, the plan field or the plan link is missing';
        RETURN;
    END IF;

    CREATE TEMP TABLE t_move ON COMMIT DROP AS
    SELECT r.id AS link_id, s.id AS statement_id, s.client_id, r.child_entity_id AS issuer_id, s.entity_name
    FROM entity_instances.entity_relationships r
    JOIN entity_instances.master_entities s ON s.id = r.parent_entity_id
    WHERE r.relationship_code = 'STATEMENT_ISSUER'
      AND r.system_to = v_open
      AND golden_master.golden_date(s.id, 'STATEMENT_END'::varchar, DATE '9999-12-30') > (r.system_from AT TIME ZONE 'UTC')::date;

    -- The reported link ends.
    UPDATE entity_instances.entity_relationships r
    SET system_to = v_at
    FROM t_move m
    WHERE r.id = m.link_id;
    GET DIAGNOSTICS v_moved = ROW_COUNT;

    -- The plan link starts.
    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary,
        valid_from, valid_to, system_from, system_to, metadata
    )
    SELECT DISTINCT m.statement_id, m.issuer_id, v_plan_type, 'STATEMENT_PLAN_ISSUER', TRUE,
           DATE '2020-01-01', DATE '9999-12-31', v_at, v_open, '{"forecastPlan": true}'::jsonb
    FROM t_move m
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships r
        WHERE r.parent_entity_id = m.statement_id AND r.child_entity_id = m.issuer_id
          AND r.relationship_code = 'STATEMENT_PLAN_ISSUER' AND r.system_to = v_open
    );

    -- It is a forecast.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT DISTINCT m.statement_id, m.client_id, v_basis, v_src, 'FORECAST',
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"forecastPlan": true}'::jsonb, v_at
    FROM t_move m
    WHERE NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values v
        WHERE v.entity_id = m.statement_id AND v.attribute_id = v_basis AND v.system_to > now()
    );

    -- Named as the reader names a plan: "Brightwater Health Dec 2026 forecast".
    UPDATE entity_instances.master_entities s
    SET entity_name = m.entity_name || ' forecast'
    FROM t_move m
    WHERE s.id = m.statement_id AND s.entity_name NOT LIKE '% forecast';

    RAISE NOTICE 'Forecast quarters as plans: % reported links ended, % statements are plans', v_moved, (SELECT count(DISTINCT statement_id) FROM t_move);
END $$;
