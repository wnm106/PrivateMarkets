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
- **No filter or search.** Sorting is by column header (kept in the URL as `?sort=`), within each group.

## Acceptance (2026-11-27, hosted data, signed in)

`acceptance.js` passed at 1440x900 and 1920x1080: 202 figures, all answering right-click (52 bound, 150 derived), nothing cut off, no text below 12px, the header stays in view, each class defined once, no sideways scroll. `fundSummaries` returned 93 KB in 2.6 s for 45 funds and 6,731 positions.
