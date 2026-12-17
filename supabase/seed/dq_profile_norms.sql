-- Industry norms the data profile checks (docs/DATA_PATTERNS.md). Shared rows (no client):
-- every client's profile checks them, and a finding that breaks one goes to the data quality
-- reviewer as a pattern, with the norm's rationale, to propose a rule, fixes, or to say it is
-- normal for this data.
--
-- A norm is not a rule. It checks nothing on the dashboard and fails no record. It only says
-- what the industry expects of values that go together (a fixed-rate loan has no floating
-- spread) or of a figure's range (a cap rate between 2% and 15%). Each expression is in the
-- Data quality rule language (one record's own values, joined by AND / OR) and is TRUE for a
-- record that breaks the norm. Percentages are in percent (8.5 is 8.5%), spreads in basis points.
--
-- Re-runnable: a norm already present is brought up to date.

DROP TABLE IF EXISTS t_profile_norms;
CREATE TEMP TABLE t_profile_norms (code TEXT, name TEXT, domain TEXT, applies_to TEXT, severity TEXT, expression TEXT, rationale TEXT);

INSERT INTO t_profile_norms VALUES
-- Rates that go together
('FIXED_RATE_HAS_NO_SPREAD', 'Fixed-rate debt carries no floating spread', 'SECURITY', 'Fixed-rate debt', 'HIGH',
 $$IS_FIXED_RATE IN ('true') AND SPREAD_BPS > 0$$,
 'A fixed-rate instrument pays a set coupon. A spread over a floating index belongs to floating-rate debt, so a fixed-rate security with a spread is usually a wrong rate type or a spread carried over from another tranche.'),
('FLOATING_RATE_HAS_SPREAD', 'Floating-rate debt states its spread', 'SECURITY', 'Floating-rate debt', 'MEDIUM',
 $$IS_FIXED_RATE IN ('false') AND SPREAD_BPS IS NULL AND COUPON_RATE > 0$$,
 'Floating-rate debt pays an index plus a spread. A floating-rate security with a coupon but no spread cannot be repriced when the index resets.'),
('FIXED_CONTRACT_HAS_NO_INDEX', 'A fixed contract names no floating index', 'INTEREST_CONTRACT', 'Fixed-rate contracts', 'HIGH',
 $$CONTRACT_RATE_TYPE IN ('FIXED') AND CONTRACT_BASE_RATE IS NOT NULL$$,
 'A fixed-rate interest contract accrues at its fixed rate. A base rate on it suggests the contract is really floating, or the index was copied from another contract.'),
('FIXED_CONTRACT_HAS_NO_SPREAD', 'A fixed contract carries no spread', 'INTEREST_CONTRACT', 'Fixed-rate contracts', 'HIGH',
 $$CONTRACT_RATE_TYPE IN ('FIXED') AND CONTRACT_SPREAD_BPS > 0$$,
 'A spread is added to a floating index. A fixed-rate contract with a spread will accrue the wrong interest if the spread is ever read.'),
('FLOATING_CONTRACT_HAS_SPREAD', 'A floating contract states its spread', 'INTEREST_CONTRACT', 'Floating-rate contracts', 'MEDIUM',
 $$CONTRACT_RATE_TYPE IN ('FLOATING') AND CONTRACT_SPREAD_BPS IS NULL$$,
 'A floating-rate contract accrues at the index plus its spread; without the spread its interest cannot be worked out.'),
('DEFAULTED_HAS_DATE', 'A defaulted security says when it defaulted', 'SECURITY', 'Defaulted securities', 'MEDIUM',
 $$IS_DEFAULTED IN ('true') AND DEFAULT_DATE IS NULL$$,
 'Default dates drive non-accrual, recovery timing and CLO default treatment. A security flagged as defaulted without the date cannot be aged.'),

-- Dates in order
('CONTRACT_ENDS_AFTER_IT_STARTS', 'A contract ends after it starts', 'INTEREST_CONTRACT', 'Interest contracts', 'HIGH',
 $$CONTRACT_END_DATE < CONTRACT_EFFECTIVE_DATE$$,
 'An interest period cannot end before it begins; one of the two dates is wrong.'),
('SECURITY_MATURES_AFTER_ISSUE', 'Debt matures after it is issued', 'SECURITY', 'Debt securities', 'HIGH',
 $$MATURITY_DATE < ISSUANCE_DATE$$,
 'Maturity before issuance usually means the dates were swapped or one was keyed in the wrong format.'),

-- Figures that cannot exceed another
('FACILITY_DRAWN_WITHIN_COMMITMENT', 'A facility is drawn within its commitment', 'CREDIT_FACILITY', 'Credit facilities', 'HIGH',
 $$FACILITY_DRAWN > FACILITY_COMMITMENT$$,
 'Lenders do not fund past the commitment. Drawn above committed usually means a stale commitment or a draw counted twice.'),
('CLO_NOTE_PAR_WITHIN_ORIGINAL', 'A CLO note owes no more than it was issued at', 'CLO_NOTE_CLASS', 'CLO note classes', 'HIGH',
 $$CLO_NOTE_PAR_OUTSTANDING > CLO_NOTE_ORIGINAL_PAR AND CLO_NOTE_IS_DEFERRABLE IN ('false')$$,
 'CLO notes amortise and never grow, except a deferrable class that capitalises deferred interest.'),
('SENIOR_LEVERAGE_WITHIN_TOTAL', 'Senior leverage is no more than total leverage', 'DEAL', 'Deals', 'HIGH',
 $$DEAL_LEVERAGE_SENIOR > DEAL_LEVERAGE_TOTAL$$,
 'Senior debt is part of total debt, so senior leverage cannot exceed total leverage on the same EBITDA.'),
('BDC_NON_ACCRUAL_AT_OR_BELOW_COST', 'Non-accrual loans are marked at or below cost', 'BDC_QUARTER', 'BDC quarters', 'MEDIUM',
 $$BDCQ_NON_ACCRUAL_FV > BDCQ_NON_ACCRUAL_COST$$,
 'A loan on non-accrual is impaired; its fair value above cost is rare and worth checking against the filing.'),

-- Ranges the industry treats as normal
('CAP_RATE_IN_RANGE', 'Appraisal cap rate is between 2% and 15%', 'RE_PROPERTY', 'Real estate properties', 'MEDIUM',
 $$RE_APPRAISAL_CAP_RATE < 2 OR RE_APPRAISAL_CAP_RATE > 15$$,
 'Commercial real estate trades at cap rates of roughly 3% to 12%. A rate outside 2% to 15% is usually a decimal keyed as a percent or the reverse.'),
('OCCUPANCY_IN_RANGE', 'Occupancy is between 0% and 100%', 'RE_PROPERTY_PERIOD', 'Property periods', 'HIGH',
 $$RE_REPORTED_OCCUPANCY < 0 OR RE_REPORTED_OCCUPANCY > 100$$,
 'Occupancy is a share of rentable space and cannot fall outside 0% to 100%.'),
('LOAN_PRICE_IN_RANGE', 'A loan mark is between 0 and 110', 'POSITION', 'Loan positions', 'MEDIUM',
 $$FAIR_MARKET_PRICE < 0 OR FAIR_MARKET_PRICE > 110$$,
 'Loans are marked as a percent of par, and performing loans trade close to 100. A mark above 110 is usually a price per share or a value keyed as a mark.'),
('COUPON_IN_RANGE', 'A coupon is between 0% and 25%', 'SECURITY', 'Debt securities', 'MEDIUM',
 $$COUPON_RATE < 0 OR COUPON_RATE > 25$$,
 'Private credit coupons run from about 4% to 15%, with PIK and distressed paper higher. Above 25% is usually basis points keyed as percent.'),
('HOLD_SHARE_IN_RANGE', 'A tranche hold is between 0% and 100%', 'DEAL_TRANCHE', 'Deal tranches', 'HIGH',
 $$TRANCHE_HOLD_PCT < 0 OR TRANCHE_HOLD_PCT > 100$$,
 'A hold is our share of the tranche and cannot exceed the whole tranche.'),
('BDC_SHARES_IN_RANGE', 'BDC portfolio shares are between 0% and 100%', 'BDC_QUARTER', 'BDC quarters', 'HIGH',
 $$BDCQ_FIRST_LIEN_PCT > 100 OR BDCQ_FLOATING_RATE_PCT > 100 OR BDCQ_QUALIFYING_ASSETS_PCT > 100$$,
 'Each is a share of the portfolio at fair value and cannot exceed 100%.');

INSERT INTO data_quality.profile_norms (client_id, norm_code, norm_name, domain_code, applies_to, expression, rationale, severity, is_active)
SELECT NULL, t.code, t.name, t.domain, t.applies_to, t.expression, t.rationale, t.severity, TRUE
FROM t_profile_norms AS t
WHERE NOT EXISTS (SELECT 1 FROM data_quality.profile_norms AS n WHERE n.client_id IS NULL AND upper(n.norm_code) = upper(t.code));

UPDATE data_quality.profile_norms AS n
   SET norm_name = t.name, domain_code = t.domain, applies_to = t.applies_to, expression = t.expression,
       rationale = t.rationale, severity = t.severity, is_active = TRUE, updated_at = NOW()
  FROM t_profile_norms AS t
 WHERE n.client_id IS NULL AND upper(n.norm_code) = upper(t.code)
   AND (n.norm_name, n.domain_code, n.applies_to, n.expression, n.rationale, n.severity, n.is_active)
       IS DISTINCT FROM (t.name, t.domain, t.applies_to, t.expression, t.rationale, t.severity, TRUE);

DROP TABLE t_profile_norms;
