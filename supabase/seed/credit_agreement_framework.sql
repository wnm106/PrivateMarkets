-- The credit agreement analysis framework and the shared house playbook (docs/DOCUMENT_ANALYSIS.md).
--
-- The framework is what a credit agreement is read into: 5 domains of canonical fields, a 100-point
-- rubric of 4 pillars, hard caps that no economics can outscore, and the baskets day-one leakage adds
-- up. The playbook is the house standard each criterion is held to, the share of points each tier
-- earns, and the variance and leakage bands. Both are shared rows (no client); a client publishes its
-- own playbook (Document templates, Playbook) and it wins over this one. Safe to run again: a version
-- already here is left as it is.

DO $seed$
DECLARE
    v_type UUID;
BEGIN
    SELECT id INTO v_type FROM docs.document_types WHERE client_id IS NULL AND type_code = 'CREDIT_AGREEMENT';
    IF v_type IS NULL THEN
        RAISE NOTICE 'No shared CREDIT_AGREEMENT document type; nothing seeded.';
        RETURN;
    END IF;

    INSERT INTO docs.frameworks (client_id, type_id, code, name, version, status, definition, notes, published_at)
    SELECT NULL, v_type, 'CREDIT_AGREEMENT', 'Credit agreement', 1, 'PUBLISHED', $framework$
{
  "autoAnalyze": true,
  "instructions": "The documents are credit agreements for direct lending: senior secured term loans, delayed draw term loans and revolvers to sponsor-backed borrowers, with their amendments, side letters, fee letters and intercreditor agreements. The reader is the lender. Risk hides in definitions, baskets and cross-references, so read the definitions given before answering.",
  "domains": [
    { "code": "ECONOMICS", "label": "Economics and structure", "description": "Facilities, commitments, pricing, original issue discount, call protection, maturity, amortization and the excess cash flow sweep.", "topics": ["FACILITY_SIZE", "PRICING", "FEES", "MATURITY_AND_REPAYMENT"], "keywords": ["Applicable Margin", "Applicable Rate", "Term SOFR", "Commitment", "Maturity Date", "Prepayment Premium", "Excess Cash Flow", "amortization", "original issue discount"] },
    { "code": "COVENANTS", "label": "Financial covenants and EBITDA", "description": "Maintenance or springing financial covenants and their levels, the definition of EBITDA and its add-backs, and equity cures.", "topics": ["FINANCIAL_COVENANTS"], "keywords": ["Financial Covenant", "Total Leverage Ratio", "Net Leverage Ratio", "Fixed Charge Coverage Ratio", "Consolidated EBITDA", "add-back", "run-rate", "cost savings", "synergies", "Cure Right", "Cure Amount", "Specified Equity Contribution", "Test Period"] },
    { "code": "BASKETS", "label": "Negative covenants and baskets", "description": "Debt, liens, investments, restricted payments, asset sales and how baskets are sized, reclassified and stacked.", "topics": ["RESTRICTIONS"], "keywords": ["Incremental", "Incremental Facilities", "Free and Clear", "Permitted Indebtedness", "Permitted Liens", "Permitted Investments", "Restricted Payments", "Unrestricted Subsidiary", "Asset Sale", "Disposition", "Reinvestment", "reclassify", "greater of"] },
    { "code": "LME", "label": "LME and structural protections", "description": "Protections against liability management: J.Crew, Serta, Chewy and double-dip blockers, most favored nation pricing, and the votes needed to amend sacred rights.", "topics": ["COLLATERAL_AND_GUARANTEES", "RESTRICTIONS"], "keywords": ["Material Intellectual Property", "Unrestricted Subsidiary", "subordinate", "subordination", "pro rata", "Required Lenders", "each Lender directly and adversely affected", "release of", "Guarantor", "non-Wholly Owned", "most favored nation", "MFN", "Effective Yield", "Amendments and Waivers", "open market purchase"] },
    { "code": "REPORTING", "label": "Reporting and defaults", "description": "Financial reporting deadlines, the compliance certificate, events of default and their thresholds and grace periods, change of control and portability, and assignments and the disqualified lender list.", "topics": ["REPORTING", "DEFAULTS_AND_REMEDIES", "TRANSFERS"], "keywords": ["Financial Statements", "within 45 days", "within 90 days", "within 120 days", "Compliance Certificate", "Event of Default", "Cross-Default", "Threshold Amount", "Change of Control", "Permitted Holders", "portability", "Disqualified Lenders", "Disqualified Institution", "Assignments"] }
  ],
  "fields": [
    { "code": "facility_types", "domain": "ECONOMICS", "label": "Facilities", "type": "list", "guidance": "Every facility the agreement provides.", "options": [ { "code": "TERM_LOAN", "label": "Term loan" }, { "code": "DDTL", "label": "Delayed draw term loan" }, { "code": "REVOLVER", "label": "Revolver" }, { "code": "LC", "label": "Letter of credit facility" }, { "code": "OTHER", "label": "Other" } ], "keywords": ["Term Loan", "Delayed Draw", "Revolving"] },
    { "code": "total_commitment_usd", "domain": "ECONOMICS", "label": "Total commitments", "type": "usd", "guidance": "The aggregate commitments at closing across every facility.", "better": null, "keywords": ["Commitments", "aggregate principal amount"] },
    { "code": "term_loan_usd", "domain": "ECONOMICS", "label": "Term loan commitment", "type": "usd", "guidance": "The closing term loan commitment, not counting delayed draw.", "keywords": ["Term Loan Commitment"] },
    { "code": "ddtl_usd", "domain": "ECONOMICS", "label": "Delayed draw commitment", "type": "usd", "guidance": "The delayed draw term loan commitment.", "keywords": ["Delayed Draw Term Loan Commitment"] },
    { "code": "revolver_usd", "domain": "ECONOMICS", "label": "Revolving commitment", "type": "usd", "guidance": "The revolving credit commitment.", "keywords": ["Revolving Commitment"] },
    { "code": "base_rate", "domain": "ECONOMICS", "label": "Benchmark", "type": "enum", "guidance": "The benchmark the term loan bears interest over.", "options": [ { "code": "SOFR", "label": "Term SOFR" }, { "code": "ABR", "label": "Base rate" }, { "code": "OTHER", "label": "Other" } ], "keywords": ["Term SOFR", "Base Rate"] },
    { "code": "spread_bps", "domain": "ECONOMICS", "label": "Spread", "type": "bps", "guidance": "The applicable margin over the benchmark on the term loan at closing (the opening level of any grid).", "better": "higher", "materialChange": 0.1, "keywords": ["Applicable Margin", "Applicable Rate", "per annum"] },
    { "code": "floor_bps", "domain": "ECONOMICS", "label": "Benchmark floor", "type": "bps", "guidance": "The floor on the benchmark. 0 when the floor is zero; ABSENT when there is none.", "better": "higher", "keywords": ["Floor"] },
    { "code": "pricing_grid", "domain": "ECONOMICS", "label": "Pricing grid", "type": "schedule", "guidance": "The margin at each leverage level of the grid, as period (the leverage level as written) and value (bps). ABSENT when pricing is flat.", "keywords": ["Pricing Level", "Pricing Grid"] },
    { "code": "oid_pct", "domain": "ECONOMICS", "label": "Original issue discount", "type": "pct", "guidance": "Upfront fee or original issue discount as a percent of par (2 points is 2).", "better": "higher", "keywords": ["original issue discount", "upfront fee", "OID"] },
    { "code": "call_protection", "domain": "ECONOMICS", "label": "Call protection", "type": "enum", "guidance": "The prepayment premium on voluntary repayment or repricing.", "options": [ { "code": "MAKE_WHOLE", "label": "Make-whole in year one" }, { "code": "STEPDOWN_102_101", "label": "102 / 101 / par" }, { "code": "STEPDOWN_101", "label": "101 / par" }, { "code": "SOFT_CALL_ONLY", "label": "Soft call on repricing only" }, { "code": "NONE", "label": "Par at close" } ], "keywords": ["Prepayment Premium", "Applicable Premium", "Make-Whole", "Repricing Transaction", "soft call"] },
    { "code": "call_protection_months", "domain": "ECONOMICS", "label": "Call protection period", "type": "months", "guidance": "How many months from closing any premium lasts.", "better": "higher", "keywords": ["Prepayment Premium"] },
    { "code": "maturity_date", "domain": "ECONOMICS", "label": "Term loan maturity", "type": "date", "guidance": "The term loan maturity date.", "keywords": ["Maturity Date"] },
    { "code": "amortization_pct_annual", "domain": "ECONOMICS", "label": "Amortization", "type": "pct", "guidance": "Scheduled amortization of the term loan per year, as a percent of the original principal (1% a year paid 0.25% quarterly is 1).", "better": "higher", "keywords": ["amortization", "Repayment Date", "installment"] },
    { "code": "ecf_sweep_pct", "domain": "ECONOMICS", "label": "Excess cash flow sweep", "type": "pct", "guidance": "The top percentage of Excess Cash Flow that must prepay the loans.", "better": "higher", "keywords": ["Excess Cash Flow", "ECF Percentage"] },
    { "code": "ecf_stepdowns", "domain": "ECONOMICS", "label": "Sweep step-downs", "type": "schedule", "guidance": "The sweep percentage at each leverage level, as period (the leverage level as written) and value (percent).", "keywords": ["ECF Percentage", "Excess Cash Flow"] },
    { "code": "closing_leverage", "domain": "ECONOMICS", "label": "Closing leverage", "type": "multiple", "guidance": "Total (or first lien) net leverage at closing, when the agreement states it or ties a ratio test to it.", "keywords": ["Closing Date", "Leverage Ratio"] },
    { "code": "closing_ebitda_usd", "domain": "ECONOMICS", "label": "Closing EBITDA", "type": "usd", "guidance": "EBITDA as the agreement states it at closing (often in a schedule of quarterly EBITDA for the test periods before closing, or as the base for grower baskets). Add up four quarters when only quarters are given.", "keywords": ["Consolidated EBITDA", "Closing Date", "fiscal quarter"] },

    { "code": "maintenance_covenant", "domain": "COVENANTS", "label": "Maintenance covenant", "type": "enum", "guidance": "What financial covenants are tested and on which loans.", "options": [ { "code": "FULL_LEVERAGE_AND_FCCR", "label": "Quarterly leverage and fixed charge coverage on all tranches" }, { "code": "LEVERAGE_ONLY", "label": "Quarterly leverage only" }, { "code": "SPRINGING_REVOLVER", "label": "Springing, for the revolver only" }, { "code": "NONE", "label": "No financial covenant" } ], "keywords": ["Financial Covenant", "shall not permit", "Total Leverage Ratio", "Fixed Charge Coverage Ratio", "Springing"] },
    { "code": "leverage_covenant_levels", "domain": "COVENANTS", "label": "Leverage covenant levels", "type": "schedule", "guidance": "The maximum leverage ratio by test period, as period (the fiscal quarter as written) and value (turns).", "keywords": ["Total Leverage Ratio", "Test Period"] },
    { "code": "covenant_cushion_pct", "domain": "COVENANTS", "label": "Covenant cushion", "type": "pct", "guidance": "How far the opening covenant level sits above closing leverage or the model, as a percent, when the agreement or its schedule gives both.", "better": "lower", "keywords": ["cushion", "headroom"] },
    { "code": "springing_trigger_pct", "domain": "COVENANTS", "label": "Springing trigger", "type": "pct", "guidance": "For a springing covenant, the revolver usage (percent of commitments) that triggers the test.", "better": "lower", "keywords": ["Springing", "Revolving Credit Exposure", "Test Condition"] },
    { "code": "fccr_level", "domain": "COVENANTS", "label": "Fixed charge coverage level", "type": "multiple", "guidance": "The minimum fixed charge coverage ratio at closing.", "better": "higher", "keywords": ["Fixed Charge Coverage Ratio"] },
    { "code": "addback_cap_pct", "domain": "COVENANTS", "label": "Add-back cap", "type": "pct", "guidance": "The cap on add-backs for cost savings, synergies and similar items in Consolidated EBITDA, as a percent of EBITDA (aggregate across the capped categories). ABSENT when they are uncapped.", "better": "lower", "materialChange": 0.2, "keywords": ["Consolidated EBITDA", "cost savings", "synergies", "shall not exceed", "% of Consolidated EBITDA"] },
    { "code": "addback_uncapped_categories", "domain": "COVENANTS", "label": "Uncapped add-backs", "type": "boolean", "guidance": "Yes when any category of cost savings, synergies, restructuring or similar add-backs sits outside the cap.", "keywords": ["Consolidated EBITDA", "restructuring", "without limitation", "not subject to"] },
    { "code": "addback_lookforward_months", "domain": "COVENANTS", "label": "Add-back look-forward", "type": "months", "guidance": "How many months after the action the expected cost savings or synergies must be realized within.", "better": "lower", "keywords": ["months after", "reasonably expected to be realized", "run-rate"] },
    { "code": "ebitda_run_rate_revenue", "domain": "COVENANTS", "label": "Projected revenue add-backs", "type": "boolean", "guidance": "Yes when EBITDA may add back projected revenue, run-rate from new or unsigned contracts, or initiatives not yet implemented.", "keywords": ["new contracts", "run-rate", "revenue", "expected"] },
    { "code": "ebitda_definition_quality", "domain": "COVENANTS", "label": "EBITDA definition", "type": "enum", "guidance": "How tight the definition of Consolidated EBITDA is.", "options": [ { "code": "STRICT_GAAP", "label": "Strict GAAP", "description": "GAAP with only specific, capped non-cash and non-recurring items" }, { "code": "STANDARD", "label": "Standard", "description": "Usual non-recurring, restructuring and transaction add-backs, certified by an officer" }, { "code": "LOOSE", "label": "Loose", "description": "Broad or uncapped add-backs, projected revenue or pro forma for unimplemented initiatives" } ], "keywords": ["Consolidated EBITDA", "Consolidated Net Income"] },
    { "code": "equity_cure_per_4q", "domain": "COVENANTS", "label": "Cures in any four quarters", "type": "number", "guidance": "How many equity cures may be made in any four consecutive fiscal quarters.", "better": "lower", "keywords": ["Cure Right", "four consecutive fiscal quarters"] },
    { "code": "equity_cure_total", "domain": "COVENANTS", "label": "Cures over the life", "type": "number", "guidance": "How many equity cures may be made over the life of the facility.", "better": "lower", "keywords": ["Cure Right", "life of"] },
    { "code": "equity_cure_mandatory_paydown", "domain": "COVENANTS", "label": "Cure must repay debt", "type": "boolean", "guidance": "Yes when the cure amount must prepay the loans.", "keywords": ["Cure Amount", "prepay"] },
    { "code": "equity_cure_netting", "domain": "COVENANTS", "label": "Cure cash netted", "type": "boolean", "guidance": "Yes when the cure cash may be netted against debt for leverage in the cured quarter or later quarters.", "keywords": ["Cure Amount", "netting", "reduction of Indebtedness"] },
    { "code": "equity_cure_builder_credit", "domain": "COVENANTS", "label": "Cure builds baskets", "type": "boolean", "guidance": "Yes when the cure amount counts toward the builder (available amount) basket or other baskets.", "keywords": ["Cure Amount", "Available Amount", "Cumulative Credit"] },

    { "code": "incremental_free_clear", "domain": "BASKETS", "label": "Free-and-clear incremental", "type": "basket", "guidance": "The incremental facility amount available regardless of any ratio.", "keywords": ["Incremental", "Free and Clear", "Fixed Incremental Amount", "greater of"] },
    { "code": "incremental_ratio_test", "domain": "BASKETS", "label": "Incremental ratio test", "type": "enum", "guidance": "The leverage test for ratio incremental debt against leverage at closing.", "options": [ { "code": "BELOW_CLOSING", "label": "Below closing leverage" }, { "code": "CLOSING_LEVERAGE", "label": "At closing leverage" }, { "code": "ABOVE_CLOSING", "label": "Above closing leverage or a step-up" }, { "code": "NONE", "label": "No ratio incremental" } ], "keywords": ["Incremental", "Ratio Amount", "Leverage Ratio"] },
    { "code": "general_debt_basket", "domain": "BASKETS", "label": "General debt basket", "type": "basket", "guidance": "The general basket for other indebtedness.", "keywords": ["Indebtedness", "general basket", "greater of"] },
    { "code": "general_lien_basket", "domain": "BASKETS", "label": "General lien basket", "type": "basket", "guidance": "The general basket for other liens.", "keywords": ["Permitted Liens", "Liens", "greater of"] },
    { "code": "unsub_permitted", "domain": "BASKETS", "label": "Unrestricted subsidiaries allowed", "type": "boolean", "guidance": "Yes when the borrower may designate unrestricted subsidiaries.", "keywords": ["Unrestricted Subsidiary", "designate"] },
    { "code": "unsub_investment_basket", "domain": "BASKETS", "label": "Investments in unrestricted subsidiaries", "type": "basket", "guidance": "The basket for investments in unrestricted subsidiaries (or the general investment basket when that is how they are made). ABSENT when unrestricted subsidiaries are not allowed.", "keywords": ["Investments", "Unrestricted Subsidiary", "greater of"] },
    { "code": "general_investment_basket", "domain": "BASKETS", "label": "General investment basket", "type": "basket", "guidance": "The general basket for other investments.", "keywords": ["Permitted Investments", "greater of"] },
    { "code": "ratio_investments", "domain": "BASKETS", "label": "Ratio-based investments", "type": "boolean", "guidance": "Yes when unlimited investments are allowed subject to a leverage ratio.", "keywords": ["Investments", "Leverage Ratio", "pro forma"] },
    { "code": "rp_day1_basket", "domain": "BASKETS", "label": "Restricted payments general basket", "type": "basket", "guidance": "The basket for dividends and buybacks available from closing, not counting the builder basket.", "keywords": ["Restricted Payments", "greater of", "dividends"] },
    { "code": "rp_builder_basket", "domain": "BASKETS", "label": "Builder basket", "type": "boolean", "guidance": "Yes when there is a builder (available amount, cumulative credit) basket for restricted payments.", "keywords": ["Available Amount", "Cumulative Credit", "Builder Basket"] },
    { "code": "rp_ratio_test", "domain": "BASKETS", "label": "Restricted payments ratio test", "type": "enum", "guidance": "When unlimited restricted payments are allowed against closing leverage.", "options": [ { "code": "PROHIBITED_UNTIL_DELEVER", "label": "Only once leverage is well below closing (0.75x or more)" }, { "code": "AT_CLOSING_LEVERAGE", "label": "At or below closing leverage, with a builder" }, { "code": "AT_OR_ABOVE_CLOSING", "label": "At or above closing leverage" }, { "code": "NONE", "label": "No ratio restricted payments" } ], "keywords": ["Restricted Payments", "Leverage Ratio", "pro forma"] },
    { "code": "asset_sale_sweep_pct", "domain": "BASKETS", "label": "Asset sale sweep", "type": "pct", "guidance": "The top percentage of net proceeds of asset sales that must prepay the loans.", "better": "higher", "keywords": ["Net Proceeds", "Asset Sale", "Disposition", "prepay"] },
    { "code": "asset_sale_stepdowns", "domain": "BASKETS", "label": "Asset sale step-downs", "type": "boolean", "guidance": "Yes when the asset sale sweep steps down with leverage.", "keywords": ["Asset Sale Percentage", "step-down"] },
    { "code": "asset_sale_reinvestment_days", "domain": "BASKETS", "label": "Reinvestment period", "type": "days", "guidance": "The days the borrower has to reinvest proceeds before they must prepay, including any committed extension (365 days plus 180 committed is 545).", "better": "lower", "keywords": ["Reinvestment", "reinvest", "days"] },
    { "code": "reclassification", "domain": "BASKETS", "label": "Reclassification", "type": "enum", "guidance": "Whether debt, liens or investments made under a fixed or grower basket may later be reclassified under a ratio basket.", "options": [ { "code": "NONE", "label": "No reclassification" }, { "code": "ONE_WAY", "label": "One way, into ratio baskets" }, { "code": "UNRESTRICTED", "label": "Unrestricted" } ], "keywords": ["reclassify", "reclassification", "divide"] },
    { "code": "basket_stacking", "domain": "BASKETS", "label": "Stacking", "type": "enum", "guidance": "Whether baskets may be combined for one transaction.", "options": [ { "code": "NONE", "label": "Not allowed" }, { "code": "LIMITED", "label": "In limited cases" }, { "code": "UNRESTRICTED", "label": "Automatic for all baskets" } ], "keywords": ["in part under", "combination", "divide, classify"] },

    { "code": "jcrew_blocker", "domain": "LME", "label": "J.Crew blocker", "type": "enum", "guidance": "Whether material intellectual property (or other material assets) may be moved or exclusively licensed to an unrestricted subsidiary or non-guarantor, including through the investment baskets.", "options": [ { "code": "HARD", "label": "Hard prohibition, no trapdoor", "description": "No transfer or exclusive license of material IP to an unrestricted subsidiary, and no basket usable for it" }, { "code": "QUALIFIED", "label": "Blocker with carve-outs", "description": "Covers material IP but with carve-outs or vague materiality qualifiers" }, { "code": "NONE", "label": "No blocker", "description": "No blocker, or basket capacity usable for IP transfers" } ], "keywords": ["Material Intellectual Property", "Unrestricted Subsidiary", "exclusive license", "intellectual property"] },
    { "code": "serta_blocker", "domain": "LME", "label": "Serta blocker", "type": "enum", "guidance": "Whether the liens or right of payment of the loans may be subordinated without the consent of each affected lender.", "options": [ { "code": "ALL_LENDERS_FULL", "label": "Each affected lender must consent, no exception", "description": "Sacred right covers subordination of liens and of payment" }, { "code": "OPEN_MARKET_EXCEPTION", "label": "Each affected lender, except an offer to all lenders", "description": "Sacred right with an exception for a transaction offered to all lenders or an open market purchase" }, { "code": "NONE", "label": "Majority lenders can prime", "description": "Required Lenders may subordinate" } ], "keywords": ["subordinate", "subordination", "each Lender directly and adversely affected", "priority", "open market purchase"] },
    { "code": "chewy_blocker", "domain": "LME", "label": "Chewy blocker", "type": "enum", "guidance": "When a guarantor is released because it stops being wholly owned.", "options": [ { "code": "FMV_BONA_FIDE", "label": "Only on a bona fide sale for fair value", "description": "Release needs a bona fide sale to a third party that is not an affiliate, for fair market value" }, { "code": "BONA_FIDE_ONLY", "label": "Bona fide sale, no fair value test", "description": "A bona fide purpose is needed but not fair value or a minority threshold" }, { "code": "NONE", "label": "Automatic release", "description": "Released as soon as it is not wholly owned, even on a sliver of equity to an affiliate" } ], "keywords": ["release", "Guarantor", "Wholly Owned", "non-Wholly Owned", "bona fide", "fair market value"] },
    { "code": "plenum_double_dip", "domain": "LME", "label": "Double-dip protection", "type": "enum", "guidance": "Whether non-guarantor restricted subsidiaries may incur debt guaranteed by the loan parties, or be funded by intercompany loans, so a creditor gets two claims (double-dip, Plenum).", "options": [ { "code": "FULL", "label": "Blocked" }, { "code": "INTERCOMPANY_CAP", "label": "Limited by intercompany caps only" }, { "code": "NONE", "label": "Not limited" } ], "keywords": ["Non-Guarantor", "intercompany", "Guarantee", "Restricted Subsidiary that is not a Guarantor"] },
    { "code": "sacred_rights", "domain": "LME", "label": "Sacred rights", "type": "enum", "guidance": "The consent needed to change principal, rate, maturity, pro rata sharing and the waterfall, and to release collateral.", "options": [ { "code": "CLEAN", "label": "Each affected lender on every sacred right; two-thirds for collateral" }, { "code": "STANDARD", "label": "Standard: each affected lender; collateral by supermajority" }, { "code": "LOOSE", "label": "Loose thresholds, or minority holders disenfranchised" } ], "keywords": ["Amendments and Waivers", "each Lender directly and adversely affected", "Supermajority", "all or substantially all"] },
    { "code": "collateral_release_pct", "domain": "LME", "label": "Collateral release consent", "type": "pct", "guidance": "The share of lenders whose consent releases all or substantially all collateral.", "better": "higher", "keywords": ["all or substantially all", "Collateral", "release"] },
    { "code": "mfn_present", "domain": "LME", "label": "MFN", "type": "boolean", "guidance": "Yes when incremental or other pari debt priced above the loans raises their margin (most favored nation).", "keywords": ["most favored nation", "MFN", "Effective Yield"] },
    { "code": "mfn_bps", "domain": "LME", "label": "MFN cushion", "type": "bps", "guidance": "How far above the loans' yield other debt may price before the MFN applies.", "better": "lower", "keywords": ["Effective Yield", "basis points"] },
    { "code": "mfn_life_of_loan", "domain": "LME", "label": "MFN for the life of the loan", "type": "boolean", "guidance": "Yes when the MFN has no sunset.", "keywords": ["MFN", "months after the Closing Date"] },
    { "code": "mfn_sunset_months", "domain": "LME", "label": "MFN sunset", "type": "months", "guidance": "Months after closing the MFN stops applying. ABSENT when it does not end.", "better": "higher", "keywords": ["MFN", "months after the Closing Date"] },
    { "code": "mfn_scope", "domain": "LME", "label": "MFN scope", "type": "enum", "guidance": "Which debt the MFN covers.", "options": [ { "code": "ALL_PARI_DEBT", "label": "All pari passu debt" }, { "code": "TERM_LOANS_ONLY", "label": "Incremental term loans only" }, { "code": "EXCLUDED", "label": "Broad exclusions" } ], "keywords": ["MFN", "Incremental Term Loans", "pari passu"] },

    { "code": "monthly_financials", "domain": "REPORTING", "label": "Monthly financials", "type": "boolean", "guidance": "Yes when monthly financial statements must be delivered.", "keywords": ["monthly", "each fiscal month"] },
    { "code": "quarterly_reporting_days", "domain": "REPORTING", "label": "Quarterly deadline", "type": "days", "guidance": "Days after quarter end the quarterly financials are due (the regular deadline, not a first-year extension).", "better": "lower", "keywords": ["within 45 days", "fiscal quarter", "Financial Statements"] },
    { "code": "annual_reporting_days", "domain": "REPORTING", "label": "Annual deadline", "type": "days", "guidance": "Days after year end the audited annual financials are due.", "better": "lower", "keywords": ["within 90 days", "within 120 days", "fiscal year", "audited"] },
    { "code": "compliance_certificate", "domain": "REPORTING", "label": "Compliance certificate", "type": "boolean", "guidance": "Yes when a compliance certificate must come with the financials.", "keywords": ["Compliance Certificate"] },
    { "code": "cross_default_usd", "domain": "REPORTING", "label": "Cross-default threshold", "type": "usd", "guidance": "The amount of other debt whose default is an event of default (the Threshold Amount).", "better": "lower", "keywords": ["Threshold Amount", "Cross-Default", "Material Indebtedness"] },
    { "code": "payment_grace_days", "domain": "REPORTING", "label": "Interest grace period", "type": "days", "guidance": "Days of grace for a missed interest payment.", "better": "lower", "keywords": ["Event of Default", "business days", "interest"] },
    { "code": "covenant_grace_days", "domain": "REPORTING", "label": "Covenant grace period", "type": "days", "guidance": "Days of grace for a breach of the affirmative covenants after notice.", "better": "lower", "keywords": ["Event of Default", "30 days after", "notice"] },
    { "code": "change_of_control", "domain": "REPORTING", "label": "Change of control", "type": "enum", "guidance": "What a change of control is and whether it is portable.", "options": [ { "code": "STRICT_EOD", "label": "Event of default, no portability" }, { "code": "PORTABLE_STRICT", "label": "Portable only under strict leverage and sponsor tests" }, { "code": "PORTABLE_BROAD", "label": "Broadly portable at closing leverage" } ], "keywords": ["Change of Control", "Permitted Holders", "Qualifying IPO", "portability"] },
    { "code": "assignment_free_on_eod", "domain": "REPORTING", "label": "Free assignment after a default", "type": "boolean", "guidance": "Yes when borrower consent to assignments falls away after a payment or bankruptcy event of default.", "keywords": ["Assignments", "consent of the Borrower", "Event of Default"] },
    { "code": "dq_list_scope", "domain": "REPORTING", "label": "Disqualified lenders", "type": "enum", "guidance": "Who the disqualified lender list may name, and whether it holds after a default.", "options": [ { "code": "COMPETITORS_ONLY", "label": "Direct competitors only" }, { "code": "STANDARD", "label": "Competitors and named institutions" }, { "code": "BROAD", "label": "Broad: blocks credit funds or CLOs, even after a default" } ], "keywords": ["Disqualified Lender", "Disqualified Institution", "competitor"] }
  ],
  "pillars": [
    { "code": "LME", "label": "LME and collateral protection", "description": "Resistance to liability management, structural subordination and priming." },
    { "code": "COVENANTS", "label": "Financial covenants and EBITDA quality", "description": "How real the earnings base is and how early the tripwires sit." },
    { "code": "BASKETS", "label": "Negative covenants and basket tightness", "description": "Day-one and future cash and collateral leakage capacity." },
    { "code": "ECONOMICS", "label": "Economics, control and reporting", "description": "Downside protection on pricing, exit and information." }
  ],
  "criteria": [
    { "code": "JCREW", "pillar": "LME", "label": "J.Crew blocker", "maxPoints": 8, "fields": ["jcrew_blocker"], "tiers": [
      { "tier": "STRONG", "label": "Hard prohibition on moving material IP", "when": { "field": "jcrew_blocker", "op": "eq", "value": "HARD" } },
      { "tier": "MARKET", "label": "Blocker with carve-outs", "when": { "field": "jcrew_blocker", "op": "eq", "value": "QUALIFIED" } },
      { "tier": "WEAK", "label": "No blocker" } ] },
    { "code": "SERTA", "pillar": "LME", "label": "Serta blocker", "maxPoints": 8, "fields": ["serta_blocker"], "tiers": [
      { "tier": "STRONG", "label": "Each affected lender to subordinate", "when": { "field": "serta_blocker", "op": "eq", "value": "ALL_LENDERS_FULL" } },
      { "tier": "MARKET", "label": "Each affected lender, open market loophole", "when": { "field": "serta_blocker", "op": "eq", "value": "OPEN_MARKET_EXCEPTION" } },
      { "tier": "WEAK", "label": "Majority can prime" } ] },
    { "code": "CHEWY", "pillar": "LME", "label": "Chewy blocker", "maxPoints": 6, "fields": ["chewy_blocker"], "tiers": [
      { "tier": "STRONG", "label": "Release only on a bona fide sale for fair value", "when": { "field": "chewy_blocker", "op": "eq", "value": "FMV_BONA_FIDE" } },
      { "tier": "MARKET", "label": "Bona fide sale, no fair value test", "when": { "field": "chewy_blocker", "op": "eq", "value": "BONA_FIDE_ONLY" } },
      { "tier": "WEAK", "label": "Automatic release" } ] },
    { "code": "DOUBLE_DIP", "pillar": "LME", "label": "Plenum and double-dip", "maxPoints": 4, "fields": ["plenum_double_dip"], "tiers": [
      { "tier": "STRONG", "label": "Blocked", "when": { "field": "plenum_double_dip", "op": "eq", "value": "FULL" } },
      { "tier": "MARKET", "label": "Intercompany caps only", "when": { "field": "plenum_double_dip", "op": "eq", "value": "INTERCOMPANY_CAP" } },
      { "tier": "WEAK", "label": "Not limited" } ] },
    { "code": "SACRED_RIGHTS", "pillar": "LME", "label": "Sacred rights and voting", "maxPoints": 4, "fields": ["sacred_rights", "collateral_release_pct"], "tiers": [
      { "tier": "STRONG", "label": "Clean sacred rights", "when": { "field": "sacred_rights", "op": "eq", "value": "CLEAN" } },
      { "tier": "MARKET", "label": "Standard thresholds", "when": { "field": "sacred_rights", "op": "eq", "value": "STANDARD" } },
      { "tier": "WEAK", "label": "Loose thresholds" } ] },

    { "code": "MAINTENANCE", "pillar": "COVENANTS", "label": "Maintenance covenant", "maxPoints": 8, "fields": ["maintenance_covenant", "springing_trigger_pct"], "tiers": [
      { "tier": "STRONG", "label": "Leverage and coverage on every tranche", "when": { "field": "maintenance_covenant", "op": "eq", "value": "FULL_LEVERAGE_AND_FCCR" } },
      { "tier": "MARKET", "label": "Leverage only", "when": { "field": "maintenance_covenant", "op": "eq", "value": "LEVERAGE_ONLY" } },
      { "tier": "WEAK", "label": "Covenant-lite" } ] },
    { "code": "ADDBACK_CAP", "pillar": "COVENANTS", "label": "EBITDA add-back cap", "maxPoints": 7, "fields": ["addback_cap_pct", "addback_uncapped_categories", "addback_lookforward_months"], "tiers": [
      { "tier": "STRONG", "label": "At most 15%, 12-month look-forward", "when": { "all": [
        { "field": "addback_cap_pct", "op": "lte", "value": 15 },
        { "field": "addback_lookforward_months", "op": "lte", "value": 12 },
        { "not": { "field": "addback_uncapped_categories", "op": "isTrue" } } ] } },
      { "tier": "MARKET", "label": "20 to 25%, 18-month look-forward", "when": { "all": [
        { "field": "addback_cap_pct", "op": "lte", "value": 25 },
        { "field": "addback_lookforward_months", "op": "lte", "value": 18 },
        { "not": { "field": "addback_uncapped_categories", "op": "isTrue" } } ] } },
      { "tier": "WEAK", "label": "Above 25%, uncapped, or 24 months or more" } ] },
    { "code": "EBITDA_DEFINITION", "pillar": "COVENANTS", "label": "EBITDA definition", "maxPoints": 5, "fields": ["ebitda_definition_quality", "ebitda_run_rate_revenue"], "tiers": [
      { "tier": "STRONG", "label": "Strict GAAP", "when": { "all": [
        { "field": "ebitda_definition_quality", "op": "eq", "value": "STRICT_GAAP" },
        { "not": { "field": "ebitda_run_rate_revenue", "op": "isTrue" } } ] } },
      { "tier": "MARKET", "label": "Standard add-backs", "when": { "all": [
        { "field": "ebitda_definition_quality", "op": "in", "value": ["STRICT_GAAP", "STANDARD"] },
        { "not": { "field": "ebitda_run_rate_revenue", "op": "isTrue" } } ] } },
      { "tier": "WEAK", "label": "Projected revenue or loose add-backs" } ] },
    { "code": "EQUITY_CURE", "pillar": "COVENANTS", "label": "Equity cure", "maxPoints": 5, "fields": ["equity_cure_per_4q", "equity_cure_total", "equity_cure_mandatory_paydown", "equity_cure_netting", "equity_cure_builder_credit"], "tiers": [
      { "tier": "STRONG", "label": "Two in four, five in all, repays debt, no netting", "when": { "all": [
        { "field": "equity_cure_per_4q", "op": "lte", "value": 2 },
        { "field": "equity_cure_total", "op": "lte", "value": 5 },
        { "field": "equity_cure_mandatory_paydown", "op": "isTrue" },
        { "not": { "field": "equity_cure_netting", "op": "isTrue" } },
        { "not": { "field": "equity_cure_builder_credit", "op": "isTrue" } } ] } },
      { "tier": "MARKET", "label": "Two in four, five in all", "when": { "all": [
        { "field": "equity_cure_per_4q", "op": "lte", "value": 2 },
        { "field": "equity_cure_total", "op": "lte", "value": 5 },
        { "not": { "field": "equity_cure_builder_credit", "op": "isTrue" } } ] } },
      { "tier": "WEAK", "label": "Loose or unlimited cures" } ] },

    { "code": "INCREMENTAL", "pillar": "BASKETS", "label": "Incremental debt capacity", "maxPoints": 7, "fields": ["incremental_free_clear", "incremental_ratio_test"], "tiers": [
      { "tier": "STRONG", "label": "At most 0.5x, ratio locked at closing", "when": { "all": [
        { "field": "incremental_free_clear", "measure": "xEbitda", "op": "lte", "value": 0.5 },
        { "field": "incremental_ratio_test", "op": "in", "value": ["BELOW_CLOSING", "CLOSING_LEVERAGE", "NONE"] } ] } },
      { "tier": "MARKET", "label": "0.75x to 1.0x, closing leverage", "when": { "all": [
        { "field": "incremental_free_clear", "measure": "xEbitda", "op": "lte", "value": 1.0 },
        { "field": "incremental_ratio_test", "op": "in", "value": ["BELOW_CLOSING", "CLOSING_LEVERAGE", "NONE"] } ] } },
      { "tier": "WEAK", "label": "Above 1.0x, or leverage step-ups" } ] },
    { "code": "UNSUB_INVESTMENTS", "pillar": "BASKETS", "label": "Unrestricted subsidiary and investment baskets", "maxPoints": 6, "fields": ["unsub_permitted", "unsub_investment_basket", "ratio_investments", "general_investment_basket"], "tiers": [
      { "tier": "STRONG", "label": "No unrestricted subsidiaries, or at most 0.25x", "when": { "any": [
        { "field": "unsub_permitted", "op": "isFalse" },
        { "field": "unsub_investment_basket", "measure": "xEbitda", "op": "lte", "value": 0.25 } ] } },
      { "tier": "MARKET", "label": "Grower baskets, no ratio investments", "when": { "not": { "field": "ratio_investments", "op": "isTrue" } } },
      { "tier": "WEAK", "label": "Broad ratio investments" } ] },
    { "code": "RESTRICTED_PAYMENTS", "pillar": "BASKETS", "label": "Restricted payments", "maxPoints": 6, "fields": ["rp_ratio_test", "rp_day1_basket", "rp_builder_basket"], "tiers": [
      { "tier": "STRONG", "label": "Only after deleveraging, no day-one basket", "when": { "all": [
        { "field": "rp_ratio_test", "op": "in", "value": ["PROHIBITED_UNTIL_DELEVER", "NONE"] },
        { "field": "rp_day1_basket", "measure": "xEbitda", "op": "lte", "value": 0 } ] } },
      { "tier": "MARKET", "label": "Builder and a modest basket at closing leverage", "when": { "all": [
        { "field": "rp_ratio_test", "op": "in", "value": ["PROHIBITED_UNTIL_DELEVER", "AT_CLOSING_LEVERAGE", "NONE"] },
        { "field": "rp_day1_basket", "measure": "xEbitda", "op": "lte", "value": 0.25 } ] } },
      { "tier": "WEAK", "label": "Ratio payments at or above closing, or a large day-one basket" } ] },
    { "code": "ASSET_SALES", "pillar": "BASKETS", "label": "Asset sale sweep", "maxPoints": 3, "fields": ["asset_sale_sweep_pct", "asset_sale_stepdowns", "asset_sale_reinvestment_days"], "tiers": [
      { "tier": "STRONG", "label": "100% sweep, 180-day reinvestment, no step-downs", "when": { "all": [
        { "field": "asset_sale_sweep_pct", "op": "gte", "value": 100 },
        { "field": "asset_sale_reinvestment_days", "op": "lte", "value": 180 },
        { "not": { "field": "asset_sale_stepdowns", "op": "isTrue" } } ] } },
      { "tier": "MARKET", "label": "Step-downs, 365 plus 180 days", "when": { "all": [
        { "field": "asset_sale_sweep_pct", "op": "gte", "value": 100 },
        { "field": "asset_sale_reinvestment_days", "op": "lte", "value": 545 } ] } },
      { "tier": "WEAK", "label": "Partial sweep or long reinvestment" } ] },
    { "code": "RECLASSIFICATION", "pillar": "BASKETS", "label": "Reclassification and stacking", "maxPoints": 3, "fields": ["reclassification", "basket_stacking"], "tiers": [
      { "tier": "STRONG", "label": "No reclassification", "when": { "all": [
        { "field": "reclassification", "op": "eq", "value": "NONE" },
        { "not": { "field": "basket_stacking", "op": "eq", "value": "UNRESTRICTED" } } ] } },
      { "tier": "MARKET", "label": "One-way, limited stacking", "when": { "all": [
        { "field": "reclassification", "op": "in", "value": ["NONE", "ONE_WAY"] },
        { "not": { "field": "basket_stacking", "op": "eq", "value": "UNRESTRICTED" } } ] } },
      { "tier": "WEAK", "label": "Unrestricted reclassification and stacking" } ] },

    { "code": "MFN", "pillar": "ECONOMICS", "label": "MFN protection", "maxPoints": 6, "fields": ["mfn_present", "mfn_bps", "mfn_life_of_loan", "mfn_sunset_months", "mfn_scope"], "tiers": [
      { "tier": "STRONG", "label": "50 bps, no sunset, all pari debt", "when": { "all": [
        { "field": "mfn_present", "op": "isTrue" },
        { "field": "mfn_bps", "op": "lte", "value": 50 },
        { "field": "mfn_life_of_loan", "op": "isTrue" },
        { "field": "mfn_scope", "op": "eq", "value": "ALL_PARI_DEBT" } ] } },
      { "tier": "MARKET", "label": "50 bps, 12 to 18-month sunset", "when": { "all": [
        { "field": "mfn_present", "op": "isTrue" },
        { "field": "mfn_bps", "op": "lte", "value": 50 },
        { "any": [ { "field": "mfn_life_of_loan", "op": "isTrue" }, { "field": "mfn_sunset_months", "op": "gte", "value": 12 } ] } ] } },
      { "tier": "WEAK", "label": "Wide cushion, short sunset, or none" } ] },
    { "code": "CALL_PROTECTION", "pillar": "ECONOMICS", "label": "Call protection", "maxPoints": 5, "fields": ["call_protection", "call_protection_months"], "tiers": [
      { "tier": "STRONG", "label": "102 / 101 or make-whole", "when": { "field": "call_protection", "op": "in", "value": ["MAKE_WHOLE", "STEPDOWN_102_101"] } },
      { "tier": "MARKET", "label": "101 / par", "when": { "field": "call_protection", "op": "in", "value": ["STEPDOWN_101", "SOFT_CALL_ONLY"] } },
      { "tier": "WEAK", "label": "Par at close" } ] },
    { "code": "CHANGE_OF_CONTROL", "pillar": "ECONOMICS", "label": "Change of control", "maxPoints": 3, "fields": ["change_of_control"], "tiers": [
      { "tier": "STRONG", "label": "Event of default, no portability", "when": { "field": "change_of_control", "op": "eq", "value": "STRICT_EOD" } },
      { "tier": "MARKET", "label": "Portable under strict tests", "when": { "field": "change_of_control", "op": "eq", "value": "PORTABLE_STRICT" } },
      { "tier": "WEAK", "label": "Broadly portable" } ] },
    { "code": "REPORTING", "pillar": "ECONOMICS", "label": "Reporting cadence", "maxPoints": 3, "fields": ["monthly_financials", "quarterly_reporting_days", "annual_reporting_days", "compliance_certificate"], "tiers": [
      { "tier": "STRONG", "label": "Monthly, annual audit within 90 days", "when": { "all": [
        { "field": "monthly_financials", "op": "isTrue" },
        { "field": "annual_reporting_days", "op": "lte", "value": 90 } ] } },
      { "tier": "MARKET", "label": "Quarterly within 45 days, annual within 120", "when": { "all": [
        { "field": "quarterly_reporting_days", "op": "lte", "value": 45 },
        { "field": "annual_reporting_days", "op": "lte", "value": 120 } ] } },
      { "tier": "WEAK", "label": "Slow or annual-only reporting" } ] },
    { "code": "ASSIGNMENT", "pillar": "ECONOMICS", "label": "Assignment and disqualified lenders", "maxPoints": 3, "fields": ["assignment_free_on_eod", "dq_list_scope"], "tiers": [
      { "tier": "STRONG", "label": "Free on default, competitors only", "when": { "all": [
        { "field": "assignment_free_on_eod", "op": "isTrue" },
        { "field": "dq_list_scope", "op": "eq", "value": "COMPETITORS_ONLY" } ] } },
      { "tier": "MARKET", "label": "Standard list, consent not unreasonably withheld", "when": { "field": "dq_list_scope", "op": "in", "value": ["COMPETITORS_ONLY", "STANDARD"] } },
      { "tier": "WEAK", "label": "Broad list, even after default" } ] }
  ],
  "hardCaps": [
    { "code": "NO_SERTA", "label": "Missing Serta blocker", "cap": 64, "when": { "any": [ { "field": "serta_blocker", "op": "eq", "value": "NONE" }, { "field": "serta_blocker", "op": "missing" } ] } },
    { "code": "NO_JCREW", "label": "Missing J.Crew blocker", "cap": 69, "when": { "any": [ { "field": "jcrew_blocker", "op": "eq", "value": "NONE" }, { "field": "jcrew_blocker", "op": "missing" } ] } },
    { "code": "COV_LITE_LOOSE_ADDBACKS", "label": "No maintenance covenant and add-backs above 25%", "cap": 59, "when": { "all": [
      { "field": "maintenance_covenant", "op": "in", "value": ["SPRINGING_REVOLVER", "NONE"] },
      { "any": [ { "field": "addback_cap_pct", "op": "gt", "value": 25 }, { "field": "addback_uncapped_categories", "op": "isTrue" }, { "field": "addback_cap_pct", "op": "missing" } ] } ] } }
  ],
  "leakage": {
    "baskets": [
      { "field": "incremental_free_clear", "label": "Free-and-clear debt" },
      { "field": "unsub_investment_basket", "label": "Unrestricted subsidiary capacity" },
      { "field": "rp_day1_basket", "label": "Day-one restricted payments" }
    ],
    "closingEbitdaField": "closing_ebitda_usd",
    "statementLine": "STATEMENT_LTM_EBITDA"
  }
}
$framework$::jsonb,
           'The direct lending rubric: LME and collateral 30, covenants and EBITDA 25, baskets 25, economics and control 20.',
           NOW()
    WHERE NOT EXISTS (
        SELECT 1 FROM docs.frameworks WHERE client_id IS NULL AND type_id = v_type AND version = 1
    );

    INSERT INTO docs.playbooks (client_id, type_id, name, version, status, definition, notes, published_at)
    SELECT NULL, v_type, 'House standard', 1, 'PUBLISHED', $playbook$
{
  "targets": {
    "JCREW": "STRONG", "SERTA": "STRONG", "CHEWY": "STRONG", "DOUBLE_DIP": "STRONG", "SACRED_RIGHTS": "STRONG",
    "MAINTENANCE": "STRONG", "ADDBACK_CAP": "MARKET", "EBITDA_DEFINITION": "MARKET", "EQUITY_CURE": "MARKET",
    "INCREMENTAL": "MARKET", "UNSUB_INVESTMENTS": "MARKET", "RESTRICTED_PAYMENTS": "MARKET", "ASSET_SALES": "MARKET", "RECLASSIFICATION": "MARKET",
    "MFN": "MARKET", "CALL_PROTECTION": "MARKET", "CHANGE_OF_CONTROL": "MARKET", "REPORTING": "MARKET", "ASSIGNMENT": "MARKET"
  },
  "settings": {
    "tierShares": { "STRONG": 1, "MARKET": 0.6, "WEAK": 0.15, "ABSENT": 0 },
    "riskBands": [
      { "max": 0, "code": "NONE", "label": "No drift" },
      { "max": 8, "code": "MINOR", "label": "Minor drift: deal team lead approval" },
      { "max": 18, "code": "MATERIAL", "label": "Material drift: IC exception memo required" },
      { "max": null, "code": "SEVERE", "label": "Severe drift: credit committee veto threshold" }
    ],
    "leakageBands": [
      { "max": 1, "code": "TIGHT", "label": "Tight: low leakage risk" },
      { "max": 1.75, "code": "MARKET", "label": "Market direct lending" },
      { "max": null, "code": "LOOSE", "label": "Loose: upper-middle-market drift" }
    ],
    "materialShortfall": 0.5,
    "materialChange": 0.25
  }
}
$playbook$::jsonb,
           'The shared house standard. A client publishes its own on Document templates, Playbook.',
           NOW()
    WHERE NOT EXISTS (
        SELECT 1 FROM docs.playbooks WHERE client_id IS NULL AND type_id = v_type AND version = 1
    );
END;
$seed$;
