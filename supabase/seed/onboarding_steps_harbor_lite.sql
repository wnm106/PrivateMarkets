-- Harbor Lite's own New records steps (docs/ONBOARDING.md, "Per-client steps"). Safe to run again.
--
-- New fund: a "Targets" step. Each row is a new allocation target (OCIO_TARGET, template
-- OCIO_TARGET_STANDARD) linked to the new fund by OCIO_TARGET_FUND, the same records the Client
-- Management surface (/s/ocio) edits.
-- New security: the strategy and structure classification shown up front, beside the template's
-- required asset type and currency.
-- Needs supabase/seed/ocio_harbor_lite.sql first (the OCIO_TARGET type, its template and the link).

DO $$
DECLARE
    v_client uuid;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'HARBOR_LITE';
    IF v_client IS NULL OR NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'OCIO_TARGET') THEN
        RAISE NOTICE 'Skipping Harbor Lite onboarding steps: client % or OCIO_TARGET missing', v_client;
        RETURN;
    END IF;

    INSERT INTO metadata_register.client_onboarding_steps (
        client_id, flow_key, step_key, action, under_key, label, help, domain_code, relationship_code, record_end,
        is_many, is_optional, fields, needs, default_name, display_order, is_active)
    VALUES
        (v_client, 'FUND', 'targets', 'ADD', NULL, 'Target',
         'An allocation target for the fund at one level of a hierarchy: the total program, a strategy, a region, a structure or a deployment year. Level is the codes from the top of the hierarchy down, joined by a slash (TOTAL for the total program). Fine-tune them later on Client Management.',
         'OCIO_TARGET', 'OCIO_TARGET_FUND', 'PARENT', TRUE, TRUE,
         ARRAY['OCIO_TARGET_HIERARCHY', 'OCIO_TARGET_LEVEL', 'OCIO_TARGET_USD', 'OCIO_TARGET_PCT', 'OCIO_TARGET_COUNT'],
         '{}', '{up} target {n}', 10, TRUE),
        (v_client, 'SECURITY', 'security', 'FIELDS', NULL, NULL, NULL, NULL, NULL, NULL, FALSE, FALSE,
         ARRAY['OCIO_CATEGORY', 'OCIO_STRUCTURE_TYPE', 'OCIO_ASSET_CLASS', 'OCIO_STRATEGY', 'OCIO_REGION'],
         '{}', NULL, 10, TRUE)
    ON CONFLICT (client_id, flow_key, step_key, action) DO UPDATE SET
        under_key = EXCLUDED.under_key, label = EXCLUDED.label, help = EXCLUDED.help, domain_code = EXCLUDED.domain_code,
        relationship_code = EXCLUDED.relationship_code, record_end = EXCLUDED.record_end, is_many = EXCLUDED.is_many,
        is_optional = EXCLUDED.is_optional, fields = EXCLUDED.fields, needs = EXCLUDED.needs,
        default_name = EXCLUDED.default_name, display_order = EXCLUDED.display_order, is_active = TRUE, updated_at = now();
END $$;
