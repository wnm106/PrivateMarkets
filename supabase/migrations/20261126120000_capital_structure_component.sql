-- The deal record's Capital structure tab, mounted on the surface's baseline experience.
--
-- 20261126110000_capital_structure.sql looked the baseline up by its old code, which the
-- deal surface no longer uses, so its tab was registered with no component and showed as
-- not built. The baseline is the experience marked is_baseline, whatever its code.

INSERT INTO public.surface_components (
    surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key
)
SELECT s.id, sl.id, v.id, e.id, 'CAPITAL_STRUCTURE', 'Capital structure', 'Cap stack, leverage and attachment points by statement period.', 1, 'capStructure'
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id AND sl.slot_code = 'CAPITAL_STRUCTURE'
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = 'CAPITAL_STRUCTURE'
JOIN LATERAL (
    SELECT x.id FROM public.surface_experiences x
    WHERE x.surface_id = s.id AND x.is_baseline AND x.is_active
    ORDER BY x.display_order, x.experience_code
    LIMIT 1
) e ON TRUE
WHERE s.surface_code = 'DEAL_PIPELINE'
ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE
SET slot_id = EXCLUDED.slot_id,
    variant_id = EXCLUDED.variant_id,
    experience_id = EXCLUDED.experience_id,
    component_name = EXCLUDED.component_name,
    description = EXCLUDED.description,
    panel_key = EXCLUDED.panel_key,
    is_active = TRUE;
