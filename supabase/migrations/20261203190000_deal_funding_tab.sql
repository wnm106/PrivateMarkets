-- The deal record's Funding tab is built: mount it on the slot that has said "Not built yet".
--
-- The page paints panel 'funding' (components/allocation/DealFunding.tsx). It reads the operations
-- book for the deal's funds and runs the Operations hub's views on it: each fund's split and
-- readiness, the steps counted back from the close by the funds' notice terms, and each fund's
-- free cash around the close.

UPDATE public.surface_components AS component
SET panel_key = 'funding',
    description = 'Each fund''s funding split and readiness, the steps to the close, and each fund''s free cash around it.',
    is_active = TRUE
FROM public.surface_definitions AS surface
WHERE component.surface_id = surface.id
  AND surface.surface_code = 'DEAL_PIPELINE'
  AND surface.client_id IS NULL
  AND component.component_code = 'FUNDING'
  AND component.client_id IS NULL;

UPDATE public.surface_page_slots AS slot
SET description = 'On the deal record.'
FROM public.surface_definitions AS surface
WHERE slot.surface_id = surface.id
  AND surface.surface_code = 'DEAL_PIPELINE'
  AND surface.client_id IS NULL
  AND slot.slot_code = 'FUNDING';

UPDATE public.surface_page_variants AS variant
SET description = 'How each fund pays for its share, and when.'
FROM public.surface_page_slots AS slot
JOIN public.surface_definitions AS surface ON surface.id = slot.surface_id
WHERE variant.slot_id = slot.id
  AND surface.surface_code = 'DEAL_PIPELINE'
  AND surface.client_id IS NULL
  AND slot.slot_code = 'FUNDING'
  AND variant.variant_code = 'FUNDING';
