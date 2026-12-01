-- Fund structure for the Halyard sample funds. Safe to run again.
--
-- Records what the fund overview showed for these funds while it still guessed
-- the structure from the name: Harbor Senior Income and Meridian Credit Fund I
-- are public BDCs and the other private credit sample funds are closed-end. A
-- fund that already has a structure keeps it. Needs 20261125210000.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_attribute uuid;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT id INTO v_attribute FROM metadata_register.attribute_register WHERE attribute_code = 'FUND_STRUCTURE';
    IF v_client IS NULL OR v_src IS NULL OR v_attribute IS NULL THEN
        RAISE NOTICE 'Skipping the fund structure seed: client %, source %, attribute %', v_client, v_src, v_attribute;
        RETURN;
    END IF;

    -- Known from the start of the sample history, so an earlier knowledge date finds it.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT me.id, me.client_id, v_attribute, v_src, v.structure,
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"fundStructureSample": true}'::jsonb, TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM (VALUES
        ('HALY-FUND-HSI', 'PUBLIC_BDC'),
        ('PIPE-FUND-I', 'PUBLIC_BDC'),
        ('HALY-FUND-HSI-INST', 'CLOSED_END'),
        ('HALY-FUND-HSI-RET', 'CLOSED_END'),
        ('HSCF2-FUND', 'CLOSED_END'),
        ('HALY-FUND-CCF', 'CLOSED_END'),
        ('HALY-FUND-CCF-MAIN', 'CLOSED_END'),
        ('HALY-FUND-CCF-CO', 'CLOSED_END'),
        ('HALY-FUND-MDL', 'CLOSED_END'),
        ('HALY-FUND-MDL-ON', 'CLOSED_END'),
        ('HALY-FUND-MDL-OFF', 'CLOSED_END'),
        ('HALY-FUND-MDL-SMA', 'CLOSED_END'),
        ('HALY-FUND-POC', 'CLOSED_END'),
        ('HALY-FUND-POC-MAIN', 'CLOSED_END'),
        ('HALY-FUND-POC-OVS', 'CLOSED_END')
    ) AS v(entity_code, structure)
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    WHERE NOT EXISTS (
        SELECT 1
        FROM golden_master.entity_attribute_values held
        WHERE held.entity_id = me.id
          AND held.attribute_id = v_attribute
          AND held.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    );
END $$;
