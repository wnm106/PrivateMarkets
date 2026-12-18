-- Asset-backed securities: SPVs and securitization trusts whose collateral's interest and principal
-- flow through the vehicle to its notes and equity.
--
-- A note opens on the ABS security surface (surfaces/security, security-abs), picked by the ABS
-- handoff on SECURITY_SURFACE (supabase/seed/security_handoff.sql). The surface projects the
-- vehicle's collateral and steps it down the note stack (packages/graphql/src/lib/abs/).
--
-- The records:
--   * the vehicle is the ISSUER of its notes. It gains the deal's terms (ABS_*): payment frequency
--     and day, servicing and trustee fees, sequential or pro rata principal, an overcollateralization
--     trigger, a clean-up call, the original pool balance, and base collateral assumptions;
--   * each note class (and the equity, residual or preferred shares) is a SECURITY linked to the
--     vehicle by SECURITY_ISSUER. Its balance is CURRENT_OUTSTANDING_AMOUNT (dated, one value per
--     payment date) and ORIGINAL_PRINCIPAL_AMOUNT, its coupon COUPON_RATE or SPREAD_BPS over SOFR,
--     its legal final MATURITY_DATE; it gains priority, residual, deferrable interest, an index floor
--     and the payment date its balance is after;
--   * ABS_COLLATERAL_POOL is new: one stratified group of the vehicle's loans (a "rep line"), with
--     its balance at a cut-off, rate, terms, credit measures and optional prepayment, default and
--     severity assumptions. Linked to the vehicle by ACP_ISSUER.
-- ASSET_CLASS gains ABS.

-- ============================================================
-- 1. Record type
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('ABS_COLLATERAL_POOL', 'Collateral Pool Line', 'One stratified group of loans held by an SPV or securitization trust: balance at a cut-off, rate, term, credit and the assumptions it is projected at')
ON CONFLICT (domain_code) DO NOTHING;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id, display_order = 23, parent_domain_code = 'ISSUER', is_core = FALSE, updated_at = NOW()
FROM metadata_register.domain_groups g
WHERE g.group_code = 'SECURITIES' AND dt.domain_code = 'ABS_COLLATERAL_POOL';

-- ============================================================
-- 2. Attributes
-- ============================================================

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       NULL, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.dated, CASE WHEN v.dated THEN 'VALID_TIME' ELSE 'NONE' END
FROM (VALUES
    -- The vehicle (an issuer)
    ('ABS_VEHICLE_TYPE', 'Vehicle Type', 'STRING', 'SPV, RMBS, CMBS, CRE_CLO or another securitization', 'ISSUER', 'Structured vehicle', 1, FALSE),
    ('ABS_CLOSING_DATE', 'Closing Date', 'DATE', 'When the vehicle closed and issued its notes', 'ISSUER', 'Structured vehicle', 2, FALSE),
    ('ABS_PAYMENT_FREQUENCY', 'Payment Frequency', 'STRING', 'MONTHLY or QUARTERLY: how often collections are paid to the notes', 'ISSUER', 'Structured vehicle', 3, FALSE),
    ('ABS_PAYMENT_DAY', 'Payment Day', 'INTEGER', 'Day of the month the notes are paid, the month after the collection period ends (moved to the next business day)', 'ISSUER', 'Structured vehicle', 4, FALSE),
    ('ABS_PRINCIPAL_PAY', 'Principal Paid', 'STRING', 'SEQUENTIAL (most senior first) or PRO_RATA (by balance while the triggers pass)', 'ISSUER', 'Structured vehicle', 5, FALSE),
    ('ABS_SERVICING_FEE_BPS', 'Servicing Fee (bp)', 'NUMBER', 'Servicing fee a year on the pool balance, basis points, paid first', 'ISSUER', 'Structured vehicle', 6, FALSE),
    ('ABS_TRUSTEE_FEE_BPS', 'Trustee and Admin Fee (bp)', 'NUMBER', 'Trustee, administrator and other senior fees a year on the pool balance, basis points', 'ISSUER', 'Structured vehicle', 7, FALSE),
    ('ABS_OC_TRIGGER_PCT', 'OC Trigger', 'PERCENTAGE', 'Collateral over the notes, percent, below which excess interest pays down the senior notes and principal turns sequential', 'ISSUER', 'Structured vehicle', 8, FALSE),
    ('ABS_CLEANUP_CALL_PCT', 'Clean-up Call', 'PERCENTAGE', 'The pool may be called when its balance is at or below this percent of the original pool', 'ISSUER', 'Structured vehicle', 9, FALSE),
    ('ABS_ORIGINAL_POOL_BALANCE', 'Original Pool Balance', 'CURRENCY', 'The collateral balance at closing', 'ISSUER', 'Structured vehicle', 10, FALSE),
    ('ABS_SERVICER', 'Servicer', 'STRING', 'Who services the collateral', 'ISSUER', 'Structured vehicle', 11, FALSE),
    ('ABS_TRUSTEE', 'Trustee', 'STRING', 'The vehicle''s trustee', 'ISSUER', 'Structured vehicle', 12, FALSE),
    ('ABS_CPR_PCT', 'Base CPR', 'PERCENTAGE', 'Voluntary prepayment a year the vehicle''s collateral is projected at, unless a pool line or the page gives one', 'ISSUER', 'Projection assumptions', 1, TRUE),
    ('ABS_CDR_PCT', 'Base CDR', 'PERCENTAGE', 'Defaults a year, percent of the performing balance', 'ISSUER', 'Projection assumptions', 2, TRUE),
    ('ABS_SEVERITY_PCT', 'Base Loss Severity', 'PERCENTAGE', 'Share of a defaulted balance lost when it is liquidated', 'ISSUER', 'Projection assumptions', 3, TRUE),
    ('ABS_RECOVERY_LAG_MONTHS', 'Recovery Lag (months)', 'INTEGER', 'Months from default to liquidation', 'ISSUER', 'Projection assumptions', 4, TRUE),
    -- A note class (a security)
    ('ABS_CLASS_PRIORITY', 'Payment Priority', 'INTEGER', 'Where the class is paid in the vehicle''s waterfall: 1 is the most senior; classes with the same priority are paid pro rata', 'SECURITY', 'Structured note', 1, FALSE),
    ('ABS_IS_RESIDUAL', 'Residual Class', 'BOOLEAN', 'The equity, residual certificate or preferred shares: takes what is left after the notes', 'SECURITY', 'Structured note', 2, FALSE),
    ('ABS_INTEREST_DEFERRABLE', 'Interest Deferrable', 'BOOLEAN', 'An interest shortfall is deferred and added to the balance (capitalized) rather than an event of default', 'SECURITY', 'Structured note', 3, FALSE),
    ('ABS_INDEX_FLOOR_PCT', 'Index Floor', 'PERCENTAGE', 'Floor on SOFR for a floating-rate class', 'SECURITY', 'Structured note', 4, FALSE),
    ('ABS_BALANCE_DATE', 'Balance After Payment Of', 'DATE', 'The payment date the class''s current balance is after', 'SECURITY', 'Structured note', 5, TRUE),
    -- A collateral pool line
    ('ACP_COLLATERAL_TYPE', 'Collateral Type', 'STRING', 'RESIDENTIAL_MORTGAGE or COMMERCIAL_MORTGAGE', 'ABS_COLLATERAL_POOL', 'Pool line', 1, FALSE),
    ('ACP_PROPERTY_TYPE', 'Property Type', 'STRING', 'Single family, investor (DSCR), multifamily, industrial, office, retail, hotel ...', 'ABS_COLLATERAL_POOL', 'Pool line', 2, FALSE),
    ('ACP_LOAN_COUNT', 'Loans', 'INTEGER', 'Number of loans in the line', 'ABS_COLLATERAL_POOL', 'Pool line', 3, TRUE),
    ('ACP_BALANCE_DATE', 'Balance Date', 'DATE', 'The cut-off the current balance is at: collections after it are projected', 'ABS_COLLATERAL_POOL', 'Balance', 1, TRUE),
    ('ACP_CURRENT_BALANCE', 'Current Balance', 'CURRENCY', 'Principal balance of the line at the balance date', 'ABS_COLLATERAL_POOL', 'Balance', 2, TRUE),
    ('ACP_ORIGINAL_BALANCE', 'Original Balance', 'CURRENCY', 'Principal balance of the line at closing', 'ABS_COLLATERAL_POOL', 'Balance', 3, FALSE),
    ('ACP_IS_FLOATING', 'Floating Rate', 'BOOLEAN', 'The loans pay SOFR plus a margin', 'ABS_COLLATERAL_POOL', 'Rate and term', 1, FALSE),
    ('ACP_GROSS_COUPON_PCT', 'Gross Coupon (WAC)', 'PERCENTAGE', 'Weighted average gross coupon of a fixed-rate line', 'ABS_COLLATERAL_POOL', 'Rate and term', 2, TRUE),
    ('ACP_MARGIN_BPS', 'Margin (bp)', 'NUMBER', 'Weighted average margin over SOFR of a floating-rate line', 'ABS_COLLATERAL_POOL', 'Rate and term', 3, FALSE),
    ('ACP_INDEX_FLOOR_PCT', 'Index Floor', 'PERCENTAGE', 'Weighted average SOFR floor of a floating-rate line', 'ABS_COLLATERAL_POOL', 'Rate and term', 4, FALSE),
    ('ACP_REMAINING_TERM_MONTHS', 'Remaining Term (months)', 'INTEGER', 'Months from the balance date to maturity; a commercial loan pays its balloon then', 'ABS_COLLATERAL_POOL', 'Rate and term', 5, TRUE),
    ('ACP_AMORT_TERM_MONTHS', 'Amortization Term (months)', 'INTEGER', 'Months left on the amortization schedule once interest-only ends; blank amortizes over the remaining term', 'ABS_COLLATERAL_POOL', 'Rate and term', 6, TRUE),
    ('ACP_IO_MONTHS_REMAINING', 'Interest-only Months Left', 'INTEGER', 'Months from the balance date the loans pay interest only', 'ABS_COLLATERAL_POOL', 'Rate and term', 7, TRUE),
    ('ACP_LOCKOUT_MONTHS_REMAINING', 'Lockout Months Left', 'INTEGER', 'Months from the balance date the loans cannot prepay (lockout or defeasance)', 'ABS_COLLATERAL_POOL', 'Rate and term', 8, TRUE),
    ('ACP_WA_LTV_PCT', 'WA LTV', 'PERCENTAGE', 'Weighted average current loan to value', 'ABS_COLLATERAL_POOL', 'Credit', 1, TRUE),
    ('ACP_WA_FICO', 'WA FICO', 'INTEGER', 'Weighted average borrower credit score (residential)', 'ABS_COLLATERAL_POOL', 'Credit', 2, FALSE),
    ('ACP_WA_DSCR', 'WA DSCR', 'DECIMAL', 'Weighted average debt service coverage (commercial, investor loans)', 'ABS_COLLATERAL_POOL', 'Credit', 3, TRUE),
    ('ACP_DELINQUENT_60_PCT', '60+ Days Delinquent', 'PERCENTAGE', 'Share of the balance 60 or more days delinquent, in foreclosure or REO', 'ABS_COLLATERAL_POOL', 'Credit', 4, TRUE),
    ('ACP_CPR_PCT', 'CPR', 'PERCENTAGE', 'Voluntary prepayment a year for this line; wins over the vehicle''s', 'ABS_COLLATERAL_POOL', 'Projection assumptions', 1, TRUE),
    ('ACP_CDR_PCT', 'CDR', 'PERCENTAGE', 'Defaults a year for this line; wins over the vehicle''s', 'ABS_COLLATERAL_POOL', 'Projection assumptions', 2, TRUE),
    ('ACP_SEVERITY_PCT', 'Loss Severity', 'PERCENTAGE', 'Share of a defaulted balance lost for this line; wins over the vehicle''s', 'ABS_COLLATERAL_POOL', 'Projection assumptions', 3, TRUE),
    ('ACP_RECOVERY_LAG_MONTHS', 'Recovery Lag (months)', 'INTEGER', 'Months from default to liquidation for this line; wins over the vehicle''s', 'ABS_COLLATERAL_POOL', 'Projection assumptions', 4, TRUE)
) AS v(code, name, dtype, descr, dom, section, grp, dated)
ON CONFLICT DO NOTHING;

-- ============================================================
-- 3. Template
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('ABS_COLLATERAL_POOL_STANDARD', 'Standard Collateral Pool Line', 'ABS_COLLATERAL_POOL', 'One stratified group of a structured vehicle''s loans')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, a.attribute_code IN ('ACP_COLLATERAL_TYPE', 'ACP_CURRENT_BALANCE', 'ACP_BALANCE_DATE', 'ACP_REMAINING_TERM_MONTHS'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a ON a.domain_code = t.domain_code AND a.client_id IS NULL AND a.attribute_code LIKE 'ACP\_%'
WHERE t.template_code = 'ABS_COLLATERAL_POOL_STANDARD'
  AND NOT EXISTS (SELECT 1 FROM metadata_register.template_attribute_assignments x WHERE x.template_id = t.id AND x.attribute_id = a.id);

-- ============================================================
-- 4. Relationship
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code, description, cardinality, is_required
) VALUES
    ('ACP_ISSUER', 'Collateral of vehicle', 'ABS_COLLATERAL_POOL', 'ISSUER', 'The SPV or securitization trust (the issuer of the notes) that holds this pool line', 'MANY_TO_ONE', TRUE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name, parent_domain_code = EXCLUDED.parent_domain_code, child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description, cardinality = EXCLUDED.cardinality, is_required = EXCLUDED.is_required;

-- ============================================================
-- 5. Asset class
-- ============================================================

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, 'ABS', 'Asset-backed (ABS, RMBS, CMBS)', 80, '["RMBS", "CMBS", "Asset_Backed", "Securitization"]'::jsonb
FROM metadata_register.reference_lists rl
WHERE rl.list_code = 'ASSET_CLASS'
ON CONFLICT (list_id, value_code) DO NOTHING;
