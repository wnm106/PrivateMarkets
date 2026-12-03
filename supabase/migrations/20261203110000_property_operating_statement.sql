-- A full operating statement for a real estate property period.
--
-- 20261202160000 kept seven figures per statement: gross potential rent,
-- vacancy, other income, operating expenses, reserves, debt service and
-- occupancy. A lender's operating statement analysis needs the lines behind
-- them, so this adds:
--
--   income      concessions, credit loss, expense recoveries, parking
--   expenses    taxes, insurance, utilities, repairs, contract services,
--               payroll, management fee, G&A, marketing, ground rent, other
--   below NOI   replacement reserves, tenant improvements, leasing
--               commissions, and non-recurring capital (shown, not deducted)
--   debt        interest and principal
--   period      months covered, so a year-to-date statement can sit beside
--               the trailing twelve months; and a Budget basis
--
-- The three totals stay. Where a statement has the lines, the app adds them
-- up and that is the total; the stored total is kept as reported and checked
-- against it. A statement with no lines still reads from its stored totals.
--
-- Records are in supabase/seed/re_credit_deals.sql. Safe to run again.

-- ============================================================
-- 1. Bases
-- ============================================================

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('RE_PERIOD_BASIS', 'ACTUAL', 'Actual', 1),
    ('RE_PERIOD_BASIS', 'UNDERWRITTEN', 'Underwritten', 2),
    ('RE_PERIOD_BASIS', 'PROJECTED', 'Projected', 3),
    ('RE_PERIOD_BASIS', 'BUDGET', 'Budget', 4)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order;

-- ============================================================
-- 2. Line items
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, 'RE_PROPERTY_PERIOD',
       NULL, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       FALSE, 'NONE'
FROM (VALUES
    ('RE_PERIOD_MONTHS', 'Months Covered', 'INTEGER', 'Months the statement covers, ending on the period end: 12 for a trailing twelve months, underwriting, budget or projection; fewer for year to date. Blank means 12.', 'Period', 4),
    -- Income
    ('RE_CONCESSIONS', 'Concessions and Free Rent', 'CURRENCY', 'Rent given up to free rent and other concessions', 'Income', 4),
    ('RE_CREDIT_LOSS', 'Credit Loss', 'CURRENCY', 'Rent billed and not collected: bad debt and write-offs', 'Income', 5),
    ('RE_EXPENSE_RECOVERIES', 'Expense Recoveries', 'CURRENCY', 'Taxes, insurance and common area costs billed back to tenants', 'Income', 6),
    ('RE_PARKING_INCOME', 'Parking Income', 'CURRENCY', 'Parking and garage income', 'Income', 7),
    -- Operating expenses
    ('RE_EXP_TAXES', 'Real Estate Taxes', 'CURRENCY', 'Property taxes and assessments', 'Expenses', 3),
    ('RE_EXP_INSURANCE', 'Property Insurance', 'CURRENCY', 'Property, liability and other insurance premiums', 'Expenses', 4),
    ('RE_EXP_UTILITIES', 'Utilities', 'CURRENCY', 'Electricity, gas, water and sewer the owner pays', 'Expenses', 5),
    ('RE_EXP_REPAIRS', 'Repairs and Maintenance', 'CURRENCY', 'Routine repairs and maintenance, not capital work', 'Expenses', 6),
    ('RE_EXP_CONTRACT', 'Janitorial and Contract Services', 'CURRENCY', 'Cleaning, security, landscaping, snow removal and other contracts', 'Expenses', 7),
    ('RE_EXP_PAYROLL', 'Payroll and Benefits', 'CURRENCY', 'On-site staff wages and benefits', 'Expenses', 8),
    ('RE_EXP_MANAGEMENT', 'Management Fee', 'CURRENCY', 'Property management fee, usually a percent of effective gross income', 'Expenses', 9),
    ('RE_EXP_ADMIN', 'General and Administrative', 'CURRENCY', 'Office, legal, accounting and other administrative costs', 'Expenses', 10),
    ('RE_EXP_MARKETING', 'Marketing and Leasing', 'CURRENCY', 'Advertising and leasing costs that are operating expenses', 'Expenses', 11),
    ('RE_EXP_GROUND_RENT', 'Ground Rent', 'CURRENCY', 'Rent on a ground lease, for a leasehold property', 'Expenses', 12),
    ('RE_EXP_OTHER', 'Other Operating Expenses', 'CURRENCY', 'Operating expenses not on their own line', 'Expenses', 13),
    -- Below net operating income
    ('RE_REPLACEMENT_RESERVES', 'Replacement Reserves', 'CURRENCY', 'Recurring capital set aside for roofs, systems and unit turns', 'Capital', 1),
    ('RE_TENANT_IMPROVEMENTS', 'Tenant Improvements', 'CURRENCY', 'Tenant improvement costs, normalized to a recurring level', 'Capital', 2),
    ('RE_LEASING_COMMISSIONS', 'Leasing Commissions', 'CURRENCY', 'Leasing commissions, normalized to a recurring level', 'Capital', 3),
    ('RE_CAPEX_NONRECURRING', 'Non-Recurring Capital Expenditures', 'CURRENCY', 'One-off capital projects. Shown for the record; not deducted from net cash flow.', 'Capital', 4),
    -- Debt
    ('RE_DEBT_INTEREST', 'Interest', 'CURRENCY', 'Interest paid on the loan allocated to the property', 'Debt', 2),
    ('RE_DEBT_PRINCIPAL', 'Principal', 'CURRENCY', 'Scheduled principal amortization on the loan allocated to the property', 'Debt', 3)
) AS v(code, name, dtype, descr, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

-- The stored totals: what each now means beside its lines.
UPDATE metadata_register.attribute_register AS a
SET attribute_name = v.name, description = v.descr, display_section = v.section, display_group = v.grp
FROM (VALUES
    ('RE_VACANCY_LOSS', 'Vacancy Loss', 'Rent lost to vacant space. A statement with no concession or credit loss line includes them here.', 'Income', 2),
    ('RE_OTHER_INCOME', 'Other Income', 'Fees, storage, signage and other income not on its own line', 'Income', 8),
    ('RE_OPERATING_EXPENSES', 'Operating Expenses (Reported Total)', 'Total operating expenses as reported. Where the statement has expense lines, their sum is the total and this is checked against it.', 'Expenses', 1),
    ('RE_CAPITAL_RESERVES', 'Reserves and Leasing Costs (Reported Total)', 'Replacement reserves, tenant improvements and leasing commissions as reported. Where the statement has those lines, their sum is the total.', 'Capital', 0),
    ('RE_DEBT_SERVICE', 'Debt Service (Reported Total)', 'Interest and principal on the loan allocated to the property, as reported. Where the statement has both lines, their sum is the total.', 'Debt', 1)
) AS v(code, name, descr, section, grp)
WHERE a.attribute_code = v.code;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.template_code = 'RE_PROPERTY_PERIOD_STANDARD'
WHERE a.domain_code = 'RE_PROPERTY_PERIOD'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 3. The tab's description
-- ============================================================

UPDATE public.surface_page_slots sl
SET description = 'Each property''s operating statement: income and expense lines, NOI, net cash flow, DSCR and debt yield, against underwriting and budget.'
FROM public.surface_definitions s
WHERE sl.surface_id = s.id AND s.surface_code = 'DEAL_PIPELINE' AND s.client_id IS NULL AND sl.slot_code = 'RE_FINANCIALS';

NOTIFY pgrst, 'reload schema';
