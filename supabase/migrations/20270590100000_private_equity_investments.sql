-- Private equity investments: a portfolio company's whole capitalization (term loans, bonds, bridge
-- financing, preferred, common and incentive units) with every holder, and the company's plan of
-- equity infusions, bridge draws and takeouts, recaps and realizations that its equity cash flows are
-- modelled from (packages/graphql/src/lib/private-equity/).
--
-- A company's equity opens on the private equity security surface (surfaces/security, security-pe),
-- picked by the PRIVATE_EQUITY handoff on SECURITY_SURFACE (supabase/seed/security_handoff.sql). A deal
-- with DEAL_STRATEGY = PRIVATE_EQUITY shows the Cap table and Equity cashflows tabs on the deal page.
--
-- The records:
--   * the portfolio company is the ISSUER. It gains its valuation (PE_*): LTM EBITDA, the EV multiple,
--     an enterprise value when one is kept, cash, and the entry date and value. Dated, so As Of reads them
--     as they stood;
--   * each class of its capitalization is a SECURITY linked to it by SECURITY_ISSUER, and gains a PE
--     class kind and rank, units outstanding, and the preferred and incentive terms (issue price, dividend
--     rate and accrual start, liquidation multiple, participation, conversion ratio, strike, vesting). Debt
--     keeps CURRENT_OUTSTANDING_AMOUNT, COUPON_RATE, PIK_TOGGLE_FLAG and MATURITY_DATE;
--   * our funds and vehicles hold a class through POSITION records, as for any security, so a deal is
--     allocated across them. CAP_TABLE_HOLDING is new: anyone else's holding of a class (lenders,
--     management, a co-sponsor), linked to the class by CTH_SECURITY;
--   * PE_PLAN_LINE is new: one dated event of the company's plan, linked to the company by PEP_ISSUER and,
--     when it moves one class, to it by PEP_SECURITY.
-- ASSET_CLASS and DEAL_STRATEGY gain PRIVATE_EQUITY; FUND_VEHICLE_ROLE gains EMPLOYEE_VEHICLE.
-- Metadata only: no records. Safe to run again.

-- ============================================================
-- 1. Record types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('CAP_TABLE_HOLDING', 'Cap Table Holding', 'Someone other than our funds holding one class of a portfolio company: lenders, management, a co-sponsor. Our funds hold through positions'),
    ('PE_PLAN_LINE', 'PE Plan Line', 'One dated event of a portfolio company''s plan: an equity infusion, a bridge draw or takeout, a dividend recap, a partial realization or the exit')
ON CONFLICT (domain_code) DO NOTHING;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id, display_order = v.ord, parent_domain_code = v.parent, is_core = FALSE, updated_at = NOW()
FROM metadata_register.domain_groups g,
     (VALUES ('CAP_TABLE_HOLDING', 'SECURITY', 24), ('PE_PLAN_LINE', 'ISSUER', 25)) AS v(code, parent, ord)
WHERE g.group_code = 'SECURITIES' AND dt.domain_code = v.code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('PE_CLASS_KIND', 'PE class kind', 'SECURITY', 'Which part of a portfolio company''s capitalization a security is'),
    ('PE_HOLDER_KIND', 'Cap table holder kind', 'CAP_TABLE_HOLDING', 'Who holds a class of a portfolio company'),
    ('PE_PLAN_KIND', 'Plan line kind', 'PE_PLAN_LINE', 'What one line of a portfolio company''s plan does')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.synonyms::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('PE_CLASS_KIND', 'SENIOR_DEBT', 'Senior debt', 1, '["Term loan","TLB","Revolver","First lien"]'),
    ('PE_CLASS_KIND', 'BOND', 'Bonds', 2, '["Senior notes","High yield"]'),
    ('PE_CLASS_KIND', 'BRIDGE', 'Bridge financing', 3, '["Bridge loan","Bridge note","Shareholder loan"]'),
    ('PE_CLASS_KIND', 'PREFERRED', 'Preferred equity', 4, '["Preferred","Pref","Series A"]'),
    ('PE_CLASS_KIND', 'COMMON', 'Common equity', 5, '["Common","Ordinary shares"]'),
    ('PE_CLASS_KIND', 'INCENTIVE', 'Incentive units', 6, '["MIP","Profits interests","Management options"]'),
    ('PE_HOLDER_KIND', 'FUND', 'Our funds', 1, '[]'),
    ('PE_HOLDER_KIND', 'CO_INVEST', 'Co-invest vehicle', 2, '["Co-invest","Sidecar"]'),
    ('PE_HOLDER_KIND', 'EMPLOYEE', 'Employee co-invest', 3, '["Employee vehicle","Employee fund"]'),
    ('PE_HOLDER_KIND', 'MANAGEMENT', 'Management', 4, '["Rollover","Management rollover","MIP"]'),
    ('PE_HOLDER_KIND', 'CO_SPONSOR', 'Co-sponsor', 5, '["Sponsor","Club partner"]'),
    ('PE_HOLDER_KIND', 'LENDER', 'Lenders and noteholders', 6, '["Lender","Noteholder","Bank"]'),
    ('PE_HOLDER_KIND', 'OTHER', 'Other holders', 7, '[]'),
    ('PE_PLAN_KIND', 'EQUITY_INFUSION', 'Equity infusion', 1, '["Infusion","Capital call"]'),
    ('PE_PLAN_KIND', 'FOLLOW_ON', 'Follow-on', 2, '["Add-on","Follow on"]'),
    ('PE_PLAN_KIND', 'BRIDGE_DRAW', 'Bridge draw', 3, '[]'),
    ('PE_PLAN_KIND', 'BRIDGE_REPAY', 'Bridge takeout', 4, '["Bridge repayment","Takeout"]'),
    ('PE_PLAN_KIND', 'DIVIDEND_RECAP', 'Dividend recap', 5, '["Recap"]'),
    ('PE_PLAN_KIND', 'PARTIAL_REALIZATION', 'Partial realization', 6, '["Partial sale","Sell-down"]'),
    ('PE_PLAN_KIND', 'FULL_EXIT', 'Exit', 7, '["Sale","IPO","Full realization"]'),
    ('ASSET_CLASS', 'PRIVATE_EQUITY', 'Private equity', 90, '["PE","Buyout","Growth equity"]'),
    ('DEAL_STRATEGY', 'PRIVATE_EQUITY', 'Private Equity', 6, '["PE","Buyout","Growth equity"]'),
    ('FUND_VEHICLE_ROLE', 'EMPLOYEE_VEHICLE', 'Employee co-invest vehicle', 7, '["Employee fund","Employee co-invest","GP co-invest"]')
) AS v(list_code, code, label, ord, synonyms) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 3. Attributes
-- ============================================================

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.dated, CASE WHEN v.dated THEN 'VALID_TIME' ELSE 'NONE' END
FROM (VALUES
    -- The portfolio company (an issuer)
    ('PE_LTM_EBITDA', 'LTM EBITDA', 'CURRENCY', 'Trailing twelve months EBITDA the enterprise value is worked from', 'ISSUER', NULL, 'Private equity valuation', 1, TRUE),
    ('PE_EV_MULTIPLE', 'EV / EBITDA Multiple', 'DECIMAL', 'The multiple of LTM EBITDA the company is marked at', 'ISSUER', NULL, 'Private equity valuation', 2, TRUE),
    ('PE_ENTERPRISE_VALUE', 'Enterprise Value', 'CURRENCY', 'The enterprise value the company is marked at; when kept it wins over EBITDA times the multiple', 'ISSUER', NULL, 'Private equity valuation', 3, TRUE),
    ('PE_CASH_BALANCE', 'Cash on Balance Sheet', 'CURRENCY', 'Cash the company holds; added to the enterprise value before the debt is paid', 'ISSUER', NULL, 'Private equity valuation', 4, TRUE),
    ('PE_ENTRY_DATE', 'Entry Date', 'DATE', 'When the sponsor bought the company', 'ISSUER', NULL, 'Private equity valuation', 5, FALSE),
    ('PE_ENTRY_ENTERPRISE_VALUE', 'Entry Enterprise Value', 'CURRENCY', 'The enterprise value paid at entry', 'ISSUER', NULL, 'Private equity valuation', 6, FALSE),
    -- A class of the company's capitalization (a security)
    ('PE_CLASS_KIND', 'PE Class Kind', 'STRING', 'SENIOR_DEBT, BOND, BRIDGE, PREFERRED, COMMON or INCENTIVE: where the class sits in the company''s capitalization', 'SECURITY', 'PE_CLASS_KIND', 'Private equity class', 1, FALSE),
    ('PE_CLASS_RANK', 'Payment Rank', 'INTEGER', 'Where the class is paid in a sale: 1 first; classes with the same rank share pro rata', 'SECURITY', NULL, 'Private equity class', 2, FALSE),
    ('PE_UNITS_OUTSTANDING', 'Units Outstanding', 'NUMBER', 'Shares or units of the class outstanding', 'SECURITY', NULL, 'Private equity class', 3, TRUE),
    ('PE_ISSUE_PRICE', 'Issue Price per Unit', 'DECIMAL', 'What one unit was issued for; new units in a planned infusion are issued at it', 'SECURITY', NULL, 'Private equity class', 4, TRUE),
    ('PE_PREF_RATE_PCT', 'Preferred Dividend', 'PERCENTAGE', 'Preferred dividend a year, accreting (paid in kind, compounded yearly)', 'SECURITY', NULL, 'Preferred terms', 1, FALSE),
    ('PE_PREF_ACCRUAL_START', 'Dividend Accrues From', 'DATE', 'The date the preferred dividend accretes from', 'SECURITY', NULL, 'Preferred terms', 2, FALSE),
    ('PE_LIQ_PREF_MULTIPLE', 'Liquidation Preference', 'DECIMAL', 'What the preferred takes back before common, as a multiple of what was paid in (plus accreted dividends)', 'SECURITY', NULL, 'Preferred terms', 3, FALSE),
    ('PE_PARTICIPATING', 'Participating', 'BOOLEAN', 'The preferred takes its preference and then shares with common as if converted', 'SECURITY', NULL, 'Preferred terms', 4, FALSE),
    ('PE_CONVERSION_RATIO', 'Conversion Ratio', 'DECIMAL', 'Common units each preferred unit converts into', 'SECURITY', NULL, 'Preferred terms', 5, FALSE),
    ('PE_STRIKE_PRICE', 'Strike per Unit', 'DECIMAL', 'Incentive units: the common value per unit above which a unit shares in a sale', 'SECURITY', NULL, 'Incentive terms', 1, FALSE),
    ('PE_VESTED_PCT', 'Vested', 'PERCENTAGE', 'Incentive units: the share vested; all vest on an exit', 'SECURITY', NULL, 'Incentive terms', 2, TRUE),
    -- Someone else's holding of a class
    ('CTH_HOLDER_NAME', 'Holder', 'STRING', 'Who holds the units or principal', 'CAP_TABLE_HOLDING', NULL, 'Holding', 1, FALSE),
    ('CTH_HOLDER_KIND', 'Holder Kind', 'STRING', 'MANAGEMENT, CO_SPONSOR, LENDER, CO_INVEST, EMPLOYEE or OTHER', 'CAP_TABLE_HOLDING', 'PE_HOLDER_KIND', 'Holding', 2, FALSE),
    ('CTH_UNITS', 'Units or Principal Held', 'NUMBER', 'Units of an equity class, or principal of a debt class, the holder has', 'CAP_TABLE_HOLDING', NULL, 'Holding', 3, TRUE),
    ('CTH_COST', 'Cost', 'CURRENCY', 'What the holder paid', 'CAP_TABLE_HOLDING', NULL, 'Holding', 4, TRUE),
    ('CTH_NOTE', 'Note', 'STRING', 'Anything worth knowing about the holding (vesting, lock-up, side letter)', 'CAP_TABLE_HOLDING', NULL, 'Holding', 5, FALSE),
    -- One line of the company's plan
    ('PEP_DATE', 'Date', 'DATE', 'When the event is expected', 'PE_PLAN_LINE', NULL, 'Plan line', 1, FALSE),
    ('PEP_KIND', 'Kind', 'STRING', 'EQUITY_INFUSION, FOLLOW_ON, BRIDGE_DRAW, BRIDGE_REPAY, DIVIDEND_RECAP, PARTIAL_REALIZATION or FULL_EXIT', 'PE_PLAN_LINE', 'PE_PLAN_KIND', 'Plan line', 2, FALSE),
    ('PEP_AMOUNT', 'Amount', 'CURRENCY', 'The company-level amount: the infusion, the draw or the recap dividend. Blank on a takeout repays the whole bridge', 'PE_PLAN_LINE', NULL, 'Plan line', 3, FALSE),
    ('PEP_ENTERPRISE_VALUE', 'Enterprise Value', 'CURRENCY', 'A realization''s enterprise value; blank uses EBITDA times the multiple', 'PE_PLAN_LINE', NULL, 'Realization', 1, FALSE),
    ('PEP_EBITDA', 'EBITDA at the Date', 'CURRENCY', 'The EBITDA a realization is priced on', 'PE_PLAN_LINE', NULL, 'Realization', 2, FALSE),
    ('PEP_EV_MULTIPLE', 'Exit Multiple', 'DECIMAL', 'The EV / EBITDA multiple a realization is priced at', 'PE_PLAN_LINE', NULL, 'Realization', 3, FALSE),
    ('PEP_SOLD_PCT', 'Share Sold', 'PERCENTAGE', 'A partial realization: the share of every equity class sold', 'PE_PLAN_LINE', NULL, 'Realization', 4, FALSE),
    ('PEP_NOTE', 'Note', 'STRING', 'Why the event is expected', 'PE_PLAN_LINE', NULL, 'Plan line', 4, FALSE)
) AS v(code, name, dtype, descr, dom, list, section, grp, dated)
ON CONFLICT DO NOTHING;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('CAP_TABLE_HOLDING_STANDARD', 'Standard Cap Table Holding', 'CAP_TABLE_HOLDING', 'Who holds how much of one class of a portfolio company'),
    ('PE_PLAN_LINE_STANDARD', 'Standard PE Plan Line', 'PE_PLAN_LINE', 'One dated event of a portfolio company''s plan')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, a.attribute_code IN ('CTH_HOLDER_NAME', 'CTH_UNITS', 'PEP_DATE', 'PEP_KIND'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a ON a.domain_code = t.domain_code AND a.client_id IS NULL
WHERE t.template_code IN ('CAP_TABLE_HOLDING_STANDARD', 'PE_PLAN_LINE_STANDARD')
  AND NOT EXISTS (SELECT 1 FROM metadata_register.template_attribute_assignments x WHERE x.template_id = t.id AND x.attribute_id = a.id);

-- ============================================================
-- 5. Relationships
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code, description, cardinality, is_required
) VALUES
    ('CTH_SECURITY', 'Holding of class', 'CAP_TABLE_HOLDING', 'SECURITY', 'The class of the portfolio company this holding is of', 'MANY_TO_ONE', TRUE),
    ('PEP_ISSUER', 'Plan line of company', 'PE_PLAN_LINE', 'ISSUER', 'The portfolio company whose plan this line is', 'MANY_TO_ONE', TRUE),
    ('PEP_SECURITY', 'Plan line class', 'PE_PLAN_LINE', 'SECURITY', 'The class the line funds or repays, when it moves one class', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name, parent_domain_code = EXCLUDED.parent_domain_code, child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description, cardinality = EXCLUDED.cardinality, is_required = EXCLUDED.is_required;

-- ============================================================
-- 6. Private equity tabs on the deal record (DEAL_PIPELINE surface)
-- ============================================================

INSERT INTO public.surface_experiences (
    surface_id, experience_code, experience_name, description, is_baseline,
    qualification_priority, display_order, applicability_rules
)
SELECT s.id, 'PRIVATE_EQUITY', 'Private equity', 'Cap table and equity cash flow tabs for a private equity deal.', FALSE, 10, 30,
       '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"equals","value":"PRIVATE_EQUITY"}]}'::jsonb
FROM public.surface_definitions s
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, experience_code) DO UPDATE
SET experience_name = EXCLUDED.experience_name,
    description = EXCLUDED.description,
    applicability_rules = EXCLUDED.applicability_rules,
    display_order = EXCLUDED.display_order;

CREATE TEMP TABLE t_pe_tab (slot_code text, slot_name text, descr text, ord int, panel_key text) ON COMMIT DROP;
INSERT INTO t_pe_tab VALUES
    ('PE_CAP_TABLE', 'Cap table', 'The company''s whole capitalization with every holder: fully diluted ownership and what each class and holder is worth through the waterfall.', 3, 'pe_captable'),
    ('PE_EQUITY_FLOWS', 'Equity cashflows', 'Expected infusions, bridge draws and takeouts, recaps and realizations, each fund''s flows, and projected IRR and multiple.', 4, 'pe_flows');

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
SET description = description || ' A private equity deal also shows Cap table and Equity cashflows.'
WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL AND description NOT LIKE '%private equity%';

NOTIFY pgrst, 'reload schema';
