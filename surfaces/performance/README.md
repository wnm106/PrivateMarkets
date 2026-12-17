# Performance

One place to track firm-wide performance. Mounted at `/s/performance` for every client (curated clients get it with the Funds module, `supabase/seed/performance_surface.sql`).

Redesigned 2026-12-08 from Bill's mock set ("Performance redesign"), drawn in the Accounting pages' light style (the `acct-*` classes: highlighted section headings, tiles, issue box, period presets) with the tabs at the top.

| Tab | What it answers |
|---|---|
| Overview | How the firm has done: what in the data could mislead (Data confidence), gross IRR to net IRR, MOIC, value, distributions and coverage; gross to net by family; where the gain came from by deal; families across every period; concentration and credit signals. |
| Portfolio | Each deal across the vehicles that hold it, down to each instrument (Group by Deal, Fund or Sector). `deal=<id>` opens one deal: its tranches pooled across the funds that hold them, each fund checked against its tranche, and a matrix of where each tranche sits. |
| Funds | Every family and vehicle gross and net, with the net basis and flags (no capital accounts, net above gross, positions not loaded, implausible TVPI, vintage missing). `fund=<id>` opens one vehicle: its deals and tranches, share of fund gain and weight, and what this tells the PM. |
| Investors | Each investor net by fund from LP statements, the range of fund net IRRs, where one vehicle reads differently by investor, and statement freshness. |
| Explore | Any slice: include or leave out funds, deals and sectors, group the rows, pick periods (with custom ranges) and measures, export as CSV. |

The period control (Inception, LTM, YTD, QTD) applies to the first four tabs. Every figure uses the user's As Of and Knowledge dates. URL keys: `tab`, `period`, `deal`, `layout` (tranche, fund, matrix), `fund`, `group` (deal, fund, sector), `show` (a Funds flag or attention), `lp=ex`. Old keys `positions`, `deals` and `adhoc` open Portfolio and Explore.

Every fund is counted in pooled net; none is held out. A fund whose net TVPI reads above 3x (`IMPLAUSIBLE_TVPI`, `lib/signals.ts`) carries the Implausible TVPI flag on its own row. When an investor's earliest statement on file opens with a balance (`CAPACCT_OPENING`), the statements before it are not on file, so `accountLeg` opens the account with that balance at the start of the statement's quarter; the right-click panel says so.

## Where the figures are worked out

Nowhere in the surface. `performanceBook` (GraphQL) loads the book in `packages/graphql/src/lib/performance-store.ts` and pools it in `packages/graphql/src/lib/performance.ts`. The assistant reads the same figures from the published tabs.

- **Gross** follows `golden_master.performance_formula` exactly: a period opens with each position's `MARKET_VALUE` on its start day as money put in, keeps the `CASHFLOW_INVESTOR_AMOUNT` flows after the start through the end, and closes with `MARKET_VALUE` on the end day. MOIC is money back over money put in; IRR is the XIRR of the pooled flows. A pool of one deal's positions equals `DEAL_IRR_ITD` and `DEAL_MOIC_ITD` from `golden_master.period_returns` (checked on the live records for all 8 deals: largest difference 7e-16).
- **Tranches**: `TRANCHE` pools every position on a deal tranche in every fund; `TRANCHE_FUND` is one fund's share of it (`groupBook`).
- **Net** pools quarterly capital account statements (`CAPACCT_CONTRIBUTIONS`, `CAPACCT_DISTRIBUTIONS` dated at `CAPACCT_PERIOD_END`, closing on `CAPACCT_CLOSING`).
- Each row pools its own records. Nothing is averaged.

## Decisions (asked and answered before the build, 2026-11-27)

1. Calculations live in one shared module behind a GraphQL query, not in a new database function.
2. Funds show gross and net side by side, with the reported `FUND_NET_IRR` where stored.
3. Parallel vehicles roll up into families through `FUND_PARENT`; a family row expands to its vehicles, and the firm total pools every position once.
4. "Industry" for the ad hoc filter is the issuer's `SECTOR`, falling back to `DEAL_SECTOR`.

## Left out or changed

From the 2026-12-08 mocks:

- **Dark theme and bottom tabs**: replaced by the Accounting light style and tabs at the top, as Bill asked.
- **Total / Core and With FX / Ex FX**: left out. Nothing marks a core position or splits returns by currency.
- **Credit signals**: Marks down QTD is counted from position marks. Non-accruals and covenant headroom under 10% are not recorded, so the card says so. The deal page's credit terms (spread, net leverage, covenant headroom, undrawn DDTL, last mark) are not in the performance book; it links to the deal page.
- **Portfolio's selected-deal rail**: its content (tiles, value by vehicle) is the deal's own view, opened by selecting the deal.
- **Funds**: Show test funds, Columns, Rows per page and grouping by vintage or strategy are left out; Vintage and Strategy filter instead.
- **Vehicle page**: By sector and Flat positions layouts are left out (Portfolio's Sector grouping lists positions). Fees and expenses in the gross-to-net bridge are not recorded by fund.
- **Investors**: the reason one investor's net differs (fee class, timing) is not recorded.
- **Explore**: Saved views, Schedule as report and Save view are left out; Export downloads CSV.

Before the redesign:

- **No editable values.** Every figure on the surface is worked out, and the attributes it shows (vintage, strategy, reported net IRR, sector, investor type, statement balances) are corrected through the source panel that right-click opens, not edited in place.
- **Positions with nothing put in are left out of pools.** A position with a market value but no opening value and no money out in the period (its cash flows carry no investor amount, for example) would otherwise show its whole value as profit; on the live records it lifted the firm's gross ITD multiple from 1.19x to 3.09x. Each figure counts what it left out (`excluded`), and the ribbon's Measured figure says how many. `golden_master.performance_formula` does not do this; a deal mixing such a position with funded ones would read higher in `DEAL_MOIC_ITD` than here. None of the 8 live deals does today.
- **Positions with no cash flow and no deal tranche are not measured** (29,611 on the live records, mostly CLO and BDC holdings with marks only). They are counted, not listed.
- **Net figures are left out under a deal or sector filter**, because capital accounts are held by fund. The Ad hoc tab and the Investors tab say so.
- **Investor contributions and distributions are dated at the statement's quarter end.** The statements carry no flow dates of their own.
- **Deals are gross only.** No capital account is held by deal.
- No Surface Builder handoff folder exists for this surface (it was built from the request, not a prototype), so there are no view counts to check bindings against; `acceptance.js` runs with no minimum bound count.
