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

## Left out or changed

- A floating-rate loan has no yield to maturity, duration or convexity unless the record carries them: the book reads no base rate (SOFR) to project the coupons. Spread to maturity and the time to the next reset stand in.
- History is quarter ends, not daily prices, so equity volatility and drawdown are quarterly.
- The ribbon does not stick on scroll: the sticky ribbon (`.da-stick`, PR 97) is not on master.
