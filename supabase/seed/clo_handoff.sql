-- A CLO fund opens on the CLO surface for that fund.
--
-- A fund is a CLO when it has a CLO transaction record (FUND_CLO_TRANSACTION), the same test the
-- CLO rule library and the CLO book use. The handoff is written on every FUND_SURFACE definition,
-- the platform one and any client's own copy, because a client copy takes the platform one's place.
-- Needs migration 20261127230000_surface_handoffs. Safe to run again.

INSERT INTO public.surface_handoffs (
    surface_id, handoff_code, handoff_name, description, target_surface_code,
    qualification_priority, applicability_rules
)
SELECT s.id, 'CLO', 'CLO',
       'A fund with a CLO transaction record opens on the CLO surface for that fund: indenture, collateral, tests, drift, liabilities and offered loans.',
       'clo', 10,
       jsonb_build_object('logic', 'AND', 'conditions', jsonb_build_array(
           jsonb_build_object('attributeCode', 'FUND_CLO_TRANSACTION', 'operator', 'relationship_present')))
FROM public.surface_definitions s
WHERE s.surface_code = 'FUND_SURFACE'
ON CONFLICT (surface_id, handoff_code) DO UPDATE SET
    handoff_name = EXCLUDED.handoff_name, description = EXCLUDED.description,
    target_surface_code = EXCLUDED.target_surface_code,
    qualification_priority = EXCLUDED.qualification_priority,
    applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();
