-- ============================================================================
-- Private equity on the deal page: Balance sheet, Exit and Waterfall tabs beside Cap table and Equity
-- cashflows, and a takeout's permanent financing.
--
--   PEP_FUNDED_BY   a plan line (a bridge takeout) -> the debt class that funds it: the permanent financing
--                   the company raises to repay the sponsor's bridge. Its balance grows by what is repaid.
--   DEAL_PIPELINE   PRIVATE_EQUITY experience: five tabs, all at display order 2 beside Capital structure.
--
-- Metadata only. The company's balance sheet is read from its reported statements (STATEMENT_PERIOD,
-- STATEMENT_ISSUER), as the Financials tab reads them. Safe to run again.
-- ============================================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code, description, cardinality, is_required
) VALUES
    ('PEP_FUNDED_BY', 'Takeout funded by', 'PE_PLAN_LINE', 'SECURITY', 'The debt class whose new borrowing repays the line (the permanent financing that takes out a bridge)', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name, parent_domain_code = EXCLUDED.parent_domain_code, child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description, cardinality = EXCLUDED.cardinality, is_required = EXCLUDED.is_required;

UPDATE public.surface_experiences e
SET description = 'Cap table, balance sheet, exit, waterfall and equity cash flow tabs for a private equity deal.'
FROM public.surface_definitions s
WHERE e.surface_id = s.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND e.experience_code = 'PRIVATE_EQUITY';

CREATE TEMP TABLE t_pe_tab (slot_code text, slot_name text, descr text, ord int, panel_key text) ON COMMIT DROP;
-- Display order 2 with the Capital structure tab; within it the codes sort Cap table, Balance sheet, Exit,
-- Waterfall, Equity cashflows.
INSERT INTO t_pe_tab VALUES
    ('PE_CAP_TABLE', 'Cap table', 'The company''s whole capitalization with every holder: fully diluted ownership and what each class and holder is worth through the waterfall.', 2, 'pe_captable'),
    ('PE_COMPANY_BALANCE_SHEET', 'Balance sheet', 'The company''s reported balance sheet by quarter, its debt and cash tied to the cap table, and each class at book and at value.', 2, 'pe_balance'),
    ('PE_DEAL_EXIT', 'Exit', 'The exit expected in the plan and at the multiple, EBITDA, date or partial sale typed on the tab: what each class and holder is paid, and the multiple sensitivity.', 2, 'pe_exit'),
    ('PE_DISTRIBUTION_WATERFALL', 'Waterfall', 'Cash down the stack at each planned event: bridge draws and their takeout by the permanent financing, recaps, partial sales and the exit, with each class''s balance after.', 2, 'pe_waterfall'),
    ('PE_EQUITY_FLOWS', 'Equity cashflows', 'Expected infusions, bridge draws and takeouts, recaps and realizations, each fund''s flows, and projected IRR and multiple.', 2, 'pe_flows');

INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
SELECT s.id, t.slot_code, t.slot_name, t.descr, t.ord, 'when_qualified'
FROM public.surface_definitions s
CROSS JOIN t_pe_tab t
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, slot_code) DO UPDATE
SET slot_name = EXCLUDED.slot_name, description = EXCLUDED.description, display_order = EXCLUDED.display_order, optionality = EXCLUDED.optionality;

INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
SELECT sl.id, t.slot_code, t.slot_name, t.descr, 10
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_pe_tab t ON t.slot_code = sl.slot_code
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (slot_id, variant_code) DO UPDATE
SET variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, qualification_priority = EXCLUDED.qualification_priority;

INSERT INTO public.surface_variant_requirements (variant_id, experience_id)
SELECT v.id, e.id
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_pe_tab t ON t.slot_code = sl.slot_code
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.slot_code
JOIN public.surface_experiences e ON e.surface_id = s.id AND e.experience_code = 'PRIVATE_EQUITY'
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT DO NOTHING;

INSERT INTO public.surface_components (
    surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, client_id, panel_key
)
SELECT s.id, sl.id, v.id, e.id, t.slot_code, t.slot_name, t.descr, 1, NULL, t.panel_key
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_pe_tab t ON t.slot_code = sl.slot_code
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.slot_code
JOIN public.surface_experiences e ON e.surface_id = s.id AND e.experience_code = 'PRIVATE_EQUITY'
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE
SET slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
    component_name = EXCLUDED.component_name, description = EXCLUDED.description, panel_key = EXCLUDED.panel_key;

UPDATE public.surface_definitions
SET description = replace(description, 'A private equity deal also shows Cap table and Equity cashflows.', 'A private equity deal also shows Cap table, Balance sheet, Exit, Waterfall and Equity cashflows.')
WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL;

NOTIFY pgrst, 'reload schema';
