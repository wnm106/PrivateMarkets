-- ============================================================================
-- Loan tapes under asset-backed deals.
--
-- A securitization's rep lines (ABS_COLLATERAL_POOL) are stratified groups of its loans. The loans
-- themselves are the tape: one record per loan, of one of two collateral types,
--   * COLLATERAL_RESI_MORTGAGE_LOAN  a residential mortgage loan (RML_*): lien, purpose,
--     documentation, property, occupancy, state, balances, note rate, dates, FICO, LTV, DTI,
--     DSCR and pay status;
--   * COLLATERAL_CRE_LOAN            a commercial mortgage loan (CRL_*): property, sponsor,
--     property type, state, fixed or floating, balances, coupon or margin, dates, LTV, DSCR,
--     debt yield, occupancy and pay status.
-- Each loan is linked to the deal it backs (RML_DEAL / CRL_DEAL) and to its rep line
-- (RML_POOL_LINE / CRL_POOL_LINE). Current balance, remaining term and pay status are dated, so
-- the tape reads as of any date.
--
-- A deal names the type in DEAL_COLLATERAL_TYPE (list COLLATERAL_TYPE gains both). The deal's
-- Collateral tab adds the tape up from each attribute's aggregation_type: SUM for balances,
-- WEIGHTED_AVG by current balance for rates, scores and terms; a field with a fixed list is a
-- stratum. Nothing in code names either type.
--
-- Metadata only. The loans are in supabase/seed/abs_structured_sample.sql, and the Collateral tab
-- for the two types is registered in supabase/seed/abs_loan_tape_tabs.sql.
-- ============================================================================

-- 1. Record types, beside the deal
INSERT INTO metadata_register.domain_types (
    domain_code, domain_name, description, group_id, parent_domain_code, is_core, display_order,
    temporal_model, as_of_date_granularity, as_of_date_label)
SELECT v.code, v.name, v.description, d.group_id, 'DEAL', FALSE, d.display_order + v.ord,
       'VALID_TIME', 'MONTHLY', 'Tape Date'
FROM metadata_register.domain_types d
CROSS JOIN (VALUES
    ('COLLATERAL_RESI_MORTGAGE_LOAN', 'Residential Mortgage Loan', 'One residential mortgage loan on a securitization''s or whole-loan SPV''s tape: the borrower''s credit, the property, the balance, the rate and whether it is paying.', 3),
    ('COLLATERAL_CRE_LOAN', 'Commercial Mortgage Loan', 'One commercial real estate loan on a CMBS or CRE CLO tape: the property and sponsor, the balance, fixed coupon or floating margin, leverage and coverage, and whether it is paying.', 4)
) AS v(code, name, description, ord)
WHERE d.domain_code = 'DEAL'
ON CONFLICT (domain_code) DO NOTHING;

-- 2. What a deal lends against
-- (The list and the deal field come with the collateral sample seed; made here too, so a database
-- built from migrations alone has them.)
INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description, is_active)
VALUES ('COLLATERAL_TYPE', 'Collateral type', 'DEAL', 'The kind of collateral a deal lends against. Each value is the code of the collateral entity type.', TRUE)
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code, reference_list_code,
    display_section, display_group, is_editable, is_visible, is_required, is_multi_valued, is_derived,
    list_values, is_time_varying, time_dimension, default_precedence_rank, aggregation_type, metadata)
VALUES ('DEAL_COLLATERAL_TYPE', 'Collateral Type', 'REFERENCE_LIST', 'What the facility lends against. The deal record shows its Collateral and Borrowing base tabs for a deal with collateral.', 'DEAL', 'COLLATERAL_TYPE',
    'Terms', 1, TRUE, TRUE, FALSE, FALSE, FALSE, '[]'::jsonb, FALSE, 'NONE', 100, 'NONE', '{"collateral": true}'::jsonb)
ON CONFLICT DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, is_active, level)
SELECT l.id, v.code, v.label, v.ord, TRUE, 1
FROM metadata_register.reference_lists l
CROSS JOIN (VALUES
    ('COLLATERAL_RESI_MORTGAGE_LOAN', 'Residential mortgage loans', 3),
    ('COLLATERAL_CRE_LOAN', 'Commercial mortgage loans', 4)
) AS v(code, label, ord)
WHERE l.list_code = 'COLLATERAL_TYPE'
ON CONFLICT (list_id, value_code) DO NOTHING;

-- 3. Attributes
CREATE TEMP TABLE t_tape_attr (
    code text, name text, domain text, dtype text, description text, section text, grp int,
    list_values jsonb, dated boolean, agg text, weight text) ON COMMIT DROP;
INSERT INTO t_tape_attr VALUES
    -- residential
    ('RML_LIEN_POSITION', 'Lien', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'First or second lien.', 'Loan', 1, '["First","Second"]', false, 'NONE', NULL),
    ('RML_LOAN_PURPOSE', 'Purpose', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'Purchase, rate and term refinance, or cash-out refinance.', 'Loan', 2, '["Purchase","Rate/term refinance","Cash-out refinance"]', false, 'NONE', NULL),
    ('RML_DOC_TYPE', 'Documentation', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'How the borrower''s income was documented: full doc, bank statements, or the property''s rent (DSCR).', 'Loan', 3, '["Full doc","Bank statement","DSCR","Re-performing"]', false, 'NONE', NULL),
    ('RML_AMORT_TYPE', 'Amortization', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'Fully amortizing fixed rate, or interest-only for a period then amortizing.', 'Loan', 4, '["Fixed amortizing","Interest-only then amortizing"]', false, 'NONE', NULL),
    ('RML_PROPERTY_TYPE', 'Property Type', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'The kind of home that secures the loan.', 'Property', 5, '["Single family","PUD","Condo","2-4 family"]', false, 'NONE', NULL),
    ('RML_OCCUPANCY', 'Occupancy', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'Whether the borrower lives in the home, it is a second home, or it is rented out.', 'Property', 6, '["Owner occupied","Second home","Investor"]', false, 'NONE', NULL),
    ('RML_STATE', 'State', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'The state the property is in.', 'Property', 7, '["CA","FL","TX","NY","NJ","GA","AZ","NC","WA","CO","IL","Other"]', false, 'NONE', NULL),
    ('RML_ORIGINAL_BALANCE', 'Original Balance', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'CURRENCY', 'The loan''s balance at the vehicle''s cut-off date.', 'Balance', 9, '[]', false, 'SUM', NULL),
    ('RML_CURRENT_BALANCE', 'Current Balance', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'CURRENCY', 'Principal outstanding after the latest payment date. Zero once the loan has paid off or been liquidated.', 'Balance', 8, '[]', true, 'SUM', NULL),
    ('RML_NOTE_RATE', 'Note Rate', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'PERCENTAGE', 'The borrower''s interest rate, in percent.', 'Terms', 10, '[]', false, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_ORIGINATION_DATE', 'Origination Date', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'DATE', 'When the loan was made.', 'Terms', 11, '[]', false, 'NONE', NULL),
    ('RML_MATURITY_DATE', 'Maturity Date', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'DATE', 'When the last payment is due.', 'Terms', 12, '[]', false, 'NONE', NULL),
    ('RML_REMAINING_TERM', 'Remaining Term (months)', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'INTEGER', 'Months to maturity after the latest payment date.', 'Terms', 13, '[]', true, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_FICO', 'FICO', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'INTEGER', 'The borrower''s credit score at origination.', 'Credit', 14, '[]', false, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_LTV', 'LTV', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'PERCENTAGE', 'Loan to value at origination, in percent.', 'Credit', 15, '[]', false, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_DTI', 'DTI', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'PERCENTAGE', 'The borrower''s debt to income at origination, in percent. Blank for a DSCR loan.', 'Credit', 16, '[]', false, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_DSCR', 'DSCR', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'DECIMAL', 'Rent over the mortgage payment, for an investor loan underwritten on the property''s rent.', 'Credit', 17, '[]', false, 'WEIGHTED_AVG', 'RML_CURRENT_BALANCE'),
    ('RML_PAY_STATUS', 'Pay Status', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'STRING', 'Whether the loan is current or how far behind, as of the latest payment date.', 'Status', 18, '["Current","30 days","60 days","90+ days","Foreclosure","REO","Paid off"]', true, 'NONE', NULL),
    -- commercial
    ('CRL_PROPERTY_NAME', 'Property', 'COLLATERAL_CRE_LOAN', 'STRING', 'The property (or portfolio) that secures the loan.', 'Property', 1, '[]', false, 'NONE', NULL),
    ('CRL_SPONSOR', 'Sponsor', 'COLLATERAL_CRE_LOAN', 'STRING', 'Who owns the property and stands behind the loan.', 'Property', 2, '[]', false, 'NONE', NULL),
    ('CRL_PROPERTY_TYPE', 'Property Type', 'COLLATERAL_CRE_LOAN', 'STRING', 'The kind of property.', 'Property', 3, '["Multifamily","Industrial","Office","Retail","Hospitality"]', false, 'NONE', NULL),
    ('CRL_STATE', 'State', 'COLLATERAL_CRE_LOAN', 'STRING', 'The state the property is in.', 'Property', 4, '["TX","FL","CA","NY","GA","AZ","NC","IL","CO","TN","WA","Other"]', false, 'NONE', NULL),
    ('CRL_RATE_TYPE', 'Rate Type', 'COLLATERAL_CRE_LOAN', 'STRING', 'A fixed coupon, or SOFR plus a margin.', 'Loan', 5, '["Fixed","Floating"]', false, 'NONE', NULL),
    ('CRL_ORIGINAL_BALANCE', 'Original Balance', 'COLLATERAL_CRE_LOAN', 'CURRENCY', 'The loan''s balance at the vehicle''s cut-off date.', 'Balance', 7, '[]', false, 'SUM', NULL),
    ('CRL_CURRENT_BALANCE', 'Current Balance', 'COLLATERAL_CRE_LOAN', 'CURRENCY', 'Principal outstanding after the latest payment date. Zero once the loan has paid off or been liquidated.', 'Balance', 6, '[]', true, 'SUM', NULL),
    ('CRL_NOTE_RATE', 'Coupon', 'COLLATERAL_CRE_LOAN', 'PERCENTAGE', 'A fixed-rate loan''s coupon, in percent.', 'Loan', 8, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_MARGIN_BPS', 'Margin (bp)', 'COLLATERAL_CRE_LOAN', 'NUMBER', 'A floating-rate loan''s margin over SOFR, basis points.', 'Loan', 9, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_ORIGINATION_DATE', 'Origination Date', 'COLLATERAL_CRE_LOAN', 'DATE', 'When the loan was made.', 'Loan', 10, '[]', false, 'NONE', NULL),
    ('CRL_MATURITY_DATE', 'Maturity Date', 'COLLATERAL_CRE_LOAN', 'DATE', 'When the balance is due (the balloon), before any extension.', 'Loan', 11, '[]', false, 'NONE', NULL),
    ('CRL_REMAINING_TERM', 'Remaining Term (months)', 'COLLATERAL_CRE_LOAN', 'INTEGER', 'Months to maturity after the latest payment date.', 'Loan', 12, '[]', true, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_LTV', 'LTV', 'COLLATERAL_CRE_LOAN', 'PERCENTAGE', 'Loan to appraised value, in percent.', 'Credit', 13, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_DSCR', 'DSCR', 'COLLATERAL_CRE_LOAN', 'DECIMAL', 'Net operating income over debt service.', 'Credit', 14, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_DEBT_YIELD', 'Debt Yield', 'COLLATERAL_CRE_LOAN', 'PERCENTAGE', 'Net operating income over the loan balance, in percent.', 'Credit', 15, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_OCCUPANCY', 'Occupancy', 'COLLATERAL_CRE_LOAN', 'PERCENTAGE', 'Share of the property leased, in percent.', 'Credit', 16, '[]', false, 'WEIGHTED_AVG', 'CRL_CURRENT_BALANCE'),
    ('CRL_PAY_STATUS', 'Pay Status', 'COLLATERAL_CRE_LOAN', 'STRING', 'Whether the loan is current, behind, or with the special servicer, as of the latest payment date.', 'Status', 17, '["Current","30 days","60 days","90+ days","Special servicing","REO","Paid off"]', true, 'NONE', NULL);

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    display_section, display_group, is_editable, is_visible, is_required, is_multi_valued, is_derived,
    list_values, is_time_varying, time_dimension, default_precedence_rank, aggregation_type, weight_attribute_code, metadata)
SELECT code, name, dtype, description, domain,
       section, grp, TRUE, TRUE, FALSE, FALSE, FALSE,
       list_values, dated, CASE WHEN dated THEN 'VALID_TIME' ELSE 'NONE' END, 100, agg, weight, '{"collateral": true}'::jsonb
FROM t_tape_attr
ON CONFLICT DO NOTHING;

-- 4. Templates
INSERT INTO metadata_register.domain_templates (template_code, domain_code, template_name, description, is_active, scope, metadata) VALUES
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'Residential Mortgage Loan', 'The loan, the property, its balance and terms, the borrower''s credit and whether it is paying.', TRUE, 'DOMAIN', '{"collateral": true}'::jsonb),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'COLLATERAL_CRE_LOAN', 'Commercial Mortgage Loan', 'The property and sponsor, the loan''s balance and terms, leverage and coverage, and whether it is paying.', TRUE, 'DOMAIN', '{"collateral": true}'::jsonb)
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_sections (template_id, section_code, section_name, description, display_order)
SELECT dt.id, upper(s.section), s.section, s.description, s.ord
FROM metadata_register.domain_templates dt
JOIN (VALUES
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Loan', 'Lien, purpose, documentation and amortization.', 1),
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Property', 'The home, how it is used and where it is.', 2),
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Balance', 'Balance at cut-off and now.', 3),
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Terms', 'Rate, dates and term left.', 4),
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Credit', 'FICO, LTV, DTI and DSCR.', 5),
    ('COLLATERAL_RESI_MORTGAGE_LOAN_STANDARD', 'Status', 'Whether it is paying.', 6),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'Property', 'The property, sponsor, type and location.', 1),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'Loan', 'Rate, dates and term left.', 2),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'Balance', 'Balance at cut-off and now.', 3),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'Credit', 'Leverage, coverage, debt yield and occupancy.', 4),
    ('COLLATERAL_CRE_LOAN_STANDARD', 'Status', 'Whether it is paying.', 5)
) AS s(template_code, section, description, ord) ON s.template_code = dt.template_code
ON CONFLICT (template_id, section_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, section_id, is_required, display_order, precedence_rank)
SELECT dt.id, ar.id, ts.id, t.code IN ('RML_CURRENT_BALANCE', 'CRL_CURRENT_BALANCE'), t.grp, 100
FROM t_tape_attr t
JOIN metadata_register.domain_templates dt ON dt.domain_code = t.domain AND dt.template_code = t.domain || '_STANDARD'
JOIN metadata_register.template_sections ts ON ts.template_id = dt.id AND ts.section_code = upper(t.section)
JOIN metadata_register.attribute_register ar ON ar.attribute_code = t.code AND ar.client_id IS NULL
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- 5. Each loan backs one deal and sits in one rep line
INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code, description, cardinality, is_required
) VALUES
    ('RML_DEAL', 'Loan backing deal', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'DEAL', 'The deal (securitization or whole-loan SPV) the loan is collateral for.', 'MANY_TO_ONE', TRUE),
    ('RML_POOL_LINE', 'Loan in rep line', 'COLLATERAL_RESI_MORTGAGE_LOAN', 'ABS_COLLATERAL_POOL', 'The vehicle''s rep line the loan is stratified into.', 'MANY_TO_ONE', FALSE),
    ('CRL_DEAL', 'Loan backing deal', 'COLLATERAL_CRE_LOAN', 'DEAL', 'The deal (CMBS or CRE CLO) the loan is collateral for.', 'MANY_TO_ONE', TRUE),
    ('CRL_POOL_LINE', 'Loan in rep line', 'COLLATERAL_CRE_LOAN', 'ABS_COLLATERAL_POOL', 'The vehicle''s rep line the loan is stratified into.', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO NOTHING;
