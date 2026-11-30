-- The Bond security template, for every client.
--
-- What this writes:
--   * the value Bond on the global ASSET_CLASS list
--   * the security template SECURITY_BOND ("Bond"), based on SECURITY_STANDARD. A security
--     qualifies for it when its Asset Class is Bond. Five sections: Identification, Coupon
--     and maturity, Call and put, Pricing, and Yield and risk.
--   * the template's source sequence for Price: Bloomberg, then WSO. A manual value still
--     wins first and a calculated one next (golden_master.preference_decision). A source
--     not in the sequence ranks after WSO, in data-source order.
--   * any security whose Asset Class is Bond and still has the Standard template is moved
--     to Bond, and its Price is resolved again on the new sequence.
--
-- It can be run again. Apply it with
--   npx supabase db query --linked -f supabase/seed/security_bond_template.sql

DO $$
DECLARE
    v_list uuid;
    v_template uuid;
    v_moved uuid[];
    v_price uuid;
    v_entity uuid;
BEGIN
    SELECT id INTO v_list FROM metadata_register.reference_lists WHERE list_code = 'ASSET_CLASS';
    SELECT id INTO v_price FROM metadata_register.attribute_register
    WHERE attribute_code = 'PRICE' AND domain_code = 'SECURITY' AND client_id IS NULL;
    IF v_list IS NULL OR v_price IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.domain_templates WHERE template_code = 'SECURITY_STANDARD') THEN
        RAISE NOTICE 'Skipping the Bond template: list %, price %, or no SECURITY_STANDARD template', v_list, v_price;
        RETURN;
    END IF;

    -- ---------- Bond on the asset class list ----------
    INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, is_active)
    VALUES (v_list, 'Bond', 'Bond',
            COALESCE((SELECT max(display_order) FROM metadata_register.reference_list_values WHERE list_id = v_list AND value_code <> 'Bond'), 0) + 1,
            TRUE)
    ON CONFLICT (list_id, value_code) DO UPDATE SET value_label = EXCLUDED.value_label, is_active = TRUE;

    -- ---------- template ----------
    INSERT INTO metadata_register.domain_templates (
        template_code, domain_code, template_name, description, is_active, client_id, scope,
        based_on_template_id, applicability_rules, qualification_priority, precedence_rules, metadata)
    VALUES ('SECURITY_BOND', 'SECURITY', 'Bond',
        'A bond: identifiers, coupon and maturity, call and put dates, pricing, and yield and risk. Price is taken from Bloomberg, then WSO.',
        TRUE, NULL, 'DOMAIN',
        (SELECT id FROM metadata_register.domain_templates WHERE template_code = 'SECURITY_STANDARD'),
        '{"logic": "AND", "conditions": [{"attributeCode": "ASSET_CLASS", "operator": "EQUALS", "value": "Bond"}]}'::jsonb,
        60, '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (template_code) DO UPDATE SET
        template_name = EXCLUDED.template_name, description = EXCLUDED.description, is_active = TRUE,
        client_id = EXCLUDED.client_id, based_on_template_id = EXCLUDED.based_on_template_id,
        applicability_rules = EXCLUDED.applicability_rules, qualification_priority = EXCLUDED.qualification_priority,
        updated_at = now()
    RETURNING id INTO v_template;

    CREATE TEMP TABLE t_bond_section (section_code text, section_name text, description text, display_order int) ON COMMIT DROP;
    INSERT INTO t_bond_section VALUES
        ('IDENTIFICATION', 'Identification', 'Which bond this is and who issued it.', 1),
        ('COUPON_MATURITY', 'Coupon and maturity', 'What the bond pays and when it matures.', 2),
        ('CALL_PUT', 'Call and put', 'Dates the issuer may call or the holder may put the bond.', 3),
        ('PRICING', 'Pricing', 'The bond''s price and where it came from. Price is taken from Bloomberg, then WSO.', 4),
        ('YIELD_RISK', 'Yield and risk', 'Yield, spread and rate sensitivity at the price.', 5);
    INSERT INTO metadata_register.template_sections (template_id, section_code, section_name, description, display_order)
    SELECT v_template, s.section_code, s.section_name, s.description, s.display_order
    FROM t_bond_section s
    ON CONFLICT (template_id, section_code) DO UPDATE SET
        section_name = EXCLUDED.section_name, description = EXCLUDED.description,
        display_order = EXCLUDED.display_order, updated_at = now();

    -- chain: the template's source sequence for the field, or NULL to use the attribute's or the data sources'.
    CREATE TEMP TABLE t_bond_attr (section_code text, attribute_code text, display_label text, is_required boolean, display_order int, chain jsonb) ON COMMIT DROP;
    INSERT INTO t_bond_attr VALUES
        ('IDENTIFICATION', 'SECURITY_LABEL', 'Bond name', false, 1, NULL),
        ('IDENTIFICATION', 'SECURITY_ISSUER_NAME', 'Issuer', false, 2, NULL),
        ('IDENTIFICATION', 'ISSUER_ID', 'Issuer record', false, 3, NULL),
        ('IDENTIFICATION', 'ASSET_CLASS', NULL, true, 4, NULL),
        ('IDENTIFICATION', 'INSTRUMENT_TYPE', NULL, false, 5, NULL),
        ('IDENTIFICATION', 'ISIN', NULL, false, 6, NULL),
        ('IDENTIFICATION', 'CUSIP', NULL, false, 7, NULL),
        ('IDENTIFICATION', 'TICKER', NULL, false, 8, NULL),
        ('IDENTIFICATION', 'CURRENCY', NULL, true, 9, NULL),
        ('IDENTIFICATION', 'SECURITY_DESCRIPTION', NULL, false, 10, NULL),
        ('COUPON_MATURITY', 'COUPON_TYPE', NULL, false, 1, NULL),
        ('COUPON_MATURITY', 'COUPON_RATE', NULL, false, 2, NULL),
        ('COUPON_MATURITY', 'SPREAD_BPS', NULL, false, 3, NULL),
        ('COUPON_MATURITY', 'IS_FIXED_RATE', NULL, false, 4, NULL),
        ('COUPON_MATURITY', 'PIK_TOGGLE_FLAG', NULL, false, 5, NULL),
        ('COUPON_MATURITY', 'ISSUANCE_DATE', NULL, false, 6, NULL),
        ('COUPON_MATURITY', 'MATURITY_DATE', NULL, true, 7, NULL),
        ('COUPON_MATURITY', 'NEXT_COUPON_DATE', NULL, false, 8, NULL),
        ('COUPON_MATURITY', 'LIEN_PRIORITY', NULL, false, 9, NULL),
        ('CALL_PUT', 'NEXT_CALL_DATE', NULL, false, 1, NULL),
        ('CALL_PUT', 'NEXT_PUT_DATE', NULL, false, 2, NULL),
        ('CALL_PUT', 'COUPON_STEP_UP_FLAG', NULL, false, 3, NULL),
        ('PRICING', 'PRICE', NULL, false, 1, '["BLOOMBERG", "WSO"]'::jsonb),
        ('PRICING', 'PRICE_DATE', NULL, false, 2, NULL),
        ('PRICING', 'PRICE_SOURCE', NULL, false, 3, NULL),
        ('PRICING', 'CLEAN_PRICE', NULL, false, 4, NULL),
        ('PRICING', 'DIRTY_PRICE', NULL, false, 5, NULL),
        ('PRICING', 'LAST_PRICE_TIMESTAMP', NULL, false, 6, NULL),
        ('YIELD_RISK', 'YIELD_TO_MATURITY', NULL, false, 1, NULL),
        ('YIELD_RISK', 'YIELD_TO_WORST', NULL, false, 2, NULL),
        ('YIELD_RISK', 'CURRENT_YIELD', NULL, false, 3, NULL),
        ('YIELD_RISK', 'Z_SPREAD_BPS', NULL, false, 4, NULL),
        ('YIELD_RISK', 'OAS_BPS', NULL, false, 5, NULL),
        ('YIELD_RISK', 'MODIFIED_DURATION', NULL, false, 6, NULL),
        ('YIELD_RISK', 'EFFECTIVE_DURATION', NULL, false, 7, NULL),
        ('YIELD_RISK', 'CONVEXITY', NULL, false, 8, NULL),
        ('YIELD_RISK', 'DV01', NULL, false, 9, NULL);

    DELETE FROM metadata_register.template_attribute_assignments a
    USING metadata_register.attribute_register ar
    WHERE a.template_id = v_template AND ar.id = a.attribute_id
      AND ar.attribute_code NOT IN (SELECT attribute_code FROM t_bond_attr);
    INSERT INTO metadata_register.template_attribute_assignments (
        template_id, attribute_id, section_id, display_label, is_required, display_order, precedence_rank, default_precedence_chain)
    SELECT v_template, ar.id, ts.id, t.display_label, t.is_required, (ts.display_order * 100) + t.display_order, 100, t.chain
    FROM t_bond_attr t
    JOIN metadata_register.template_sections ts ON ts.template_id = v_template AND ts.section_code = t.section_code
    JOIN metadata_register.attribute_register ar
      ON ar.attribute_code = t.attribute_code AND ar.domain_code = 'SECURITY' AND ar.client_id IS NULL
    ON CONFLICT (template_id, attribute_id) DO UPDATE SET
        section_id = EXCLUDED.section_id, display_label = EXCLUDED.display_label,
        is_required = EXCLUDED.is_required, display_order = EXCLUDED.display_order,
        default_precedence_chain = EXCLUDED.default_precedence_chain;

    -- ---------- securities whose asset class is Bond ----------
    WITH moved AS (
        UPDATE entity_instances.master_entities me
        SET template_id = v_template, updated_at = now()
        FROM metadata_register.domain_templates std
        WHERE std.template_code = 'SECURITY_STANDARD'
          AND me.domain_code = 'SECURITY'
          AND (me.template_id = std.id OR me.template_id IS NULL)
          AND EXISTS (
              SELECT 1
              FROM golden_master.entity_attribute_values av
              JOIN metadata_register.attribute_register ar ON ar.id = av.attribute_id AND ar.attribute_code = 'ASSET_CLASS'
              WHERE av.entity_id = me.id
                AND av.golden_source_id = av.source_id
                AND av.golden_value = 'Bond'
                AND av.valid_to = DATE '9999-12-31'
                AND av.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00')
        RETURNING me.id
    )
    SELECT array_agg(id) INTO v_moved FROM moved;

    -- Every Bond security's Price follows the sequence, including ones that already had the template.
    FOR v_entity IN
        SELECT id FROM entity_instances.master_entities WHERE template_id = v_template
    LOOP
        PERFORM golden_master.resolve_current_preference(v_entity, v_price);
    END LOOP;

    RAISE NOTICE 'Bond template %: % securities moved to it', v_template, COALESCE(cardinality(v_moved), 0);
END;
$$;
