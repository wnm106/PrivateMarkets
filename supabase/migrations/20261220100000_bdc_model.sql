-- BDC model: the record types, lists and fields a business development company is read from.
--
-- A BDC is a FUND whose FUND_STRUCTURE is PUBLIC_BDC. The fund page hands such a fund to the
-- BDC surface (surfaces/bdc, supabase/seed/bdc_handoff.sql), which tells its story the way the
-- BDC reports it to the street: net investment income before and after the adviser's fees, the
-- dividend and how well NII covers it, NAV per share, RIC tax status and the capital structure.
--
-- What is added:
--   FUND           the adviser's fee terms, the asset coverage minimum, the leverage target and
--                  the listing (BDC_*)
--   BDC_QUARTER    one quarter as the BDC filed it in its 10-Q or 10-K: the income statement,
--                  the balance sheet, shares, dividends declared, the portfolio, and the tax and
--                  regulatory figures (BDCQ_*). Child of the fund (BDCQ_FUND).
--   BDC_FINANCING  an instrument the BDC issued to finance itself: unsecured or convertible
--                  notes, listed baby bonds, SBA debentures, a CLO securitization or preferred
--                  stock (BDCFIN_*). Child of the fund (BDCFIN_FUND). Bank revolvers and SPV
--                  facilities stay CREDIT_FACILITY records (FACILITY_FUND), as everywhere else.
--
-- Nothing here is worked out in the database. The BDC book (packages/graphql/src/lib/bdc-book.ts)
-- works out NII, yields, coverage, asset coverage and the tax tests from these fields.
--
-- Percent convention: every PERCENTAGE field is stored as a percent (1.5 means 1.5 percent).
-- Per-share amounts are dollars per share.

-- ============================================================
-- 1. Record types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('BDC_QUARTER', 'BDC Quarter', 'One quarter of a business development company as it filed it in its 10-Q or 10-K'),
    ('BDC_FINANCING', 'BDC Financing', 'Notes, SBA debentures, a securitization or preferred stock a business development company issued to finance itself')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = NULLIF(v.parent_code, ''),
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('BDC_QUARTER', 'FUNDS', 45, 'FUND'),
    ('BDC_FINANCING', 'FUNDS', 46, 'FUND')
) AS v(domain_code, group_code, display_order, parent_code)
JOIN metadata_register.domain_groups g ON g.group_code = v.group_code
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('BDC_FINANCING_TYPE', 'BDC Financing Type', 'BDC_FINANCING', 'What kind of instrument the BDC issued'),
    ('BDC_RATE_TYPE', 'Rate Type', 'BDC_FINANCING', 'Fixed coupon or floating over a benchmark'),
    ('BDC_FEE_BASIS', 'Base Fee Basis', 'FUND', 'What the adviser''s base management fee is charged on'),
    ('BDC_DIVIDEND_FREQUENCY', 'Dividend Frequency', 'FUND', 'How often the BDC declares its regular dividend'),
    ('BDC_REPORT_FORM', 'Report Form', 'BDC_QUARTER', 'The SEC form the quarter was reported on')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('BDC_FINANCING_TYPE', 'UNSECURED_NOTE', 'Unsecured notes', 1, '["Senior unsecured notes","Unsecured bonds"]'),
    ('BDC_FINANCING_TYPE', 'CONVERTIBLE_NOTE', 'Convertible notes', 2, '["Converts"]'),
    ('BDC_FINANCING_TYPE', 'BABY_BOND', 'Listed notes (baby bonds)', 3, '["Baby bonds","Retail notes"]'),
    ('BDC_FINANCING_TYPE', 'SBA_DEBENTURE', 'SBA debentures', 4, '["SBIC debentures"]'),
    ('BDC_FINANCING_TYPE', 'SECURITIZATION', 'CLO securitization', 5, '["Debt securitization","CLO notes"]'),
    ('BDC_FINANCING_TYPE', 'TERM_LOAN', 'Term loan', 6, '[]'),
    ('BDC_FINANCING_TYPE', 'PREFERRED', 'Preferred stock', 7, '["Term preferred"]'),
    ('BDC_RATE_TYPE', 'FIXED', 'Fixed', 1, '[]'),
    ('BDC_RATE_TYPE', 'FLOATING', 'Floating', 2, '[]'),
    ('BDC_FEE_BASIS', 'GROSS_ASSETS', 'Average gross assets', 1, '["Total assets"]'),
    ('BDC_FEE_BASIS', 'GROSS_ASSETS_EX_CASH', 'Average gross assets less cash', 2, '["Gross assets excluding cash"]'),
    ('BDC_FEE_BASIS', 'NET_ASSETS', 'Average net assets', 3, '["NAV"]'),
    ('BDC_DIVIDEND_FREQUENCY', 'QUARTERLY', 'Quarterly', 1, '[]'),
    ('BDC_DIVIDEND_FREQUENCY', 'MONTHLY', 'Monthly', 2, '[]'),
    ('BDC_REPORT_FORM', 'FORM_10Q', '10-Q', 1, '["Quarterly report"]'),
    ('BDC_REPORT_FORM', 'FORM_10K', '10-K', 2, '["Annual report"]')
) AS v(list_code, code, label, ord, syn) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 3. Fields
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
    -- The fund: listing, adviser terms, limits
    ('BDC_TICKER', 'Ticker', 'STRING', 'Exchange ticker of the BDC''s common stock. Blank for a non-traded BDC.', 'FUND', NULL, 'BDC', 1, FALSE, 'NONE'),
    ('BDC_EXCHANGE', 'Exchange', 'STRING', 'Exchange the common stock is listed on.', 'FUND', NULL, 'BDC', 2, FALSE, 'NONE'),
    ('BDC_ADVISER', 'Investment Adviser', 'STRING', 'The external adviser paid the base management and incentive fees.', 'FUND', NULL, 'BDC', 3, FALSE, 'NONE'),
    ('BDC_ELECTION_DATE', 'BDC Election Date', 'DATE', 'Date the fund elected to be regulated as a business development company under the 1940 Act.', 'FUND', NULL, 'BDC', 4, FALSE, 'NONE'),
    ('BDC_RIC_ELECTION_DATE', 'RIC Election Date', 'DATE', 'First day of the tax year the fund elected to be taxed as a regulated investment company under Subchapter M.', 'FUND', NULL, 'BDC', 5, FALSE, 'NONE'),
    ('BDC_TAX_YEAR_END_MONTH', 'Tax Year End Month', 'INTEGER', 'Month (1 to 12) the fund''s tax year ends. 12 for a calendar tax year.', 'FUND', NULL, 'BDC', 6, FALSE, 'NONE'),
    ('BDC_BASE_FEE_PCT', 'Base Management Fee', 'PERCENTAGE', 'Annual base management fee rate, percent of the fee basis.', 'FUND', NULL, 'BDC fees', 10, TRUE, 'NONE'),
    ('BDC_BASE_FEE_BASIS', 'Base Fee Basis', 'REFERENCE_LIST', 'What the base fee is charged on: average gross assets, with or without cash, or average net assets, over the quarter''s opening and closing balance sheets.', 'FUND', 'BDC_FEE_BASIS', 'BDC fees', 11, FALSE, 'NONE'),
    ('BDC_HURDLE_QTR_PCT', 'Incentive Fee Hurdle (quarterly)', 'PERCENTAGE', 'Quarterly return on beginning net assets that pre-incentive fee NII must pass before an income incentive fee is earned.', 'FUND', NULL, 'BDC fees', 12, TRUE, 'NONE'),
    ('BDC_INCENTIVE_INCOME_PCT', 'Income Incentive Fee Rate', 'PERCENTAGE', 'Share of pre-incentive fee NII the adviser earns above the catch-up. With a full catch-up the catch-up ends at the hurdle divided by one less this rate.', 'FUND', NULL, 'BDC fees', 13, TRUE, 'NONE'),
    ('BDC_INCENTIVE_CG_PCT', 'Capital Gains Incentive Fee Rate', 'PERCENTAGE', 'Share of cumulative realized capital gains, net of realized losses and unrealized depreciation, the adviser earns, paid yearly.', 'FUND', NULL, 'BDC fees', 14, TRUE, 'NONE'),
    ('BDC_MIN_ASSET_COVERAGE_PCT', 'Minimum Asset Coverage', 'PERCENTAGE', 'Asset coverage the 1940 Act requires after any borrowing: 200 percent, or 150 percent where the board or shareholders approved the lower limit.', 'FUND', NULL, 'BDC leverage', 20, TRUE, 'NONE'),
    ('BDC_TARGET_DE_LOW', 'Target Debt to Equity (low)', 'DECIMAL', 'Bottom of the leverage range the BDC tells the street it runs at, debt over net assets.', 'FUND', NULL, 'BDC leverage', 21, TRUE, 'NONE'),
    ('BDC_TARGET_DE_HIGH', 'Target Debt to Equity (high)', 'DECIMAL', 'Top of the leverage range the BDC tells the street it runs at, debt over net assets.', 'FUND', NULL, 'BDC leverage', 22, TRUE, 'NONE'),
    ('BDC_DIVIDEND_FREQUENCY', 'Dividend Frequency', 'REFERENCE_LIST', 'How often the regular dividend is declared.', 'FUND', 'BDC_DIVIDEND_FREQUENCY', 'BDC', 7, FALSE, 'NONE'),

    -- One filed quarter: what it is
    ('BDCQ_PERIOD_END', 'Quarter End', 'DATE', 'Last day of the quarter reported.', 'BDC_QUARTER', NULL, 'Report', 1, FALSE, 'NONE'),
    ('BDCQ_FILED_DATE', 'Filed', 'DATE', 'Date the 10-Q or 10-K was filed with the SEC.', 'BDC_QUARTER', NULL, 'Report', 2, FALSE, 'NONE'),
    ('BDCQ_FORM', 'Form', 'REFERENCE_LIST', '10-Q for the first three quarters, 10-K for the fiscal year end.', 'BDC_QUARTER', 'BDC_REPORT_FORM', 'Report', 3, FALSE, 'NONE'),
    -- Investment income
    ('BDCQ_INTEREST_INCOME', 'Interest Income', 'CURRENCY', 'Cash interest earned on debt investments in the quarter, including accreted discount.', 'BDC_QUARTER', NULL, 'Investment income', 10, FALSE, 'SUM'),
    ('BDCQ_PIK_INCOME', 'PIK Income', 'CURRENCY', 'Interest paid in kind: added to principal rather than paid in cash.', 'BDC_QUARTER', NULL, 'Investment income', 11, FALSE, 'SUM'),
    ('BDCQ_DIVIDEND_INCOME', 'Dividend Income', 'CURRENCY', 'Dividends received on equity investments.', 'BDC_QUARTER', NULL, 'Investment income', 12, FALSE, 'SUM'),
    ('BDCQ_FEE_INCOME', 'Fee Income', 'CURRENCY', 'Amendment, prepayment, structuring and other fees earned.', 'BDC_QUARTER', NULL, 'Investment income', 13, FALSE, 'SUM'),
    -- Expenses
    ('BDCQ_INTEREST_EXPENSE', 'Interest Expense', 'CURRENCY', 'Interest and financing costs on every borrowing and preferred stock, with amortized issuance costs.', 'BDC_QUARTER', NULL, 'Expenses', 20, FALSE, 'SUM'),
    ('BDCQ_BASE_MGMT_FEE', 'Base Management Fee', 'CURRENCY', 'Base management fee charged by the adviser for the quarter, before any waiver.', 'BDC_QUARTER', NULL, 'Expenses', 21, FALSE, 'SUM'),
    ('BDCQ_INCENTIVE_FEE', 'Income Incentive Fee', 'CURRENCY', 'Incentive fee on income charged by the adviser for the quarter, before any waiver.', 'BDC_QUARTER', NULL, 'Expenses', 22, FALSE, 'SUM'),
    ('BDCQ_FEE_WAIVER', 'Fees Waived', 'CURRENCY', 'Management or incentive fees the adviser waived for the quarter. Positive; it reduces expenses.', 'BDC_QUARTER', NULL, 'Expenses', 23, FALSE, 'SUM'),
    ('BDCQ_ADMIN_EXPENSE', 'Administration Expense', 'CURRENCY', 'Administrator and professional fees.', 'BDC_QUARTER', NULL, 'Expenses', 24, FALSE, 'SUM'),
    ('BDCQ_OTHER_EXPENSE', 'Other Expenses', 'CURRENCY', 'Directors, insurance, listing and other operating expenses.', 'BDC_QUARTER', NULL, 'Expenses', 25, FALSE, 'SUM'),
    ('BDCQ_TAX_EXPENSE', 'Income and Excise Taxes', 'CURRENCY', 'Federal excise tax on undistributed income and any income tax of taxable subsidiaries.', 'BDC_QUARTER', NULL, 'Expenses', 26, FALSE, 'SUM'),
    -- Gains
    ('BDCQ_REALIZED_GAIN', 'Net Realized Gain (Loss)', 'CURRENCY', 'Net realized gain on investments, negative for a loss.', 'BDC_QUARTER', NULL, 'Gains', 30, FALSE, 'SUM'),
    ('BDCQ_UNREALIZED_CHANGE', 'Net Change in Unrealized Appreciation', 'CURRENCY', 'Net change in unrealized appreciation (depreciation) on investments, negative for depreciation.', 'BDC_QUARTER', NULL, 'Gains', 31, FALSE, 'SUM'),
    ('BDCQ_CG_INCENTIVE_FEE', 'Capital Gains Incentive Fee Accrual', 'CURRENCY', 'Change in the accrued capital gains incentive fee for the quarter. Negative for a reversal.', 'BDC_QUARTER', NULL, 'Gains', 32, FALSE, 'SUM'),
    -- Balance sheet at quarter end
    ('BDCQ_TOTAL_ASSETS', 'Total Assets', 'CURRENCY', 'Total assets at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 40, FALSE, 'NONE'),
    ('BDCQ_INVESTMENTS_FV', 'Investments at Fair Value', 'CURRENCY', 'Investments at fair value at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 41, FALSE, 'NONE'),
    ('BDCQ_INVESTMENTS_COST', 'Investments at Cost', 'CURRENCY', 'Investments at amortized cost at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 42, FALSE, 'NONE'),
    ('BDCQ_CASH', 'Cash and Equivalents', 'CURRENCY', 'Cash, restricted cash and cash equivalents at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 43, FALSE, 'NONE'),
    ('BDCQ_NET_ASSETS', 'Net Assets', 'CURRENCY', 'Net assets attributable to common stock at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 44, FALSE, 'NONE'),
    ('BDCQ_DEBT_OUTSTANDING', 'Debt Outstanding', 'CURRENCY', 'Principal of every borrowing outstanding at quarter end, SBA debentures included.', 'BDC_QUARTER', NULL, 'Balance sheet', 45, FALSE, 'NONE'),
    ('BDCQ_SBA_DEBT', 'SBA Debentures Outstanding', 'CURRENCY', 'Principal of SBA debentures at quarter end. Under SEC exemptive relief they are left out of asset coverage.', 'BDC_QUARTER', NULL, 'Balance sheet', 46, FALSE, 'NONE'),
    ('BDCQ_PREFERRED', 'Preferred Stock', 'CURRENCY', 'Liquidation preference of preferred stock outstanding at quarter end.', 'BDC_QUARTER', NULL, 'Balance sheet', 47, FALSE, 'NONE'),
    -- Shares and the stock
    ('BDCQ_SHARES_OUTSTANDING', 'Shares Outstanding', 'DECIMAL', 'Common shares outstanding at quarter end.', 'BDC_QUARTER', NULL, 'Shares', 50, FALSE, 'NONE'),
    ('BDCQ_WEIGHTED_SHARES', 'Weighted Average Shares', 'DECIMAL', 'Weighted average common shares outstanding in the quarter, the per-share denominator for NII and earnings.', 'BDC_QUARTER', NULL, 'Shares', 51, FALSE, 'NONE'),
    ('BDCQ_SHARE_PRICE', 'Share Price', 'DECIMAL', 'Closing price of the common stock on the last trading day of the quarter.', 'BDC_QUARTER', NULL, 'Shares', 52, FALSE, 'NONE'),
    ('BDCQ_SHARES_ISSUED', 'Shares Issued', 'DECIMAL', 'Common shares issued in the quarter, through offerings, the at-the-market program or the dividend reinvestment plan.', 'BDC_QUARTER', NULL, 'Shares', 53, FALSE, 'SUM'),
    ('BDCQ_ISSUE_PROCEEDS', 'Issuance Proceeds', 'CURRENCY', 'Net proceeds of shares issued in the quarter.', 'BDC_QUARTER', NULL, 'Shares', 54, FALSE, 'SUM'),
    ('BDCQ_SHARES_REPURCHASED', 'Shares Repurchased', 'DECIMAL', 'Common shares bought back in the quarter.', 'BDC_QUARTER', NULL, 'Shares', 55, FALSE, 'SUM'),
    ('BDCQ_REPURCHASE_COST', 'Repurchase Cost', 'CURRENCY', 'Cost of shares bought back in the quarter.', 'BDC_QUARTER', NULL, 'Shares', 56, FALSE, 'SUM'),
    -- Dividends declared for the quarter
    ('BDCQ_DIV_BASE_PS', 'Base Dividend per Share', 'DECIMAL', 'Regular dividend declared for the quarter, dollars per share. Monthly dividends are added up.', 'BDC_QUARTER', NULL, 'Dividends', 60, FALSE, 'NONE'),
    ('BDCQ_DIV_SUPPLEMENTAL_PS', 'Supplemental Dividend per Share', 'DECIMAL', 'Variable supplemental dividend declared for the quarter, dollars per share, usually a share of NII above the base dividend.', 'BDC_QUARTER', NULL, 'Dividends', 61, FALSE, 'NONE'),
    ('BDCQ_DIV_SPECIAL_PS', 'Special Dividend per Share', 'DECIMAL', 'One-off special dividend declared in the quarter, dollars per share, often to pay out spillover income.', 'BDC_QUARTER', NULL, 'Dividends', 62, FALSE, 'NONE'),
    -- The portfolio
    ('BDCQ_PORTFOLIO_COMPANIES', 'Portfolio Companies', 'INTEGER', 'Number of portfolio companies at quarter end.', 'BDC_QUARTER', NULL, 'Portfolio', 70, FALSE, 'NONE'),
    ('BDCQ_DEBT_YIELD_COST_PCT', 'Yield on Debt Investments at Cost', 'PERCENTAGE', 'Weighted average annual yield on debt and income-producing investments at amortized cost, as the BDC reports it.', 'BDC_QUARTER', NULL, 'Portfolio', 71, FALSE, 'NONE'),
    ('BDCQ_FIRST_LIEN_PCT', 'First Lien Share', 'PERCENTAGE', 'First lien senior secured investments as a share of the portfolio at fair value.', 'BDC_QUARTER', NULL, 'Portfolio', 72, FALSE, 'NONE'),
    ('BDCQ_FLOATING_RATE_PCT', 'Floating Rate Share', 'PERCENTAGE', 'Debt investments bearing a floating rate, as a share of debt investments at fair value.', 'BDC_QUARTER', NULL, 'Portfolio', 73, FALSE, 'NONE'),
    ('BDCQ_NON_ACCRUAL_COST', 'Non-Accruals at Cost', 'CURRENCY', 'Amortized cost of investments on non-accrual at quarter end.', 'BDC_QUARTER', NULL, 'Portfolio', 74, FALSE, 'NONE'),
    ('BDCQ_NON_ACCRUAL_FV', 'Non-Accruals at Fair Value', 'CURRENCY', 'Fair value of investments on non-accrual at quarter end.', 'BDC_QUARTER', NULL, 'Portfolio', 75, FALSE, 'NONE'),
    ('BDCQ_NEW_COMMITMENTS', 'New Commitments', 'CURRENCY', 'New investment commitments made in the quarter.', 'BDC_QUARTER', NULL, 'Portfolio', 76, FALSE, 'SUM'),
    ('BDCQ_FUNDINGS', 'Fundings', 'CURRENCY', 'Investments funded in the quarter.', 'BDC_QUARTER', NULL, 'Portfolio', 77, FALSE, 'SUM'),
    ('BDCQ_REPAYMENTS', 'Sales and Repayments', 'CURRENCY', 'Principal repaid and investments sold in the quarter.', 'BDC_QUARTER', NULL, 'Portfolio', 78, FALSE, 'SUM'),
    -- Tax and regulation
    ('BDCQ_TAXABLE_INCOME', 'Estimated Taxable Income', 'CURRENCY', 'Investment company taxable income for the quarter as estimated by the BDC: ordinary income and net short-term gains less deductible expenses.', 'BDC_QUARTER', NULL, 'Tax', 80, FALSE, 'SUM'),
    ('BDCQ_CAP_GAIN_NET_INCOME', 'Net Capital Gain Income', 'CURRENCY', 'Net long-term capital gain for the quarter for tax.', 'BDC_QUARTER', NULL, 'Tax', 81, FALSE, 'SUM'),
    ('BDCQ_SPILLOVER', 'Undistributed Taxable Income', 'CURRENCY', 'Taxable income earned and not yet paid out at quarter end (spillover), which may be paid in the next tax year.', 'BDC_QUARTER', NULL, 'Tax', 82, FALSE, 'NONE'),
    ('BDCQ_CHAR_ORDINARY_PCT', 'Distributions: Ordinary Income', 'PERCENTAGE', 'Estimated share of the tax year''s distributions taxed as ordinary income (non-qualified).', 'BDC_QUARTER', NULL, 'Tax', 83, FALSE, 'NONE'),
    ('BDCQ_CHAR_QUALIFIED_PCT', 'Distributions: Qualified Dividends', 'PERCENTAGE', 'Estimated share of the tax year''s distributions that are qualified dividend income.', 'BDC_QUARTER', NULL, 'Tax', 84, FALSE, 'NONE'),
    ('BDCQ_CHAR_CAPGAIN_PCT', 'Distributions: Capital Gain', 'PERCENTAGE', 'Estimated share of the tax year''s distributions that are long-term capital gain dividends.', 'BDC_QUARTER', NULL, 'Tax', 85, FALSE, 'NONE'),
    ('BDCQ_CHAR_ROC_PCT', 'Distributions: Return of Capital', 'PERCENTAGE', 'Estimated share of the tax year''s distributions that are a return of capital.', 'BDC_QUARTER', NULL, 'Tax', 86, FALSE, 'NONE'),
    ('BDCQ_QUALIFYING_ASSETS_PCT', 'Qualifying Assets', 'PERCENTAGE', 'Qualifying assets under section 55(a) of the 1940 Act as a share of total assets. A BDC may buy a non-qualifying asset only while this is at least 70 percent.', 'BDC_QUARTER', NULL, 'Regulation', 90, FALSE, 'NONE'),
    ('BDCQ_RIC_GOOD_INCOME_PCT', 'RIC Qualifying Income', 'PERCENTAGE', 'Gross income from dividends, interest, gains and other qualifying sources as a share of gross income for the tax year to date. A RIC needs at least 90 percent.', 'BDC_QUARTER', NULL, 'Regulation', 91, FALSE, 'NONE'),
    ('BDCQ_RIC_DIVERSIFIED_PCT', 'RIC 50% Basket', 'PERCENTAGE', 'Share of total assets in cash, government securities, other RICs and issuers each under 5 percent of assets and 10 percent of their voting stock. A RIC needs at least 50 percent at each quarter end.', 'BDC_QUARTER', NULL, 'Regulation', 92, FALSE, 'NONE'),
    ('BDCQ_RIC_LARGEST_ISSUER_PCT', 'RIC Largest Issuer', 'PERCENTAGE', 'The largest single issuer (other than government securities and other RICs) as a share of total assets. A RIC may hold at most 25 percent in one issuer at each quarter end.', 'BDC_QUARTER', NULL, 'Regulation', 93, FALSE, 'NONE'),

    -- An issued instrument
    ('BDCFIN_TYPE', 'Financing Type', 'REFERENCE_LIST', 'What kind of instrument it is.', 'BDC_FINANCING', 'BDC_FINANCING_TYPE', 'Terms', 1, FALSE, 'NONE'),
    ('BDCFIN_SECURED', 'Secured', 'BOOLEAN', 'True when the instrument is secured by the BDC''s assets.', 'BDC_FINANCING', NULL, 'Terms', 2, FALSE, 'NONE'),
    ('BDCFIN_IN_ASSET_COVERAGE', 'Counts in Asset Coverage', 'BOOLEAN', 'False for SBA debentures, which SEC exemptive relief leaves out of the 1940 Act asset coverage test. True for every other borrowing and for preferred stock.', 'BDC_FINANCING', NULL, 'Terms', 3, FALSE, 'NONE'),
    ('BDCFIN_HOLDER', 'Holder or Agent', 'STRING', 'Trustee, agent or holder of the instrument.', 'BDC_FINANCING', NULL, 'Terms', 4, FALSE, 'NONE'),
    ('BDCFIN_COMMITMENT', 'Amount Issued', 'CURRENCY', 'Principal or liquidation preference issued, or committed for a facility.', 'BDC_FINANCING', NULL, 'Terms', 5, FALSE, 'SUM'),
    ('BDCFIN_OUTSTANDING', 'Outstanding', 'CURRENCY', 'Principal or liquidation preference outstanding.', 'BDC_FINANCING', NULL, 'Terms', 6, TRUE, 'SUM'),
    ('BDCFIN_RATE_TYPE', 'Rate Type', 'REFERENCE_LIST', 'Fixed coupon or floating over a benchmark.', 'BDC_FINANCING', 'BDC_RATE_TYPE', 'Pricing', 10, FALSE, 'NONE'),
    ('BDCFIN_COUPON_PCT', 'Coupon', 'PERCENTAGE', 'Annual coupon or dividend rate of a fixed-rate instrument.', 'BDC_FINANCING', NULL, 'Pricing', 11, FALSE, 'NONE'),
    ('BDCFIN_BENCHMARK', 'Benchmark', 'STRING', 'Benchmark a floating-rate instrument pays over, such as three-month Term SOFR.', 'BDC_FINANCING', NULL, 'Pricing', 12, FALSE, 'NONE'),
    ('BDCFIN_SPREAD_BPS', 'Spread (bps)', 'DECIMAL', 'Spread over the benchmark of a floating-rate instrument, basis points.', 'BDC_FINANCING', NULL, 'Pricing', 13, FALSE, 'NONE'),
    ('BDCFIN_ISSUE_DATE', 'Issued', 'DATE', 'Date the instrument was issued.', 'BDC_FINANCING', NULL, 'Dates', 20, FALSE, 'NONE'),
    ('BDCFIN_MATURITY', 'Maturity', 'DATE', 'Date the principal is due, or the mandatory redemption date of term preferred stock.', 'BDC_FINANCING', NULL, 'Dates', 21, FALSE, 'NONE'),
    ('BDCFIN_RATING', 'Rating', 'STRING', 'Agency rating of the instrument, such as Baa3 / BBB-.', 'BDC_FINANCING', NULL, 'Terms', 7, FALSE, 'NONE')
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

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('BDC_QUARTER_STANDARD', 'Standard BDC Quarter', 'BDC_QUARTER', 'One quarter as the BDC filed it'),
    ('BDC_FINANCING_STANDARD', 'Standard BDC Financing', 'BDC_FINANCING', 'One instrument the BDC issued')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code IN ('FUND_STANDARD', 'BDC_QUARTER_STANDARD', 'BDC_FINANCING_STANDARD')
WHERE a.attribute_code LIKE 'BDC\_%' OR a.attribute_code LIKE 'BDCQ\_%' OR a.attribute_code LIKE 'BDCFIN\_%'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 5. Relationships. The quarter and the instrument point at their fund, as POSITION_FUND does.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side
) VALUES
    ('BDCQ_FUND', 'Quarter of BDC', 'BDC_QUARTER', 'FUND', 'The BDC the quarter was reported by', 'MANY_TO_ONE', TRUE, 'CHILD'),
    ('BDCFIN_FUND', 'Issued by BDC', 'BDC_FINANCING', 'FUND', 'The BDC that issued the instrument', 'MANY_TO_ONE', TRUE, 'CHILD')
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
        SELECT code FROM unnest(ARRAY['BDC_QUARTER', 'BDC_FINANCING']) AS code
        WHERE NOT (code = ANY (domain_codes))
    ),
    surface_codes = CASE WHEN 'bdc' = ANY (surface_codes) THEN surface_codes ELSE surface_codes || ARRAY['bdc'] END
WHERE module_code = 'funds';

NOTIFY pgrst, 'reload schema';
