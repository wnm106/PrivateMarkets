-- See bond-price-sequence.ts. Every check runs inside a transaction that is rolled back.
-- A security whose Asset Class is Bond takes the SECURITY_BOND template
-- (supabase/seed/security_bond_template.sql), and its Price is taken from Bloomberg,
-- then WSO. A manual value wins first; a source not in the sequence ranks after WSO.
-- A Standard security is not changed by it.
--
-- The runner puts the seed where the line below is, after the records are set up.
BEGIN;
DO $$
DECLARE
    v_client UUID;
    v_std UUID;
    v_asset UUID;
    v_internal UUID;
BEGIN
    SELECT id INTO v_std FROM metadata_register.domain_templates WHERE template_code = 'SECURITY_STANDARD';
    SELECT id INTO v_asset FROM metadata_register.attribute_register WHERE attribute_code = 'ASSET_CLASS' AND domain_code = 'SECURITY' AND client_id IS NULL;
    SELECT id INTO v_internal FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    IF v_std IS NULL OR v_asset IS NULL OR v_internal IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.reference_lists WHERE list_code = 'ASSET_CLASS')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'PRICE' AND domain_code = 'SECURITY' AND client_id IS NULL)
       OR (SELECT count(*) FROM entity_instances.source_registry WHERE source_code IN ('BLOOMBERG', 'WSO', 'MANUAL')) < 3 THEN
        RAISE NOTICE 'skip: this database lacks the Standard security template, Asset Class, Price, or the Bloomberg, WSO, Internal or Manual source';
        RETURN;
    END IF;
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('BOND_SEQUENCE_TEST', 'Bond sequence test') RETURNING id INTO v_client;
    -- A bond still on the Standard template, which the seed moves; and a loan, which it leaves.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name, template_id)
    VALUES (v_client, 'SECURITY', 'BST-BOND', 'Sequence test bond', v_std),
           (v_client, 'SECURITY', 'BST-LOAN', 'Sequence test loan', v_std);
    PERFORM golden_master.write_value(me.id, v_asset, v_internal, DATE '2026-01-01',
        jsonb_build_object('golden_value', CASE me.entity_code WHEN 'BST-BOND' THEN 'Bond' ELSE 'Senior_Loan' END))
    FROM entity_instances.master_entities me WHERE me.client_id = v_client;
END;
$$;

-- @seed

DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID;
    v_bond_tpl UUID;
    v_bond UUID;
    v_loan UUID;
    v_price UUID;
    v_bbg UUID;
    v_wso UUID;
    v_dealcloud UUID;
    v_manual UUID;
    v_winner TEXT;
    v_tier TEXT;
    v_value TEXT;
    v_split INT;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BOND_SEQUENCE_TEST';
    IF v_client IS NULL THEN RETURN; END IF;
    SELECT id INTO v_bond_tpl FROM metadata_register.domain_templates WHERE template_code = 'SECURITY_BOND';
    SELECT id INTO v_bond FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'BST-BOND';
    SELECT id INTO v_loan FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'BST-LOAN';
    SELECT id INTO v_price FROM metadata_register.attribute_register WHERE attribute_code = 'PRICE' AND domain_code = 'SECURITY' AND client_id IS NULL;
    SELECT id INTO v_bbg FROM entity_instances.source_registry WHERE source_code = 'BLOOMBERG';
    SELECT id INTO v_wso FROM entity_instances.source_registry WHERE source_code = 'WSO';
    SELECT id INTO v_dealcloud FROM entity_instances.source_registry WHERE source_code = 'DEALCLOUD';
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_bond_tpl IS NULL THEN RAISE EXCEPTION 'the seed did not create SECURITY_BOND'; END IF;

    -- 1. The seed moved the bond to the Bond template and left the loan on Standard.
    IF (SELECT template_id FROM entity_instances.master_entities WHERE id = v_bond) IS DISTINCT FROM v_bond_tpl THEN
        RAISE EXCEPTION 'a security whose asset class is Bond is not on the Bond template';
    END IF;
    IF (SELECT template_id FROM entity_instances.master_entities WHERE id = v_loan) = v_bond_tpl THEN
        RAISE EXCEPTION 'a senior loan was moved to the Bond template';
    END IF;
    IF (SELECT default_precedence_chain FROM metadata_register.template_attribute_assignments
        WHERE template_id = v_bond_tpl AND attribute_id = v_price) IS DISTINCT FROM '["BLOOMBERG", "WSO"]'::jsonb THEN
        RAISE EXCEPTION 'the Bond template''s Price sequence is not Bloomberg, then WSO';
    END IF;
    RAISE NOTICE 'ok: a Bond security takes the Bond template, a loan does not, and Price is Bloomberg then WSO';

    -- 2. WSO alone: WSO wins, by the template sequence.
    PERFORM golden_master.write_value(v_bond, v_price, v_wso, DATE '2026-01-01', '{"golden_value": "98.25", "golden_value_numeric": 98.25}');
    SELECT max(sr.source_code), max(av.resolution_rule_applied), count(DISTINCT av.golden_source_id)
      INTO v_winner, v_tier, v_split
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_bond AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM 'WSO' OR v_tier IS DISTINCT FROM 'TEMPLATE_SEQUENCE' THEN
        RAISE EXCEPTION 'WSO alone: winner %, rule %', v_winner, v_tier;
    END IF;
    RAISE NOTICE 'ok: with only WSO, WSO wins by the template sequence';

    -- 3. Bloomberg arrives: Bloomberg wins, and the WSO row is stamped with it too.
    PERFORM golden_master.write_value(v_bond, v_price, v_bbg, DATE '2026-01-01', '{"golden_value": "98.50", "golden_value_numeric": 98.50}');
    SELECT max(sr.source_code), max(av.resolution_rule_applied), count(DISTINCT av.golden_source_id)
      INTO v_winner, v_tier, v_split
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_bond AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM 'BLOOMBERG' OR v_tier IS DISTINCT FROM 'TEMPLATE_SEQUENCE' OR v_split <> 1 THEN
        RAISE EXCEPTION 'Bloomberg and WSO: winner %, rule %, % different winners on the open rows', v_winner, v_tier, v_split;
    END IF;
    SELECT golden_value INTO v_value FROM golden_master.entity_attribute_values
    WHERE entity_id = v_bond AND attribute_id = v_price AND source_id = golden_source_id AND valid_to = DATE '9999-12-31' AND system_to = v_open;
    IF v_value IS DISTINCT FROM '98.50' THEN RAISE EXCEPTION 'the golden Price is %, not Bloomberg''s 98.50', v_value; END IF;
    RAISE NOTICE 'ok: Bloomberg beats WSO, and every open row agrees';

    -- 4. A source outside the sequence does not beat either.
    IF v_dealcloud IS NOT NULL THEN
        PERFORM golden_master.write_value(v_bond, v_price, v_dealcloud, DATE '2026-01-01', '{"golden_value": "97.00", "golden_value_numeric": 97.00}');
        SELECT max(sr.source_code) INTO v_winner
        FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
        WHERE av.entity_id = v_bond AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
        IF v_winner IS DISTINCT FROM 'BLOOMBERG' THEN RAISE EXCEPTION 'a source outside the sequence changed the winner to %', v_winner; END IF;
        RAISE NOTICE 'ok: a source outside the sequence does not beat Bloomberg';
    END IF;

    -- 5. Bloomberg's value ends: WSO wins again.
    PERFORM golden_master.write_value(v_bond, v_price, v_bbg, DATE '2026-01-01', NULL);
    SELECT max(sr.source_code), max(av.resolution_rule_applied), count(DISTINCT av.golden_source_id)
      INTO v_winner, v_tier, v_split
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_bond AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM 'WSO' OR v_split <> 1 THEN
        RAISE EXCEPTION 'after Bloomberg ended: winner %, % different winners', v_winner, v_split;
    END IF;
    RAISE NOTICE 'ok: when Bloomberg''s value ends, WSO wins';

    -- 6. A manual value wins over the sequence.
    PERFORM golden_master.write_value(v_bond, v_price, v_manual, DATE '2026-01-01', '{"golden_value": "99.00", "golden_value_numeric": 99.00}');
    SELECT max(sr.source_code), max(av.resolution_rule_applied) INTO v_winner, v_tier
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_bond AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM 'MANUAL' OR v_tier IS DISTINCT FROM 'MANUAL_OVERRIDE' THEN
        RAISE EXCEPTION 'manual value: winner %, rule %', v_winner, v_tier;
    END IF;
    RAISE NOTICE 'ok: a manual value wins over Bloomberg and WSO';

    -- 7. A Standard security is not on the Bond sequence.
    PERFORM golden_master.write_value(v_loan, v_price, v_wso, DATE '2026-01-01', '{"golden_value": "100.00", "golden_value_numeric": 100.00}');
    SELECT max(av.resolution_rule_applied) INTO v_tier
    FROM golden_master.entity_attribute_values av
    WHERE av.entity_id = v_loan AND av.attribute_id = v_price AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_tier = 'TEMPLATE_SEQUENCE' AND NOT EXISTS (
        SELECT 1 FROM metadata_register.template_attribute_assignments
        WHERE template_id = (SELECT template_id FROM entity_instances.master_entities WHERE id = v_loan)
          AND attribute_id = v_price AND jsonb_array_length(COALESCE(default_precedence_chain, '[]')) > 0) THEN
        RAISE EXCEPTION 'a Standard security''s Price was resolved by a template sequence it does not have';
    END IF;
    RAISE NOTICE 'ok: a Standard security''s Price is resolved by %, not the Bond sequence', v_tier;
END;
$$;
ROLLBACK;
