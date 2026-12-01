-- The borrower's capital structure, one per statement period.
--
-- A CAPITAL_STRUCTURE record is the borrower's whole cap stack at the end of one
-- statement period. It is linked to that STATEMENT_PERIOD (CAPSTRUCT_STATEMENT),
-- so it carries the period's date and reaches the borrower through it. It holds
-- the enterprise value the stack is measured against.
--
-- A CAPITAL_STACK_TRANCHE record is one tranche of that stack: debt or equity,
-- who holds it, its commitment and outstanding amount, its lien and its
-- subordination level (CAPSTACK_PRIORITY, 1 is most senior; tranches at the
-- same level are pari passu). A tranche that is a security is linked to it
-- (CAPSTACK_TRANCHE_SECURITY), which is how the deal record finds its own
-- tranches in the stack.
--
-- Nothing here is worked out in the database. Leverage through each level,
-- attachment and detachment points and the cushion below each tranche are
-- worked out when the deal record is read (apps/web/lib/capital-structure.ts),
-- from these records and the statement period's LTM EBITDA and cash.
--
-- The deal record's first tab, which allocates the deal across funds, was named
-- Capital structure. It is renamed Allocation, and a new Capital structure tab
-- (panel capStructure) follows it.

-- ============================================================
-- 1. Entity types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('CAPITAL_STRUCTURE', 'Capital Structure', 'A borrower''s whole capital stack at the end of one statement period: every tranche of debt and equity, and the enterprise value it is measured against'),
    ('CAPITAL_STACK_TRANCHE', 'Capital Stack Tranche', 'One tranche of a borrower''s capital stack at a statement period: its subordination level, lien, holder, commitment and outstanding amount')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.ord,
    parent_domain_code = v.parent,
    is_core = FALSE,
    updated_at = NOW()
FROM metadata_register.domain_groups g,
     (VALUES ('CAPITAL_STRUCTURE', 'ISSUER', 181), ('CAPITAL_STACK_TRANCHE', 'CAPITAL_STRUCTURE', 182)) AS v(code, parent, ord)
WHERE g.group_code = 'DEALS' AND dt.domain_code = v.code;

-- ============================================================
-- 2. Attributes
-- ============================================================

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, list_values, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, v.domain,
       NULL, v.list_values::jsonb, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       FALSE, 'NONE', v.agg
FROM (VALUES
    ('CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value', 'CURRENCY', 'What the business is worth at the period end. Attachment and detachment points are shares of it.', 'CAPITAL_STRUCTURE', '[]', 'Valuation', 1, 'NONE'),
    ('CAPSTRUCT_VALUATION_BASIS', 'Valuation Basis', 'STRING', 'How the enterprise value was set, such as a multiple of LTM EBITDA or a sponsor mark.', 'CAPITAL_STRUCTURE', '[]', 'Valuation', 2, 'NONE'),
    ('CAPSTACK_PRIORITY', 'Subordination Level', 'INTEGER', 'Where the tranche ranks in payment and in a loss. 1 is most senior. Tranches at the same level are pari passu and attach and detach together.', 'CAPITAL_STACK_TRANCHE', '[]', 'Ranking', 1, 'NONE'),
    ('CAPSTACK_LIEN', 'Lien', 'STRING', 'The claim the tranche has on the borrower''s assets.', 'CAPITAL_STACK_TRANCHE', '["1st lien senior secured","2nd lien senior secured","Senior unsecured","Subordinated","Preferred equity","Common equity"]', 'Ranking', 2, 'NONE'),
    ('CAPSTACK_IS_EQUITY', 'Equity', 'BOOLEAN', 'True for preferred and common equity and equity-linked instruments. Equity is not counted in leverage.', 'CAPITAL_STACK_TRANCHE', '[]', 'Ranking', 3, 'NONE'),
    ('CAPSTACK_HOLDER', 'Holder', 'STRING', 'Who holds the tranche: the deal''s lenders, third-party lenders or the sponsor.', 'CAPITAL_STACK_TRANCHE', '[]', 'Ranking', 4, 'NONE'),
    ('CAPSTACK_COMMITMENT', 'Commitment', 'CURRENCY', 'The amount committed, drawn or not. For equity, the same as the amount outstanding.', 'CAPITAL_STACK_TRANCHE', '[]', 'Amount', 5, 'SUM'),
    ('CAPSTACK_OUTSTANDING', 'Outstanding', 'CURRENCY', 'The amount drawn and outstanding at the period end. For equity, its value at the period end.', 'CAPITAL_STACK_TRANCHE', '[]', 'Amount', 6, 'SUM'),
    ('CAPSTACK_COUPON', 'Coupon', 'STRING', 'What the tranche pays.', 'CAPITAL_STACK_TRANCHE', '[]', 'Terms', 7, 'NONE')
) AS v(code, name, dtype, descr, domain, list_values, section, grp, agg)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    list_values = EXCLUDED.list_values,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    aggregation_type = EXCLUDED.aggregation_type;

-- ============================================================
-- 3. Templates and relationships
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('CAPITAL_STRUCTURE_STANDARD', 'Standard Capital Structure', 'CAPITAL_STRUCTURE', 'The enterprise value a borrower''s stack is measured against at one statement period'),
    ('CAPITAL_STACK_TRANCHE_STANDARD', 'Standard Capital Stack Tranche', 'CAPITAL_STACK_TRANCHE', 'Ranking, holder, amounts and terms of one tranche of a capital stack')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, a.attribute_code IN ('CAPSTACK_PRIORITY', 'CAPSTACK_OUTSTANDING'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code
WHERE t.template_code IN ('CAPITAL_STRUCTURE_STANDARD', 'CAPITAL_STACK_TRANCHE_STANDARD')
  AND a.domain_code IN ('CAPITAL_STRUCTURE', 'CAPITAL_STACK_TRANCHE')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('CAPSTRUCT_STATEMENT', 'Capital structure at statement period', 'CAPITAL_STRUCTURE', 'STATEMENT_PERIOD', 'The statement period whose end the capital structure is struck at. It names the borrower and the date.', 'MANY_TO_ONE', TRUE),
    ('CAPSTACK_TRANCHE_STRUCTURE', 'Tranche of capital structure', 'CAPITAL_STACK_TRANCHE', 'CAPITAL_STRUCTURE', 'The capital structure the tranche is part of', 'MANY_TO_ONE', TRUE),
    ('CAPSTACK_TRANCHE_SECURITY', 'Tranche security', 'CAPITAL_STACK_TRANCHE', 'SECURITY', 'The security the tranche is, when it is one', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

-- ============================================================
-- 4. The deal record: Allocation, then Capital structure
-- ============================================================

UPDATE public.surface_page_slots sl
SET slot_name = 'Allocation', description = 'Our hold of each tranche, allocated across our funds.'
FROM public.surface_definitions s
WHERE s.id = sl.surface_id AND s.surface_code = 'DEAL_PIPELINE' AND sl.slot_code = 'CAPITAL';

UPDATE public.surface_page_variants v
SET variant_name = 'Allocation', description = 'Our hold of each tranche, allocated across our funds.'
FROM public.surface_page_slots sl
JOIN public.surface_definitions s ON s.id = sl.surface_id
WHERE v.slot_id = sl.id AND s.surface_code = 'DEAL_PIPELINE' AND sl.slot_code = 'CAPITAL' AND v.variant_code = 'CAPITAL';

UPDATE public.surface_components c
SET component_name = 'Allocation', description = 'Our hold of each tranche, allocated across our funds.'
FROM public.surface_definitions s
WHERE s.id = c.surface_id AND s.surface_code = 'DEAL_PIPELINE' AND c.component_code = 'CAPITAL' AND c.client_id IS NULL;

-- Make room for the new tab after Allocation.
UPDATE public.surface_page_slots sl
SET display_order = sl.display_order + 1
FROM public.surface_definitions s
WHERE s.id = sl.surface_id AND s.surface_code = 'DEAL_PIPELINE' AND sl.display_order >= 2
  AND sl.slot_code <> 'CAPITAL_STRUCTURE'
  AND NOT EXISTS (
      SELECT 1 FROM public.surface_page_slots x
      WHERE x.surface_id = s.id AND x.slot_code = 'CAPITAL_STRUCTURE'
  );

INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
SELECT s.id, 'CAPITAL_STRUCTURE', 'Capital structure', 'The borrower''s whole cap stack at each statement period: leverage through each level, and where each tranche attaches and detaches.', 2, 'always'
FROM public.surface_definitions s
WHERE s.surface_code = 'DEAL_PIPELINE'
ON CONFLICT (surface_id, slot_code) DO UPDATE
SET slot_name = EXCLUDED.slot_name,
    description = EXCLUDED.description;

INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
SELECT sl.id, 'CAPITAL_STRUCTURE', 'Capital structure', 'Cap stack, leverage and attachment points by statement period.', 100
FROM public.surface_page_slots sl
JOIN public.surface_definitions s ON s.id = sl.surface_id
WHERE s.surface_code = 'DEAL_PIPELINE' AND sl.slot_code = 'CAPITAL_STRUCTURE'
ON CONFLICT (slot_id, variant_code) DO UPDATE
SET variant_name = EXCLUDED.variant_name,
    description = EXCLUDED.description;

INSERT INTO public.surface_components (
    surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key
)
SELECT s.id, sl.id, v.id, e.id, 'CAPITAL_STRUCTURE', 'Capital structure', 'Cap stack, leverage and attachment points by statement period.', 1, 'capStructure'
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id AND sl.slot_code = 'CAPITAL_STRUCTURE'
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = 'CAPITAL_STRUCTURE'
JOIN public.surface_experiences e ON e.surface_id = s.id AND e.experience_code = 'DEAL_BASELINE'
WHERE s.surface_code = 'DEAL_PIPELINE'
ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE
SET slot_id = EXCLUDED.slot_id,
    variant_id = EXCLUDED.variant_id,
    experience_id = EXCLUDED.experience_id,
    component_name = EXCLUDED.component_name,
    description = EXCLUDED.description,
    panel_key = EXCLUDED.panel_key;

UPDATE public.surface_definitions
SET description = 'Tabs on the deal you open from the Deal pipeline list. Allocation, Capital structure, IC memo, Compliance, Syndicate, Closing, Servicing, Financials, and Performance are live, with Collateral and Borrowing base on a deal that lends against collateral. Funding is on the page and not built yet.'
WHERE surface_code = 'DEAL_PIPELINE';
