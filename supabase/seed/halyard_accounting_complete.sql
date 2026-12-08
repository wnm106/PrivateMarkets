-- Sample data: fills what Halyard Senior Credit Fund II still lacked for a complete Accounting story
-- (the fund, its positions and the Bluewater Marine facility). Runs after halyard_accounting_story.sql.
--
-- What it adds, from the loan servicing system (WSO):
--   * Funded par at the opening. Positions held at December 31, 2025 had a cost but no funded par
--     before the administrator's September 30 schedule, so the engine took face at par and flagged
--     FACE_ASSUMED_PAR on every opening. Par equals the opening cost (every opening is at par). It ends
--     June 29 so the fund reconciliation's June 30 look-back reads what it did.
--   * Face on the September 30 purchases and sale (Cobalt, Pinecrest, Vantage, Kestrel; Atlas): traded
--     at par, so face is the amount.
--   * Harbor Foods' PIK capitalized at March 31 and June 30 (2.00% PIK on its face), which the engine
--     had been capitalizing itself (PIK_BY_ENGINE), and September 30's set to what accrued, 206,494.00
--     (the record said 300,000.00, which left 93,506.00 below zero in PIK receivable: PIK_DIFFERS). WSO
--     outranks the record's own value, which stays on file.
--   * Payment frequency (quarterly) and currency (USD) on every Halyard security, and on Bluewater
--     Marine's three interest contracts; the first, cash pay 13%, ends September 3 when PIK pay 16%
--     starts. Quarterly with no roll day pays on calendar quarter ends, as the engine already did.
--
-- Rerunning replaces what this seed wrote (metadata accountingCompleteSample), and nothing else.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"accountingCompleteSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'WSO';
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HSCF2-POS-01') THEN
        RAISE NOTICE 'Skipping the Halyard accounting completion: fund %, source % or positions missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_flow (entity_code text, position_code text, flow_type text, flow_date date, amount numeric, face numeric, note text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;

    INSERT INTO t_flow VALUES
        ('HSCF2-CF-04-PIK-2026Q1', 'HSCF2-POS-04', 'PIK', DATE '2026-03-31', 197777.78, 197777.78, 'PIK capitalized for the quarter ended March 31, 2026 (2.00% PIK).'),
        ('HSCF2-CF-04-PIK-2026Q2', 'HSCF2-POS-04', 'PIK', DATE '2026-06-30', 203222.10, 203222.10, 'PIK capitalized for the quarter ended June 30, 2026 (2.00% PIK).');

    -- Funded par at the opening: the opening cost, on file until June 29.
    INSERT INTO t_val
    SELECT me.entity_code, 'FUNDED_PAR_AMOUNT', eav.golden_value, DATE '2020-01-01', DATE '2026-06-29'
    FROM entity_instances.master_entities me
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = me.id
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'POSITION_COST'
    WHERE me.client_id = v_client AND me.entity_code ~ '^HSCF2-POS-[0-9]+$'
      AND eav.valid_from <= DATE '2025-12-31' AND eav.valid_to > DATE '2025-12-31';

    -- Face on the September 30 trades, at par.
    INSERT INTO t_val
    SELECT me.entity_code, 'CASHFLOW_FACE_AMOUNT', eav.golden_value_numeric::text, DATE '2020-01-01', DATE '9999-12-31'
    FROM entity_instances.master_entities me
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = me.id
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'AMOUNT'
    WHERE me.client_id = v_client
      AND me.entity_code IN ('HSCF2-CF-03-PURCHASE', 'HSCF2-CF-07-PURCHASE', 'HSCF2-CF-08-SALE', 'HSCF2-CF-11-PURCHASE', 'HSCF2-CF-12-PURCHASE');

    -- Harbor Foods' September 30 PIK, at what accrued.
    INSERT INTO t_val VALUES
        ('HSCF2-CF-04-PIK', 'AMOUNT', '206494.00', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-CF-04-PIK', 'CASHFLOW_FACE_AMOUNT', '206494.00', DATE '2020-01-01', DATE '9999-12-31');

    -- Payment frequency and currency on every security of the fund's positions.
    INSERT INTO t_val
    SELECT me.entity_code, x.a, x.v, DATE '2020-01-01', DATE '9999-12-31'
    FROM entity_instances.master_entities me
    CROSS JOIN LATERAL (VALUES ('INTEREST_PAYMENT_FREQUENCY', 'QUARTERLY'), ('CURRENCY', 'USD')) x(a, v)
    WHERE me.client_id = v_client AND me.entity_code ~ '^HSCF2-SEC-[0-9]+$';

    -- Bluewater Marine's contracts: frequency, currency, and the end of the first cash pay contract.
    INSERT INTO t_val
    SELECT c.entity_code, x.a, x.v, DATE '2020-01-01', DATE '9999-12-31'
    FROM entity_instances.entity_relationships r
    JOIN entity_instances.master_entities s ON s.id = r.parent_entity_id AND s.entity_code = 'HSCF2-SEC-09' AND s.client_id = v_client
    JOIN entity_instances.master_entities c ON c.id = r.child_entity_id
    CROSS JOIN LATERAL (VALUES ('CONTRACT_PAYMENT_FREQUENCY', 'QUARTERLY'), ('CONTRACT_CURRENCY', 'USD')) x(a, v)
    WHERE r.relationship_code = 'SECURITY_CONTRACT';
    INSERT INTO t_val
    SELECT c.entity_code, 'CONTRACT_END_DATE', '2026-09-03', DATE '2020-01-01', DATE '9999-12-31'
    FROM entity_instances.entity_relationships r
    JOIN entity_instances.master_entities s ON s.id = r.parent_entity_id AND s.entity_code = 'HSCF2-SEC-09' AND s.client_id = v_client
    JOIN entity_instances.master_entities c ON c.id = r.child_entity_id
    JOIN golden_master.entity_attribute_values ev ON ev.entity_id = c.id
    JOIN metadata_register.attribute_register ea ON ea.id = ev.attribute_id AND ea.attribute_code = 'CONTRACT_EFFECTIVE_DATE' AND ev.golden_value = '2025-12-31'
    WHERE r.relationship_code = 'SECURITY_CONTRACT'
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values e2
          JOIN metadata_register.attribute_register a2 ON a2.id = e2.attribute_id AND a2.attribute_code = 'CONTRACT_END_DATE'
          WHERE e2.entity_id = c.id AND COALESCE(e2.metadata ->> 'accountingCompleteSample', '') <> 'true'
      );

    -- Records: Harbor Foods' PIK cash flows.
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT f.entity_code, 'CASH_FLOW', t.id, pos.entity_name || ' ' || f.flow_type || ' ' || f.flow_date::text, f.note, v_client, TRUE, v_mark
    FROM t_flow f
    JOIN entity_instances.master_entities pos ON pos.entity_code = f.position_code AND pos.client_id = v_client
    JOIN metadata_register.domain_templates t ON t.template_code = 'STANDARD_CASHFLOW'
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = f.entity_code AND x.client_id = v_client);

    INSERT INTO t_val
    SELECT f.entity_code, x.a, x.v, DATE '2020-01-01', DATE '9999-12-31'
    FROM t_flow f
    CROSS JOIN LATERAL (VALUES ('CASHFLOW_TYPE', f.flow_type), ('CASHFLOW_DATE', f.flow_date::text), ('AMOUNT', f.amount::text),
                               ('CASHFLOW_FACE_AMOUNT', f.face::text), ('PAYMENT_STATUS', 'RECEIVED'), ('CURRENCY', 'USD')) x(a, v)
    WHERE x.v IS NOT NULL;

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'accountingCompleteSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.vfrom, v.vto, v_rank, v_mark
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, 'POSITION_CASHFLOW', TRUE, DATE '2020-01-01', v_mark
    FROM t_flow f
    JOIN entity_instances.master_entities p ON p.entity_code = f.position_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = f.entity_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = 'POSITION_CASHFLOW'
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = 'POSITION_CASHFLOW'
    );

    RAISE NOTICE 'Halyard accounting completion: % cash flows, % values', (SELECT count(*) FROM t_flow), (SELECT count(*) FROM t_val);
END $$;
