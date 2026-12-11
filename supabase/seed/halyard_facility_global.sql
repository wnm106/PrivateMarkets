-- Sample data: the Bluewater Marine loan as a syndicated facility that Halyard Senior Credit Fund II
-- holds part of, so the facility's Global tab and Overview line show the whole facility against what we
-- hold and the share held outside by other lenders (docs/INVESTMENT_ACCOUNTING.md, "A facility's tabs").
--
-- HSCF2 holds 25,000,000 face (HSCF2-POS-09), 25,300,000 after the 300,000 PIK capitalized on
-- September 30, 2026. The facility as a whole, for every lender:
--   * Global commitment 45,000,000.
--   * Funded outstanding 40,000,000 to September 29, 2026; 40,480,000 from September 30, 2026, after the
--     same 1.2% PIK capitalized for every lender (480,000 across the facility, 300,000 of it ours).
--   * We are a lender, not the agent.
-- So we hold 62.5% of the outstanding before and after the PIK, and 37.5% (15,000,000, then 15,180,000)
-- is held outside the platform.
--
-- Rerunning replaces the values this seed wrote (metadata facilityGlobalSample).

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"facilityGlobalSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HSCF2-SEC-09')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'GLOBAL_COMMITMENT_AMOUNT') THEN
        RAISE NOTICE 'Skipping the Bluewater global facility: fund %, source %, the facility or the global fields missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    INSERT INTO t_val VALUES
        ('HSCF2-SEC-09', 'GLOBAL_COMMITMENT_AMOUNT', '45000000', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-SEC-09', 'CURRENT_OUTSTANDING_AMOUNT', '40000000', DATE '2020-01-01', DATE '2026-09-29'),
        ('HSCF2-SEC-09', 'CURRENT_OUTSTANDING_AMOUNT', '40480000', DATE '2026-09-30', DATE '9999-12-31'),
        ('HSCF2-SEC-09', 'FACILITY_ROLE', 'LENDER', DATE '2020-01-01', DATE '9999-12-31');

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'facilityGlobalSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           NULL, NULL, NULL,
           v.vfrom, v.vto, v_rank, v_mark
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code AND ar.domain_code = 'SECURITY';

    RAISE NOTICE 'Bluewater global facility: % values', (SELECT count(*) FROM t_val);
END $$;
