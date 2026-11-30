-- Sample data: the fund administrator's schedule of investments for Halyard Senior Credit Fund II
-- at September 30, 2026, so the close compares our book with the administrator position by position.
--
-- Each position carries the administrator's market value (source FUND_ADMIN) and the schedule date
-- (METRIC_DATE). Ten positions agree with our book. Two do not, as a reconciler would find them:
-- Northwind Logistics is $250,000 above our book and Harbor Foods $120,000 below it.
-- The schedule then sits $130,000 above investments on the balance sheet, so the statement check
-- of the schedule against the balance sheet breaks too.
--
-- Values are known from the day the administrator's pack arrived (October 27, 2026), so a knowledge
-- date of today finds them. Rerunning replaces what this seed wrote, and nothing else.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'FUND_ADMIN' ORDER BY precedence_rank LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HSCF2-POS-01') THEN
        RAISE NOTICE 'Skipping the administrator schedule seed: client %, source %, or the Halyard positions are missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text) ON COMMIT DROP;
    INSERT INTO t_val VALUES
        ('HSCF2-POS-01', 'MARKET_VALUE', '52850000'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48500000'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '45900000'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '38080000'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '31800000'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42400000'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '36400000'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '34100000'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24000000'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28300000'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '26700000'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '20400000');
    INSERT INTO t_val
    SELECT entity_code, 'METRIC_DATE', '2026-09-30' FROM t_val WHERE attribute_code = 'MARKET_VALUE';

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.attribute_id = ar.id
      AND eav.source_id = v_src
      AND me.entity_code IN (SELECT entity_code FROM t_val)
      AND ar.attribute_code IN ('MARKET_VALUE', 'METRIC_DATE')
      AND eav.metadata ->> 'adminScheduleSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           NULL,
           NULL,
           DATE '2026-09-30', DATE '9999-12-31', 100, '{"adminScheduleSample": true}'::jsonb, TIMESTAMPTZ '2026-10-27 00:00:00+00'
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;
END $$;
