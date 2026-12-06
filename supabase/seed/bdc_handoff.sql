-- A business development company's fund page opens on the BDC surface for that fund.
--
-- A fund is a BDC when its FUND_STRUCTURE is PUBLIC_BDC, the same test the fund surface's
-- "Public BDC performance" qualification and the BDC book (bdcBook) use. The handoff is written on
-- every FUND_SURFACE definition, the platform one and any client's own copy, because a client copy
-- takes the platform one's place. Needs migrations 20261127230000_surface_handoffs and
-- 20261220100000_bdc_model. Safe to run again.

INSERT INTO public.surface_handoffs (
    surface_id, handoff_code, handoff_name, description, target_surface_code,
    qualification_priority, applicability_rules
)
SELECT s.id, 'BDC', 'BDC',
       'A fund whose structure is Public BDC opens on the BDC surface for that fund: the quarter as reported to the street, NII and fees, dividends, RIC tax status and the capital structure.',
       'bdc', 20,
       jsonb_build_object('logic', 'AND', 'conditions', jsonb_build_array(
           jsonb_build_object('attributeCode', 'FUND_STRUCTURE', 'operator', 'equals', 'value', 'PUBLIC_BDC')))
FROM public.surface_definitions s
WHERE s.surface_code = 'FUND_SURFACE'
ON CONFLICT (surface_id, handoff_code) DO UPDATE SET
    handoff_name = EXCLUDED.handoff_name, description = EXCLUDED.description,
    target_surface_code = EXCLUDED.target_surface_code,
    qualification_priority = EXCLUDED.qualification_priority,
    applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();
