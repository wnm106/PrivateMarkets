# Security surfaces

One security at a time, on the surface for its asset class. One package mounts four surfaces:

| Code | Title | Opens for |
| --- | --- | --- |
| `security-loan` | Loan | term loans, DDTLs, revolvers, unitranche and mezzanine debt |
| `security-bond` | Bond | bonds and notes |
| `security-equity` | Equity | common and preferred equity, warrants, direct equity co-investments |
| `security-fund` | Fund interest | an LP interest in another fund (fund of funds) or a separate account |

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
| Valuation | loan, bond, fund | What it is worth on a model: a DCF of a loan's or bond's projected cash flows; Takahashi-Alexander for a fund interest. Inputs on the tab; Save as mark writes the result as the Valuation Model source |

## Left out or changed

- Valuation, expected life: a loan is taken as repaid at par 3.5 years after the As Of date (`LOAN_EXPECTED_LIFE_YEARS`), capped at maturity, and the calibration counts the same life from the trade date; a bond runs to maturity. Bill's choice Dec 15 (from the As Of date, not the purchase date). No call premium or prepayment fee is added at the assumed repayment.
- Valuation: a DCF projects per 100 of par from the As Of date with the security's contracts; the security's AMORTIZATION schedule rows are facility amounts and are left out (contract amortization methods are kept). Unfunded commitments are not valued. Calibration uses today's base rates at the trade date (historic curves are not loaded). Save as mark has no approval step and no withdraw: a later save replaces it from its date, and a pin or the source sequence takes it out of the mark. It writes no PRICE_DATE, and nothing on the security for a fund interest (no unit price).
- Tab labels carry no counts: the flag count beside each tab name was removed (the flags stay on each tab).

- A floating-rate loan has no yield to maturity, duration or convexity unless the record carries them: the book reads no base rate (SOFR) to project the coupons. Spread to maturity and the time to the next reset stand in.
- History is quarter ends, not daily prices, so equity volatility and drawdown are quarterly.
- The ribbon does not stick on scroll: the sticky ribbon (`.da-stick`, PR 97) is not on master.
