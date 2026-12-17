# Security surfaces

One security at a time, on the surface for its asset class. One package mounts five surfaces:

| Code | Title | Opens for |
| --- | --- | --- |
| `security-loan` | Loan | term loans, DDTLs, revolvers, unitranche and mezzanine debt |
| `security-bond` | Bond | bonds and notes |
| `security-equity` | Equity | common and preferred equity, warrants, direct equity co-investments |
| `security-fund` | Fund interest | an LP interest in another fund (fund of funds) or a separate account |
| `security-abs` | Asset-backed | a class of notes, or the equity, of a securitization or SPV backed by mortgage collateral (RMBS, CMBS, CRE CLO, a whole-loan SPV) |

Which one a security opens on is data: the `SECURITY_SURFACE` definition (migration `20270170100000_security_surfaces.sql`) and its handoffs (`supabase/seed/security_handoff.sql`) test the security's `ASSET_CLASS`, `INSTRUMENT_TYPE`, OCIO classification, `LIEN_PRIORITY`, template and links. A security's own address, `/securities/<id>`, opens `/securities/<id>/surface` through the record surface row in the same seed; that page mounts the surface the handoffs pick, or goes on to the record page (`?view=record`) when none does. **Open record** in the header, and Record in the top bar, keep the record page one click away. The surfaces are not listed in the sidebar.

## Data

Every figure is worked out on the server by `packages/graphql/src/lib/security-book.ts` (pure, tested in `security-book.test.ts`) and read by `security-book-store.ts`, served as `securityBook(securityId, assetClass, asOfDate, knowledgeDate)`. The surface only arranges what comes back. The assistant reads the same tabs through `read_surface` (registered in `packages/mcp-server/src/tools/surface-tools.ts`), built by the same `src/lib/publish.ts`.

- The security's own values, laid out by its template's sections; its issuer (`SECURITY_ISSUER`), tranche and deal.
- Positions (`POSITION_SECURITY`) and their funds (`POSITION_FUND`), each fund's live book for the share of fund, values at each of the last 12 quarter ends for history.
- Cash flows on the positions (`POSITION_CASHFLOW`), classified by `CASHFLOW_TYPE`: put in, income, fees, principal, distributions; projected or scheduled flows and non-cash entries are listed and not counted.
- For a fund interest: `FUND_INTEREST_STATEMENT` records (the manager's capital account statements, linked by `FIS_SECURITY`) and `LOOK_THROUGH_HOLDING` records (each underlying holding on a statement, linked by `LTH_STATEMENT`).
- Risk measures on the record (`YIELD_TO_MATURITY`, `MODIFIED_DURATION`, `DV01`, `ANNUALIZED_VOLATILITY`, `BETA`, ...) win; the book works out the rest from coupon, price and maturity, or from the price history, and says which.

**Save as mark** (`saveSecurityValuationMark`, `packages/graphql/src/lib/security-valuation-save.ts`) runs the valuation again on the server from the inputs and writes the result as values of the `VALUATION_MODEL` source ("Valuation Model", `supabase/seed/security_valuation_source.sql`), dated As Of, in one transaction: for a loan or bond the security's `PRICE` and each live position's price and fair value (under the code the position already keeps them in, else `FAIR_MARKET_PRICE` and `MARKET_VALUE`); for a fund interest each live position's fair value, shared by the fair value on file. No other source is touched and nothing is forced: `golden_master.preference_decision` picks the mark, so the model fills a gap by default (registry rank 80, after the feeds) and wins where a sequence or a pin puts it first.

Valuation runs on the server as `securityValuation(securityId, assetClass, asOfDate, knowledgeDate, assumptions)`, worked out by `packages/graphql/src/lib/security-valuation.ts` (pure, tested in `security-valuation.test.ts`) from the same book (without the quarter-end history) and, for debt, the security's interest contracts and the forward curves (`loadSecurityTermRecords`), at the user's As Of and Knowledge dates.

- **DCF (loan, bond).** The cashflow engine projects the terms per 100 of par from the As Of date (`resolveTerms` + `projectInstrument`, the projection the deal, Operations and the books read). Each flow is weighted by the chance of no default (an annual default rate) plus recovery on what defaulted, and discounted at the base rate (the forward curve of the loan's index; else a flat index; else the coupon less the spread; else an entered level) plus a discount spread. The spread comes from: **Calibrated to purchase** (default, Bill's choice Dec 16: the spread that prices the loan at cost over par on the earliest trade date), the loan's own spread, the spread implied by the mark, or one entered; a market move is added to it.
- **Takahashi-Alexander (fund interest).** From NAV carried to today and the unfunded commitment, at the fund's age (vintage on the record, else the first call, first statement or trade date): call = RC x unfunded; distribution = max(Y, (age / L) ^ B) x NAV x (1 + G); NAV = NAV x (1 + G) + call - distribution; the last year distributes everything. Value = net cash flows discounted at the discount rate. Defaults: life 12, bow 2.5, RC 25/33.3/50%, growth 10%, yield 0, discount 12%.
- The inputs a person changes are kept in the page address (`val`), so a link opens the same run. Nothing is saved as a mark.

Sample records for a bond, an equity and two fund interests: `supabase/seed/security_surface_sample.sql`.

### Asset-backed

A structured vehicle is an `ISSUER` with its deal terms (`ABS_VEHICLE_TYPE`, `ABS_PAYMENT_FREQUENCY`, `ABS_PAYMENT_DAY`, `ABS_PRINCIPAL_PAY`, fees, `ABS_OC_TRIGGER_PCT`, `ABS_CLEANUP_CALL_PCT`, base `ABS_CPR_PCT` / `ABS_CDR_PCT` / `ABS_SEVERITY_PCT` / `ABS_RECOVERY_LAG_MONTHS`). Each class is a `SECURITY` linked to it by `SECURITY_ISSUER`, with `ABS_CLASS_PRIORITY` (1 most senior) or `ABS_IS_RESIDUAL`, its balance after the last payment (`CURRENT_OUTSTANDING_AMOUNT`, `ABS_BALANCE_DATE`) and its rate. The collateral is `ABS_COLLATERAL_POOL` records (pool lines: stratified groups of residential or commercial mortgages, `ACP_*`) linked to the vehicle by `ACP_ISSUER` (migration `20270540100000_abs_structured_vehicles.sql`).

`absStructure(securityId, asOfDate, knowledgeDate, assumptions)` (`packages/graphql/src/lib/abs-structure-store.ts`, pure engine in `packages/graphql/src/lib/abs/`, tested in `abs.test.ts`) projects each pool line monthly from its balance date (CDR and CPR as monthly rates, severity, recovery lag, interest-only and lockout months, balloons, floating lines on the SOFR forward curve with a floor), groups the months into payment dates, and steps each date down the notes: fees, interest by priority (deferrable classes capitalize a shortfall; a senior shortfall comes from principal), the OC cure, the loss cure, principal sequentially or pro rata, write-downs junior first, the clean-up call, the rest to the equity. A position's projected payments are the class's times its par over the class balance. Assumptions: what is typed on the page, else the pool line's, else the vehicle's, else residential 10 CPR / 1 CDR / 30% / 12 months and commercial 5 CPR after lockout / 1.5 CDR / 35% / 18 months. The page inputs are kept in the address (`abs`); nothing is saved.

Sample: four vehicles held live in Halcyon Multi-Strategy Credit Fund I (`supabase/seed/abs_structured_sample.sql`, generated by `scripts/seed-gen/abs-structured-sample.ts` from the same engine): Merrow Residential Mortgage Trust 2025-1 (non-QM RMBS, M-1 held), Harrow Point CRE CLO 2026-FL1 (C and D held), Bayside Commercial Mortgage Trust 2024-C5 (conduit CMBS, B held) and Wrenfield Residential Whole Loan SPV (no notes, the equity held).

## Tabs

| Tab | Asset classes | Question it answers |
| --- | --- | --- |
| Overview | all | What is it, how much do we hold, what has it returned, who stands behind it? |
| Terms (Fund terms) | all | Every attribute on the record, by template section, with search |
| Positions | all | Which funds hold it, at what price, cost and value, and how concentrated is each fund? |
| Risk | loan, bond, equity | Yield, spread, duration, DV01 and credit (debt); volatility, drawdown and ownership (equity); issuer exposure |
| Performance | all | IRR, MOIC, DPI and gain across funds and by fund; cash flows by quarter and one by one |
| NAV statements | fund | Each statement's roll-forward, whether it adds up, our share of the fund |
| Look-through | fund | The fund's holdings, our share of each, exposure by sector, geography and asset type |
| Commitment & flows | fund | Commitment, called, unfunded, distributions, NAV carried from the latest statement to today |
| Collateral | asset-backed | What the vehicle holds and is projected to collect: pool lines, their assumptions and where each comes from, collections by year and month |
| Structure | asset-backed | The capital stack, the payment rules, each class's balance over time and every payment date down the waterfall |
| Cashflows | asset-backed | The next payment to us and every payment to maturity, for every fund together and for each position |
| Valuation | loan, bond, fund | What it is worth on a model: a DCF of a loan's or bond's projected cash flows; Takahashi-Alexander for a fund interest. Inputs on the tab; Save as mark writes the result as the Valuation Model source |

## Left out or changed

- Valuation, expected life: a loan is taken as repaid at par 3.5 years after the As Of date (`LOAN_EXPECTED_LIFE_YEARS`), capped at maturity, and the calibration counts the same life from the trade date; a bond runs to maturity. Bill's choice Dec 15 (from the As Of date, not the purchase date). No call premium or prepayment fee is added at the assumed repayment.
- Valuation: a DCF projects per 100 of par from the As Of date with the security's contracts; the security's AMORTIZATION schedule rows are facility amounts and are left out (contract amortization methods are kept). Unfunded commitments are not valued. Calibration uses today's base rates at the trade date (historic curves are not loaded). Save as mark has no approval step and no withdraw: a later save replaces it from its date, and a pin or the source sequence takes it out of the mark. It writes no PRICE_DATE, and nothing on the security for a fund interest (no unit price).
- Asset-backed: no reinvestment period (a managed CRE CLO buying new loans is run as static), no interest rate hedges or swaps in the waterfall, no separate interest and principal triggers beyond one OC test, no delinquency-based step-down, and US weekends only for payment dates (no holiday calendar). A pool line is a group of loans run at one average, not loan by loan. Overview shows the yield at the mark; there is no Valuation tab or Save as mark for an asset-backed class yet.
- Tab labels carry no counts: the flag count beside each tab name was removed (the flags stay on each tab).

- A floating-rate loan has no yield to maturity, duration or convexity unless the record carries them: the book reads no base rate (SOFR) to project the coupons. Spread to maturity and the time to the next reset stand in.
- History is quarter ends, not daily prices, so equity volatility and drawdown are quarterly.
- The ribbon does not stick on scroll: the sticky ribbon (`.da-stick`, PR 97) is not on master.
