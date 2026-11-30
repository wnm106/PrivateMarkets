-- A statement period template for one issuer: Obsidian Security.
--
-- What this writes, in the client Bill McMahon:
--   * the template STATEMENT_PERIOD_OBSIDIAN, owned by the issuer and based on
--     STATEMENT_PERIOD_STANDARD
--   * every line of the standard template except Gross margin, EBITDA margin,
--     Net margin and LTM EBITDA margin. These are ratios, so no total depends
--     on a line that is no longer shown.
--   * the issuer's template choice for its statement periods, for every date. It
--     is written only when the issuer has made no choice, so running this again
--     does not replace one made since.
--
-- It can be run again. Apply it with
--   npx supabase db query --linked -f supabase/seed/obsidian_statement_template.sql

DO $$
DECLARE
    v_client uuid;
    v_issuer uuid;
    v_standard uuid;
    v_template uuid;
    v_left_out text[] := ARRAY[
        'STATEMENT_GROSS_MARGIN', 'STATEMENT_EBITDA_MARGIN',
        'STATEMENT_NET_MARGIN', 'STATEMENT_LTM_EBITDA_MARGIN'];
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_issuer FROM entity_instances.master_entities
    WHERE entity_code = 'HALY-ISS-OBSIDIAN' AND client_id = v_client;
    SELECT id INTO v_standard FROM metadata_register.domain_templates
    WHERE template_code = 'STATEMENT_PERIOD_STANDARD';
    IF v_client IS NULL OR v_issuer IS NULL OR v_standard IS NULL THEN
        RAISE NOTICE 'Skipping the Obsidian statement template: client %, issuer %, standard template %',
            v_client, v_issuer, v_standard;
        RETURN;
    END IF;

    INSERT INTO metadata_register.domain_templates (
        template_code, domain_code, template_name, description, is_active, client_id,
        scope, owner_entity_id, based_on_template_id)
    VALUES ('STATEMENT_PERIOD_OBSIDIAN', 'STATEMENT_PERIOD', 'Obsidian Security Statement Period',
        'The standard statement period without the gross, EBITDA, net and LTM EBITDA margin lines.',
        TRUE, v_client, 'ENTITY', v_issuer, v_standard)
    ON CONFLICT (template_code) DO UPDATE SET
        template_name = EXCLUDED.template_name, description = EXCLUDED.description, is_active = TRUE,
        client_id = EXCLUDED.client_id, scope = EXCLUDED.scope, owner_entity_id = EXCLUDED.owner_entity_id,
        based_on_template_id = EXCLUDED.based_on_template_id, updated_at = now()
    RETURNING id INTO v_template;

    INSERT INTO metadata_register.template_attribute_assignments (
        template_id, attribute_id, is_required, precedence_rank, display_order, display_label,
        validation_overrides, default_precedence_chain, section_id)
    SELECT v_template, s.attribute_id, s.is_required, s.precedence_rank, s.display_order, s.display_label,
        s.validation_overrides, s.default_precedence_chain, s.section_id
    FROM metadata_register.template_attribute_assignments s
    JOIN metadata_register.attribute_register a ON a.id = s.attribute_id
    WHERE s.template_id = v_standard AND NOT (a.attribute_code = ANY (v_left_out))
    ON CONFLICT (template_id, attribute_id) DO NOTHING;

    DELETE FROM metadata_register.template_attribute_assignments t
    USING metadata_register.attribute_register a
    WHERE t.template_id = v_template AND a.id = t.attribute_id AND a.attribute_code = ANY (v_left_out);

    IF NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_template_choices
        WHERE entity_id = v_issuer AND relationship_code = 'STATEMENT_ISSUER'
    ) THEN
        PERFORM public.set_entity_template_choice(v_issuer, 'STATEMENT_ISSUER', v_template, NULL);
    END IF;
END $$;
