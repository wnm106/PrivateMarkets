-- Sample data: Atlas Industrial Rentals' funded par and cost after its September 30, 2026 sale, for
-- Halyard Senior Credit Fund II. Runs after halyard_accounting_complete.sql.
--
-- The position opened at 34,000,000 and sold 12,000,000 at par on September 30 (HSCF2-CF-08-SALE), so
-- the books hold 22,000,000. The values on file never followed the sale: the administrator's Funded
-- Par Amount from September 30 and the Position Cost both still said 34,000,000, so the facility's
-- tie-out broke on par and cost by the amount sold. This adds the loan servicing system's (WSO)
-- figures from the sale date, 22,000,000 each. WSO outranks the administrator, whose values stay on
-- file as a competing source, so the fund reconciliation still reads what the administrator sent.
--
-- Rerunning replaces what this seed wrote (metadata atlasSaleParSample), and nothing else.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_pos uuid;
    v_mark constant jsonb := '{"atlasSaleParSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'WSO';
    SELECT id INTO v_pos FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HSCF2-POS-08';
    IF v_client IS NULL OR v_src IS NULL OR v_pos IS NULL THEN
        RAISE NOTICE 'Skipping the Atlas sale par seed: fund %, source % or position % missing', v_client, v_src, v_pos;
        RETURN;
    END IF;

    DELETE FROM golden_master.entity_attribute_values
    WHERE entity_id = v_pos AND source_id = v_src AND metadata ->> 'atlasSaleParSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT v_pos, v_client, ar.id, v_src, '22000000.00', 22000000.00, DATE '2026-09-30', DATE '9999-12-31', v_rank, v_mark
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code IN ('FUNDED_PAR_AMOUNT', 'POSITION_COST');

    RAISE NOTICE 'Atlas sale par: % values', (SELECT count(*) FROM golden_master.entity_attribute_values WHERE entity_id = v_pos AND metadata ->> 'atlasSaleParSample' = 'true');
END $$;
