-- Operations hub sample: a financing vehicle under Halyard Senior Credit Fund II, its
-- leverage facility on standard direct lending terms, the loans pledged to it, the
-- facility's rules, and the bank, payment and transfer records the hub reads.
-- Safe to run again. It lands in the client that holds HSCF2-FUND.
--
-- The vehicle
--   HSCF2-SPV        Halyard SCF II Funding I LLC, a FUND under HSCF2-FUND (FUND_PARENT).
--                    It holds the pledged loans (POSITION_FUND) and borrows on the facility.
--   HSCF2-AFFIL-SPV  The affiliation: HSCF2-FUND above, the vehicle below. Contributions go
--                    down; distributions and returns of capital go up.
--
-- The facility (HSCF2-SPV-FAC), a standard senior secured revolver to a financing vehicle
--   $300m commitment, Term SOFR + 2.50%, unused fee 0.50% (0.25% above 75% use), minimum use
--   75% after the ramp-up, 3-year reinvestment period, 2 business days to cure a deficiency,
--   monthly report 20 days after month end.
--   Advance rates: first lien EBITDA $25m+ 70%, $10-25m 65%, under $10m 55%; last-out 50%;
--   recurring revenue 45%; second lien 30%.
--   Eligible: USD, approved country, senior secured / last-out / second lien, not DIP, not
--   on non-accrual, obligor EBITDA at least $5m, first lien leverage at most 5.5x, total at
--   most 7.0x. Concentration limits on eligible collateral: second lien 10%, last-out 15%,
--   recurring revenue 10%, covenant-lite 25%, non-US 10%, fixed rate 10%, revolvers and
--   delayed draws 10%, EBITDA under $10m 20%; largest obligor 10%, next two 7.5%, others 5%;
--   largest industry 20%, second 15%, others 12%.
--
-- The 36 pledged loans are built so the tests have something to show: four are not
-- eligible (one on non-accrual, one in euros, one under the EBITDA minimum, one over the
-- leverage limit), second lien sits above its 10% limit, and one loan is advanced at 70%
-- where the schedule allows 65%.
--
-- The facility's rules (family FACILITY) anchor on CREDIT_FACILITY and score every
-- asset-based facility (ANCHOR: FACILITY_TYPE = ASSET_BASED). Each reads its limits from
-- the facility's own attributes or rule_thresholds rows, so another facility changes only
-- data. The Operations hub reads their stored results; the page scores them when none are
-- stored for the As Of date.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_fac uuid;
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND';
    SELECT id INTO v_src
    FROM entity_instances.source_registry
    WHERE source_code IN ('INTERNAL', 'MANUAL')
    ORDER BY CASE source_code WHEN 'INTERNAL' THEN 0 ELSE 1 END
    LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE NOTICE 'Skipping the operations hub sample: client % source %', v_client, v_src;
        RETURN;
    END IF;

    -- ---------- the pledged loans ----------
    -- n, borrower, industry, country, loan type, recurring revenue, cov-lite, fixed, revolver,
    -- delayed draw, spread (bps), maturity, par ($m), price, unfunded ($m), obligor EBITDA ($m),
    -- first lien leverage, total leverage, non-accrual, applied advance rate, revaluation event, currency
    CREATE TEMP TABLE t_loan (
        n int, borrower text, industry text, country text, loan_type text, rr boolean, cov_lite boolean,
        fixed boolean, revolver boolean, ddtl boolean, spread numeric, maturity date, par_m numeric, price numeric,
        unfunded_m numeric, ebitda_m numeric, senior_lev numeric, total_lev numeric, non_accrual boolean,
        rate numeric, reval text, ccy text) ON COMMIT DROP;
    INSERT INTO t_loan VALUES
        (1, 'Arcadia Software Holdings', 'HIGH_TECH', 'US', 'SENIOR_SECURED', FALSE, TRUE, FALSE, FALSE, FALSE, 525, '2031-06-30', 42, 99.5, 0, 62, 4.8, 5.6, FALSE, 70, NULL, 'USD'),
        (2, 'Bramble Health Partners', 'HEALTHCARE_PHARMACEUTICALS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 550, '2030-09-30', 18, 100.0, 0, 38, 4.5, 5.2, FALSE, 70, NULL, 'USD'),
        (3, 'Cobalt Logistics Group', 'TRANSPORTATION_CARGO', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 575, '2030-12-31', 16, 99.0, 0, 27, 4.9, 5.4, FALSE, 70, NULL, 'USD'),
        (4, 'Delta Ridge Dental Partners', 'HEALTHCARE_PHARMACEUTICALS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 600, '2030-03-31', 14, 99.5, 0, 19, 5.1, 5.8, FALSE, 65, NULL, 'USD'),
        (5, 'Evergreen Packaging Solutions', 'CONTAINERS_PACKAGING_GLASS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 575, '2031-03-31', 15, 100.0, 0, 22, 4.6, 5.0, FALSE, 65, NULL, 'USD'),
        (6, 'Fairway Insurance Services', 'FIRE_INSURANCE', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 500, '2031-09-30', 17, 100.5, 0, 31, 4.4, 5.1, FALSE, 70, NULL, 'USD'),
        (7, 'Granite Building Products', 'CONSTRUCTION_BUILDING', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 625, '2029-12-31', 12, 98.5, 0, 14, 4.7, 5.5, FALSE, 65, NULL, 'USD'),
        (8, 'Harborline Marine Services', 'TRANSPORTATION_CONSUMER', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 650, '2029-06-30', 9, 99.0, 0, 9, 4.2, 4.8, FALSE, 55, NULL, 'USD'),
        (9, 'Ironclad Security Services', 'SERVICES_BUSINESS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 600, '2030-06-30', 13, 99.5, 0, 16, 4.9, 5.6, FALSE, 70, NULL, 'USD'),
        (10, 'Juniper Learning Group', 'SERVICES_CONSUMER', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 675, '2029-09-30', 8, 98.0, 0, 8, 4.0, 4.6, FALSE, 55, NULL, 'USD'),
        (11, 'Keystone Aerospace Parts', 'AEROSPACE_DEFENSE', 'CA', 'SENIOR_SECURED', FALSE, TRUE, FALSE, FALSE, FALSE, 525, '2031-12-31', 20, 100.0, 0, 45, 4.3, 5.0, FALSE, 70, NULL, 'USD'),
        (12, 'Lumen Diagnostics', 'HEALTHCARE_PHARMACEUTICALS', 'US', 'FIRST_LIEN_LAST_OUT', FALSE, FALSE, FALSE, FALSE, FALSE, 725, '2030-12-31', 14, 99.0, 0, 24, 5.2, 6.1, FALSE, 50, NULL, 'USD'),
        (13, 'Meadowbrook Foods', 'BEVERAGE_FOOD_TOBACCO', 'US', 'SENIOR_SECURED', FALSE, FALSE, TRUE, FALSE, FALSE, 0, '2030-06-30', 16, 99.5, 0, 33, 4.1, 4.9, FALSE, 70, NULL, 'USD'),
        (14, 'Northstar Payments', 'HIGH_TECH', 'US', 'SENIOR_SECURED', TRUE, FALSE, FALSE, FALSE, FALSE, 675, '2031-03-31', 12, 99.0, 0, 7, 5.4, 6.8, FALSE, 45, NULL, 'USD'),
        (15, 'Orchard Analytics', 'HIGH_TECH', 'US', 'SENIOR_SECURED', TRUE, FALSE, FALSE, FALSE, FALSE, 700, '2031-06-30', 10, 98.5, 0, 6, 5.3, 6.9, FALSE, 45, NULL, 'USD'),
        (16, 'Pinnacle Fleet Services', 'SERVICES_BUSINESS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, TRUE, FALSE, 575, '2030-09-30', 13, 100.0, 6, 21, 4.5, 5.2, FALSE, 65, NULL, 'USD'),
        (17, 'Quarry Hill Materials', 'METALS_MINING', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 625, '2029-12-31', 10, 98.0, 0, 12, 4.8, 5.4, FALSE, 65, NULL, 'USD'),
        (18, 'Redwood Senior Living', 'HEALTHCARE_PHARMACEUTICALS', 'US', 'SECOND_LIEN', FALSE, FALSE, FALSE, FALSE, FALSE, 850, '2032-03-31', 14, 96.5, 0, 40, 4.6, 6.4, FALSE, 30, NULL, 'USD'),
        (19, 'Summit Chemical Holdings', 'CHEMICALS_PLASTICS_RUBBER', 'US', 'SECOND_LIEN', FALSE, FALSE, FALSE, FALSE, FALSE, 875, '2032-06-30', 13, 95.5, 0, 28, 4.4, 6.6, FALSE, 30, NULL, 'USD'),
        (20, 'Tidewater Utility Services', 'UTILITIES_WATER', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 500, '2031-09-30', 15, 100.0, 0, 26, 4.2, 4.8, FALSE, 70, NULL, 'USD'),
        (21, 'Upland Media Group', 'MEDIA_DIVERSIFIED', 'US', 'SECOND_LIEN', FALSE, FALSE, FALSE, FALSE, FALSE, 900, '2032-03-31', 12, 96.0, 0, 30, 4.7, 6.8, FALSE, 30, NULL, 'USD'),
        (22, 'Vantage Field Services', 'ENERGY_OIL_GAS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, TRUE, 600, '2030-12-31', 12, 99.5, 8, 18, 4.6, 5.3, FALSE, 65, NULL, 'USD'),
        (23, 'Willow Pet Care', 'CONSUMER_GOODS_NON_DURABLE', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 600, '2030-03-31', 11, 99.0, 0, 11, 4.5, 5.1, FALSE, 65, NULL, 'USD'),
        (24, 'Xenith Telecom', 'TELECOMMUNICATIONS', 'GB', 'SENIOR_SECURED', FALSE, TRUE, FALSE, FALSE, FALSE, 500, '2031-12-31', 17, 100.0, 0, 52, 4.0, 4.7, FALSE, 70, NULL, 'USD'),
        (25, 'Yellowstone Hospitality', 'HOTEL_GAMING_LEISURE', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 625, '2030-06-30', 11, 98.5, 0, 23, 4.9, 5.7, FALSE, 65, NULL, 'USD'),
        (26, 'Zephyr HVAC Services', 'CONSTRUCTION_BUILDING', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 625, '2030-09-30', 10, 99.0, 0, 13, 4.6, 5.3, FALSE, 65, NULL, 'USD'),
        (27, 'Atlas Industrial Controls', 'CAPITAL_EQUIPMENT', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 550, '2031-06-30', 14, 100.0, 0, 35, 4.3, 5.0, FALSE, 70, NULL, 'USD'),
        (28, 'Beacon Wealth Software', 'HIGH_TECH', 'US', 'SENIOR_SECURED', TRUE, FALSE, FALSE, FALSE, FALSE, 700, '2031-09-30', 9, 99.0, 0, 6, 5.2, 6.5, FALSE, 45, NULL, 'USD'),
        (29, 'Crescent Environmental', 'ENVIRONMENTAL', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 600, '2030-12-31', 11, 99.5, 0, 17, 4.7, 5.4, FALSE, 65, NULL, 'USD'),
        (30, 'Driftwood Retail Holdings', 'RETAIL', 'US', 'SECOND_LIEN', FALSE, FALSE, FALSE, FALSE, FALSE, 925, '2031-12-31', 9, 94.0, 0, 20, 4.5, 6.7, FALSE, 30, NULL, 'USD'),
        (31, 'Elmstone Specialty Pharma', 'HEALTHCARE_PHARMACEUTICALS', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 650, '2030-06-30', 13, 72.0, 0, 29, 5.0, 5.9, TRUE, 70, 'Payment default', 'USD'),
        (32, 'Foxglove Brands', 'CONSUMER_GOODS_DURABLE', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 700, '2029-12-31', 10, 97.5, 0, 4.2, 4.4, 5.0, FALSE, 55, 'EBITDA decline', 'USD'),
        (33, 'Glacier Data Centers', 'HIGH_TECH', 'DE', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 550, '2031-03-31', 12, 99.5, 0, 21, 4.6, 5.3, FALSE, 65, NULL, 'EUR'),
        (34, 'Hollow Creek Energy', 'ENERGY_ELECTRICITY', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, FALSE, FALSE, 650, '2030-09-30', 11, 98.0, 0, 15, 5.4, 7.6, FALSE, 65, 'Leverage increase', 'USD'),
        (35, 'Indigo Wholesale Supply', 'WHOLESALE', 'US', 'FIRST_LIEN_LAST_OUT', FALSE, FALSE, FALSE, FALSE, FALSE, 750, '2030-03-31', 10, 99.0, 0, 12, 5.0, 5.9, FALSE, 50, NULL, 'USD'),
        (36, 'Jasper Freight Brokerage', 'TRANSPORTATION_CARGO', 'US', 'SENIOR_SECURED', FALSE, FALSE, FALSE, TRUE, FALSE, 675, '2029-09-30', 8, 99.0, 4, 7, 4.1, 4.7, FALSE, 55, NULL, 'USD');

    -- ---------- records ----------
    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    INSERT INTO t_ent VALUES
        ('HSCF2-SPV', 'FUND', 'FUND_STANDARD', 'Halyard SCF II Funding I LLC', 'Financing vehicle of Halyard Senior Credit Fund II. Holds the loans pledged to its revolver.'),
        ('HSCF2-SPV-FAC', 'CREDIT_FACILITY', 'CREDIT_FACILITY_STANDARD', 'Funding I senior secured revolver', 'Senior secured revolving facility to the financing vehicle, secured by its loans.'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_ACCOUNT', 'BANK_ACCOUNT_STANDARD', 'Funding I operating', 'Operating account of the financing vehicle.'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_ACCOUNT', 'BANK_ACCOUNT_STANDARD', 'Funding I principal collection', 'Principal collections, controlled by the agent. Counts in the borrowing base.'),
        ('HSCF2-SPV-BANK-INT', 'BANK_ACCOUNT', 'BANK_ACCOUNT_STANDARD', 'Funding I interest collection', 'Interest collections, controlled by the agent. Paid out on each payment date.'),
        ('HSCF2-AFFIL-SPV', 'FUND_AFFILIATION', 'FUND_AFFILIATION_STANDARD', 'Halyard SCF II and Funding I', 'The fund owns all of its financing vehicle.'),
        ('HSCF2-SPV-DRAW-01', 'FACILITY_DRAW', 'FACILITY_DRAW_STANDARD', 'Initial advance', 'Advance at closing against the first pledged loans.'),
        ('HSCF2-SPV-DRAW-02', 'FACILITY_DRAW', 'FACILITY_DRAW_STANDARD', 'Advance for October fundings', 'Draw to fund loans bought in October.'),
        ('HSCF2-SPV-DRAW-03', 'FACILITY_DRAW', 'FACILITY_DRAW_STANDARD', 'Repayment from principal collections', 'Principal repaid from the Northwind and Atlas repayments.'),
        ('HSCF2-SPV-DRAW-04', 'FACILITY_DRAW', 'FACILITY_DRAW_STANDARD', 'November interest and unused fee', 'Quarterly interest and unused fee.'),
        ('HSCF2-SPV-DRAW-05', 'FACILITY_DRAW', 'FACILITY_DRAW_STANDARD', 'Advance for December fundings', 'Proposed draw for the Pinnacle revolver and two new loans.'),
        ('HSCF2-SPV-BBC-202609', 'BB_CERTIFICATE', 'BB_CERTIFICATE_STANDARD', 'Borrowing base report, September 2026', 'Monthly report for September.'),
        ('HSCF2-SPV-BBC-202610', 'BB_CERTIFICATE', 'BB_CERTIFICATE_STANDARD', 'Borrowing base report, October 2026', 'Monthly report for October.'),
        ('HSCF2-SPV-BBC-202611', 'BB_CERTIFICATE', 'BB_CERTIFICATE_STANDARD', 'Borrowing base report, November 2026', 'Monthly report for November.'),
        ('HSCF2-XFER-20261117', 'FUND_TRANSFER', 'FUND_TRANSFER_STANDARD', 'Release of excess collections', 'Interest collections above what the facility needed, distributed to the fund on the payment date.'),
        ('HSCF2-XFER-20261204', 'FUND_TRANSFER', 'FUND_TRANSFER_STANDARD', 'Equity for December fundings', 'Contribution so the vehicle can fund its share of the December loans without breaching the borrowing base.'),
        ('HSCF2-PAY-01', 'PAYMENT', 'PAYMENT_STANDARD', 'Cobalt Software add-on funding', 'Funding wire.'),
        ('HSCF2-PAY-02', 'PAYMENT', 'PAYMENT_STANDARD', 'Q4 management fee', 'Fee to the adviser.'),
        ('HSCF2-PAY-03', 'PAYMENT', 'PAYMENT_STANDARD', 'Subscription line interest', 'Quarterly interest.'),
        ('HSCF2-PAY-04', 'PAYMENT', 'PAYMENT_STANDARD', 'Fund audit fee', 'Expense.'),
        ('HSCF2-PAY-05', 'PAYMENT', 'PAYMENT_STANDARD', 'Equity to Funding I', 'Wire for the December contribution.'),
        ('HSCF2-PAY-06', 'PAYMENT', 'PAYMENT_STANDARD', 'Funding I interest and unused fee', 'Paid from the interest collection account.'),
        ('HSCF2-PAY-07', 'PAYMENT', 'PAYMENT_STANDARD', 'Pinnacle Fleet revolver draw', 'Our share of a revolver draw.'),
        ('HSCF2-PAY-08', 'PAYMENT', 'PAYMENT_STANDARD', 'Q3 distribution to investors', 'Quarterly distribution.');

    INSERT INTO t_ent
    SELECT 'HSCF2-SPV-ISS-' || lpad(n::text, 2, '0'), 'ISSUER', 'ISSUER_STANDARD', borrower, 'Borrower of a loan pledged to the Funding I revolver.' FROM t_loan
    UNION ALL
    SELECT 'HSCF2-SPV-SEC-' || lpad(n::text, 2, '0'), 'SECURITY', 'SECURITY_STANDARD',
           borrower || CASE loan_type WHEN 'SECOND_LIEN' THEN ' second lien term loan' WHEN 'FIRST_LIEN_LAST_OUT' THEN ' unitranche last-out' ELSE CASE WHEN revolver THEN ' revolver' WHEN ddtl THEN ' delayed draw term loan' ELSE ' first lien term loan' END END,
           'Loan pledged to the Funding I revolver.' FROM t_loan
    UNION ALL
    SELECT 'HSCF2-SPV-POS-' || lpad(n::text, 2, '0'), 'POSITION', 'POSITION_STANDARD', borrower, 'Funding I holding, pledged to its revolver.' FROM t_loan;

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT e.entity_code, e.domain_code, t.id, e.entity_name, e.description, v_client, '{"operationsSample":true}'::jsonb
    FROM t_ent e
    JOIN metadata_register.domain_templates t ON t.template_code = e.template_code
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description, template_id = EXCLUDED.template_id,
        domain_code = EXCLUDED.domain_code, is_active = TRUE, metadata = EXCLUDED.metadata;

    -- ---------- values ----------
    -- valid_from: a value holds from that date. Bank balances are struck on a date and hold until the next.
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, valid_from date DEFAULT DATE '2020-01-01', valid_to date DEFAULT DATE '9999-12-31') ON COMMIT DROP;

    INSERT INTO t_val (entity_code, attribute_code, val) VALUES
        -- the vehicle
        ('HSCF2-SPV', 'FUND_STRATEGY', 'DIRECT_LENDING'),
        ('HSCF2-SPV', 'FUND_STRUCTURE', 'CLOSED_END'),
        ('HSCF2-SPV', 'FUND_MIN_CASH_BUFFER', '1000000'),
        ('HSCF2-FUND', 'FUND_MIN_CASH_BUFFER', '5000000'),
        -- the fund's subscription line
        ('HSCF2-FAC', 'FACILITY_TYPE', 'SUBSCRIPTION'),
        ('HSCF2-FAC', 'FACILITY_LENDER', 'Northbridge Bank, N.A.'),
        ('HSCF2-FAC', 'FACILITY_BENCHMARK', 'Term SOFR'),
        ('HSCF2-FAC', 'FACILITY_SPREAD_BPS', '175'),
        ('HSCF2-FAC', 'FACILITY_UNUSED_FEE_BPS', '25'),
        -- the leverage facility
        ('HSCF2-SPV-FAC', 'FACILITY_TYPE', 'ASSET_BASED'),
        ('HSCF2-SPV-FAC', 'FACILITY_LENDER', 'Crestline Capital Bank, as agent'),
        ('HSCF2-SPV-FAC', 'FACILITY_COMMITMENT', '300000000'),
        ('HSCF2-SPV-FAC', 'FACILITY_DRAWN', '240000000'),
        ('HSCF2-SPV-FAC', 'FACILITY_BORROWING_BASE', '258400000'),
        ('HSCF2-SPV-FAC', 'FACILITY_MATURITY', '2031-04-15'),
        ('HSCF2-SPV-FAC', 'FACILITY_BENCHMARK', 'Term SOFR'),
        ('HSCF2-SPV-FAC', 'FACILITY_SPREAD_BPS', '250'),
        ('HSCF2-SPV-FAC', 'FACILITY_UNUSED_FEE_BPS', '50'),
        ('HSCF2-SPV-FAC', 'FACILITY_UNUSED_FEE_STEP_BPS', '25'),
        ('HSCF2-SPV-FAC', 'FACILITY_UNUSED_FEE_STEP_PCT', '75'),
        ('HSCF2-SPV-FAC', 'FACILITY_MIN_UTILIZATION_PCT', '75'),
        ('HSCF2-SPV-FAC', 'FACILITY_RAMP_END', '2026-10-15'),
        ('HSCF2-SPV-FAC', 'FACILITY_REINVESTMENT_END', '2029-04-15'),
        ('HSCF2-SPV-FAC', 'FACILITY_CURE_DAYS', '2'),
        ('HSCF2-SPV-FAC', 'FACILITY_REPORT_DAYS', '20'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_FL_LARGE', '70'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_FL_MID', '65'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_FL_SMALL', '55'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_LAST_OUT', '50'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_RECURRING', '45'),
        ('HSCF2-SPV-FAC', 'FACILITY_ADV_RATE_SECOND_LIEN', '30'),
        ('HSCF2-SPV-FAC', 'FACILITY_MIN_OBLIGOR_EBITDA', '5000000'),
        ('HSCF2-SPV-FAC', 'FACILITY_MAX_SENIOR_LEVERAGE', '5.5'),
        ('HSCF2-SPV-FAC', 'FACILITY_MAX_TOTAL_LEVERAGE', '7.0'),
        ('HSCF2-SPV-FAC', 'FACILITY_MIN_EQUITY', '60000000'),
        ('HSCF2-SPV-FAC', 'FACILITY_MAX_DEBT_TO_EQUITY', '1.25'),
        ('HSCF2-SPV-FAC', 'FACILITY_MIN_PARENT_LIQUIDITY', '10000000'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_SECOND_LIEN_PCT', '10'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_LAST_OUT_PCT', '15'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_RECURRING_PCT', '10'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_COV_LITE_PCT', '25'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_NON_US_PCT', '10'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_FIXED_RATE_PCT', '10'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_REVOLVER_PCT', '10'),
        ('HSCF2-SPV-FAC', 'FACILITY_CONC_SMALL_EBITDA_PCT', '20'),
        -- accounts
        ('HSCF2-BANK-JPM', 'BANK_ACCOUNT_PURPOSE', 'OPERATING'),
        ('HSCF2-BANK-JPM', 'BANK_IS_RESTRICTED', 'false'),
        ('HSCF2-BANK-BNY', 'BANK_ACCOUNT_PURPOSE', 'COLLECTIONS'),
        ('HSCF2-BANK-BNY', 'BANK_IS_RESTRICTED', 'false'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_NAME', 'Crestline Capital Bank'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_ACCOUNT_NUMBER', '2210'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_ACCOUNT_LABEL', 'Operating'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_CURRENCY', 'USD'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_ACCOUNT_PURPOSE', 'OPERATING'),
        ('HSCF2-SPV-BANK-OPS', 'BANK_IS_RESTRICTED', 'false'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_NAME', 'Crestline Capital Bank'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_ACCOUNT_NUMBER', '2228'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_ACCOUNT_LABEL', 'Principal collection'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_CURRENCY', 'USD'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_ACCOUNT_PURPOSE', 'PRINCIPAL_COLLECTION'),
        ('HSCF2-SPV-BANK-PRIN', 'BANK_IS_RESTRICTED', 'true'),
        ('HSCF2-SPV-BANK-INT', 'BANK_NAME', 'Crestline Capital Bank'),
        ('HSCF2-SPV-BANK-INT', 'BANK_ACCOUNT_NUMBER', '2236'),
        ('HSCF2-SPV-BANK-INT', 'BANK_ACCOUNT_LABEL', 'Interest collection'),
        ('HSCF2-SPV-BANK-INT', 'BANK_CURRENCY', 'USD'),
        ('HSCF2-SPV-BANK-INT', 'BANK_ACCOUNT_PURPOSE', 'INTEREST_COLLECTION'),
        ('HSCF2-SPV-BANK-INT', 'BANK_IS_RESTRICTED', 'true'),
        -- the affiliation
        ('HSCF2-AFFIL-SPV', 'AFFIL_TYPE', 'PARENT_SUBSIDIARY'),
        ('HSCF2-AFFIL-SPV', 'AFFIL_ALLOWS_CONTRIBUTION', 'true'),
        ('HSCF2-AFFIL-SPV', 'AFFIL_ALLOWS_DISTRIBUTION', 'true'),
        ('HSCF2-AFFIL-SPV', 'AFFIL_ALLOWS_RETURN_OF_CAPITAL', 'true');

    -- Bank balances, struck at the close of each date.
    INSERT INTO t_val (entity_code, attribute_code, val, valid_from, valid_to)
    SELECT b.code, a.attr, a.val, b.d::date, COALESCE(b.next_d::date - 1, DATE '9999-12-31')
    FROM (VALUES
        ('HSCF2-BANK-JPM', '2026-11-27', '2026-11-30', '18450000', '18450000'),
        ('HSCF2-BANK-JPM', '2026-11-30', '2026-12-01', '21730000', '21730000'),
        ('HSCF2-BANK-JPM', '2026-12-01', NULL, '14980000', '13280000'),
        ('HSCF2-BANK-BNY', '2026-11-27', '2026-11-30', '6120000', '6120000'),
        ('HSCF2-BANK-BNY', '2026-11-30', '2026-12-01', '9340000', '9340000'),
        ('HSCF2-BANK-BNY', '2026-12-01', NULL, '9865000', '9865000'),
        ('HSCF2-SPV-BANK-OPS', '2026-11-30', '2026-12-01', '2410000', '2410000'),
        ('HSCF2-SPV-BANK-OPS', '2026-12-01', NULL, '1960000', '1960000'),
        ('HSCF2-SPV-BANK-PRIN', '2026-11-30', '2026-12-01', '4850000', '4850000'),
        ('HSCF2-SPV-BANK-PRIN', '2026-12-01', NULL, '5320000', '5320000'),
        ('HSCF2-SPV-BANK-INT', '2026-11-30', '2026-12-01', '3180000', '3180000'),
        ('HSCF2-SPV-BANK-INT', '2026-12-01', NULL, '3405000', '3405000')
    ) AS b(code, d, next_d, ledger, available)
    CROSS JOIN LATERAL (VALUES ('BANK_BALANCE_DATE', b.d), ('BANK_LEDGER_BALANCE', b.ledger), ('BANK_AVAILABLE_BALANCE', b.available)) AS a(attr, val);

    -- Issuers, securities and positions of the pledged loans.
    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT 'HSCF2-SPV-ISS-' || lpad(n::text, 2, '0'), a.attr, a.val
    FROM t_loan
    CROSS JOIN LATERAL (VALUES
        ('ISSUER_LEGAL_NAME', borrower),
        ('MOODYS_INDUSTRY_CODE', industry),
        ('COUNTRY_OF_DOMICILE', country),
        ('OBLIGOR_GROUP_ID', 'HSCF2-SPV-OBL-' || lpad(n::text, 2, '0'))
    ) AS a(attr, val);

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT 'HSCF2-SPV-SEC-' || lpad(n::text, 2, '0'), a.attr, a.val
    FROM t_loan
    CROSS JOIN LATERAL (VALUES
        ('CLO_LOAN_TYPE', loan_type),
        ('LIEN_PRIORITY', CASE loan_type WHEN 'SECOND_LIEN' THEN 'SECOND_LIEN' ELSE 'FIRST_LIEN' END),
        ('DENOMINATION_CURRENCY', ccy),
        ('IS_RECURRING_REVENUE', rr::text),
        ('IS_COV_LITE', cov_lite::text),
        ('IS_FIXED_RATE', fixed::text),
        ('IS_REVOLVER', revolver::text),
        ('IS_DELAYED_DRAW', ddtl::text),
        ('IS_DIP', 'false'),
        ('SPREAD_BPS', spread::text),
        ('MATURITY_DATE', maturity::text)
    ) AS a(attr, val);

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT 'HSCF2-SPV-POS-' || lpad(n::text, 2, '0'), a.attr, a.val
    FROM t_loan
    CROSS JOIN LATERAL (VALUES
        ('FUNDED_PAR_AMOUNT', (par_m * 1000000)::text),
        ('FAIR_MARKET_PRICE', price::text),
        ('MARKET_VALUE', round(par_m * 1000000 * price / 100)::text),
        ('POSITION_COST', round(par_m * 1000000 * 0.985)::text),
        ('POSITION_MARK', price::text),
        ('POSITION_CURRENCY', ccy),
        ('POSITION_STRATEGY', CASE loan_type WHEN 'FIRST_LIEN_LAST_OUT' THEN 'UNITRANCHE' WHEN 'SECOND_LIEN' THEN 'MEZZANINE' ELSE 'SENIOR_SECURED' END),
        ('POSITION_IS_HYPOTHETICAL', 'false'),
        ('IS_NON_ACCRUAL', non_accrual::text),
        ('UNFUNDED_COMMITMENT_AMOUNT', (unfunded_m * 1000000)::text),
        -- The agent's assigned value: the lower of par and the price, at most par.
        ('POSITION_ASSIGNED_VALUE', round(par_m * 1000000 * LEAST(price, 100) / 100)::text),
        ('POSITION_ADVANCE_RATE', rate::text),
        ('COLLATERAL_EBITDA', (ebitda_m * 1000000)::text),
        ('COLLATERAL_SENIOR_LEVERAGE', senior_lev::text),
        ('COLLATERAL_TOTAL_LEVERAGE', total_lev::text),
        ('POSITION_REVALUATION_EVENT', COALESCE(reval, ''))
    ) AS a(attr, val)
    WHERE a.val <> '';

    -- Facility draws and repayments, certificates, transfers and payments.
    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT m.code, a.attr, a.val
    FROM (VALUES
        ('HSCF2-SPV-DRAW-01', '2026-04-15', 'DRAW', '150000000', 'SETTLED', 'Advance at closing against the first pledged loans.'),
        ('HSCF2-SPV-DRAW-02', '2026-10-20', 'DRAW', '110000000', 'SETTLED', 'Loans bought in October.'),
        ('HSCF2-SPV-DRAW-03', '2026-11-17', 'REPAYMENT', '20000000', 'SETTLED', 'Principal collections from repayments.'),
        ('HSCF2-SPV-DRAW-04', '2026-11-17', 'INTEREST', '4185000', 'SETTLED', 'Quarterly interest and unused fee.'),
        ('HSCF2-SPV-DRAW-05', '2026-12-08', 'DRAW', '18000000', 'PROPOSED', 'Pinnacle revolver draw and two December loans.')
    ) AS m(code, d, kind, amount, status, purpose)
    CROSS JOIN LATERAL (VALUES ('FACDRAW_DATE', m.d), ('FACDRAW_KIND', m.kind), ('FACDRAW_AMOUNT', m.amount), ('FACDRAW_STATUS', m.status), ('FACDRAW_PURPOSE', m.purpose)) AS a(attr, val);

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT c.code, a.attr, a.val
    FROM (VALUES
        ('HSCF2-SPV-BBC-202609', '2026-09-30', '2026-10-20', '2026-10-16', 'ACCEPTED', '247900000', '250000000', '402800000'),
        ('HSCF2-SPV-BBC-202610', '2026-10-31', '2026-11-20', '2026-11-19', 'SUBMITTED', '258400000', '260000000', '424100000'),
        ('HSCF2-SPV-BBC-202611', '2026-11-30', '2026-12-20', '', 'DUE', '', '', '')
    ) AS c(code, period_end, due, submitted, status, bb, drawn, collateral)
    CROSS JOIN LATERAL (VALUES
        ('BBCERT_PERIOD_END', c.period_end), ('BBCERT_DUE_DATE', c.due), ('BBCERT_SUBMITTED_DATE', c.submitted),
        ('BBCERT_STATUS', c.status), ('BBCERT_BORROWING_BASE', c.bb), ('BBCERT_DRAWN', c.drawn), ('BBCERT_COLLATERAL_VALUE', c.collateral)
    ) AS a(attr, val)
    WHERE a.val <> '';

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT x.code, a.attr, a.val
    FROM (VALUES
        ('HSCF2-XFER-20261117', 'DISTRIBUTION', '2650000', '2026-11-17', 'SETTLED', 'Interest collections above the quarter''s interest and fees, released on the payment date.'),
        ('HSCF2-XFER-20261204', 'CONTRIBUTION', '6000000', '2026-12-04', 'PROPOSED', 'Keeps the vehicle inside its borrowing base after the December fundings.')
    ) AS x(code, kind, amount, d, status, reason)
    CROSS JOIN LATERAL (VALUES ('XFER_KIND', x.kind), ('XFER_AMOUNT', x.amount), ('XFER_VALUE_DATE', x.d), ('XFER_STATUS', x.status), ('XFER_REASON', x.reason)) AS a(attr, val);

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT p.code, a.attr, a.val
    FROM (VALUES
        ('HSCF2-PAY-01', 'TRF-26112801', 'DEAL_FUNDING', '4500000', '2026-11-30', '15:00 ET', 'SETTLED', '2026-11-30 13:42 ET', 'Cobalt Software Inc.', ''),
        ('HSCF2-PAY-02', 'TRF-26120101', 'MANAGEMENT_FEE', '2380000', '2026-12-01', '15:00 ET', 'SETTLED', '2026-12-01 11:05 ET', 'Halyard Capital Advisers LLC', ''),
        ('HSCF2-PAY-03', 'TRF-26120102', 'FACILITY_INTEREST', '412000', '2026-12-01', '15:00 ET', 'SENT', '2026-12-01 14:20 ET', 'Northbridge Bank, N.A.', ''),
        ('HSCF2-PAY-04', 'TRF-26120103', 'EXPENSE', '185000', '2026-12-01', '15:00 ET', 'RETURNED', '2026-12-02 09:10 ET', 'Ashford & Lyle LLP', 'Beneficiary account closed'),
        ('HSCF2-PAY-05', 'TRF-26120401', 'TRANSFER', '6000000', '2026-12-04', '14:00 ET', 'INSTRUCTED', '2026-12-02 08:30 ET', 'Halyard SCF II Funding I LLC', ''),
        ('HSCF2-PAY-06', 'TRF-26111701', 'FACILITY_INTEREST', '4185000', '2026-11-17', '14:00 ET', 'SETTLED', '2026-11-17 12:02 ET', 'Crestline Capital Bank, as agent', ''),
        ('HSCF2-PAY-07', 'TRF-26120201', 'DELAYED_DRAW', '2000000', '2026-12-02', '15:00 ET', 'INSTRUCTED', '2026-12-02 08:55 ET', 'Pinnacle Fleet Services', ''),
        ('HSCF2-PAY-08', 'TRF-26111501', 'DISTRIBUTION', '9600000', '2026-11-15', '15:00 ET', 'SETTLED', '2026-11-16 10:40 ET', 'Investors of Halyard Senior Credit Fund II', '')
    ) AS p(code, ref, kind, amount, d, cutoff, status, status_at, beneficiary, failure)
    CROSS JOIN LATERAL (VALUES
        ('PAYMENT_REFERENCE', p.ref), ('PAYMENT_KIND', p.kind), ('PAYMENT_AMOUNT', p.amount), ('PAYMENT_CURRENCY', 'USD'),
        ('PAYMENT_VALUE_DATE', p.d), ('PAYMENT_CUTOFF', p.cutoff), ('PAYMENT_BANK_STATUS', p.status), ('PAYMENT_STATUS_AT', p.status_at),
        ('PAYMENT_BENEFICIARY', p.beneficiary), ('PAYMENT_FAILURE_REASON', p.failure)
    ) AS a(attr, val)
    WHERE a.val <> '';

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND eav.attribute_id = ar.id
      AND me.client_id = v_client
      AND EXISTS (SELECT 1 FROM t_val v WHERE v.entity_code = me.entity_code AND v.attribute_code = ar.attribute_code);

    -- Known from the start of its valid time, so a past Knowledge date sees what was true then.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, precedence_rank, metadata, system_from)
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           v.valid_from, v.valid_to, 100, '{"operationsSample":true}'::jsonb, v.valid_from::timestamptz
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    -- ---------- links ----------
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text) ON COMMIT DROP;
    INSERT INTO t_rel VALUES
        ('HSCF2-FUND', 'HSCF2-SPV', 'FUND_PARENT'),
        ('HSCF2-SPV-FAC', 'HSCF2-SPV', 'FACILITY_FUND'),
        ('HSCF2-SPV', 'HSCF2-SPV-BANK-OPS', 'FUND_BANK_ACCOUNT'),
        ('HSCF2-SPV', 'HSCF2-SPV-BANK-PRIN', 'FUND_BANK_ACCOUNT'),
        ('HSCF2-SPV', 'HSCF2-SPV-BANK-INT', 'FUND_BANK_ACCOUNT'),
        ('HSCF2-SPV-BANK-PRIN', 'HSCF2-SPV-FAC', 'FACILITY_BANK_ACCOUNT'),
        ('HSCF2-SPV-BANK-INT', 'HSCF2-SPV-FAC', 'FACILITY_BANK_ACCOUNT'),
        ('HSCF2-AFFIL-SPV', 'HSCF2-FUND', 'AFFIL_UPPER_FUND'),
        ('HSCF2-AFFIL-SPV', 'HSCF2-SPV', 'AFFIL_LOWER_FUND'),
        ('HSCF2-SPV-DRAW-01', 'HSCF2-SPV-FAC', 'FACDRAW_FACILITY'),
        ('HSCF2-SPV-DRAW-02', 'HSCF2-SPV-FAC', 'FACDRAW_FACILITY'),
        ('HSCF2-SPV-DRAW-03', 'HSCF2-SPV-FAC', 'FACDRAW_FACILITY'),
        ('HSCF2-SPV-DRAW-04', 'HSCF2-SPV-FAC', 'FACDRAW_FACILITY'),
        ('HSCF2-SPV-DRAW-05', 'HSCF2-SPV-FAC', 'FACDRAW_FACILITY'),
        ('HSCF2-SPV-BBC-202609', 'HSCF2-SPV-FAC', 'BBCERT_FACILITY'),
        ('HSCF2-SPV-BBC-202610', 'HSCF2-SPV-FAC', 'BBCERT_FACILITY'),
        ('HSCF2-SPV-BBC-202611', 'HSCF2-SPV-FAC', 'BBCERT_FACILITY'),
        ('HSCF2-XFER-20261117', 'HSCF2-SPV', 'XFER_FROM_FUND'),
        ('HSCF2-XFER-20261117', 'HSCF2-FUND', 'XFER_TO_FUND'),
        ('HSCF2-XFER-20261117', 'HSCF2-AFFIL-SPV', 'XFER_AFFILIATION'),
        ('HSCF2-XFER-20261204', 'HSCF2-FUND', 'XFER_FROM_FUND'),
        ('HSCF2-XFER-20261204', 'HSCF2-SPV', 'XFER_TO_FUND'),
        ('HSCF2-XFER-20261204', 'HSCF2-AFFIL-SPV', 'XFER_AFFILIATION'),
        ('HSCF2-PAY-01', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-02', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-03', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-04', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-05', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-05', 'HSCF2-XFER-20261204', 'PAYMENT_TRANSFER'),
        ('HSCF2-PAY-06', 'HSCF2-SPV-BANK-INT', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-06', 'HSCF2-SPV-DRAW-04', 'PAYMENT_FACILITY_DRAW'),
        ('HSCF2-PAY-07', 'HSCF2-SPV-BANK-OPS', 'PAYMENT_ACCOUNT'),
        ('HSCF2-PAY-08', 'HSCF2-BANK-JPM', 'PAYMENT_ACCOUNT');

    INSERT INTO t_rel
    SELECT 'HSCF2-SPV-POS-' || k, 'HSCF2-SPV', 'POSITION_FUND' FROM (SELECT lpad(n::text, 2, '0') AS k FROM t_loan) l
    UNION ALL SELECT 'HSCF2-SPV-POS-' || k, 'HSCF2-SPV-SEC-' || k, 'POSITION_SECURITY' FROM (SELECT lpad(n::text, 2, '0') AS k FROM t_loan) l
    UNION ALL SELECT 'HSCF2-SPV-SEC-' || k, 'HSCF2-SPV-ISS-' || k, 'SECURITY_ISSUER' FROM (SELECT lpad(n::text, 2, '0') AS k FROM t_loan) l
    UNION ALL SELECT 'HSCF2-SPV-POS-' || k, 'HSCF2-SPV-FAC', 'POSITION_PLEDGED_FACILITY' FROM (SELECT lpad(n::text, 2, '0') AS k FROM t_loan) l;

    -- The payment for a distribution points at the fund's latest paid distribution, when there is one.
    INSERT INTO t_rel
    SELECT 'HSCF2-PAY-08', a.entity_code, 'PAYMENT_ACTIVITY'
    FROM entity_instances.master_entities a
    JOIN entity_instances.entity_relationships r ON r.parent_entity_id = a.id AND r.relationship_code = 'ACTIVITY_FUND'
    JOIN entity_instances.master_entities f ON f.id = r.child_entity_id AND f.entity_code = 'HSCF2-FUND'
    WHERE a.domain_code = 'CAPITAL_ACTIVITY' AND a.entity_name ILIKE '%distribution%'
    ORDER BY a.entity_code DESC
    LIMIT 1;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata, system_from)
    SELECT DISTINCT p.id, c.id, rt.relationship_name, r.rel_code, TRUE, DATE '2020-01-01', '{"operationsSample":true}'::jsonb, TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM t_rel r
    JOIN entity_instances.master_entities p ON p.entity_code = r.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = r.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = r.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = r.rel_code
    );

    -- ---------- the facility's rules ----------
    -- Paths from the facility. Pledged loans are the records that point at it.
    CREATE TEMP TABLE t_path (k text, path jsonb) ON COMMIT DROP;
    INSERT INTO t_path VALUES
        ('LOANS', '[{"relationship_code":"POSITION_PLEDGED_FACILITY","direction":"UP","recursive":false}]'),
        ('ACCOUNTS', '[{"relationship_code":"FACILITY_BANK_ACCOUNT","direction":"UP","recursive":false}]'),
        ('PARENT', '[{"relationship_code":"FACILITY_FUND","direction":"DOWN","recursive":false},{"relationship_code":"FUND_PARENT","direction":"UP","recursive":false}]'),
        ('PARENT_ACCOUNTS', '[{"relationship_code":"FACILITY_FUND","direction":"DOWN","recursive":false},{"relationship_code":"FUND_PARENT","direction":"UP","recursive":false},{"relationship_code":"FUND_BANK_ACCOUNT","direction":"DOWN","recursive":false}]'),
        ('SEC', '[{"relationship_code":"POSITION_SECURITY","direction":"DOWN","recursive":false}]'),
        ('FAC', '[{"relationship_code":"POSITION_PLEDGED_FACILITY","direction":"DOWN","recursive":false}]'),
        ('ISS', '[{"relationship_code":"POSITION_SECURITY","direction":"DOWN","recursive":false},{"relationship_code":"SECURITY_ISSUER","direction":"DOWN","recursive":false}]');

    CREATE TEMP TABLE t_rule (
        rule_code text, rule_name text, category text, description text, unit text, direction text,
        soft numeric, hard numeric, soft_factor numeric, rule_meta jsonb,
        base_domain text, rollup text, group_path text, group_attr text, num_attr text) ON COMMIT DROP;
    INSERT INTO t_rule VALUES
        ('FAC_BORROWING_BASE', 'Facility Borrowing Base', 'COVERAGE',
         'Net advances over net eligible collateral, at most the weighted advance rate. Net advances are the amount drawn, less principal collection cash, plus a reserve of each pledged loan''s unfunded commitment times one less its advance rate. Net eligible collateral is the assigned value of eligible loans less what sits above each concentration limit. The borrowing base is net eligible collateral times the weighted advance rate. Watch within 5% of the rate.',
         'PERCENTAGE', 'MAX', NULL, NULL, 0.95, '{"family":"FACILITY","facility_test":"BORROWING_BASE","borrowing_base":"ADVANCE_RATE","group_label":"Borrowing base"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'Advance Rates on Schedule', 'ELIGIBILITY',
         'Eligible loans whose applicable advance rate is above the facility''s schedule for their class. None are allowed: the borrowing base report must not advance above the schedule.',
         'COUNT', 'MAX', 0, 0, NULL, '{"family":"FACILITY","facility_test":"RATE_SCHEDULE","group_label":"Advance rates"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_SECOND_LIEN', 'Second Lien Concentration', 'CONCENTRATION', 'Second lien loans over eligible collateral, at most the facility''s limit. Above it is excess.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_LAST_OUT', 'Last-Out Concentration', 'CONCENTRATION', 'First lien last-out loans over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_RECURRING', 'Recurring Revenue Concentration', 'CONCENTRATION', 'Recurring-revenue loans over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_COV_LITE', 'Covenant-Lite Concentration', 'CONCENTRATION', 'Covenant-lite loans over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_NON_US', 'Non-US Obligor Concentration', 'CONCENTRATION', 'Loans to obligors outside the United States over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_FIXED_RATE', 'Fixed Rate Concentration', 'CONCENTRATION', 'Fixed-rate loans over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_REVOLVER', 'Revolver and Delayed Draw Concentration', 'CONCENTRATION', 'Revolvers and delayed-draw loans (loans with a commitment still to fund) over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_SMALL_EBITDA', 'Obligor EBITDA under $10m', 'CONCENTRATION', 'Loans to obligors with EBITDA under $10m over eligible collateral, at most the facility''s limit.', 'PERCENTAGE', 'MAX', NULL, NULL, 0.9, '{"family":"FACILITY","facility_test":"CONCENTRATION","group_label":"Concentration"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_CONC_OBLIGOR', 'Obligor Concentration', 'CONCENTRATION', 'Each obligor''s eligible loans over all eligible collateral. The largest at most 10%, the next two 7.5%, every other 5%; watch at nine tenths of the limit.', 'PERCENTAGE', 'MAX', NULL, NULL, NULL, '{"family":"FACILITY","facility_test":"OBLIGOR","group_label":"Obligor"}', 'POSITION', 'LOANS', 'ISS', 'ISSUER_LEGAL_NAME', 'POSITION_ASSIGNED_VALUE'),
        ('FAC_CONC_INDUSTRY', 'Industry Concentration', 'CONCENTRATION', 'Each industry''s eligible loans over all eligible collateral. The largest at most 20%, the second 15%, every other 12%; watch at nine tenths of the limit.', 'PERCENTAGE', 'MAX', NULL, NULL, NULL, '{"family":"FACILITY","facility_test":"INDUSTRY","group_label":"Industry"}', 'POSITION', 'LOANS', 'ISS', 'MOODYS_INDUSTRY_CODE', 'POSITION_ASSIGNED_VALUE'),
        ('FAC_WA_SPREAD', 'Weighted Average Spread', 'COLLATERAL_QUALITY', 'Spread over the benchmark of eligible loans, weighted by assigned value. At least 500 bps; watch under 525.', 'RATIO', 'MIN', 525, 500, NULL, '{"family":"FACILITY","facility_test":"POOL","group_label":"Pool quality","value_format":"BPS"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_WA_LIFE', 'Weighted Average Life', 'COLLATERAL_QUALITY', 'Years to maturity of eligible loans, weighted by assigned value. At most 5 years; watch above 4.5.', 'RATIO', 'MAX', 4.5, 5, NULL, '{"family":"FACILITY","facility_test":"POOL","group_label":"Pool quality","value_format":"YEARS"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_MIN_OBLIGORS', 'Number of Eligible Loans', 'DIVERSIFICATION', 'Eligible loans in the pool. At least 20; watch under 22.', 'COUNT', 'MIN', 22, 20, NULL, '{"family":"FACILITY","facility_test":"POOL","group_label":"Pool quality"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_MIN_EQUITY', 'Minimum Equity', 'LEVERAGE', 'Eligible collateral plus principal collection cash, less the amount drawn. At least the facility''s minimum equity.', 'CURRENCY', 'MIN', NULL, NULL, NULL, '{"family":"FACILITY","facility_test":"COVENANT","group_label":"Covenants"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_DEBT_TO_EQUITY', 'Fund Debt to Equity', 'LEVERAGE', 'Amount drawn on the facility over the parent fund''s NAV. At most the facility''s maximum; watch within 5% of it.', 'RATIO', 'MAX', NULL, NULL, 0.95, '{"family":"FACILITY","facility_test":"COVENANT","group_label":"Covenants","value_format":"MULTIPLE"}', 'POSITION', NULL, NULL, NULL, NULL),
        ('FAC_PARENT_LIQUIDITY', 'Parent Fund Liquidity', 'LIQUIDITY', 'Cash in the parent fund''s unrestricted accounts. At least the facility''s minimum.', 'CURRENCY', 'MIN', NULL, NULL, NULL, '{"family":"FACILITY","facility_test":"COVENANT","group_label":"Covenants"}', 'POSITION', NULL, NULL, NULL, NULL);

    INSERT INTO compliance.rules (rule_code, rule_name, rule_category, anchor_domain_code, applies_to_all, is_active, description, client_id, metadata)
    SELECT rule_code, rule_name, category, 'CREDIT_FACILITY', TRUE, TRUE, description, v_client, rule_meta
    FROM t_rule t
    WHERE NOT EXISTS (SELECT 1 FROM compliance.rules r WHERE r.rule_code = t.rule_code AND r.client_id = v_client);
    UPDATE compliance.rules r SET rule_name = t.rule_name, rule_category = t.category, description = t.description,
        anchor_domain_code = 'CREDIT_FACILITY', applies_to_all = TRUE, metadata = t.rule_meta, is_active = TRUE, updated_at = now()
    FROM t_rule t WHERE r.rule_code = t.rule_code AND r.client_id = v_client;

    -- Version 1 of each rule belongs to this seed and is rewritten on a rerun; a version made
    -- in the rule editor is later and is left alone.
    DELETE FROM compliance.rule_conditions c
    USING compliance.rule_versions v, compliance.rules r, t_rule t
    WHERE c.rule_version_id = v.id AND v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;
    DELETE FROM compliance.rule_measure_lines l
    USING compliance.rule_versions v, compliance.rules r, t_rule t
    WHERE l.rule_version_id = v.id AND v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;
    UPDATE compliance.rule_versions v SET
        rule_name = t.rule_name, description = t.description, base_domain_code = t.base_domain,
        base_rollup_path = COALESCE((SELECT path FROM t_path WHERE k = t.rollup), '[]'::jsonb),
        group_by_attribute_code = t.group_attr, group_by_path = COALESCE((SELECT path FROM t_path WHERE k = t.group_path), '[]'::jsonb),
        numerator_attribute_code = COALESCE(t.num_attr, 'POSITION_ASSIGNED_VALUE'), numerator_aggregation = 'SUM',
        denominator_attribute_code = t.num_attr, denominator_aggregation = CASE WHEN t.num_attr IS NULL THEN NULL ELSE 'SUM' END,
        denominator_source = 'BASE', denominator_scope = CASE WHEN t.group_attr IS NULL THEN 'SAME_GROUP' ELSE 'ANCHOR_TOTAL' END,
        result_unit = t.unit, limit_direction = t.direction, soft_limit_value = t.soft, hard_limit_value = t.hard,
        soft_limit_factor = t.soft_factor, metadata = '{"score_all_anchors": true}'::jsonb,
        system_from = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM compliance.rules r, t_rule t
    WHERE v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;

    INSERT INTO compliance.rule_versions (
        rule_id, version_number, valid_from, rule_name, description, base_domain_code, base_rollup_path,
        group_by_attribute_code, group_by_path, numerator_attribute_code, numerator_aggregation,
        denominator_attribute_code, denominator_aggregation, denominator_source, denominator_scope,
        result_transform, result_unit, limit_direction, soft_limit_value, hard_limit_value, soft_limit_factor,
        default_source_scope, consolidate_descendants, is_active, metadata, change_reason, system_from)
    SELECT r.id, 1, DATE '2020-01-01', t.rule_name, t.description, t.base_domain,
           COALESCE((SELECT path FROM t_path WHERE k = t.rollup), '[]'::jsonb),
           t.group_attr, COALESCE((SELECT path FROM t_path WHERE k = t.group_path), '[]'::jsonb),
           COALESCE(t.num_attr, 'POSITION_ASSIGNED_VALUE'), 'SUM',
           t.num_attr, CASE WHEN t.num_attr IS NULL THEN NULL ELSE 'SUM' END,
           'BASE', CASE WHEN t.group_attr IS NULL THEN 'SAME_GROUP' ELSE 'ANCHOR_TOTAL' END,
           'NONE', t.unit, t.direction, t.soft, t.hard, t.soft_factor,
           'GOLDEN', FALSE, TRUE, '{"score_all_anchors": true}'::jsonb, 'Operations hub sample seed',
           TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM t_rule t JOIN compliance.rules r ON r.rule_code = t.rule_code AND r.client_id = v_client
    WHERE NOT EXISTS (SELECT 1 FROM compliance.rule_versions v WHERE v.rule_id = r.id AND v.version_number = 1);

    -- Each rule scores asset-based facilities only.
    INSERT INTO compliance.rule_conditions (rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator)
    SELECT v.id, 'ANCHOR', 1, 1, 'FACILITY_TYPE', 'equals', 'ASSET_BASED', 'AND'
    FROM t_rule t
    JOIN compliance.rules r ON r.rule_code = t.rule_code AND r.client_id = v_client
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed';

    -- Eligibility: every eligible-collateral line and every concentration share is taken over these.
    -- (k, order, attribute, operator, value, compare-to facility attribute, path to the subject)
    CREATE TEMP TABLE t_elig (ord int, attribute_code text, operator text, value text, compare_attr text, subject text) ON COMMIT DROP;
    INSERT INTO t_elig VALUES
        (1, 'IS_NON_ACCRUAL', 'not_equals', 'true', NULL, NULL),
        (2, 'POSITION_IS_HYPOTHETICAL', 'not_equals', 'true', NULL, NULL),
        (3, 'COLLATERAL_EBITDA', 'gte', NULL, 'FACILITY_MIN_OBLIGOR_EBITDA', NULL),
        (4, 'COLLATERAL_SENIOR_LEVERAGE', 'lte', NULL, 'FACILITY_MAX_SENIOR_LEVERAGE', NULL),
        (5, 'COLLATERAL_TOTAL_LEVERAGE', 'lte', NULL, 'FACILITY_MAX_TOTAL_LEVERAGE', NULL),
        (6, 'DENOMINATION_CURRENCY', 'equals', 'USD', NULL, 'SEC'),
        (7, 'IS_DIP', 'not_equals', 'true', NULL, 'SEC'),
        (8, 'CLO_LOAN_TYPE', 'in', '["SENIOR_SECURED","FIRST_LIEN_LAST_OUT","SECOND_LIEN"]', NULL, 'SEC'),
        (9, 'COUNTRY_OF_DOMICILE', 'in', '["US","CA","GB","IE","NL","DE","FR","AU"]', NULL, 'ISS');

    -- Measure lines: (rule, side, order, label, kind, sign, attribute, path key, weight, pct attribute, required, expression)
    CREATE TEMP TABLE t_line (
        rule_code text, side text, line_order int, label text, kind text, sign int, attribute_code text,
        path_key text, weight_attr text, pct_attr text, required boolean, expression jsonb, value_path_key text, transform text,
        bucket text, eligible boolean) ON COMMIT DROP;
    INSERT INTO t_line VALUES
        -- Borrowing base: net advances over net eligible collateral, against the weighted advance rate.
        ('FAC_BORROWING_BASE', 'NUMERATOR', 1, 'Advances outstanding', 'VALUE', 1, 'FACILITY_DRAWN', NULL, NULL, NULL, TRUE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_BORROWING_BASE', 'NUMERATOR', 2, 'Less principal collection cash', 'SUM', -1, 'BANK_LEDGER_BALANCE', 'ACCOUNTS', NULL, NULL, FALSE, NULL, NULL, NULL, 'PRINCIPAL_CASH', FALSE),
        ('FAC_BORROWING_BASE', 'NUMERATOR', 3, 'Plus unfunded commitment reserve', 'SUM', 1, 'UNFUNDED_COMMITMENT_AMOUNT', 'LOANS', NULL, NULL, FALSE,
         '{"op":"mul","args":[{"ref":"UNFUNDED_COMMITMENT_AMOUNT"},{"op":"sub","args":[{"const":1},{"op":"div","args":[{"ref":"POSITION_ADVANCE_RATE"},{"const":100}]}]}]}', NULL, NULL, NULL, TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 1, 'Eligible collateral', 'SUM', 1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, NULL, TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 2, 'Second lien above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_SECOND_LIEN_PCT', FALSE, NULL, NULL, NULL, 'SECOND_LIEN', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 3, 'Last-out above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_LAST_OUT_PCT', FALSE, NULL, NULL, NULL, 'LAST_OUT', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 4, 'Recurring revenue above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_RECURRING_PCT', FALSE, NULL, NULL, NULL, 'RECURRING', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 5, 'Covenant-lite above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_COV_LITE_PCT', FALSE, NULL, NULL, NULL, 'COV_LITE', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 6, 'Non-US obligors above their limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_NON_US_PCT', FALSE, NULL, NULL, NULL, 'NON_US', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 7, 'Fixed rate above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_FIXED_RATE_PCT', FALSE, NULL, NULL, NULL, 'FIXED_RATE', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 8, 'Revolvers and delayed draws above their limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_REVOLVER_PCT', FALSE, NULL, NULL, NULL, 'REVOLVER', TRUE),
        ('FAC_BORROWING_BASE', 'DENOMINATOR', 9, 'Obligor EBITDA under $10m above its limit', 'EXCESS_OVER_PCT', -1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, 'FACILITY_CONC_SMALL_EBITDA_PCT', FALSE, NULL, NULL, NULL, 'SMALL_EBITDA', TRUE),
        ('FAC_BORROWING_BASE', 'LIMIT', 1, 'Weighted advance rate', 'WAVG', 1, 'POSITION_ADVANCE_RATE', 'LOANS', 'POSITION_ASSIGNED_VALUE', NULL, FALSE, NULL, NULL, NULL, NULL, TRUE),
        -- Advance rates on schedule: eligible loans advanced above their class's rate.
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 1, 'First lien, EBITDA $25m or more, above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_FL_LARGE', TRUE),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 2, 'First lien, EBITDA $10m to $25m, above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_FL_MID', TRUE),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 3, 'First lien, EBITDA under $10m, above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_FL_SMALL', TRUE),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 4, 'Last-out above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_LAST_OUT', TRUE),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 5, 'Recurring revenue above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_RECURRING', TRUE),
        ('FAC_ADVANCE_RATE_SCHEDULE', 'NUMERATOR', 6, 'Second lien above schedule', 'COUNT', 1, 'POSITION_ADVANCE_RATE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, 'RATE_SECOND_LIEN', TRUE),
        -- Pool tests and covenants.
        ('FAC_WA_SPREAD', 'NUMERATOR', 1, 'Weighted average spread', 'WAVG', 1, 'SPREAD_BPS', 'LOANS', 'POSITION_ASSIGNED_VALUE', NULL, TRUE, NULL, 'SEC', NULL, NULL, TRUE),
        ('FAC_WA_LIFE', 'NUMERATOR', 1, 'Weighted average life', 'WAVG', 1, 'MATURITY_DATE', 'LOANS', 'POSITION_ASSIGNED_VALUE', NULL, TRUE, NULL, 'SEC', 'YEARS_TO_DATE', NULL, TRUE),
        ('FAC_MIN_OBLIGORS', 'NUMERATOR', 1, 'Eligible loans', 'COUNT', 1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, NULL, TRUE),
        ('FAC_MIN_EQUITY', 'NUMERATOR', 1, 'Eligible collateral', 'SUM', 1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL, NULL, TRUE),
        ('FAC_MIN_EQUITY', 'NUMERATOR', 2, 'Principal collection cash', 'SUM', 1, 'BANK_LEDGER_BALANCE', 'ACCOUNTS', NULL, NULL, FALSE, NULL, NULL, NULL, 'PRINCIPAL_CASH', FALSE),
        ('FAC_MIN_EQUITY', 'NUMERATOR', 3, 'Less advances outstanding', 'VALUE', -1, 'FACILITY_DRAWN', NULL, NULL, NULL, TRUE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_MIN_EQUITY', 'LIMIT', 1, 'Minimum equity', 'VALUE', 1, 'FACILITY_MIN_EQUITY', NULL, NULL, NULL, FALSE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_DEBT_TO_EQUITY', 'NUMERATOR', 1, 'Advances outstanding', 'VALUE', 1, 'FACILITY_DRAWN', NULL, NULL, NULL, TRUE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_DEBT_TO_EQUITY', 'DENOMINATOR', 1, 'Parent fund NAV', 'VALUE', 1, 'NAV', 'PARENT', NULL, NULL, TRUE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_DEBT_TO_EQUITY', 'LIMIT', 1, 'Maximum debt to equity', 'VALUE', 1, 'FACILITY_MAX_DEBT_TO_EQUITY', NULL, NULL, NULL, FALSE, NULL, NULL, NULL, NULL, FALSE),
        ('FAC_PARENT_LIQUIDITY', 'NUMERATOR', 1, 'Parent fund unrestricted cash', 'SUM', 1, 'BANK_LEDGER_BALANCE', 'PARENT_ACCOUNTS', NULL, NULL, TRUE, NULL, NULL, NULL, 'UNRESTRICTED', FALSE),
        ('FAC_PARENT_LIQUIDITY', 'LIMIT', 1, 'Minimum liquidity', 'VALUE', 1, 'FACILITY_MIN_PARENT_LIQUIDITY', NULL, NULL, NULL, FALSE, NULL, NULL, NULL, NULL, FALSE);

    -- Each bucket concentration: the bucket's eligible loans over all eligible loans, against the facility's limit.
    INSERT INTO t_line
    SELECT c.rule_code, s.side, 1, s.label, 'SUM', 1, 'POSITION_ASSIGNED_VALUE', 'LOANS', NULL, NULL, FALSE, NULL, NULL, NULL,
           CASE WHEN s.side = 'NUMERATOR' THEN c.bucket END, TRUE
    FROM (VALUES
        ('FAC_CONC_SECOND_LIEN', 'SECOND_LIEN', 'Second lien loans'),
        ('FAC_CONC_LAST_OUT', 'LAST_OUT', 'Last-out loans'),
        ('FAC_CONC_RECURRING', 'RECURRING', 'Recurring-revenue loans'),
        ('FAC_CONC_COV_LITE', 'COV_LITE', 'Covenant-lite loans'),
        ('FAC_CONC_NON_US', 'NON_US', 'Loans to non-US obligors'),
        ('FAC_CONC_FIXED_RATE', 'FIXED_RATE', 'Fixed-rate loans'),
        ('FAC_CONC_REVOLVER', 'REVOLVER', 'Loans with commitments still to fund'),
        ('FAC_CONC_SMALL_EBITDA', 'SMALL_EBITDA', 'Obligors with EBITDA under $10m')
    ) AS c(rule_code, bucket, label)
    CROSS JOIN LATERAL (VALUES ('NUMERATOR', c.label), ('DENOMINATOR', 'Eligible collateral')) AS s(side, label);
    INSERT INTO t_line
    SELECT c.rule_code, 'LIMIT', 1, 'Limit', 'VALUE', 1, c.attr, NULL, NULL, NULL, FALSE, NULL, NULL, NULL, NULL, FALSE
    FROM (VALUES
        ('FAC_CONC_SECOND_LIEN', 'FACILITY_CONC_SECOND_LIEN_PCT'), ('FAC_CONC_LAST_OUT', 'FACILITY_CONC_LAST_OUT_PCT'),
        ('FAC_CONC_RECURRING', 'FACILITY_CONC_RECURRING_PCT'), ('FAC_CONC_COV_LITE', 'FACILITY_CONC_COV_LITE_PCT'),
        ('FAC_CONC_NON_US', 'FACILITY_CONC_NON_US_PCT'), ('FAC_CONC_FIXED_RATE', 'FACILITY_CONC_FIXED_RATE_PCT'),
        ('FAC_CONC_REVOLVER', 'FACILITY_CONC_REVOLVER_PCT'), ('FAC_CONC_SMALL_EBITDA', 'FACILITY_CONC_SMALL_EBITDA_PCT')
    ) AS c(rule_code, attr);

    -- What puts a loan in each bucket, class or account set: (bucket, order, attribute, operator, value, compare attr, subject)
    CREATE TEMP TABLE t_bucket (bucket text, ord int, attribute_code text, operator text, value text, compare_attr text, subject text) ON COMMIT DROP;
    INSERT INTO t_bucket VALUES
        ('SECOND_LIEN', 1, 'CLO_LOAN_TYPE', 'equals', 'SECOND_LIEN', NULL, 'SEC'),
        ('LAST_OUT', 1, 'CLO_LOAN_TYPE', 'equals', 'FIRST_LIEN_LAST_OUT', NULL, 'SEC'),
        ('RECURRING', 1, 'IS_RECURRING_REVENUE', 'equals', 'true', NULL, 'SEC'),
        ('COV_LITE', 1, 'IS_COV_LITE', 'equals', 'true', NULL, 'SEC'),
        ('NON_US', 1, 'COUNTRY_OF_DOMICILE', 'not_equals', 'US', NULL, 'ISS'),
        ('FIXED_RATE', 1, 'IS_FIXED_RATE', 'equals', 'true', NULL, 'SEC'),
        -- Revolvers and delayed draws: the loans with a commitment still to fund.
        ('REVOLVER', 1, 'UNFUNDED_COMMITMENT_AMOUNT', 'gt', '0', NULL, NULL),
        ('SMALL_EBITDA', 1, 'COLLATERAL_EBITDA', 'lt', '10000000', NULL, NULL),
        ('PRINCIPAL_CASH', 1, 'BANK_ACCOUNT_PURPOSE', 'equals', 'PRINCIPAL_COLLECTION', NULL, NULL),
        ('UNRESTRICTED', 1, 'BANK_IS_RESTRICTED', 'not_equals', 'true', NULL, NULL),
        ('RATE_FL_LARGE', 1, 'CLO_LOAN_TYPE', 'equals', 'SENIOR_SECURED', NULL, 'SEC'),
        ('RATE_FL_LARGE', 2, 'IS_RECURRING_REVENUE', 'not_equals', 'true', NULL, 'SEC'),
        ('RATE_FL_LARGE', 3, 'COLLATERAL_EBITDA', 'gte', '25000000', NULL, NULL),
        ('RATE_FL_LARGE', 4, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_FL_LARGE', NULL),
        ('RATE_FL_MID', 1, 'CLO_LOAN_TYPE', 'equals', 'SENIOR_SECURED', NULL, 'SEC'),
        ('RATE_FL_MID', 2, 'IS_RECURRING_REVENUE', 'not_equals', 'true', NULL, 'SEC'),
        ('RATE_FL_MID', 3, 'COLLATERAL_EBITDA', 'gte', '10000000', NULL, NULL),
        ('RATE_FL_MID', 4, 'COLLATERAL_EBITDA', 'lt', '25000000', NULL, NULL),
        ('RATE_FL_MID', 5, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_FL_MID', NULL),
        ('RATE_FL_SMALL', 1, 'CLO_LOAN_TYPE', 'equals', 'SENIOR_SECURED', NULL, 'SEC'),
        ('RATE_FL_SMALL', 2, 'IS_RECURRING_REVENUE', 'not_equals', 'true', NULL, 'SEC'),
        ('RATE_FL_SMALL', 3, 'COLLATERAL_EBITDA', 'lt', '10000000', NULL, NULL),
        ('RATE_FL_SMALL', 4, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_FL_SMALL', NULL),
        ('RATE_LAST_OUT', 1, 'CLO_LOAN_TYPE', 'equals', 'FIRST_LIEN_LAST_OUT', NULL, 'SEC'),
        ('RATE_LAST_OUT', 2, 'IS_RECURRING_REVENUE', 'not_equals', 'true', NULL, 'SEC'),
        ('RATE_LAST_OUT', 3, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_LAST_OUT', NULL),
        ('RATE_RECURRING', 1, 'IS_RECURRING_REVENUE', 'equals', 'true', NULL, 'SEC'),
        ('RATE_RECURRING', 2, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_RECURRING', NULL),
        ('RATE_SECOND_LIEN', 1, 'CLO_LOAN_TYPE', 'equals', 'SECOND_LIEN', NULL, 'SEC'),
        ('RATE_SECOND_LIEN', 2, 'POSITION_ADVANCE_RATE', 'gt', NULL, 'FACILITY_ADV_RATE_SECOND_LIEN', NULL);
    INSERT INTO compliance.rule_measure_lines (
        rule_version_id, side, line_order, label, kind, sign, attribute_code, path, weight_attribute_code,
        value_path, transform, pct_attribute_code, pct_path, required, expression)
    SELECT v.id, l.side, l.line_order, l.label, l.kind, l.sign, l.attribute_code,
           COALESCE((SELECT path FROM t_path WHERE k = l.path_key), '[]'::jsonb), l.weight_attr,
           COALESCE((SELECT path FROM t_path WHERE k = l.value_path_key), '[]'::jsonb), l.transform,
           l.pct_attr, '[]'::jsonb, l.required, l.expression
    FROM t_line l
    JOIN compliance.rules r ON r.rule_code = l.rule_code AND r.client_id = v_client
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed';

    -- Line filters: eligibility on every eligible line (and as the total of each excess), then the bucket.
    INSERT INTO compliance.rule_conditions (
        rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator,
        measure_line_id, filter_role, attribute_dimension, compare_attribute_code)
    SELECT ml.rule_version_id, 'LINE', 1, f.ord, f.attribute_code, f.operator, f.value, 'AND', ml.id, f.role,
           CASE WHEN f.subject IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('relationship_path', (SELECT path FROM t_path WHERE k = f.subject)) END,
           f.compare_attr
    FROM compliance.rule_measure_lines ml
    JOIN compliance.rule_versions v ON v.id = ml.rule_version_id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed'
    JOIN compliance.rules r ON r.id = v.rule_id AND r.client_id = v_client
    JOIN t_line l ON l.rule_code = r.rule_code AND l.side = ml.side AND l.line_order = ml.line_order
    CROSS JOIN LATERAL (
        SELECT e.ord, e.attribute_code, e.operator, e.value, e.compare_attr, e.subject, 'WHERE' AS role
        FROM t_elig e WHERE l.eligible
        UNION ALL
        SELECT 100 + b.ord, b.attribute_code, b.operator, b.value, b.compare_attr, b.subject, 'WHERE'
        FROM t_bucket b WHERE b.bucket = l.bucket
        UNION ALL
        -- An excess is taken of all eligible collateral.
        SELECT e.ord, e.attribute_code, e.operator, e.value, e.compare_attr, e.subject, 'TOTAL'
        FROM t_elig e WHERE l.kind = 'EXCESS_OVER_PCT'
    ) AS f;

    -- The grouped concentrations read eligible loans only, through the same filters as BASE
    -- conditions. A limit read off the facility is reached from each loan through its pledge.
    INSERT INTO compliance.rule_conditions (
        rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator,
        attribute_dimension, compare_attribute_code, compare_dimension)
    SELECT v.id, 'BASE', 1, e.ord, e.attribute_code, e.operator, e.value, 'AND',
           CASE WHEN e.subject IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('relationship_path', (SELECT path FROM t_path WHERE k = e.subject)) END,
           e.compare_attr,
           CASE WHEN e.compare_attr IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('relationship_path', (SELECT path FROM t_path WHERE k = 'FAC')) END
    FROM compliance.rules r
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Operations hub sample seed'
    CROSS JOIN t_elig e
    WHERE r.rule_code IN ('FAC_CONC_OBLIGOR', 'FAC_CONC_INDUSTRY') AND r.client_id = v_client;

    -- The facility's tiered obligor and industry limits.
    SELECT id INTO v_fac FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-SPV-FAC' AND client_id = v_client;
    DELETE FROM compliance.rule_thresholds t
    USING compliance.rules r
    WHERE t.rule_id = r.id AND r.rule_code IN ('FAC_CONC_OBLIGOR', 'FAC_CONC_INDUSTRY') AND r.client_id = v_client AND t.entity_id = v_fac;
    INSERT INTO compliance.rule_thresholds (rule_id, entity_id, group_value, rank_from, rank_to, soft_limit_value, hard_limit_value, applies, notes)
    SELECT r.id, v_fac, NULL, x.rank_from, x.rank_to, x.soft, x.hard, TRUE, x.notes
    FROM (VALUES
        ('FAC_CONC_OBLIGOR', 1, 1, 9.0, 10.0, 'Largest obligor'),
        ('FAC_CONC_OBLIGOR', 2, 3, 6.75, 7.5, 'Second and third largest obligors'),
        ('FAC_CONC_OBLIGOR', 4, NULL, 4.5, 5.0, 'Every other obligor'),
        ('FAC_CONC_INDUSTRY', 1, 1, 18.0, 20.0, 'Largest industry'),
        ('FAC_CONC_INDUSTRY', 2, 2, 13.5, 15.0, 'Second largest industry'),
        ('FAC_CONC_INDUSTRY', 3, NULL, 10.8, 12.0, 'Every other industry')
    ) AS x(rule_code, rank_from, rank_to, soft, hard, notes)
    JOIN compliance.rules r ON r.rule_code = x.rule_code AND r.client_id = v_client;
END $$;

NOTIFY pgrst, 'reload schema';
