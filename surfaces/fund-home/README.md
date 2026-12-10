# Fund home

Every fund's page, shaped by what the fund holds. A fund whose shape facts show positions
(`POSITION_COUNT > 0`, handoff `FUND_HOME` at priority 90) opens here instead of the Fund surface;
CLO and BDC funds keep their own surfaces (priorities 10 and 20). `?view=fund` still opens the
original fund page, and the header's **Open fund page** goes there.

One load (`fundHome`) brings the whole book, so choosing any level in the tree is instant.

## Levels

Fund > strategy > deal > position, chosen in the tree, with **Overview** and **Holdings** tabs at each level.

- The strategy level appears only when the fund holds more than one strategy. A one-strategy fund
  goes fund > deal > position and shows that strategy's own figures on the fund's Overview.
- Each strategy shows only the figures for its asset class (`FIGURE_SETS` in
  `packages/graphql/src/lib/fund-home.ts`): corporate credit leverage, interest cover and EBITDA;
  asset-based advance rate; real estate LTV and DSCR. A strategy with no set shows the common figures only.
- Positions not linked to a deal sit under "Not linked to a deal".

## Left out or changed from the mock ("Multi-strat credit home")

- Deal tabs that vary by asset class (covenants, collateral pool, rent roll): the deal level shows
  own figures and our positions, with **Open record** to the deal's page. The full deal tabs stay on the deal page.
- Credit enhancement and delinquency for ABS: no attributes hold them yet; only advance rate is shown.
- Time series and charts from the mock (NAV over time, yield trend): not built; no history read in `fundHome` yet.
- Watchlist and covenant headroom: no data on file.
- Mock's dark styling: built in the Accounting light style like the other surfaces.

## Acceptance (stub host over the seeded sample funds, 9 Dec 2026)

All 16 runs pass (8 views × 1440x900 and 1920x1080): fund Overview and Holdings, two strategies,
a deal and a position on Halcyon Multi-Strategy Credit Fund I, and fund Overview and Holdings on
the one-strategy Halcyon Direct Lending Fund II. Not yet run inside the app against hosted
(the seed is not applied there).
