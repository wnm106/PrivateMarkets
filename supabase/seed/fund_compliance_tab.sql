-- The fund page's Compliance tab (surface FUND_SURFACE, panel 'compliance'). Safe to run again.
--
-- It is the Compliance page's Results grid (Tools > Compliance), filtered to the fund and the
-- funds under it: every rule each is scored for, its limits, result, status and capacity, at the
-- user's As Of and Knowledge dates. Painted by components/compliance/EntityCompliance.tsx, the
-- same panel the deal page and Client Management show.

DO $$
DECLARE
    v_surface UUID;
BEGIN
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'FUND_SURFACE' AND client_id IS NULL;
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No FUND_SURFACE surface; the Compliance tab was not added.';
        RETURN;
    END IF;

    -- After Exposure (8) and before Narrative, which moves to the end.
    INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
    VALUES (v_surface, 'COMPLIANCE', 'Compliance',
            'The Compliance page''s Results for the fund and the funds under it.', 11, 'always')
    ON CONFLICT (surface_id, slot_code) DO UPDATE SET
        slot_name = EXCLUDED.slot_name, description = EXCLUDED.description,
        display_order = EXCLUDED.display_order, optionality = EXCLUDED.optionality, updated_at = now();

    UPDATE public.surface_page_slots SET display_order = 12, updated_at = now()
    WHERE surface_id = v_surface AND slot_code = 'NARRATIVE' AND display_order <= 11;

    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    SELECT sl.id, 'COMPLIANCE', 'Compliance', 'Every rule the fund and its sleeves are scored for, as Tools > Compliance shows it.', 100
    FROM public.surface_page_slots sl
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'COMPLIANCE'
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET
        variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, is_active = TRUE, updated_at = now();

    -- Every fund gets it: the fund page's baseline experience (FUND_BASELINE; BASELINE where it was renamed).
    INSERT INTO public.surface_components (surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key)
    SELECT v_surface, sl.id, v.id, e.id, 'COMPLIANCE', 'Compliance', 'The Compliance page''s Results, filtered to the fund and the funds under it.', 1, 'compliance'
    FROM public.surface_page_slots sl
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = 'COMPLIANCE'
    JOIN LATERAL (
        SELECT x.id FROM public.surface_experiences x
        WHERE x.surface_id = v_surface AND x.experience_code IN ('FUND_BASELINE', 'BASELINE')
        ORDER BY (x.experience_code = 'FUND_BASELINE') DESC
        LIMIT 1
    ) e ON TRUE
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'COMPLIANCE'
    ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE SET
        slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
        component_name = EXCLUDED.component_name, description = EXCLUDED.description, panel_key = EXCLUDED.panel_key,
        is_active = TRUE, updated_at = now();
END $$;
