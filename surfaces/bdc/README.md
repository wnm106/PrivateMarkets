# BDC

One business development company at a time, opened from its fund. A fund is a BDC when its `FUND_STRUCTURE` is `PUBLIC_BDC`, the same test the fund surface's "Public BDC performance" qualification uses. The fund surface's handoff (`supabase/seed/bdc_handoff.sql`) sends such a fund's page, `/funds/<id>/overview`, to this surface for that fund. The surface is not listed in the sidebar (`listed: false`). Opened at `/s/bdc` with no fund, it says to open a BDC from the fund list. **Open fund page** in the header goes to the fund page itself (`?view=fund`).

It tells the story a BDC tells the street each quarter: NII and the fees taken out of it, the dividend and whether NII covers it, total return, portfolio exposure, liquidity, RIC tax status and the distribution it forces, and the capital structure under it.

## Data

- `BDC_QUARTER` records, one per filed 10-Q or 10-K, linked to the fund by `BDCQ_FUND`. Each holds the quarter's own figures as filed (income, expenses, fees, balance sheet, shares, dividends declared per share, portfolio, tax estimates and the quarter-end RIC/BDC test figures). Its `system_from` is the filing date, so the Knowledge date shows what had been filed by then.
- `BDC_FINANCING` records (notes, baby bonds, securitizations, SBA debentures, preferred stock) linked by `BDCFIN_FUND`, and the existing `CREDIT_FACILITY` records linked by `FACILITY_FUND`. `BDCFIN_OUTSTANDING` and `FACILITY_DRAWN` vary over time.
- The adviser's terms are fund attributes (`BDC_BASE_FEE_PCT`, `BDC_BASE_FEE_BASIS`, `BDC_HURDLE_QTR_PCT`, `BDC_INCENTIVE_INCOME_PCT`, `BDC_INCENTIVE_CG_PCT`, `BDC_MIN_ASSET_COVERAGE_PCT`, target leverage and so on).
- Schema and metadata: `supabase/migrations/20261220100000_bdc_model.sql`. Sample records for the two sample BDCs (Harbor Senior Income, Meridian Credit Fund I): `supabase/seed/bdc_book.sql`.

Every figure is worked out on the server by `packages/graphql/src/lib/bdc-book.ts` (pure, tested in `bdc-book.test.ts`) and read by `bdc-book-store.ts`, served as `bdcBook(fundId, asOfDate, knowledgeDate)`. The surface only arranges what comes back. The assistant reads the same tabs through `read_surface` (registered in `packages/mcp-server/src/tools/surface-tools.ts`), built by the same `src/lib/publish.ts`.

## Tabs

| Tab | Question it answers | Sections |
| --- | --- | --- |
| Quarter | What did the BDC report, and what should I look at first? | Flags, earnings release (five quarters), NAV per share bridge |
| NII & fees | How does income become NII, and are the fees right? | Flags, income to NII waterfall, NII yield before and after each fee, fees against the adviser's terms with the hurdle and catch-up |
| Dividends | Is the dividend earned? | Flags, NII per share against dividends, dividends by quarter (coverage, yield on NAV and price), spillover |
| Returns | What did shareholders earn? | Total return on NAV and on price by period, return by quarter, position returns |
| Exposure | Where is the portfolio concentrated? | Portfolio at a glance, concentration by sector, issuer or strategy against limits, positions |
| Liquidity | Can it meet the next year's calls on cash? | Sources and uses with coverage, credit facilities, cash forecast |
| Tax & RIC | Does it keep RIC status and avoid excise tax? | Flags, quarter-end RIC/BDC tests, 90% and 98% distribution tests by tax year with spillback, tax character |
| Capital structure | How is it financed and how much room is left? | Flags, capital stack and leverage, every instrument, maturities, cost and leverage over time |

## Left out or changed

- The RIC and BDC tests are the BDC's own quarter-end figures tested against the statutory limits in the book. They are not compliance-engine rules, and asset coverage here is the reported position, separate from the 1940 Act pre-trade rule the compliance engine runs.
- The incentive fee check assumes a full catch-up and a hurdle on net assets at the start of the quarter, which covers most BDC advisory agreements. A lookback (total return) fee would need its own term.
- The excise tax estimate is 4% of the shortfall for a complete calendar year only. Taxable income and spillover are the BDC's own estimates as filed.
- Book-to-tax differences, the share price history between quarter ends, and trading data are not modelled.
- The accounting book is not read. The quarters are the BDC's filed figures, not ledger balances.
- Returns, Exposure and Liquidity are the fund page's views told the BDC way. Total return is NAV (or price) change plus dividends declared, over the start of the quarter, compounded for longer periods; it is not a time-weighted return on daily prices. Positions, exposure limits and the cash forecast come from the same `fundSurface` query the fund page uses, so a position with no fair value on file shows nothing there either.
- Liquidity uses are unfunded commitments (`FUND_UNFUNDED_BORROWER_COMMITMENTS`), debt due within a year and the latest quarter's dividend. Undrawn capacity is each facility's commitment less drawn, with no borrowing-base haircut.
- The sample data is invented for the two sample BDCs.

## Acceptance

Run on every tab with a stub host and the book JSON for both sample BDCs (`bdcBook` output read from a local database built from the migrations and seeds), at 1440x900 and 1920x1080. Every line passed for both funds on all sixteen runs (eight tabs at two sizes). Returns, Exposure and Liquidity used a portfolio fixture: Harbor Senior Income's positions as they are on the hosted database (no fair values), and invented positions, limits and a cash forecast for Meridian Credit Fund I.

| Tab | Figures | Bound | Derived | Result |
| --- | --- | --- | --- | --- |
| Quarter | 129 | 47 | 93 to 102 | Pass |
| NII & fees | 85 | 15 | 73 to 76 | Pass |
| Dividends | 112 | 32 | 84 to 85 | Pass |
| Returns | 71 to 125 | 15 to 56 | 58 to 79 | Pass |
| Exposure | 43 to 80 | 42 to 50 | 19 to 48 | Pass |
| Liquidity | 37 to 53 | 16 to 25 | 25 to 31 | Pass |
| Tax & RIC | 62 | 23 | 54 to 55 | Pass |
| Capital structure | 90 to 102 | 49 to 66 | 80 to 87 | Pass |
