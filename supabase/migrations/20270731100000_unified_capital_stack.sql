-- Unify the private equity cap table with the private debt capital-stack model.
--
-- The private debt model is the shared one: CAPITAL_STRUCTURE per statement period, with
-- CAPITAL_STACK_TRANCHE rows for every class of debt and equity, linked to the class SECURITY
-- when there is one. Private equity already has the same SECURITY classes, positions and
-- statements; it now records its stack in those same records instead of holding a second set of
-- PE-only record types.
--
-- This migration:
--   1. Moves the two PE-only record types to shared capital-stack record types in place:
--        CAP_TABLE_HOLDING -> CAPITAL_STACK_HOLDER (CTH_* -> CAPSTACK_HOLDER_*)
--        PE_PLAN_LINE     -> CAPITAL_PLAN_LINE    (PEP_* -> CAPPLAN_*)
--   2. Extends CAPITAL_STRUCTURE with the PE valuation inputs (LTM EBITDA, EV multiple, cash) and
--      CAPITAL_STACK_TRANCHE with the equity class terms (kind, units, preferred and incentive
--      terms) needed so one stack renders both the credit and ownership lenses.
--
-- Metadata only, apart from moving existing PE records to the shared record types.
-- guard: data-migration moves existing CAP_TABLE_HOLDING and PE_PLAN_LINE records to the shared capital-stack types

-- ============================================================
-- 1. Shared record types replace the PE-only ones
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description)
VALUES
    ('CAPITAL_STACK_HOLDER', 'Capital Stack Holder', 'Someone other than our funds holding one class of a capital stack: lenders, management, a co-sponsor. Our funds hold through positions'),
    ('CAPITAL_PLAN_LINE', 'Capital Plan Line', 'One dated event of a company''s capital plan: an equity infusion, a bridge draw or takeout, a dividend recap, a partial realization or the exit')
ON CONFLICT (domain_code) DO NOTHING;

-- Move existing PE-only records and their metadata into the shared types. Guarded data migration:
UPDATE entity_instances.master_entities
SET domain_code = 'CAPITAL_STACK_HOLDER'
WHERE domain_code = 'CAP_TABLE_HOLDING';

UPDATE entity_instances.master_entities
SET domain_code = 'CAPITAL_PLAN_LINE'
WHERE domain_code = 'PE_PLAN_LINE';

UPDATE metadata_register.attribute_register
SET reference_list_code = NULL
WHERE reference_list_code IN ('PE_HOLDER_KIND', 'PE_PLAN_KIND');

UPDATE metadata_register.reference_lists
SET list_code = CASE list_code WHEN 'PE_HOLDER_KIND' THEN 'CAPSTACK_HOLDER_KIND' WHEN 'PE_PLAN_KIND' THEN 'CAPITAL_PLAN_KIND' ELSE list_code END,
    domain_code = CASE domain_code WHEN 'CAP_TABLE_HOLDING' THEN 'CAPITAL_STACK_HOLDER' WHEN 'PE_PLAN_LINE' THEN 'CAPITAL_PLAN_LINE' ELSE domain_code END,
    list_name = CASE list_code WHEN 'PE_HOLDER_KIND' THEN 'Capital stack holder kind' WHEN 'PE_PLAN_KIND' THEN 'Capital plan line kind' ELSE list_name END
WHERE list_code IN ('PE_HOLDER_KIND', 'PE_PLAN_KIND');

UPDATE metadata_register.attribute_register
SET attribute_code = CASE attribute_code
        WHEN 'CTH_HOLDER_NAME' THEN 'CAPSTACK_HOLDER_NAME'
        WHEN 'CTH_HOLDER_KIND' THEN 'CAPSTACK_HOLDER_KIND'
        WHEN 'CTH_UNITS' THEN 'CAPSTACK_HOLDER_UNITS'
        WHEN 'CTH_COST' THEN 'CAPSTACK_HOLDER_COST'
        WHEN 'CTH_NOTE' THEN 'CAPSTACK_HOLDER_NOTE'
        WHEN 'PEP_DATE' THEN 'CAPPLAN_DATE'
        WHEN 'PEP_KIND' THEN 'CAPPLAN_KIND'
        WHEN 'PEP_AMOUNT' THEN 'CAPPLAN_AMOUNT'
        WHEN 'PEP_ENTERPRISE_VALUE' THEN 'CAPPLAN_ENTERPRISE_VALUE'
        WHEN 'PEP_EBITDA' THEN 'CAPPLAN_EBITDA'
        WHEN 'PEP_EV_MULTIPLE' THEN 'CAPPLAN_EV_MULTIPLE'
        WHEN 'PEP_SOLD_PCT' THEN 'CAPPLAN_SOLD_PCT'
        WHEN 'PEP_NOTE' THEN 'CAPPLAN_NOTE'
        ELSE attribute_code END,
    domain_code = CASE domain_code
        WHEN 'CAP_TABLE_HOLDING' THEN 'CAPITAL_STACK_HOLDER'
        WHEN 'PE_PLAN_LINE' THEN 'CAPITAL_PLAN_LINE'
        ELSE domain_code END,
    reference_list_code = CASE attribute_code
        WHEN 'CTH_HOLDER_KIND' THEN 'CAPSTACK_HOLDER_KIND'
        WHEN 'PEP_KIND' THEN 'CAPITAL_PLAN_KIND'
        ELSE reference_list_code END
WHERE attribute_code IN ('CTH_HOLDER_NAME', 'CTH_HOLDER_KIND', 'CTH_UNITS', 'CTH_COST', 'CTH_NOTE',
                         'PEP_DATE', 'PEP_KIND', 'PEP_AMOUNT', 'PEP_ENTERPRISE_VALUE', 'PEP_EBITDA', 'PEP_EV_MULTIPLE', 'PEP_SOLD_PCT', 'PEP_NOTE');

UPDATE metadata_register.domain_templates
SET template_code = CASE template_code
        WHEN 'CAP_TABLE_HOLDING_STANDARD' THEN 'CAPITAL_STACK_HOLDER_STANDARD'
        WHEN 'PE_PLAN_LINE_STANDARD' THEN 'CAPITAL_PLAN_LINE_STANDARD'
        ELSE template_code END,
    domain_code = CASE domain_code
        WHEN 'CAP_TABLE_HOLDING' THEN 'CAPITAL_STACK_HOLDER'
        WHEN 'PE_PLAN_LINE' THEN 'CAPITAL_PLAN_LINE'
        ELSE domain_code END,
    template_name = CASE template_code
        WHEN 'CAP_TABLE_HOLDING_STANDARD' THEN 'Standard Capital Stack Holder'
        WHEN 'PE_PLAN_LINE_STANDARD' THEN 'Standard Capital Plan Line'
        ELSE template_name END
WHERE template_code IN ('CAP_TABLE_HOLDING_STANDARD', 'PE_PLAN_LINE_STANDARD');

UPDATE metadata_register.attribute_sections
SET domain_code = CASE domain_code
        WHEN 'CAP_TABLE_HOLDING' THEN 'CAPITAL_STACK_HOLDER'
        WHEN 'PE_PLAN_LINE' THEN 'CAPITAL_PLAN_LINE'
        ELSE domain_code END
WHERE domain_code IN ('CAP_TABLE_HOLDING', 'PE_PLAN_LINE');

UPDATE metadata_register.relationship_types
SET relationship_code = CASE relationship_code
        WHEN 'CTH_SECURITY' THEN 'CAPSTACK_HOLDER_SECURITY'
        WHEN 'PEP_ISSUER' THEN 'CAPPLAN_ISSUER'
        WHEN 'PEP_SECURITY' THEN 'CAPPLAN_SECURITY'
        WHEN 'PEP_FUNDED_BY' THEN 'CAPPLAN_FUNDED_BY'
        ELSE relationship_code END,
    relationship_name = CASE relationship_code
        WHEN 'CTH_SECURITY' THEN 'Holding of class'
        WHEN 'PEP_ISSUER' THEN 'Plan line of company'
        WHEN 'PEP_SECURITY' THEN 'Plan line class'
        WHEN 'PEP_FUNDED_BY' THEN 'Takeout funded by'
        ELSE relationship_name END,
    parent_domain_code = CASE parent_domain_code
        WHEN 'CAP_TABLE_HOLDING' THEN 'CAPITAL_STACK_HOLDER'
        WHEN 'PE_PLAN_LINE' THEN 'CAPITAL_PLAN_LINE'
        ELSE parent_domain_code END,
    description = CASE relationship_code
        WHEN 'CTH_SECURITY' THEN 'The class of the company this holding is of'
        WHEN 'PEP_ISSUER' THEN 'The company whose plan this line is'
        WHEN 'PEP_SECURITY' THEN 'The class the line funds or repays, when it moves one class'
        WHEN 'PEP_FUNDED_BY' THEN 'The debt class whose new borrowing repays the line (the permanent financing that takes out a bridge)'
        ELSE description END
WHERE relationship_code IN ('CTH_SECURITY', 'PEP_ISSUER', 'PEP_SECURITY', 'PEP_FUNDED_BY');

UPDATE entity_instances.entity_relationships
SET relationship_code = CASE relationship_code
        WHEN 'CTH_SECURITY' THEN 'CAPSTACK_HOLDER_SECURITY'
        WHEN 'PEP_ISSUER' THEN 'CAPPLAN_ISSUER'
        WHEN 'PEP_SECURITY' THEN 'CAPPLAN_SECURITY'
        WHEN 'PEP_FUNDED_BY' THEN 'CAPPLAN_FUNDED_BY'
        ELSE relationship_code END,
    relationship_type = CASE relationship_code
        WHEN 'CTH_SECURITY' THEN 'Holding of class'
        WHEN 'PEP_ISSUER' THEN 'Plan line of company'
        WHEN 'PEP_SECURITY' THEN 'Plan line class'
        WHEN 'PEP_FUNDED_BY' THEN 'Takeout funded by'
        ELSE relationship_type END
WHERE relationship_code IN ('CTH_SECURITY', 'PEP_ISSUER', 'PEP_SECURITY', 'PEP_FUNDED_BY');

DELETE FROM metadata_register.relationship_types WHERE relationship_code IN ('CTH_SECURITY', 'PEP_ISSUER', 'PEP_SECURITY', 'PEP_FUNDED_BY');
DELETE FROM metadata_register.domain_types WHERE domain_code IN ('CAP_TABLE_HOLDING', 'PE_PLAN_LINE');

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id, display_order = v.ord, parent_domain_code = v.parent, is_core = FALSE, updated_at = NOW()
FROM metadata_register.domain_groups g,
     (VALUES ('CAPITAL_STACK_HOLDER', 'SECURITY', 24), ('CAPITAL_PLAN_LINE', 'ISSUER', 25)) AS v(code, parent, ord)
WHERE g.group_code = 'SECURITIES' AND dt.domain_code = v.code;

-- Shared record types and their lists, attributes and relationships (upserted, since a database
-- with the old PE records already has them under the new names after the move above).
INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description)
VALUES
    ('CAPSTACK_HOLDER_KIND', 'Capital stack holder kind', 'CAPITAL_STACK_HOLDER', 'Who holds a class of a company'),
    ('CAPITAL_PLAN_KIND', 'Capital plan line kind', 'CAPITAL_PLAN_LINE', 'What one line of a company''s capital plan does')
ON CONFLICT (list_code) DO UPDATE SET list_name = EXCLUDED.list_name, domain_code = EXCLUDED.domain_code, description = EXCLUDED.description;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order)
SELECT rl.id, v.code, v.label, v.ord
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CAPSTACK_HOLDER_KIND', 'FUND', 'Our funds', 1),
    ('CAPSTACK_HOLDER_KIND', 'CO_INVEST', 'Co-invest vehicle', 2),
    ('CAPSTACK_HOLDER_KIND', 'EMPLOYEE', 'Employee co-invest', 3),
    ('CAPSTACK_HOLDER_KIND', 'MANAGEMENT', 'Management', 4),
    ('CAPSTACK_HOLDER_KIND', 'CO_SPONSOR', 'Co-sponsor', 5),
    ('CAPSTACK_HOLDER_KIND', 'LENDER', 'Lenders and noteholders', 6),
    ('CAPSTACK_HOLDER_KIND', 'OTHER', 'Other holders', 7),
    ('CAPITAL_PLAN_KIND', 'EQUITY_INFUSION', 'Equity infusion', 1),
    ('CAPITAL_PLAN_KIND', 'FOLLOW_ON', 'Follow-on', 2),
    ('CAPITAL_PLAN_KIND', 'BRIDGE_DRAW', 'Bridge draw', 3),
    ('CAPITAL_PLAN_KIND', 'BRIDGE_REPAY', 'Bridge takeout', 4),
    ('CAPITAL_PLAN_KIND', 'DIVIDEND_RECAP', 'Dividend recap', 5),
    ('CAPITAL_PLAN_KIND', 'PARTIAL_REALIZATION', 'Partial realization', 6),
    ('CAPITAL_PLAN_KIND', 'FULL_EXIT', 'Exit', 7)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.dated, CASE WHEN v.dated THEN 'VALID_TIME' ELSE 'NONE' END, 'NONE'
FROM (VALUES
    ('CAPSTACK_HOLDER_NAME', 'Holder', 'STRING', 'Who holds the units or principal', 'CAPITAL_STACK_HOLDER', NULL, 'Holding', 1, FALSE),
    ('CAPSTACK_HOLDER_KIND', 'Holder Kind', 'STRING', 'MANAGEMENT, CO_SPONSOR, LENDER, CO_INVEST, EMPLOYEE or OTHER', 'CAPITAL_STACK_HOLDER', 'CAPSTACK_HOLDER_KIND', 'Holding', 2, FALSE),
    ('CAPSTACK_HOLDER_UNITS', 'Units or Principal Held', 'NUMBER', 'Units of an equity class, or principal of a debt class, the holder has', 'CAPITAL_STACK_HOLDER', NULL, 'Holding', 3, TRUE),
    ('CAPSTACK_HOLDER_COST', 'Cost', 'CURRENCY', 'What the holder paid', 'CAPITAL_STACK_HOLDER', NULL, 'Holding', 4, TRUE),
    ('CAPSTACK_HOLDER_NOTE', 'Note', 'STRING', 'Anything worth knowing about the holding (vesting, lock-up, side letter)', 'CAPITAL_STACK_HOLDER', NULL, 'Holding', 5, FALSE),
    ('CAPPLAN_DATE', 'Date', 'DATE', 'When the event is expected', 'CAPITAL_PLAN_LINE', NULL, 'Plan line', 1, FALSE),
    ('CAPPLAN_KIND', 'Kind', 'STRING', 'EQUITY_INFUSION, FOLLOW_ON, BRIDGE_DRAW, BRIDGE_REPAY, DIVIDEND_RECAP, PARTIAL_REALIZATION or FULL_EXIT', 'CAPITAL_PLAN_LINE', 'CAPITAL_PLAN_KIND', 'Plan line', 2, FALSE),
    ('CAPPLAN_AMOUNT', 'Amount', 'CURRENCY', 'The company-level amount: the infusion, the draw or the recap dividend. Blank on a takeout repays the whole bridge', 'CAPITAL_PLAN_LINE', NULL, 'Plan line', 3, FALSE),
    ('CAPPLAN_ENTERPRISE_VALUE', 'Enterprise Value', 'CURRENCY', 'A realization''s enterprise value; blank uses EBITDA times the multiple', 'CAPITAL_PLAN_LINE', NULL, 'Realization', 1, FALSE),
    ('CAPPLAN_EBITDA', 'EBITDA at the Date', 'CURRENCY', 'The EBITDA a realization is priced on', 'CAPITAL_PLAN_LINE', NULL, 'Realization', 2, FALSE),
    ('CAPPLAN_EV_MULTIPLE', 'Exit Multiple', 'DECIMAL', 'The EV / EBITDA multiple a realization is priced at', 'CAPITAL_PLAN_LINE', NULL, 'Realization', 3, FALSE),
    ('CAPPLAN_SOLD_PCT', 'Share Sold', 'PERCENTAGE', 'A partial realization: the share of every equity class sold', 'CAPITAL_PLAN_LINE', NULL, 'Realization', 4, FALSE),
    ('CAPPLAN_NOTE', 'Note', 'STRING', 'Why the event is expected', 'CAPITAL_PLAN_LINE', NULL, 'Plan line', 4, FALSE)
) AS v(code, name, dtype, descr, dom, list, section, grp, dated)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description)
VALUES
    ('CAPITAL_STACK_HOLDER_STANDARD', 'Standard Capital Stack Holder', 'CAPITAL_STACK_HOLDER', 'Who holds how much of one class of a company'),
    ('CAPITAL_PLAN_LINE_STANDARD', 'Standard Capital Plan Line', 'CAPITAL_PLAN_LINE', 'One dated event of a company''s capital plan')
ON CONFLICT (template_code) DO UPDATE SET template_name = EXCLUDED.template_name, domain_code = EXCLUDED.domain_code, description = EXCLUDED.description;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, a.attribute_code IN ('CAPSTACK_HOLDER_NAME', 'CAPSTACK_HOLDER_UNITS', 'CAPPLAN_DATE', 'CAPPLAN_KIND'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a ON a.domain_code = t.domain_code
WHERE t.template_code IN ('CAPITAL_STACK_HOLDER_STANDARD', 'CAPITAL_PLAN_LINE_STANDARD')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('CAPSTACK_HOLDER_SECURITY', 'Holding of class', 'CAPITAL_STACK_HOLDER', 'SECURITY', 'The class of the company this holding is of', 'MANY_TO_ONE', TRUE),
    ('CAPPLAN_ISSUER', 'Plan line of company', 'CAPITAL_PLAN_LINE', 'ISSUER', 'The company whose plan this line is', 'MANY_TO_ONE', TRUE),
    ('CAPPLAN_SECURITY', 'Plan line class', 'CAPITAL_PLAN_LINE', 'SECURITY', 'The class the line funds or repays, when it moves one class', 'MANY_TO_ONE', FALSE),
    ('CAPPLAN_FUNDED_BY', 'Takeout funded by', 'CAPITAL_PLAN_LINE', 'SECURITY', 'The debt class whose new borrowing repays the line (the permanent financing that takes out a bridge)', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name, parent_domain_code = EXCLUDED.parent_domain_code, child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description, cardinality = EXCLUDED.cardinality, is_required = EXCLUDED.is_required;

-- ============================================================
-- 2. Shared equity-class attributes on the capital stack
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description)
VALUES ('CAPSTACK_KIND', 'Capital stack class kind', 'CAPITAL_STACK_TRANCHE', 'Where a class sits in the capital stack: senior debt, bonds, bridge, preferred, common or incentive')
ON CONFLICT (list_code) DO UPDATE SET list_name = EXCLUDED.list_name, domain_code = EXCLUDED.domain_code, description = EXCLUDED.description;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order)
SELECT rl.id, v.code, v.label, v.ord
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CAPSTACK_KIND', 'SENIOR_DEBT', 'Senior debt', 1),
    ('CAPSTACK_KIND', 'BOND', 'Bonds', 2),
    ('CAPSTACK_KIND', 'BRIDGE', 'Bridge financing', 3),
    ('CAPSTACK_KIND', 'PREFERRED', 'Preferred equity', 4),
    ('CAPSTACK_KIND', 'COMMON', 'Common equity', 5),
    ('CAPSTACK_KIND', 'INCENTIVE', 'Incentive units', 6),
    ('CAPSTACK_KIND', 'OTHER', 'Other', 7)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       FALSE, 'NONE', v.agg
FROM (VALUES
    ('CAPSTRUCT_LTM_EBITDA', 'LTM EBITDA', 'CURRENCY', 'LTM EBITDA the structure is measured against, when it differs from the statement period (a pro forma stack or a private equity mark).', 'CAPITAL_STRUCTURE', NULL, 'Valuation', 3, 'NONE'),
    ('CAPSTRUCT_EV_MULTIPLE', 'EV / EBITDA Multiple', 'DECIMAL', 'Enterprise value over LTM EBITDA at the period end, when recorded.', 'CAPITAL_STRUCTURE', NULL, 'Valuation', 4, 'NONE'),
    ('CAPSTRUCT_CASH', 'Cash', 'CURRENCY', 'Cash on the balance sheet at the period end, when it differs from the statement period.', 'CAPITAL_STRUCTURE', NULL, 'Valuation', 5, 'NONE'),
    ('CAPSTACK_KIND', 'Class Kind', 'STRING', 'SENIOR_DEBT, BOND, BRIDGE, PREFERRED, COMMON, INCENTIVE or OTHER: the kind of class in the capital stack.', 'CAPITAL_STACK_TRANCHE', 'CAPSTACK_KIND', 'Ranking', 8, 'NONE'),
    ('CAPSTACK_UNITS', 'Units Outstanding', 'NUMBER', 'Equity: shares or units of the class at the period end.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 1, 'NONE'),
    ('CAPSTACK_ISSUE_PRICE', 'Issue Price per Unit', 'DECIMAL', 'Equity: what one unit was issued for.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 2, 'NONE'),
    ('CAPSTACK_PREF_RATE_PCT', 'Preferred Dividend', 'PERCENTAGE', 'Preferred: dividend a year, accreting.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 3, 'NONE'),
    ('CAPSTACK_PREF_ACCRUAL_START', 'Dividend Accrues From', 'DATE', 'Preferred: the date its dividend accretes from.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 4, 'NONE'),
    ('CAPSTACK_LIQ_PREF_MULTIPLE', 'Liquidation Preference', 'DECIMAL', 'Preferred: what it takes back before common, as a multiple of paid-in capital.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 5, 'NONE'),
    ('CAPSTACK_PARTICIPATING', 'Participating', 'BOOLEAN', 'Preferred: takes its preference and then shares with common as if converted.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 6, 'NONE'),
    ('CAPSTACK_CONVERSION_RATIO', 'Conversion Ratio', 'DECIMAL', 'Preferred: common units each preferred unit converts into.', 'CAPITAL_STACK_TRANCHE', NULL, 'Equity terms', 7, 'NONE'),
    ('CAPSTACK_STRIKE_PRICE', 'Strike per Unit', 'DECIMAL', 'Incentive units: the common value per unit above which a unit shares.', 'CAPITAL_STACK_TRANCHE', NULL, 'Incentive terms', 1, 'NONE'),
    ('CAPSTACK_VESTED_PCT', 'Vested', 'PERCENTAGE', 'Incentive units: the share vested at the period end.', 'CAPITAL_STACK_TRANCHE', NULL, 'Incentive terms', 2, 'NONE')
) AS v(code, name, dtype, descr, dom, list, section, grp, agg)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    aggregation_type = EXCLUDED.aggregation_type;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a ON a.domain_code = t.domain_code
WHERE ((t.template_code = 'CAPITAL_STRUCTURE_STANDARD' AND a.attribute_code IN ('CAPSTRUCT_LTM_EBITDA', 'CAPSTRUCT_EV_MULTIPLE', 'CAPSTRUCT_CASH'))
   OR (t.template_code = 'CAPITAL_STACK_TRANCHE_STANDARD' AND a.attribute_code IN (
       'CAPSTACK_KIND', 'CAPSTACK_UNITS', 'CAPSTACK_ISSUE_PRICE', 'CAPSTACK_PREF_RATE_PCT', 'CAPSTACK_PREF_ACCRUAL_START',
       'CAPSTACK_LIQ_PREF_MULTIPLE', 'CAPSTACK_PARTICIPATING', 'CAPSTACK_CONVERSION_RATIO', 'CAPSTACK_STRIKE_PRICE', 'CAPSTACK_VESTED_PCT')))
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
