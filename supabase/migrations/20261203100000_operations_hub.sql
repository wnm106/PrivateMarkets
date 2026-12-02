-- The Operations hub: cash, funding, liquidity, financing, payments and cash
-- reconciliation across funds (surfaces/operations, mounted at /s/operations).
--
-- What already exists and is reused, not copied:
--   BANK_ACCOUNT / BANK_TRANSACTION / CASH_MATCH  cash reconciliation (20261105190000)
--   DEAL_FUNDING_PLAN, EXPECTED_DRAW              deal fundings and delayed draws
--   CAPITAL_ACTIVITY                              capital calls and distributions
--   CREDIT_FACILITY (FACILITY_FUND)               a fund's credit facility
--
-- What this adds (schema only; sample records are in supabase/seed/operations_hub.sql):
--
--   Bank balances        BANK_LEDGER_BALANCE and BANK_AVAILABLE_BALANCE on the
--                        account, time-varying, so the As Of date reads the
--                        balance struck on or before it. BANK_ACCOUNT_PURPOSE
--                        and BANK_IS_RESTRICTED say whether the cash is free.
--   Facility terms       on CREDIT_FACILITY: type, lender, pricing, unused fee,
--                        minimum use, reinvestment end, cure and reporting days.
--                        FACILITY_BORROWING_BASE is now the figure the lender
--                        reported. Our own borrowing base is worked out from
--                        the facility's rules (rule family FACILITY) over the
--                        loans pledged to it.
--   Pledged collateral   POSITION_PLEDGED_FACILITY links a loan to the facility
--                        it secures. POSITION_ASSIGNED_VALUE is the agent's
--                        assigned value of the loan and POSITION_ADVANCE_RATE
--                        the rate the borrowing base report applies to it.
--                        COLLATERAL_EBITDA and the two leverage figures are the
--                        obligor's numbers as that report states them, under
--                        the facility's definitions. IS_RECURRING_REVENUE marks
--                        a recurring-revenue loan, which takes its own rate.
--   Rate schedule        FACILITY_ADV_RATE_* and the eligibility limits are
--                        data on the facility. Its rules compare each loan
--                        with them, so a new facility changes only data.
--   FACILITY_DRAW        a draw, repayment, interest or fee on a facility.
--   BB_CERTIFICATE       a borrowing base certificate the borrower sends the
--                        lender for one period, with the figures it reported.
--   FUND_AFFILIATION     two affiliated fund entities and the equity transfers
--                        allowed between them. Contributions go from the
--                        upper entity to the lower one; distributions and
--                        returns of capital go the other way.
--   FUND_TRANSFER        an equity transfer between affiliated fund entities:
--                        proposed in the platform, then instructed at the bank
--                        and settled. No approval step.
--   PAYMENT              an outgoing payment as the bank or treasury system
--                        reports it. The platform tracks it; it does not send
--                        or approve it. It is linked to what caused it.
--   FUND_MIN_CASH_BUFFER the cash a fund keeps free. A transfer may not take
--                        the sending fund below it.

-- ============================================================
-- 1. Entity types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('FACILITY_DRAW', 'Facility Draw', 'A draw, repayment, interest or fee payment on a credit facility'),
    ('BB_CERTIFICATE', 'Borrowing Base Certificate', 'The borrowing base report a borrower sends its lender for one period, with the figures it reported'),
    ('FUND_AFFILIATION', 'Fund Affiliation', 'Two affiliated fund entities and the equity transfers allowed between them'),
    ('FUND_TRANSFER', 'Fund Transfer', 'An equity transfer between affiliated fund entities: a contribution, distribution or return of capital'),
    ('PAYMENT', 'Payment', 'An outgoing payment as the bank or treasury system reports it, linked to what caused it')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = NULLIF(v.parent_code, ''),
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('FACILITY_DRAW', 'FUNDS', 41, 'CREDIT_FACILITY'),
    ('BB_CERTIFICATE', 'FUNDS', 42, 'CREDIT_FACILITY'),
    ('FUND_AFFILIATION', 'FUNDS', 43, 'FUND'),
    ('FUND_TRANSFER', 'FUNDS', 44, 'FUND'),
    ('PAYMENT', 'FUNDS', 35, 'BANK_ACCOUNT')
) AS v(domain_code, group_code, display_order, parent_code)
JOIN metadata_register.domain_groups g ON g.group_code = v.group_code
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('BANK_ACCOUNT_PURPOSE', 'Bank Account Purpose', 'BANK_ACCOUNT', 'What the account is used for'),
    ('FACILITY_TYPE', 'Facility Type', 'CREDIT_FACILITY', 'What the facility lends against'),
    ('FACILITY_DRAW_KIND', 'Facility Movement', 'FACILITY_DRAW', 'Draw, repayment, interest or fee'),
    ('FACILITY_DRAW_STATUS', 'Facility Movement Status', 'FACILITY_DRAW', 'Proposed, noticed to the agent, or settled'),
    ('BB_CERT_STATUS', 'Certificate Status', 'BB_CERTIFICATE', 'Due, submitted, accepted or disputed'),
    ('FUND_AFFILIATION_TYPE', 'Affiliation Type', 'FUND_AFFILIATION', 'How the two entities are related'),
    ('FUND_TRANSFER_KIND', 'Transfer Kind', 'FUND_TRANSFER', 'Contribution, distribution or return of capital'),
    ('FUND_TRANSFER_STATUS', 'Transfer Status', 'FUND_TRANSFER', 'Proposed, instructed, settled or cancelled'),
    ('PAYMENT_KIND', 'Payment Kind', 'PAYMENT', 'What the payment is for'),
    ('PAYMENT_BANK_STATUS', 'Payment Bank Status', 'PAYMENT', 'Where the payment stands at the bank')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('BANK_ACCOUNT_PURPOSE', 'OPERATING', 'Operating', 1),
    ('BANK_ACCOUNT_PURPOSE', 'COLLECTIONS', 'Collections', 2),
    ('BANK_ACCOUNT_PURPOSE', 'PRINCIPAL_COLLECTION', 'Principal collection (facility)', 3),
    ('BANK_ACCOUNT_PURPOSE', 'INTEREST_COLLECTION', 'Interest collection (facility)', 4),
    ('BANK_ACCOUNT_PURPOSE', 'UNFUNDED_RESERVE', 'Unfunded exposure reserve (facility)', 5),
    ('BANK_ACCOUNT_PURPOSE', 'ESCROW', 'Escrow', 6),
    ('FACILITY_TYPE', 'SUBSCRIPTION', 'Subscription line', 1),
    ('FACILITY_TYPE', 'ASSET_BASED', 'Asset-based leverage facility', 2),
    ('FACILITY_TYPE', 'NAV', 'NAV facility', 3),
    ('FACILITY_DRAW_KIND', 'DRAW', 'Draw', 1),
    ('FACILITY_DRAW_KIND', 'REPAYMENT', 'Repayment', 2),
    ('FACILITY_DRAW_KIND', 'INTEREST', 'Interest', 3),
    ('FACILITY_DRAW_KIND', 'FEE', 'Fee', 4),
    ('FACILITY_DRAW_STATUS', 'PROPOSED', 'Proposed', 1),
    ('FACILITY_DRAW_STATUS', 'NOTICED', 'Noticed to agent', 2),
    ('FACILITY_DRAW_STATUS', 'SETTLED', 'Settled', 3),
    ('BB_CERT_STATUS', 'DUE', 'Due', 1),
    ('BB_CERT_STATUS', 'SUBMITTED', 'Submitted', 2),
    ('BB_CERT_STATUS', 'ACCEPTED', 'Accepted', 3),
    ('BB_CERT_STATUS', 'DISPUTED', 'Disputed', 4),
    ('FUND_AFFILIATION_TYPE', 'PARENT_SUBSIDIARY', 'Parent and subsidiary', 1),
    ('FUND_AFFILIATION_TYPE', 'MASTER_FEEDER', 'Master and feeder', 2),
    ('FUND_AFFILIATION_TYPE', 'BLOCKER', 'Fund and blocker', 3),
    ('FUND_TRANSFER_KIND', 'CONTRIBUTION', 'Capital contribution', 1),
    ('FUND_TRANSFER_KIND', 'DISTRIBUTION', 'Distribution', 2),
    ('FUND_TRANSFER_KIND', 'RETURN_OF_CAPITAL', 'Return of capital', 3),
    ('FUND_TRANSFER_STATUS', 'PROPOSED', 'Proposed', 1),
    ('FUND_TRANSFER_STATUS', 'INSTRUCTED', 'Instructed', 2),
    ('FUND_TRANSFER_STATUS', 'SETTLED', 'Settled', 3),
    ('FUND_TRANSFER_STATUS', 'CANCELLED', 'Cancelled', 4),
    ('PAYMENT_KIND', 'DEAL_FUNDING', 'Deal funding', 1),
    ('PAYMENT_KIND', 'DELAYED_DRAW', 'Delayed draw or revolver funding', 2),
    ('PAYMENT_KIND', 'FACILITY_REPAYMENT', 'Facility repayment', 3),
    ('PAYMENT_KIND', 'FACILITY_INTEREST', 'Facility interest and fees', 4),
    ('PAYMENT_KIND', 'MANAGEMENT_FEE', 'Management fee', 5),
    ('PAYMENT_KIND', 'EXPENSE', 'Fund expense', 6),
    ('PAYMENT_KIND', 'DISTRIBUTION', 'Distribution to investors', 7),
    ('PAYMENT_KIND', 'TRANSFER', 'Transfer between affiliated funds', 8),
    ('PAYMENT_KIND', 'OTHER', 'Other', 9),
    ('PAYMENT_BANK_STATUS', 'INSTRUCTED', 'Instructed', 1),
    ('PAYMENT_BANK_STATUS', 'SENT', 'Sent', 2),
    ('PAYMENT_BANK_STATUS', 'SETTLED', 'Settled', 3),
    ('PAYMENT_BANK_STATUS', 'FAILED', 'Failed', 4),
    ('PAYMENT_BANK_STATUS', 'RETURNED', 'Returned', 5),
    ('PAYMENT_BANK_STATUS', 'CANCELLED', 'Cancelled', 6)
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
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.tv, CASE WHEN v.tv THEN 'VALID_TIME' ELSE 'NONE' END, v.agg
FROM (VALUES
    -- Bank accounts
    ('BANK_ACCOUNT_PURPOSE', 'Purpose', 'REFERENCE_LIST', 'What the account is used for. Facility collection and reserve accounts are controlled by the lender.', 'BANK_ACCOUNT', 'BANK_ACCOUNT_PURPOSE', 'Account', 5, FALSE, 'NONE'),
    ('BANK_IS_RESTRICTED', 'Restricted', 'BOOLEAN', 'True when the cash may not be used freely: escrow, a lender-controlled account, collateral posted.', 'BANK_ACCOUNT', NULL, 'Account', 6, FALSE, 'NONE'),
    ('BANK_LEDGER_BALANCE', 'Ledger Balance', 'CURRENCY', 'Balance on the bank statement at the close of the balance date.', 'BANK_ACCOUNT', NULL, 'Balance', 7, TRUE, 'SUM'),
    ('BANK_AVAILABLE_BALANCE', 'Available Balance', 'CURRENCY', 'Collected, value-dated funds the bank will pay against on the balance date.', 'BANK_ACCOUNT', NULL, 'Balance', 8, TRUE, 'SUM'),
    ('BANK_BALANCE_DATE', 'Balance Date', 'DATE', 'The date the bank struck the balance.', 'BANK_ACCOUNT', NULL, 'Balance', 9, TRUE, 'NONE'),

    -- Funds
    ('FUND_MIN_CASH_BUFFER', 'Minimum Cash Buffer', 'CURRENCY', 'Cash the fund keeps free for expenses and margin. Free cash is cash less restricted cash less this buffer.', 'FUND', NULL, 'Liquidity', 20, FALSE, 'NONE'),

    -- Credit facility terms
    ('FACILITY_TYPE', 'Facility Type', 'REFERENCE_LIST', 'What the facility lends against.', 'CREDIT_FACILITY', 'FACILITY_TYPE', 'Terms', 5, FALSE, 'NONE'),
    ('FACILITY_LENDER', 'Lender', 'STRING', 'Administrative agent or lead lender.', 'CREDIT_FACILITY', NULL, 'Terms', 6, FALSE, 'NONE'),
    ('FACILITY_BENCHMARK', 'Benchmark', 'STRING', 'Rate the spread is added to, such as Term SOFR.', 'CREDIT_FACILITY', NULL, 'Pricing', 7, FALSE, 'NONE'),
    ('FACILITY_SPREAD_BPS', 'Spread (bps)', 'DECIMAL', 'Margin over the benchmark on drawn amounts, in basis points.', 'CREDIT_FACILITY', NULL, 'Pricing', 8, FALSE, 'NONE'),
    ('FACILITY_UNUSED_FEE_BPS', 'Unused Fee (bps)', 'DECIMAL', 'Fee on the undrawn commitment, in basis points a year.', 'CREDIT_FACILITY', NULL, 'Pricing', 9, FALSE, 'NONE'),
    ('FACILITY_UNUSED_FEE_STEP_BPS', 'Unused Fee Above Step (bps)', 'DECIMAL', 'Unused fee once use is above the step.', 'CREDIT_FACILITY', NULL, 'Pricing', 10, FALSE, 'NONE'),
    ('FACILITY_UNUSED_FEE_STEP_PCT', 'Unused Fee Step', 'PERCENTAGE', 'Use, as a percent of the commitment, above which the lower unused fee applies.', 'CREDIT_FACILITY', NULL, 'Pricing', 11, FALSE, 'NONE'),
    ('FACILITY_MIN_UTILIZATION_PCT', 'Minimum Use', 'PERCENTAGE', 'Use the borrower pays for after the ramp-up, drawn or not.', 'CREDIT_FACILITY', NULL, 'Pricing', 12, FALSE, 'NONE'),
    ('FACILITY_RAMP_END', 'Ramp-up End', 'DATE', 'Date the minimum use starts to apply.', 'CREDIT_FACILITY', NULL, 'Dates', 13, FALSE, 'NONE'),
    ('FACILITY_REINVESTMENT_END', 'Reinvestment Period End', 'DATE', 'Last day the borrower may draw and reinvest. Afterwards collections amortize the facility.', 'CREDIT_FACILITY', NULL, 'Dates', 14, FALSE, 'NONE'),
    ('FACILITY_CURE_DAYS', 'Cure Period (business days)', 'INTEGER', 'Business days the borrower has to cure a borrowing base deficiency.', 'CREDIT_FACILITY', NULL, 'Reporting', 15, FALSE, 'NONE'),
    ('FACILITY_REPORT_DAYS', 'Report Due (days after month end)', 'INTEGER', 'Days after each month end the borrowing base report is due.', 'CREDIT_FACILITY', NULL, 'Reporting', 16, FALSE, 'NONE'),
    -- The advance-rate schedule and eligibility limits. The facility's rules compare each pledged loan with these.
    ('FACILITY_ADV_RATE_FL_LARGE', 'Advance Rate: First Lien, Large', 'PERCENTAGE', 'Advance rate on a first lien loan to an obligor with EBITDA of $25m or more.', 'CREDIT_FACILITY', NULL, 'Advance rates', 18, FALSE, 'NONE'),
    ('FACILITY_ADV_RATE_FL_MID', 'Advance Rate: First Lien, Mid', 'PERCENTAGE', 'Advance rate on a first lien loan to an obligor with EBITDA of $10m to $25m.', 'CREDIT_FACILITY', NULL, 'Advance rates', 19, FALSE, 'NONE'),
    ('FACILITY_ADV_RATE_FL_SMALL', 'Advance Rate: First Lien, Small', 'PERCENTAGE', 'Advance rate on a first lien loan to an obligor with EBITDA under $10m.', 'CREDIT_FACILITY', NULL, 'Advance rates', 20, FALSE, 'NONE'),
    ('FACILITY_ADV_RATE_LAST_OUT', 'Advance Rate: Last-Out', 'PERCENTAGE', 'Advance rate on a first lien last-out (unitranche) loan.', 'CREDIT_FACILITY', NULL, 'Advance rates', 21, FALSE, 'NONE'),
    ('FACILITY_ADV_RATE_RECURRING', 'Advance Rate: Recurring Revenue', 'PERCENTAGE', 'Advance rate on a recurring-revenue loan.', 'CREDIT_FACILITY', NULL, 'Advance rates', 22, FALSE, 'NONE'),
    ('FACILITY_ADV_RATE_SECOND_LIEN', 'Advance Rate: Second Lien', 'PERCENTAGE', 'Advance rate on a second lien loan.', 'CREDIT_FACILITY', NULL, 'Advance rates', 23, FALSE, 'NONE'),
    ('FACILITY_MIN_OBLIGOR_EBITDA', 'Minimum Obligor EBITDA', 'CURRENCY', 'A loan to an obligor with less EBITDA is not eligible. Recurring-revenue loans are exempt.', 'CREDIT_FACILITY', NULL, 'Eligibility', 24, FALSE, 'NONE'),
    ('FACILITY_MAX_SENIOR_LEVERAGE', 'Maximum First Lien Leverage', 'DECIMAL', 'A first lien loan to an obligor with more senior leverage than this is not eligible.', 'CREDIT_FACILITY', NULL, 'Eligibility', 25, FALSE, 'NONE'),
    ('FACILITY_MAX_TOTAL_LEVERAGE', 'Maximum Total Leverage', 'DECIMAL', 'A loan to an obligor with more total leverage than this is not eligible.', 'CREDIT_FACILITY', NULL, 'Eligibility', 26, FALSE, 'NONE'),
    ('FACILITY_MIN_EQUITY', 'Minimum Equity', 'CURRENCY', 'Eligible collateral plus principal cash, less advances, that the borrower must keep.', 'CREDIT_FACILITY', NULL, 'Covenants', 27, FALSE, 'NONE'),
    ('FACILITY_MAX_DEBT_TO_EQUITY', 'Maximum Fund Debt to Equity', 'DECIMAL', 'Advances under the facility over the parent fund''s NAV may not exceed this.', 'CREDIT_FACILITY', NULL, 'Covenants', 28, FALSE, 'NONE'),
    ('FACILITY_MIN_PARENT_LIQUIDITY', 'Minimum Parent Liquidity', 'CURRENCY', 'Cash the parent fund must hold.', 'CREDIT_FACILITY', NULL, 'Covenants', 29, FALSE, 'NONE'),
    -- Concentration limits on a share of eligible collateral. Collateral above a limit is excess and is not advanced against.
    ('FACILITY_CONC_SECOND_LIEN_PCT', 'Limit: Second Lien', 'PERCENTAGE', 'Second lien loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 30, FALSE, 'NONE'),
    ('FACILITY_CONC_LAST_OUT_PCT', 'Limit: Last-Out', 'PERCENTAGE', 'First lien last-out loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 31, FALSE, 'NONE'),
    ('FACILITY_CONC_RECURRING_PCT', 'Limit: Recurring Revenue', 'PERCENTAGE', 'Recurring-revenue loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 32, FALSE, 'NONE'),
    ('FACILITY_CONC_COV_LITE_PCT', 'Limit: Covenant-Lite', 'PERCENTAGE', 'Covenant-lite loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 33, FALSE, 'NONE'),
    ('FACILITY_CONC_NON_US_PCT', 'Limit: Non-US Obligors', 'PERCENTAGE', 'Loans to obligors outside the United States as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 34, FALSE, 'NONE'),
    ('FACILITY_CONC_FIXED_RATE_PCT', 'Limit: Fixed Rate', 'PERCENTAGE', 'Fixed-rate loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 35, FALSE, 'NONE'),
    ('FACILITY_CONC_REVOLVER_PCT', 'Limit: Revolvers and Delayed Draws', 'PERCENTAGE', 'Revolving and delayed-draw loans as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 36, FALSE, 'NONE'),
    ('FACILITY_CONC_SMALL_EBITDA_PCT', 'Limit: Obligor EBITDA under $10m', 'PERCENTAGE', 'Loans to obligors with EBITDA under $10m as a share of eligible collateral.', 'CREDIT_FACILITY', NULL, 'Concentration limits', 37, FALSE, 'NONE'),

    -- Pledged collateral
    ('POSITION_ASSIGNED_VALUE', 'Assigned Value', 'CURRENCY', 'The agent''s assigned value of a pledged loan: the lowest of par, purchase price and the agent''s value. The advance rate applies to it.', 'POSITION', NULL, 'Facility', 40, TRUE, 'SUM'),
    ('POSITION_ADVANCE_RATE', 'Applicable Advance Rate', 'PERCENTAGE', 'The advance rate the borrowing base report applies to the loan. The facility''s rules check it against the rate schedule for the loan''s class.', 'POSITION', NULL, 'Facility', 41, TRUE, 'NONE'),
    ('COLLATERAL_EBITDA', 'Obligor EBITDA (Facility)', 'CURRENCY', 'The obligor''s EBITDA as the borrowing base report states it, under the facility''s definition.', 'POSITION', NULL, 'Facility', 42, TRUE, 'NONE'),
    ('COLLATERAL_SENIOR_LEVERAGE', 'First Lien Leverage (Facility)', 'DECIMAL', 'Senior debt through the loan over obligor EBITDA, as the borrowing base report states it.', 'POSITION', NULL, 'Facility', 43, TRUE, 'NONE'),
    ('COLLATERAL_TOTAL_LEVERAGE', 'Total Leverage (Facility)', 'DECIMAL', 'Total debt over obligor EBITDA, as the borrowing base report states it.', 'POSITION', NULL, 'Facility', 44, TRUE, 'NONE'),
    ('POSITION_REVALUATION_EVENT', 'Revaluation Event', 'STRING', 'Why the agent may revalue the loan: payment default, material modification, EBITDA decline or leverage increase. Blank when none.', 'POSITION', NULL, 'Facility', 45, TRUE, 'NONE'),
    ('IS_RECURRING_REVENUE', 'Recurring Revenue Loan', 'BOOLEAN', 'True for a loan sized on recurring revenue rather than EBITDA.', 'SECURITY', NULL, 'Terms', 60, FALSE, 'NONE'),

    -- Facility draws and repayments
    ('FACDRAW_DATE', 'Value Date', 'DATE', 'Date the money moves.', 'FACILITY_DRAW', NULL, 'Movement', 1, FALSE, 'NONE'),
    ('FACDRAW_KIND', 'Kind', 'REFERENCE_LIST', 'Draw, repayment, interest or fee.', 'FACILITY_DRAW', 'FACILITY_DRAW_KIND', 'Movement', 2, FALSE, 'NONE'),
    ('FACDRAW_AMOUNT', 'Amount', 'CURRENCY', 'Always positive; the kind says which way it moves.', 'FACILITY_DRAW', NULL, 'Movement', 3, FALSE, 'SUM'),
    ('FACDRAW_STATUS', 'Status', 'REFERENCE_LIST', 'Proposed, noticed to the agent, or settled.', 'FACILITY_DRAW', 'FACILITY_DRAW_STATUS', 'Movement', 4, FALSE, 'NONE'),
    ('FACDRAW_PURPOSE', 'Purpose', 'STRING', 'What the draw funds or why the repayment is made.', 'FACILITY_DRAW', NULL, 'Movement', 5, FALSE, 'NONE'),

    -- Borrowing base certificates
    ('BBCERT_PERIOD_END', 'Period End', 'DATE', 'The month end the certificate reports.', 'BB_CERTIFICATE', NULL, 'Certificate', 1, FALSE, 'NONE'),
    ('BBCERT_DUE_DATE', 'Due Date', 'DATE', 'Date the certificate is due to the agent.', 'BB_CERTIFICATE', NULL, 'Certificate', 2, FALSE, 'NONE'),
    ('BBCERT_SUBMITTED_DATE', 'Submitted', 'DATE', 'Date it was sent to the agent.', 'BB_CERTIFICATE', NULL, 'Certificate', 3, FALSE, 'NONE'),
    ('BBCERT_STATUS', 'Status', 'REFERENCE_LIST', 'Due, submitted, accepted or disputed.', 'BB_CERTIFICATE', 'BB_CERT_STATUS', 'Certificate', 4, FALSE, 'NONE'),
    ('BBCERT_BORROWING_BASE', 'Reported Borrowing Base', 'CURRENCY', 'The borrowing base the certificate reported.', 'BB_CERTIFICATE', NULL, 'Figures', 5, FALSE, 'NONE'),
    ('BBCERT_DRAWN', 'Reported Drawn', 'CURRENCY', 'Advances outstanding the certificate reported.', 'BB_CERTIFICATE', NULL, 'Figures', 6, FALSE, 'NONE'),
    ('BBCERT_COLLATERAL_VALUE', 'Reported Collateral Value', 'CURRENCY', 'Aggregate assigned value of eligible loans the certificate reported.', 'BB_CERTIFICATE', NULL, 'Figures', 7, FALSE, 'NONE'),

    -- Fund affiliations
    ('AFFIL_TYPE', 'Affiliation Type', 'REFERENCE_LIST', 'How the two entities are related.', 'FUND_AFFILIATION', 'FUND_AFFILIATION_TYPE', 'Affiliation', 1, FALSE, 'NONE'),
    ('AFFIL_ALLOWS_CONTRIBUTION', 'Contributions Allowed', 'BOOLEAN', 'The upper entity may contribute capital to the lower one.', 'FUND_AFFILIATION', NULL, 'Transfers', 2, FALSE, 'NONE'),
    ('AFFIL_ALLOWS_DISTRIBUTION', 'Distributions Allowed', 'BOOLEAN', 'The lower entity may distribute to the upper one.', 'FUND_AFFILIATION', NULL, 'Transfers', 3, FALSE, 'NONE'),
    ('AFFIL_ALLOWS_RETURN_OF_CAPITAL', 'Return of Capital Allowed', 'BOOLEAN', 'The lower entity may return contributed capital to the upper one.', 'FUND_AFFILIATION', NULL, 'Transfers', 4, FALSE, 'NONE'),

    -- Fund transfers
    ('XFER_KIND', 'Kind', 'REFERENCE_LIST', 'Contribution, distribution or return of capital.', 'FUND_TRANSFER', 'FUND_TRANSFER_KIND', 'Transfer', 1, FALSE, 'NONE'),
    ('XFER_AMOUNT', 'Amount', 'CURRENCY', 'Always positive. It leaves the sending entity and arrives at the receiving one.', 'FUND_TRANSFER', NULL, 'Transfer', 2, FALSE, 'SUM'),
    ('XFER_VALUE_DATE', 'Value Date', 'DATE', 'Date the cash moves.', 'FUND_TRANSFER', NULL, 'Transfer', 3, FALSE, 'NONE'),
    ('XFER_STATUS', 'Status', 'REFERENCE_LIST', 'Proposed, instructed, settled or cancelled.', 'FUND_TRANSFER', 'FUND_TRANSFER_STATUS', 'Transfer', 4, FALSE, 'NONE'),
    ('XFER_REASON', 'Reason', 'STRING', 'Why the cash moves, such as the shortfall it covers.', 'FUND_TRANSFER', NULL, 'Transfer', 5, FALSE, 'NONE'),

    -- Payments
    ('PAYMENT_REFERENCE', 'Reference', 'STRING', 'The bank or treasury system''s reference for the payment.', 'PAYMENT', NULL, 'Payment', 1, FALSE, 'NONE'),
    ('PAYMENT_KIND', 'Kind', 'REFERENCE_LIST', 'What the payment is for.', 'PAYMENT', 'PAYMENT_KIND', 'Payment', 2, FALSE, 'NONE'),
    ('PAYMENT_AMOUNT', 'Amount', 'CURRENCY', 'Always positive: money leaving the account.', 'PAYMENT', NULL, 'Payment', 3, FALSE, 'SUM'),
    ('PAYMENT_CURRENCY', 'Currency', 'STRING', 'Currency of the payment.', 'PAYMENT', NULL, 'Payment', 4, FALSE, 'NONE'),
    ('PAYMENT_VALUE_DATE', 'Value Date', 'DATE', 'Date the payment is to settle.', 'PAYMENT', NULL, 'Payment', 5, FALSE, 'NONE'),
    ('PAYMENT_CUTOFF', 'Cut-off', 'STRING', 'Time the bank must have the instruction by on the value date, such as 14:00 ET.', 'PAYMENT', NULL, 'Payment', 6, FALSE, 'NONE'),
    ('PAYMENT_BANK_STATUS', 'Status', 'REFERENCE_LIST', 'Where the payment stands at the bank.', 'PAYMENT', 'PAYMENT_BANK_STATUS', 'Payment', 7, FALSE, 'NONE'),
    ('PAYMENT_STATUS_AT', 'Status Time', 'STRING', 'When the bank last reported the status.', 'PAYMENT', NULL, 'Payment', 8, FALSE, 'NONE'),
    ('PAYMENT_BENEFICIARY', 'Beneficiary', 'STRING', 'Who is paid.', 'PAYMENT', NULL, 'Payment', 9, FALSE, 'NONE'),
    ('PAYMENT_FAILURE_REASON', 'Failure Reason', 'STRING', 'Why a failed or returned payment did not settle.', 'PAYMENT', NULL, 'Payment', 10, FALSE, 'NONE')
) AS v(code, name, dtype, descr, dom, list, section, grp, tv, agg)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_time_varying = EXCLUDED.is_time_varying,
    time_dimension = EXCLUDED.time_dimension,
    aggregation_type = EXCLUDED.aggregation_type
-- A field of the same code on another record type is someone else's: never move it.
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

-- The stored borrowing base is now the lender's figure. Ours is worked out from the facility's rules.
UPDATE metadata_register.attribute_register
SET attribute_name = 'Reported Borrowing Base',
    description = 'Borrowing base the lender last reported. Where loans are pledged to the facility, the platform works out its own from the facility''s rules and shows both.'
WHERE attribute_code = 'FACILITY_BORROWING_BASE';

-- A pro forma buy writes its par as the assigned value too: an agent values a new loan at par
-- until it says otherwise, so a facility's tests can score a hypothetical pledge.
UPDATE metadata_register.attribute_register
SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"proforma_amount": true}'::jsonb
WHERE attribute_code = 'POSITION_ASSIGNED_VALUE';

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('FACILITY_DRAW_STANDARD', 'Standard Facility Draw', 'FACILITY_DRAW', 'One movement on a credit facility'),
    ('BB_CERTIFICATE_STANDARD', 'Standard Borrowing Base Certificate', 'BB_CERTIFICATE', 'One period''s borrowing base report'),
    ('FUND_AFFILIATION_STANDARD', 'Standard Fund Affiliation', 'FUND_AFFILIATION', 'Two affiliated fund entities'),
    ('FUND_TRANSFER_STANDARD', 'Standard Fund Transfer', 'FUND_TRANSFER', 'One equity transfer between affiliated fund entities'),
    ('PAYMENT_STANDARD', 'Standard Payment', 'PAYMENT', 'One outgoing payment')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code IN (
     'BANK_ACCOUNT_STANDARD', 'FUND_STANDARD', 'CREDIT_FACILITY_STANDARD', 'POSITION_STANDARD', 'SECURITY_STANDARD',
     'FACILITY_DRAW_STANDARD', 'BB_CERTIFICATE_STANDARD', 'FUND_AFFILIATION_STANDARD', 'FUND_TRANSFER_STANDARD', 'PAYMENT_STANDARD'
 )
WHERE a.attribute_code IN (
    'BANK_ACCOUNT_PURPOSE', 'BANK_IS_RESTRICTED', 'BANK_LEDGER_BALANCE', 'BANK_AVAILABLE_BALANCE', 'BANK_BALANCE_DATE',
    'FUND_MIN_CASH_BUFFER',
    'FACILITY_TYPE', 'FACILITY_LENDER', 'FACILITY_BENCHMARK', 'FACILITY_SPREAD_BPS', 'FACILITY_UNUSED_FEE_BPS',
    'FACILITY_UNUSED_FEE_STEP_BPS', 'FACILITY_UNUSED_FEE_STEP_PCT', 'FACILITY_MIN_UTILIZATION_PCT', 'FACILITY_RAMP_END',
    'FACILITY_REINVESTMENT_END', 'FACILITY_CURE_DAYS', 'FACILITY_REPORT_DAYS',
    'FACILITY_CONC_SECOND_LIEN_PCT', 'FACILITY_CONC_LAST_OUT_PCT', 'FACILITY_CONC_RECURRING_PCT', 'FACILITY_CONC_COV_LITE_PCT',
    'FACILITY_CONC_NON_US_PCT', 'FACILITY_CONC_FIXED_RATE_PCT', 'FACILITY_CONC_REVOLVER_PCT', 'FACILITY_CONC_SMALL_EBITDA_PCT',
    'FACILITY_ADV_RATE_FL_LARGE', 'FACILITY_ADV_RATE_FL_MID', 'FACILITY_ADV_RATE_FL_SMALL', 'FACILITY_ADV_RATE_LAST_OUT',
    'FACILITY_ADV_RATE_RECURRING', 'FACILITY_ADV_RATE_SECOND_LIEN', 'FACILITY_MIN_OBLIGOR_EBITDA', 'FACILITY_MAX_SENIOR_LEVERAGE',
    'FACILITY_MAX_TOTAL_LEVERAGE', 'FACILITY_MIN_EQUITY', 'FACILITY_MAX_DEBT_TO_EQUITY', 'FACILITY_MIN_PARENT_LIQUIDITY',
    'POSITION_ASSIGNED_VALUE', 'POSITION_ADVANCE_RATE', 'COLLATERAL_EBITDA', 'COLLATERAL_SENIOR_LEVERAGE', 'COLLATERAL_TOTAL_LEVERAGE',
    'POSITION_REVALUATION_EVENT', 'IS_RECURRING_REVENUE',
    'FACDRAW_DATE', 'FACDRAW_KIND', 'FACDRAW_AMOUNT', 'FACDRAW_STATUS', 'FACDRAW_PURPOSE',
    'BBCERT_PERIOD_END', 'BBCERT_DUE_DATE', 'BBCERT_SUBMITTED_DATE', 'BBCERT_STATUS', 'BBCERT_BORROWING_BASE', 'BBCERT_DRAWN', 'BBCERT_COLLATERAL_VALUE',
    'AFFIL_TYPE', 'AFFIL_ALLOWS_CONTRIBUTION', 'AFFIL_ALLOWS_DISTRIBUTION', 'AFFIL_ALLOWS_RETURN_OF_CAPITAL',
    'XFER_KIND', 'XFER_AMOUNT', 'XFER_VALUE_DATE', 'XFER_STATUS', 'XFER_REASON',
    'PAYMENT_REFERENCE', 'PAYMENT_KIND', 'PAYMENT_AMOUNT', 'PAYMENT_CURRENCY', 'PAYMENT_VALUE_DATE', 'PAYMENT_CUTOFF',
    'PAYMENT_BANK_STATUS', 'PAYMENT_STATUS_AT', 'PAYMENT_BENEFICIARY', 'PAYMENT_FAILURE_REASON'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 5. Relationships
--
-- The parent is the record that points at the other, as POSITION_FUND does.
-- coverage_from_side names the side that covers the other for responsibilities:
-- a fund covers its transfers, a facility its draws, an account its payments.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side
) VALUES
    ('POSITION_PLEDGED_FACILITY', 'Pledged to facility', 'POSITION', 'CREDIT_FACILITY', 'The credit facility the loan is pledged to as collateral', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('FACILITY_BANK_ACCOUNT', 'Account of facility', 'BANK_ACCOUNT', 'CREDIT_FACILITY', 'A collection or reserve account the facility''s lender controls', 'MANY_TO_ONE', FALSE, 'CHILD'),
    ('FACDRAW_FACILITY', 'Movement on facility', 'FACILITY_DRAW', 'CREDIT_FACILITY', 'The facility the draw, repayment, interest or fee is on', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('BBCERT_FACILITY', 'Certificate of facility', 'BB_CERTIFICATE', 'CREDIT_FACILITY', 'The facility the certificate reports on', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('AFFIL_UPPER_FUND', 'Upper entity', 'FUND_AFFILIATION', 'FUND', 'The entity above: the parent, the master or the fund behind a blocker', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('AFFIL_LOWER_FUND', 'Lower entity', 'FUND_AFFILIATION', 'FUND', 'The entity below: the subsidiary, the feeder or the blocker', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('XFER_FROM_FUND', 'Transfer from', 'FUND_TRANSFER', 'FUND', 'The entity the cash leaves', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('XFER_TO_FUND', 'Transfer to', 'FUND_TRANSFER', 'FUND', 'The entity the cash arrives at', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('XFER_AFFILIATION', 'Transfer under affiliation', 'FUND_TRANSFER', 'FUND_AFFILIATION', 'The affiliation that allows the transfer', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_ACCOUNT', 'Paid from account', 'PAYMENT', 'BANK_ACCOUNT', 'The account the payment leaves', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('PAYMENT_FUNDING_PLAN', 'Payment for funding', 'PAYMENT', 'DEAL_FUNDING_PLAN', 'The deal funding the payment settles', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_EXPECTED_DRAW', 'Payment for draw', 'PAYMENT', 'EXPECTED_DRAW', 'The delayed draw or revolver funding the payment settles', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_FACILITY_DRAW', 'Payment for facility movement', 'PAYMENT', 'FACILITY_DRAW', 'The facility repayment, interest or fee the payment settles', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_ACTIVITY', 'Payment for distribution', 'PAYMENT', 'CAPITAL_ACTIVITY', 'The distribution to investors the payment settles', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_TRANSFER', 'Payment for transfer', 'PAYMENT', 'FUND_TRANSFER', 'The transfer between affiliated funds the payment settles', 'MANY_TO_ONE', FALSE, NULL),
    ('PAYMENT_BANK_TXN', 'Settled by bank transaction', 'PAYMENT', 'BANK_TRANSACTION', 'The bank statement line the payment settled as', 'MANY_TO_ONE', FALSE, NULL)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required,
    coverage_from_side = EXCLUDED.coverage_from_side;

-- ============================================================
-- 6. The surface and its record types join the Funds & investors module
-- ============================================================

UPDATE tenancy.module_catalog
SET domain_codes = domain_codes || ARRAY(
        SELECT code FROM unnest(ARRAY['FACILITY_DRAW', 'BB_CERTIFICATE', 'FUND_AFFILIATION', 'FUND_TRANSFER', 'PAYMENT']) AS code
        WHERE NOT (code = ANY (domain_codes))
    ),
    surface_codes = CASE WHEN 'operations' = ANY (surface_codes) THEN surface_codes ELSE surface_codes || ARRAY['operations'] END,
    tool_hrefs = CASE WHEN '/s/operations' = ANY (tool_hrefs) THEN tool_hrefs ELSE tool_hrefs || ARRAY['/s/operations'] END
WHERE module_code = 'funds';

INSERT INTO tenancy.client_module_grants (client_id, kind, code)
SELECT cm.client_id, v.kind, v.code
FROM tenancy.client_modules cm
CROSS JOIN (VALUES
    ('domain', 'FACILITY_DRAW'), ('domain', 'BB_CERTIFICATE'), ('domain', 'FUND_AFFILIATION'),
    ('domain', 'FUND_TRANSFER'), ('domain', 'PAYMENT'),
    ('surface', 'operations'), ('tool', '/s/operations')
) AS v(kind, code)
WHERE cm.module_code = 'funds'
ON CONFLICT (client_id, kind, code) DO NOTHING;

NOTIFY pgrst, 'reload schema';
