-- The fund page's All positions tab (surface FUND_SURFACE, panel 'positions').
-- It mounts the saved POSITION view "All positions by fund" from the generic view builder:
-- all positions across all funds, grouped by fund, with a filter tree, KPI cards,
-- cell highlights and expandable row detail resolved to a product dashboard.
-- Safe to run again.

DO $$
DECLARE
    v_surface uuid;
    v_slot uuid;
    v_variant uuid;
    v_experience uuid;
BEGIN
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'FUND_SURFACE' AND client_id IS NULL;
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No FUND_SURFACE surface; the All positions tab was not added.';
        RETURN;
    END IF;

    SELECT id INTO v_slot FROM public.surface_page_slots
    WHERE surface_id = v_surface AND slot_code = 'POSITIONS';
    IF v_slot IS NULL THEN
        -- After Exposure (8) and before Capital accounts / filings / Compliance / Narrative.
        UPDATE public.surface_page_slots
        SET display_order = display_order + 1, updated_at = now()
        WHERE surface_id = v_surface AND display_order >= 9;
        INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
        VALUES (v_surface, 'POSITIONS', 'All positions',
                'Every position across all funds, grouped by fund, with the saved position view''s filters, KPIs and expandable dashboards.',
                9, 'always')
        RETURNING id INTO v_slot;
    ELSE
        UPDATE public.surface_page_slots
        SET slot_name = 'All positions',
            description = 'Every position across all funds, grouped by fund, with the saved position view''s filters, KPIs and expandable dashboards.',
            optionality = 'always', updated_at = now()
        WHERE id = v_slot;
    END IF;

    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    VALUES (v_slot, 'POSITIONS', 'All positions', 'The saved position view rendered with the generic view builder.', 100)
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET
        variant_name = EXCLUDED.variant_name, description = EXCLUDED.description,
        is_active = TRUE, updated_at = now()
    RETURNING id INTO v_variant;

    SELECT x.id INTO v_experience
    FROM public.surface_experiences x
    WHERE x.surface_id = v_surface AND x.experience_code IN ('FUND_BASELINE', 'BASELINE')
    ORDER BY (x.experience_code = 'FUND_BASELINE') DESC
    LIMIT 1;
    IF v_experience IS NULL THEN
        -- Fall back to any active experience if this surface has been customised away from baseline.
        SELECT x.id INTO v_experience FROM public.surface_experiences x
        WHERE x.surface_id = v_surface AND x.is_active ORDER BY x.qualification_priority LIMIT 1;
    END IF;

    IF v_experience IS NOT NULL THEN
        INSERT INTO public.surface_components (
            surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key
        ) VALUES (
            v_surface, v_slot, v_variant, v_experience, 'POSITIONS', 'All positions',
            'All positions across all funds in the saved view "All positions by fund", with expandable dashboards.',
            1, 'positions'
        )
        ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE SET
            slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
            component_name = EXCLUDED.component_name, description = EXCLUDED.description,
            panel_key = EXCLUDED.panel_key, is_active = TRUE, updated_at = now();
    END IF;
END $$;
