-- ============================================================================
-- Private equity on the deal page: remove the Balance sheet tab.
--
-- Each class at book against what the waterfall pays it now is on the Waterfall
-- tab together with the planned events, so the Balance sheet slot, variant and
-- component leave the DEAL_PIPELINE surface's PRIVATE_EQUITY experience. The
-- Waterfall slot description says so. Metadata only; safe to run again.
-- ============================================================================

DELETE FROM public.surface_components
WHERE surface_id IN (SELECT id FROM public.surface_definitions WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL)
  AND (component_code = 'PE_COMPANY_BALANCE_SHEET' OR panel_key = 'pe_balance');

DELETE FROM public.surface_page_slots
WHERE surface_id IN (SELECT id FROM public.surface_definitions WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL)
  AND slot_code = 'PE_COMPANY_BALANCE_SHEET';

UPDATE public.surface_page_slots sl
SET description = 'Each class at book against what the waterfall pays it now, and cash down the stack at each planned event: bridge draws and their takeout by the permanent financing, recaps, partial sales and the exit, with each class''s balance after.'
FROM public.surface_definitions s
WHERE sl.surface_id = s.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND sl.slot_code = 'PE_DISTRIBUTION_WATERFALL';

UPDATE public.surface_page_variants v
SET description = 'Each class at book against what the waterfall pays it now, and cash down the stack at each planned event: bridge draws and their takeout by the permanent financing, recaps, partial sales and the exit, with each class''s balance after.'
FROM public.surface_page_slots sl
JOIN public.surface_definitions s ON s.id = sl.surface_id
WHERE v.slot_id = sl.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND v.variant_code = 'PE_DISTRIBUTION_WATERFALL';

UPDATE public.surface_components c
SET description = 'Each class at book against what the waterfall pays it now, and cash down the stack at each planned event: bridge draws and their takeout by the permanent financing, recaps, partial sales and the exit, with each class''s balance after.'
FROM public.surface_definitions s
WHERE c.surface_id = s.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND c.component_code = 'PE_DISTRIBUTION_WATERFALL';

UPDATE public.surface_experiences e
SET description = 'Capital structure, exit, waterfall and equity cash flow tabs for a private equity deal.'
FROM public.surface_definitions s
WHERE e.surface_id = s.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND e.experience_code = 'PRIVATE_EQUITY';

UPDATE public.surface_definitions
SET description = replace(description, 'A private equity deal also shows Cap table, Balance sheet, Exit, Waterfall and Equity cashflows.', 'A private equity deal also shows Capital structure, Exit, Waterfall and Equity cashflows.')
WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL;

NOTIFY pgrst, 'reload schema';
