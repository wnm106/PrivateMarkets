-- ============================================================================
-- ABF sub types on the sample Asset-Based Finance deals that predate DEAL_ABF_SUBTYPE.
--
-- The structured vehicles' deals carry theirs in abs_structured_sample.sql. These five came from
-- the deal allocation sample (migration 20261028130000) and fund_home_sample.sql.
--
-- Needs migration 20270610100000_abf_sub_types.
-- Run: psql "$DATABASE_URL" -f supabase/seed/abf_deal_subtypes.sql
-- Safe to run again: a deal that already has a sub type is left as it is.
-- ============================================================================

DO $$
DECLARE
    v_src uuid;
    v_rank integer;
    v_attr uuid;
    v_count integer;
BEGIN
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    SELECT id INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = 'DEAL_ABF_SUBTYPE' AND client_id IS NULL;
    IF v_attr IS NULL THEN
        RAISE EXCEPTION 'Apply migration 20270610100000_abf_sub_types first';
    END IF;
    IF v_src IS NULL THEN
        RAISE NOTICE 'Skipping ABF sub types: no MANUAL source';
        RETURN;
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, v_attr, v_src, v.subtype, DATE '2020-01-01', DATE '9999-12-31', v_rank, '{"abfSubtypeSample": true}'::jsonb
    FROM (VALUES
        ('HALY-DEAL-MARLOWE', 'EQUIPMENT'),
        ('HALY-DEAL-QUILLON', 'CONSUMER'),
        ('HOME-DEAL-KEYSTONE', 'EQUIPMENT'),
        ('HOME-DEAL-NORTHBAY', 'CONSUMER'),
        ('HOME-DEAL-PRIMEAUTO', 'AUTO')
    ) AS v(entity_code, subtype)
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.domain_code = 'DEAL'
    WHERE NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values x
        WHERE x.entity_id = me.id AND x.attribute_id = v_attr
    );
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RAISE NOTICE 'ABF sub types set on % deals', v_count;
END $$;
