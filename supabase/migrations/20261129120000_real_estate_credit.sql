-- Real estate credit on the deal record.
--
-- A real estate credit deal is secured by one or more properties. Each property
-- carries its own operating statements, rent roll and, for a construction loan,
-- its budget milestones. The deal carries its real estate covenants and its
-- reserve accounts.
--
-- The tabs are conditional. The DEAL_PIPELINE surface gains a RE_CREDIT
-- experience that qualifies on DEAL_STRATEGY = REAL_ESTATE_CREDIT, and every
-- real estate tab is a when_qualified slot whose only variant requires it.
-- The Construction tab also requires RE_CONSTRUCTION, which qualifies on the
-- deal type. Rent roll also requires RE_LEASED (not a hotel), and Tenants
-- RE_COMMERCIAL (not multifamily or a hotel), which qualify on the deal sector. Which deals see which tabs is data: change the experience rules,
-- not code. Sample deals are in supabase/seed/re_credit_deals.sql.

-- ============================================================
-- 1. Domains
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('RE_PROPERTY', 'Property', 'A property that secures a real estate credit deal'),
    ('RE_PROPERTY_PERIOD', 'Property Operating Period', 'One operating statement for a property: trailing twelve months actual, underwritten or projected'),
    ('RE_LEASE', 'Rent Roll Line', 'One lease, suite or unit type on a property''s rent roll'),
    ('RE_MILESTONE', 'Construction Milestone', 'One milestone of a property''s construction budget and schedule'),
    ('RE_COVENANT', 'Real Estate Covenant', 'A real estate covenant on a deal: DSCR, debt yield, LTV, LTC or occupancy'),
    ('RE_RESERVE', 'Reserve Account', 'A lender-controlled reserve on a real estate credit deal')
ON CONFLICT (domain_code) DO NOTHING;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = NULLIF(v.parent_code, ''),
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('RE_PROPERTY', 'DEALS', 200, 'DEAL'),
    ('RE_PROPERTY_PERIOD', 'DEALS', 210, 'RE_PROPERTY'),
    ('RE_LEASE', 'DEALS', 220, 'RE_PROPERTY'),
    ('RE_MILESTONE', 'DEALS', 230, 'RE_PROPERTY'),
    ('RE_COVENANT', 'DEALS', 240, 'DEAL'),
    ('RE_RESERVE', 'DEALS', 250, 'DEAL')
) AS v(domain_code, group_code, display_order, parent_code)
JOIN metadata_register.domain_groups g ON g.group_code = v.group_code
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('RE_PROPERTY_TYPE', 'Property Type', 'RE_PROPERTY', 'Kind of real estate'),
    ('RE_BUSINESS_PLAN', 'Business Plan', 'RE_PROPERTY', 'Where the property is in its business plan'),
    ('RE_OWNERSHIP', 'Ownership Interest', 'RE_PROPERTY', 'Fee simple or leasehold'),
    ('RE_PERIOD_BASIS', 'Period Basis', 'RE_PROPERTY_PERIOD', 'Actual, underwritten or projected'),
    ('RE_LEASE_STATUS', 'Lease Status', 'RE_LEASE', 'Whether the space is leased and occupied'),
    ('RE_LEASE_TYPE', 'Lease Type', 'RE_LEASE', 'Who pays operating expenses'),
    ('RE_MILESTONE_STATUS', 'Milestone Status', 'RE_MILESTONE', 'Where a construction milestone stands'),
    ('RE_COV_METRIC', 'Real Estate Covenant Metric', 'RE_COVENANT', 'What a real estate covenant measures'),
    ('RE_RESERVE_TYPE', 'Reserve Type', 'RE_RESERVE', 'What a reserve account is held for')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('DEAL_STRATEGY', 'REAL_ESTATE_CREDIT', 'Real Estate Credit', 5),
    ('DEAL_TYPE', 'CONSTRUCTION', 'Construction', 20),
    ('DEAL_TYPE', 'BRIDGE', 'Bridge', 21),
    ('DEAL_TYPE', 'PERMANENT', 'Permanent', 22),
    ('DEAL_SECTOR', 'MULTIFAMILY', 'Multifamily', 30),
    ('DEAL_SECTOR', 'INDUSTRIAL', 'Industrial', 31),
    ('DEAL_SECTOR', 'OFFICE', 'Office', 32),
    ('DEAL_SECTOR', 'MEDICAL_OFFICE', 'Medical office', 33),
    ('DEAL_SECTOR', 'HOSPITALITY', 'Hospitality', 34),
    ('DEAL_SECTOR', 'MIXED_USE', 'Mixed use', 35),
    ('RE_PROPERTY_TYPE', 'MULTIFAMILY', 'Multifamily', 1),
    ('RE_PROPERTY_TYPE', 'INDUSTRIAL', 'Industrial', 2),
    ('RE_PROPERTY_TYPE', 'OFFICE', 'Office', 3),
    ('RE_PROPERTY_TYPE', 'MEDICAL_OFFICE', 'Medical office', 4),
    ('RE_PROPERTY_TYPE', 'RETAIL', 'Retail', 5),
    ('RE_PROPERTY_TYPE', 'HOSPITALITY', 'Hospitality', 6),
    ('RE_PROPERTY_TYPE', 'MIXED_USE', 'Mixed use', 7),
    ('RE_BUSINESS_PLAN', 'STABILIZED', 'Stabilized', 1),
    ('RE_BUSINESS_PLAN', 'VALUE_ADD', 'Value-add', 2),
    ('RE_BUSINESS_PLAN', 'LEASE_UP', 'Lease-up', 3),
    ('RE_BUSINESS_PLAN', 'CONSTRUCTION', 'Under construction', 4),
    ('RE_OWNERSHIP', 'FEE_SIMPLE', 'Fee simple', 1),
    ('RE_OWNERSHIP', 'LEASEHOLD', 'Leasehold', 2),
    ('RE_PERIOD_BASIS', 'ACTUAL', 'Actual (trailing 12 months)', 1),
    ('RE_PERIOD_BASIS', 'UNDERWRITTEN', 'Underwritten', 2),
    ('RE_PERIOD_BASIS', 'PROJECTED', 'Projected', 3),
    ('RE_LEASE_STATUS', 'OCCUPIED', 'Occupied', 1),
    ('RE_LEASE_STATUS', 'SIGNED', 'Signed, not yet occupied', 2),
    ('RE_LEASE_STATUS', 'NOTICE', 'Notice to vacate', 3),
    ('RE_LEASE_STATUS', 'VACANT', 'Vacant', 4),
    ('RE_LEASE_TYPE', 'NNN', 'Triple net', 1),
    ('RE_LEASE_TYPE', 'MODIFIED_GROSS', 'Modified gross', 2),
    ('RE_LEASE_TYPE', 'FULL_SERVICE', 'Full service', 3),
    ('RE_LEASE_TYPE', 'RESIDENTIAL', 'Residential', 4),
    ('RE_MILESTONE_STATUS', 'NOT_STARTED', 'Not started', 1),
    ('RE_MILESTONE_STATUS', 'IN_PROGRESS', 'In progress', 2),
    ('RE_MILESTONE_STATUS', 'COMPLETE', 'Complete', 3),
    ('RE_MILESTONE_STATUS', 'DELAYED', 'Delayed', 4),
    ('RE_COV_METRIC', 'DSCR', 'Debt service coverage', 1),
    ('RE_COV_METRIC', 'DEBT_YIELD', 'Debt yield', 2),
    ('RE_COV_METRIC', 'LTV', 'Loan to value', 3),
    ('RE_COV_METRIC', 'LTC', 'Loan to cost', 4),
    ('RE_COV_METRIC', 'OCCUPANCY', 'Occupancy', 5),
    ('RE_RESERVE_TYPE', 'TAX', 'Real estate tax', 1),
    ('RE_RESERVE_TYPE', 'INSURANCE', 'Insurance', 2),
    ('RE_RESERVE_TYPE', 'REPLACEMENT', 'Replacement reserve', 3),
    ('RE_RESERVE_TYPE', 'TILC', 'Tenant improvements and leasing commissions', 4),
    ('RE_RESERVE_TYPE', 'INTEREST', 'Interest reserve', 5),
    ('RE_RESERVE_TYPE', 'CAPEX', 'Capital improvements', 6),
    ('RE_RESERVE_TYPE', 'CASH_TRAP', 'Cash management (trapped cash)', 7)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 3. Attributes
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       FALSE, 'NONE'
FROM (VALUES
    -- Property
    ('RE_PROPERTY_TYPE', 'Property Type', 'REFERENCE_LIST', 'Multifamily, industrial, office, medical office, retail, hospitality or mixed use', 'RE_PROPERTY', 'RE_PROPERTY_TYPE', 'Property', 1),
    ('RE_BUSINESS_PLAN', 'Business Plan', 'REFERENCE_LIST', 'Stabilized, value-add, lease-up or under construction', 'RE_PROPERTY', 'RE_BUSINESS_PLAN', 'Property', 2),
    ('RE_ADDRESS', 'Address', 'STRING', 'Street address', 'RE_PROPERTY', NULL, 'Property', 3),
    ('RE_CITY', 'City', 'STRING', 'City', 'RE_PROPERTY', NULL, 'Property', 4),
    ('RE_STATE', 'State', 'STRING', 'State', 'RE_PROPERTY', NULL, 'Property', 5),
    ('RE_MSA', 'Market', 'STRING', 'Metropolitan statistical area', 'RE_PROPERTY', NULL, 'Property', 6),
    ('RE_YEAR_BUILT', 'Year Built', 'INTEGER', 'Year built, or year of scheduled completion', 'RE_PROPERTY', NULL, 'Property', 7),
    ('RE_RENTABLE_SF', 'Rentable Square Feet', 'INTEGER', 'Net rentable area', 'RE_PROPERTY', NULL, 'Property', 8),
    ('RE_UNITS', 'Units / Keys', 'INTEGER', 'Apartment units or hotel keys', 'RE_PROPERTY', NULL, 'Property', 9),
    ('RE_OWNERSHIP', 'Ownership Interest', 'REFERENCE_LIST', 'Fee simple or leasehold', 'RE_PROPERTY', 'RE_OWNERSHIP', 'Property', 10),
    ('RE_LIEN_POSITION', 'Lien Position', 'STRING', 'Our lien on the property, for example First mortgage', 'RE_PROPERTY', NULL, 'Property', 11),
    ('RE_ALLOCATED_LOAN', 'Allocated Loan Amount', 'CURRENCY', 'Share of the loan allocated to this property, used for release prices and property-level tests', 'RE_PROPERTY', NULL, 'Collateral', 1),
    ('RE_APPRAISED_VALUE', 'As-Is Appraised Value', 'CURRENCY', 'As-is value from the latest appraisal', 'RE_PROPERTY', NULL, 'Collateral', 2),
    ('RE_STABILIZED_VALUE', 'As-Stabilized Value', 'CURRENCY', 'Value once the business plan is complete', 'RE_PROPERTY', NULL, 'Collateral', 3),
    ('RE_APPRAISAL_DATE', 'Appraisal Date', 'DATE', 'Effective date of the latest appraisal', 'RE_PROPERTY', NULL, 'Collateral', 4),
    ('RE_APPRAISAL_CAP_RATE', 'Appraisal Cap Rate', 'PERCENTAGE', 'Capitalization rate in the latest appraisal', 'RE_PROPERTY', NULL, 'Collateral', 5),
    ('RE_TOTAL_COST', 'Total Project Cost', 'CURRENCY', 'Purchase price plus budgeted capital, or total development cost', 'RE_PROPERTY', NULL, 'Collateral', 6),
    ('RE_PROPERTY_MANAGER', 'Property Manager', 'STRING', 'Who manages the property', 'RE_PROPERTY', NULL, 'Reports', 1),
    ('RE_PHASE1_DATE', 'Phase I Date', 'DATE', 'Date of the Phase I environmental site assessment', 'RE_PROPERTY', NULL, 'Reports', 2),
    ('RE_PHASE1_FINDING', 'Phase I Finding', 'STRING', 'Recognized environmental conditions, or None', 'RE_PROPERTY', NULL, 'Reports', 3),
    ('RE_PCA_DATE', 'Property Condition Report Date', 'DATE', 'Date of the property condition assessment', 'RE_PROPERTY', NULL, 'Reports', 4),
    ('RE_PCA_IMMEDIATE_REPAIRS', 'Immediate Repairs', 'CURRENCY', 'Immediate repairs the property condition report calls for', 'RE_PROPERTY', NULL, 'Reports', 5),
    ('RE_FLOOD_ZONE', 'Flood Zone', 'STRING', 'FEMA flood zone', 'RE_PROPERTY', NULL, 'Reports', 6),
    ('RE_INSURANCE_EXPIRY', 'Insurance Expiry', 'DATE', 'When the property insurance policy expires', 'RE_PROPERTY', NULL, 'Reports', 7),
    ('RE_GENERAL_CONTRACTOR', 'General Contractor', 'STRING', 'General contractor on a construction loan', 'RE_PROPERTY', NULL, 'Construction', 1),
    ('RE_COMPLETION_GUARANTOR', 'Completion Guarantor', 'STRING', 'Who guarantees completion', 'RE_PROPERTY', NULL, 'Construction', 2),
    ('RE_OUTSIDE_COMPLETION_DATE', 'Outside Completion Date', 'DATE', 'Latest completion date the loan allows', 'RE_PROPERTY', NULL, 'Construction', 3),
    -- Operating period
    ('RE_PERIOD_END', 'Period End', 'DATE', 'Last day of the twelve months the statement covers', 'RE_PROPERTY_PERIOD', NULL, 'Period', 1),
    ('RE_PERIOD_BASIS', 'Basis', 'REFERENCE_LIST', 'Actual trailing twelve months, underwritten, or projected', 'RE_PROPERTY_PERIOD', 'RE_PERIOD_BASIS', 'Period', 2),
    ('RE_GROSS_POTENTIAL_RENT', 'Gross Potential Rent', 'CURRENCY', 'Rent if every unit were leased at the rent roll rate, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Income', 1),
    ('RE_VACANCY_LOSS', 'Vacancy and Credit Loss', 'CURRENCY', 'Rent lost to vacancy, concessions and bad debt, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Income', 2),
    ('RE_OTHER_INCOME', 'Other Income', 'CURRENCY', 'Reimbursements, parking, fees and other income, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Income', 3),
    ('RE_OPERATING_EXPENSES', 'Operating Expenses', 'CURRENCY', 'Taxes, insurance, utilities, repairs, payroll and management, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Expenses', 1),
    ('RE_CAPITAL_RESERVES', 'Reserves and Leasing Costs', 'CURRENCY', 'Replacement reserves, tenant improvements and leasing commissions below NOI, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Expenses', 2),
    ('RE_DEBT_SERVICE', 'Debt Service', 'CURRENCY', 'Interest and amortization on the loan allocated to the property, twelve months', 'RE_PROPERTY_PERIOD', NULL, 'Debt', 1),
    ('RE_REPORTED_OCCUPANCY', 'Reported Occupancy', 'PERCENTAGE', 'Physical occupancy the borrower reported at period end', 'RE_PROPERTY_PERIOD', NULL, 'Period', 3),
    -- Rent roll line
    ('RE_LEASE_SUITE', 'Suite / Unit Type', 'STRING', 'Suite number, or the unit type for a residential line', 'RE_LEASE', NULL, 'Lease', 1),
    ('RE_LEASE_STATUS', 'Status', 'REFERENCE_LIST', 'Occupied, signed, notice to vacate, or vacant', 'RE_LEASE', 'RE_LEASE_STATUS', 'Lease', 2),
    ('RE_LEASE_TYPE', 'Lease Type', 'REFERENCE_LIST', 'Triple net, modified gross, full service or residential', 'RE_LEASE', 'RE_LEASE_TYPE', 'Lease', 3),
    ('RE_LEASE_SF', 'Square Feet', 'INTEGER', 'Rentable square feet on this line', 'RE_LEASE', NULL, 'Lease', 4),
    ('RE_LEASE_UNITS', 'Units', 'INTEGER', 'Units on this line. One for a commercial suite.', 'RE_LEASE', NULL, 'Lease', 5),
    ('RE_LEASE_OCCUPIED_UNITS', 'Occupied Units', 'INTEGER', 'Units on this line that are leased and occupied', 'RE_LEASE', NULL, 'Lease', 6),
    ('RE_LEASE_START', 'Lease Start', 'DATE', 'Commencement date', 'RE_LEASE', NULL, 'Term', 1),
    ('RE_LEASE_EXPIRY', 'Lease Expiry', 'DATE', 'Expiration date. Residential lines use the average lease expiry.', 'RE_LEASE', NULL, 'Term', 2),
    ('RE_LEASE_ANNUAL_RENT', 'In-Place Annual Rent', 'CURRENCY', 'Contract base rent, annualized, for the occupied space on this line', 'RE_LEASE', NULL, 'Rent', 1),
    ('RE_LEASE_MARKET_RENT', 'Market Annual Rent', 'CURRENCY', 'Market base rent for all the space on this line, annualized', 'RE_LEASE', NULL, 'Rent', 2),
    ('RE_LEASE_ESCALATION_PCT', 'Annual Escalation', 'PERCENTAGE', 'Contractual annual rent increase', 'RE_LEASE', NULL, 'Rent', 3),
    ('RE_LEASE_TENANT_RATING', 'Tenant Credit Rating', 'STRING', 'Public rating of the tenant or its guarantor, or NR', 'RE_LEASE', NULL, 'Tenant', 1),
    ('RE_LEASE_INDUSTRY', 'Tenant Industry', 'STRING', 'What the tenant does', 'RE_LEASE', NULL, 'Tenant', 2),
    ('RE_LEASE_OPTIONS', 'Options', 'STRING', 'Renewal, expansion and termination options', 'RE_LEASE', NULL, 'Tenant', 3),
    -- Construction milestone
    ('RE_MS_ORDER', 'Order', 'INTEGER', 'Order of the milestone in the schedule', 'RE_MILESTONE', NULL, 'Milestone', 1),
    ('RE_MS_STATUS', 'Status', 'REFERENCE_LIST', 'Not started, in progress, complete or delayed', 'RE_MILESTONE', 'RE_MILESTONE_STATUS', 'Milestone', 2),
    ('RE_MS_PLANNED_DATE', 'Planned Completion', 'DATE', 'Completion date in the approved schedule', 'RE_MILESTONE', NULL, 'Schedule', 1),
    ('RE_MS_FORECAST_DATE', 'Forecast Completion', 'DATE', 'Completion date the construction consultant now forecasts, or the actual date once complete', 'RE_MILESTONE', NULL, 'Schedule', 2),
    ('RE_MS_PCT_COMPLETE', 'Percent Complete', 'PERCENTAGE', 'Work in place as a share of the milestone, per the construction consultant', 'RE_MILESTONE', NULL, 'Schedule', 3),
    ('RE_MS_BUDGET', 'Budget', 'CURRENCY', 'Approved budget for the milestone, contingency included', 'RE_MILESTONE', NULL, 'Budget', 1),
    ('RE_MS_COST_TO_DATE', 'Cost to Date', 'CURRENCY', 'Cost incurred to date', 'RE_MILESTONE', NULL, 'Budget', 2),
    ('RE_MS_DRAWN', 'Loan Funded', 'CURRENCY', 'Loan advanced against this milestone to date', 'RE_MILESTONE', NULL, 'Budget', 3),
    -- Real estate covenant
    ('RE_COV_METRIC', 'Metric', 'REFERENCE_LIST', 'DSCR, debt yield, LTV, LTC or occupancy', 'RE_COVENANT', 'RE_COV_METRIC', 'Covenant', 1),
    ('RE_COV_DIRECTION', 'Direction', 'REFERENCE_LIST', 'Maximum or minimum', 'RE_COVENANT', 'COVENANT_DIRECTION', 'Covenant', 2),
    ('RE_COV_LEVEL', 'Covenant Level', 'DECIMAL', 'The level the metric must stay within. A ratio as a multiple; a percent as a percent.', 'RE_COVENANT', NULL, 'Covenant', 3),
    ('RE_COV_TRIGGER_LEVEL', 'Cash Management Trigger', 'DECIMAL', 'Level at which cash management starts, short of a default', 'RE_COVENANT', NULL, 'Covenant', 4),
    ('RE_COV_TRIGGER_ACTION', 'Trigger Consequence', 'STRING', 'What happens at the trigger, for example a cash sweep', 'RE_COVENANT', NULL, 'Covenant', 5),
    ('RE_COV_FIRST_TEST', 'First Test', 'DATE', 'First period end the covenant is tested. Earlier periods are shown and not scored.', 'RE_COVENANT', NULL, 'Covenant', 6),
    ('RE_COV_CLAUSE', 'Clause', 'STRING', 'Where the loan agreement sets the covenant', 'RE_COVENANT', NULL, 'Covenant', 7),
    -- Reserve
    ('RE_RES_TYPE', 'Reserve Type', 'REFERENCE_LIST', 'Tax, insurance, replacement, leasing, interest, capital or trapped cash', 'RE_RESERVE', 'RE_RESERVE_TYPE', 'Reserve', 1),
    ('RE_RES_REQUIRED', 'Required Balance', 'CURRENCY', 'Balance the loan agreement requires', 'RE_RESERVE', NULL, 'Reserve', 2),
    ('RE_RES_BALANCE', 'Balance', 'CURRENCY', 'Balance held, per the servicer', 'RE_RESERVE', NULL, 'Reserve', 3),
    ('RE_RES_MONTHLY_DEPOSIT', 'Monthly Deposit', 'CURRENCY', 'Monthly deposit the borrower makes', 'RE_RESERVE', NULL, 'Reserve', 4),
    ('RE_RES_STATEMENT_DATE', 'Statement Date', 'DATE', 'Date of the servicer statement the balance is from', 'RE_RESERVE', NULL, 'Reserve', 5)
) AS v(code, name, dtype, descr, dom, list, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('RE_PROPERTY_STANDARD', 'Standard Property', 'RE_PROPERTY', 'A property securing a real estate credit deal'),
    ('RE_PROPERTY_PERIOD_STANDARD', 'Standard Operating Period', 'RE_PROPERTY_PERIOD', 'Twelve months of property operations'),
    ('RE_LEASE_STANDARD', 'Standard Rent Roll Line', 'RE_LEASE', 'One lease, suite or unit type'),
    ('RE_MILESTONE_STANDARD', 'Standard Construction Milestone', 'RE_MILESTONE', 'One construction milestone'),
    ('RE_COVENANT_STANDARD', 'Standard Real Estate Covenant', 'RE_COVENANT', 'One real estate covenant'),
    ('RE_RESERVE_STANDARD', 'Standard Reserve Account', 'RE_RESERVE', 'One reserve account')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id,
       a.attribute_code IN ('RE_PROPERTY_TYPE', 'RE_PERIOD_END', 'RE_PERIOD_BASIS', 'RE_LEASE_STATUS', 'RE_MS_STATUS', 'RE_COV_METRIC', 'RE_COV_LEVEL', 'RE_RES_TYPE'),
       100,
       COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.template_code = a.domain_code || '_STANDARD'
WHERE a.domain_code IN ('RE_PROPERTY', 'RE_PROPERTY_PERIOD', 'RE_LEASE', 'RE_MILESTONE', 'RE_COVENANT', 'RE_RESERVE')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 5. Relationships
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('RE_PROPERTY_DEAL', 'Property securing deal', 'RE_PROPERTY', 'DEAL', 'The deal this property secures', 'MANY_TO_ONE', TRUE),
    ('RE_PERIOD_PROPERTY', 'Operating period of property', 'RE_PROPERTY_PERIOD', 'RE_PROPERTY', 'The property this operating statement is for', 'MANY_TO_ONE', TRUE),
    ('RE_LEASE_PROPERTY', 'Rent roll line of property', 'RE_LEASE', 'RE_PROPERTY', 'The property this lease or unit type is on', 'MANY_TO_ONE', TRUE),
    ('RE_MILESTONE_PROPERTY', 'Milestone of property', 'RE_MILESTONE', 'RE_PROPERTY', 'The property this construction milestone is for', 'MANY_TO_ONE', TRUE),
    ('RE_COVENANT_DEAL', 'Real estate covenant of deal', 'RE_COVENANT', 'DEAL', 'The deal this covenant is on', 'MANY_TO_ONE', TRUE),
    ('RE_RESERVE_DEAL', 'Reserve of deal', 'RE_RESERVE', 'DEAL', 'The deal this reserve is held for', 'MANY_TO_ONE', TRUE)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

-- ============================================================
-- 6. Conditional tabs on the deal record (DEAL_PIPELINE surface)
-- ============================================================

INSERT INTO public.surface_experiences (
    surface_id, experience_code, experience_name, description, is_baseline,
    qualification_priority, display_order, applicability_rules
)
SELECT s.id, v.code, v.name, v.descr, FALSE, 10, v.ord, v.rules::jsonb
FROM public.surface_definitions s
JOIN (VALUES
    ('RE_CREDIT', 'Real estate credit', 'Property, rent roll, covenant and reserve tabs for a real estate credit deal.', 20,
     '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"equals","value":"REAL_ESTATE_CREDIT"}]}'),
    ('RE_CONSTRUCTION', 'Real estate construction', 'Construction budget and milestones for a construction loan.', 21,
     '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"equals","value":"REAL_ESTATE_CREDIT"},{"attributeCode":"DEAL_TYPE","operator":"in","value":["CONSTRUCTION","Construction"]}]}'),
    ('RE_LEASED', 'Real estate with leases', 'Rent roll for a real estate credit deal on leased property: every sector but hospitality.', 22,
     '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"equals","value":"REAL_ESTATE_CREDIT"},{"attributeCode":"DEAL_SECTOR","operator":"not_in","value":["HOSPITALITY","Hospitality"]}]}'),
    ('RE_COMMERCIAL', 'Real estate with commercial tenants', 'Tenant schedule for a real estate credit deal with commercial tenants: not multifamily or hospitality.', 23,
     '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"equals","value":"REAL_ESTATE_CREDIT"},{"attributeCode":"DEAL_SECTOR","operator":"not_in","value":["MULTIFAMILY","Multifamily","HOSPITALITY","Hospitality"]}]}')
) AS v(code, name, descr, ord, rules) ON TRUE
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, experience_code) DO UPDATE
SET experience_name = EXCLUDED.experience_name,
    description = EXCLUDED.description,
    applicability_rules = EXCLUDED.applicability_rules,
    display_order = EXCLUDED.display_order;

CREATE TEMP TABLE t_re_tab (slot_code text, slot_name text, descr text, ord int, panel_key text, experiences text[]) ON COMMIT DROP;
INSERT INTO t_re_tab VALUES
    ('RE_PROPERTIES', 'Properties', 'The properties securing the loan: collateral value, allocated loan and LTV by property.', 20, 're_properties', ARRAY['RE_CREDIT']),
    ('RE_FINANCIALS', 'Property financials', 'Trailing-twelve-month operating statements by property: NOI, cash flow, DSCR and debt yield.', 21, 're_financials', ARRAY['RE_CREDIT']),
    ('RE_TENANTS', 'Tenants', 'Tenant concentration, credit and lease rollover.', 22, 're_tenants', ARRAY['RE_CREDIT', 'RE_COMMERCIAL']),
    ('RE_RENT_ROLL', 'Rent roll', 'Every lease and unit type: occupancy, in-place rent and mark to market.', 23, 're_rentroll', ARRAY['RE_CREDIT', 'RE_LEASED']),
    ('RE_CONSTRUCTION', 'Construction', 'Construction budget, loan funding and milestone schedule against the outside completion date.', 24, 're_construction', ARRAY['RE_CREDIT', 'RE_CONSTRUCTION']),
    ('RE_COVENANTS', 'RE covenants', 'DSCR, debt yield, LTV, LTC and occupancy tests with cash management triggers.', 25, 're_covenants', ARRAY['RE_CREDIT']),
    ('RE_RESERVES', 'Reserves & reports', 'Reserve balances against requirements, and third-party reports by property.', 26, 're_reserves', ARRAY['RE_CREDIT']);

INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
SELECT s.id, t.slot_code, t.slot_name, t.descr, t.ord, 'when_qualified'
FROM public.surface_definitions s
CROSS JOIN t_re_tab t
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, slot_code) DO UPDATE
SET slot_name = EXCLUDED.slot_name,
    description = EXCLUDED.description,
    display_order = EXCLUDED.display_order,
    optionality = EXCLUDED.optionality;

INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
SELECT sl.id, t.slot_code, t.slot_name, t.descr, 10
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_re_tab t ON t.slot_code = sl.slot_code
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (slot_id, variant_code) DO UPDATE
SET variant_name = EXCLUDED.variant_name,
    description = EXCLUDED.description,
    qualification_priority = EXCLUDED.qualification_priority;

INSERT INTO public.surface_variant_requirements (variant_id, experience_id)
SELECT v.id, e.id
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_re_tab t ON t.slot_code = sl.slot_code
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.slot_code
JOIN public.surface_experiences e ON e.surface_id = s.id AND e.experience_code = ANY (t.experiences)
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT DO NOTHING;

-- The component is granted by the last experience the tab needs (RE_CONSTRUCTION for Construction).
INSERT INTO public.surface_components (
    surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, client_id, panel_key
)
SELECT s.id, sl.id, v.id, e.id, t.slot_code, t.slot_name, t.descr, 1, NULL, t.panel_key
FROM public.surface_definitions s
JOIN public.surface_page_slots sl ON sl.surface_id = s.id
JOIN t_re_tab t ON t.slot_code = sl.slot_code
JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.slot_code
JOIN public.surface_experiences e ON e.surface_id = s.id AND e.experience_code = t.experiences[array_length(t.experiences, 1)]
WHERE s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL
ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE
SET slot_id = EXCLUDED.slot_id,
    variant_id = EXCLUDED.variant_id,
    experience_id = EXCLUDED.experience_id,
    component_name = EXCLUDED.component_name,
    description = EXCLUDED.description,
    panel_key = EXCLUDED.panel_key;

UPDATE public.surface_definitions
SET description = 'Tabs on the deal you open from the Deal pipeline list. Capital structure, IC memo, Compliance, Syndicate, Closing, Servicing, Financials, and Performance are on every deal; Funding is not built yet. A real estate credit deal also shows Properties, Property financials, RE covenants, and Reserves & reports; Rent roll unless it is a hotel, Tenants unless it is multifamily or a hotel, and Construction for a construction loan.'
WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL;

NOTIFY pgrst, 'reload schema';
