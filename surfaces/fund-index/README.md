# Fund surface (fund list)

Every fund with the same headline figures for every fund type, grouped by fund type, with a subtotal for each group and a total for the firm. Mounted at `/s/fund-index`. Each fund's name opens its page, `/funds/<id>/overview`; a CLO fund opens on the CLO surface for that fund (see `surfaces/clo/README.md`).

One panel, no tabs. The grid is published to the assistant as one tab (`funds`).

## Figures

| Column | What it is | Right-click |
|---|---|---|
| NAV | The fund's `NAV` | Sources |
| Market value | Sum of `MARKET_VALUE` over live positions (above zero, not `POSITION_IS_HYPOTHETICAL`) | How, with the 12 largest positions, each opening its sources |
| Positions | Count of those live positions | Same |
| Cash | `FUND_CASH_BALANCE`; for a CLO, which records none, its principal collection account balance | Sources, or how for a CLO |
| Commitments | `FUND_TOTAL_COMMITMENTS` | Sources |
| Called | Funded capital calls dated on or before the As Of date, as a share of commitments | How |
| Dry powder | Cash + commitments not yet called + facility availability (commitment capped by the borrowing base, less drawn). A missing or negative part counts as none | How, with each part |
| Breaches | Tests in breach: the compliance engine's latest stored result for each rule the fund is scored on | How, with each failing test |

Group and firm rows, and the ribbon, total the funds below them. Each opens how it is worked out with every fund's part. Called and commitments are totalled only over funds that record commitments.

## The grid

The list is the host's grid (`host.Grid`, AG Grid; `apps/web/components/surfaces/SurfaceGrid.tsx`). Each column header sorts (kept in the URL as `?sort=`, funds sort within their group and groups keep their order), and the row under the headers filters each column: contains for the fund name, a number condition for each figure. The search box above matches fund names, descriptions and fund types.

Group rows are tinted bands with an accent bar and stay at the top while their funds scroll; the firm total is pinned under the grid. When a search or filter hides funds, the group and firm rows total only the funds shown ("4 of 13 funds") and the ribbon keeps the firm-wide figures. Those totals are worked out in the browser by `totalOf` (`src/data.ts`), the same rule as the server's `totalFigures`; `apps/web/lib/fund-index-totals.test.ts` holds the two equal. The assistant is told which funds are shown (`shownOnScreen`).

**Child funds nest under their parent.** A fund linked to a parent by `FUND_PARENT` (a sleeve, feeder or financing vehicle) carries `parentFundId` and is drawn indented right after its parent (top-level rows at 13.5px, nested rows at the grid's 12.5px), in the group of the fund at the top of its family, whatever its own Structure. The grid's `parentId` prop does this (`familyOrder` in `apps/web/lib/family-order.ts`): a sort orders each family's top funds and each parent's children among themselves, and a child whose parent the search or filters hide stands at the top level. Each row shows that fund's own figures; group and firm totals add every fund in them, parents and children alike.

**Child funds start collapsed.** The grid's `collapseChildren` prop folds every child away under its parent. A parent's name has an arrow with its count of children (▸ 2); choosing it shows or hides them, one level at a time. **Expand all** / **Collapse all** sits at the right of the search bar. Collapsed funds still count in group and firm totals and in each group's fund count. A search or column filter shows every match whatever is collapsed (the button is disabled while one is on), so a child that matches is never hidden. Open parents are not kept in the URL; a reload starts collapsed again.

## Where the figures are worked out

One GraphQL query, `fundSummaries(asOfDate, knowledgeDate)` (`packages/graphql/src/lib/fund-summaries.ts`), batched across all funds. It reuses the fund page's own helpers so the list and the page agree: `liveBook`, `capitalToDate`, `facilityAvailable` and `dryPowder` (`fund-surface.ts`), the CLO book's `loadCloPrincipalCash`, and the compliance board's `compliance.latest_fund_board_results` with enrolment from `compliance.deal_score_plans`. Reads go through the shared readers (`links`, `valuesFor`, `loadEntitiesOfDomain`).

**Fund type** is the fund's Structure (`FUND_STRUCTURE`, labels from its reference list). A fund with no Structure is grouped by the fund surface handoff it qualifies for (the five CLO funds group under "CLO", the handoff's name). Otherwise it goes under "Structure not set".

## Platform changes this needed

- `fund-surface.ts`: `liveBook`, `facilityAvailable` and `dryPowder` taken out of `loadFundSurface` so the list uses the same rules. `valuesFor` sizes its batches by how many attributes are asked for (up to 400 records when few are) and can run batches in parallel. `loadEntitiesOfDomain` also returns `description`.
- `read-batches.ts`: once a batch's first page is full, its further pages are read four at a time. Every reader built on it gets faster on large funds.
- `clo-book-store.ts`: `principalAccountCash` and `loadCloPrincipalCash` (CLO cash without scoring tests).
- `resolvers/surface.ts`: `surfaceHandoffs(context, surfaceCode)`.

## Left out or changed

- **Breaches are not rescored at the As Of date.** They are the latest stored results, so a past As Of date still shows today's breaches. The working says when they were scored. Scoring every fund live would mean an engine run per fund.
- **NAV is the fund's NAV attribute.** The fund page shows the plan NAV for the As Of quarter when the fund's reporting date is after the As Of date. The list does not.
- **Bench and load-test funds are listed.** The compliance board leaves out funds flagged `metadata.bench`; this list shows every active fund, as before.
- **The fund page reads positions linked one way only** (the fund as the link's child). The bench funds link the other way, so the fund page shows them with no positions while this list counts them. This list reads both directions, as the performance book does. The fund page is unchanged.
- **The search and column filters are not kept in the URL.** Only the sort is.
- **A parent's children cannot be folded away.** Only fund-type groups collapse. Hiding children through the grid would also drop them from the group totals.
- **Totals count a parent and its children both.** Where a parent records a NAV that its sleeves also record (Harbor Senior Income and its two sleeves), the group and firm NAV count it twice, as they did before nesting.
- **The grid's own right-click menu is off.** Right-click opens a value's sources or how it is worked out instead.

## Acceptance (2026-12-04, nested funds)

`acceptance.js` passed every line at 1440x900 and 1920x1080, with the grid scrolled to the top and to the bottom (1920 top: 114 figures, all answering right-click, 30 bound and 84 derived). Checked by hand: a NAV sort in either direction keeps each family together, and a search for "Sleeve" shows the two Harbor sleeves at the top level.

## Acceptance (2026-11-28, grid)

`acceptance.js` passed every line at 1440x900 and 1920x1080, with the grid scrolled to the top and to the bottom: at 1920, 121 figures all answering right-click (29 bound, 92 derived). `fundSummaries` hit the hosted database's statement timeout on every try that day, so the run used the 18 funds and figures from the user's screenshot answered in the page for that one query; the rest of the page ran live. Rerun it on hosted data once the query loads again.

## Acceptance (2026-11-27, table, hosted data, signed in)

`acceptance.js` passed at 1440x900 and 1920x1080: 202 figures, all answering right-click (52 bound, 150 derived), nothing cut off, no text below 12px, the header stays in view, each class defined once, no sideways scroll. `fundSummaries` returned 93 KB in 2.6 s for 45 funds and 6,731 positions.
