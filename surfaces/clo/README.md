# CLO Manager

One CLO at a time, opened from its fund. A fund is a CLO when it has a CLO transaction record (`FUND_CLO_TRANSACTION`), the same test the CLO rule library scopes its rules by. The fund surface's handoff (`supabase/seed/clo_handoff.sql`) sends such a fund's page, `/funds/<id>/overview`, to this surface for that fund. The surface is not listed in the sidebar or on the home page (`listed: false`). Opened at `/s/clo`, with no fund, it says to open a CLO fund from the fund list. **Open fund page** in the header goes to the fund page itself (`?view=fund`).

| Tab | What it answers |
|---|---|
| Indenture | The open CLO's indenture terms (every `CLO_TRANSACTION` attribute, grouped by its register section), and every test the engine scores, breaches first. Select a test for its drill-down: the engine's numerator, denominator, limit and its source, the note classes it covers, and the holdings it reads. |
| Collateral | Headline cards, then a menu of five views, each in the platform grid (`host.Grid`: search, sort, a filter under each header, a total row): Holdings (every loan with Loan, Obligor and Obligor group in their own columns, facility ratings and the ratings the tests use (Used), factor, spread, price, maturity, lien and flags), Industry (with each industry's diversity score), Moody's rating, Maturity (by year) and Obligor (performing par by obligor group). The view is in the URL as `cview`. |
| KPIs | WARF, WAS, WAL, WARR, CCC, diversity, and OC and IC for each class, each against its limit with its cushion; and the same measures across every CLO, read when the tab is first opened. A menu over that comparison also lines the CLOs up by composition: Industry, Moody's rating, Maturity and Spread (50 bps bands, fixed-rate apart), each CLO's share of collateral par per bucket (`src/lib/compare.ts`; `?xview=`). |
| Matrix | The CLO's Moody's test matrix: the point in force against the book's WARF, WAS and diversity, every point of the grid scored (passes, room on each axis, the point with the most WARF room), and **Move to a point** from a date with a reason. |
| Drift | The open CLO scored at each of the last eight quarter ends and at the As Of date: a trend per measure with its limit line, the change (signed so positive is better), the dates in breach, and a by-date table with collateral, notes, CCC and waterfall figures. |
| Liabilities & waterfall | The capital structure (par, share, attachment, spread, coupon, ratings, OC and IC triggers and results per class), the trustee accounts, and the next payment date's interest and principal waterfall. |
| Hypo | A chat for what-if trades on the open CLO: `@BrightwaterTLB $5M, @CedarHealthTLA -3M, @NorthgateTLB max` (positive buys, negative sells, `max` buys the most the tests allow with the other trades in place, `at 99.5` sets a price). All trades are scored together by the engine's pro forma (`cloHypo`, `packages/graphql/src/lib/clo-hypo-store.ts`): verdict, the tracked measures before and after, every test that moves or fails, principal cash, collateral par, one period's interest, and the industry and rating mix after. A name that fits several securities asks which. Ideas on the Opportunities tab are promoted with **Add** (a par you set) or **Max**. A CLO keeps any number of hypos by name (`public.clo_hypos`, `supabase/migrations/20270580100000_clo_hypos.sql`: the trades as typed, per client, anyone in the client may change or delete one). The open hypo is kept as it changes and reopens as left (`?hypo=`); its pro forma is scored again each time, at the dates then in force. Nothing is booked. |
| Overrides | The values the CLO's manager has set in place of the global ones, for this CLO only: an issuer's Moody's industry (and obligor group) is open to manager discretion. Each override is listed beside the global value it replaces, with the par it moves, the reason, who set it and from when; **Set an override** and **End** change them. The compliance engine reads them in the database where it reads the global value (`compliance.group_membership`, `compliance.clo_diversity_rows`), so every concentration test, the diversity score, the pro forma, a buy's capacity, the Hypo and the reports agree. Kept as known (`compliance.portfolio_overrides`, `20270550100000_portfolio_overrides.sql`): an earlier As Of or Knowledge date reads what stood then. Which attributes are open is data (`metadata_register.override_attributes`, `supabase/seed/portfolio_overrides.sql`). Not covered: eligibility conditions that filter positions by the attribute. |
| Opportunities | Every loan offered in the market that the open CLO does not hold, scored as a buy by the engine's pro forma and ranked by how much it improves the CLO; each can be sized with the capacity solver. |

Every tab is published to the assistant, open or not (`src/lib/publish.ts`). The book is read for the open fund only. Drift loads after it. The other CLOs, for the KPIs comparison, are read when that tab is first opened; until then the tab publishes its own measures with a note saying so. Opportunities is costly (one pro forma per offered loan, about 30 seconds for 30 loans), so it is scored when its tab is first opened. Until then it publishes a note saying so.

## Where the figures are worked out

Nowhere in the surface. Three GraphQL queries, all with the user's As Of and Knowledge dates:

- **`cloBook(fundIds)`**: `packages/graphql/src/lib/clo-book-store.ts` loads each CLO through the shared readers. Its tests come from the compliance engine (`compliance.proforma_snapshot`, the same evaluator the compliance screens and pre-trade use). The Moody's diversity score is one of those tests (`CLO_DIVERSITY`, below), and its industry breakdown comes from the same engine function (`compliance.clo_diversity_breakdown`). `packages/graphql/src/lib/clo-book.ts` adds the two figures the engine does not hold:
  - the **waterfall**, from interest due on each class, the fees and senior expenses on the indenture, and the engine's coverage tests;
  - the **deal phase**, from the indenture dates.
- **`cloDrift(fundId, quarters)`**: the same book and engine at each quarter end.
- **`cloOpportunities(fundId)`**: each offered loan (`CLO_MARKET_STATUS = OFFERED`) bought at a ticket through `compliance.evaluate_proforma`, which scores the diversity test with the loan added like every other test. **Largest buy** calls the existing `investmentCapacity` query (`compliance-capacity.ts`).

The surface tells tests apart by the rule's own data, never by rule code. Its limit line names a note trigger (OC or IC) and a seniority rank. Its weighted-average line names the rating factor (WARF), spread (WAS), maturity (WAL) or recovery rate (WARR). A numerator filter on `CLO_IS_CCC` marks the CCC bucket, and a numerator line of kind DIVERSITY marks the diversity test.

## Decisions (asked and answered before the build, 2026-11-27)

1. **Data:** seed sample CLOs with quarterly history (`supabase/seed/clo_book.sql`), flagged `cloBookSample` so they can be removed.
2. **Where the new calculations run:** one shared GraphQL module (`clo-book.ts`), not a new database function. Tests stay in the compliance engine.
3. **Opportunities:** a seeded loan market of 30 rated, unheld loans, scored by the engine's pro forma and the capacity solver.
4. **Editing:** read-only. Every value opens its sources on right-click, and corrections go through the source panel.

## Platform changes this needed

- **`supabase/migrations/20261127120000_blank_fund_row_reads_limit_line.sql`**: a fund is scored on a fund rule only with its own `rule_thresholds` row. A blank row is meant to enroll the fund at its own limit, but `resolve_threshold` returned blank limits for rules that read their limit from a LIMIT measure line or a `limit_term`. The CLO rules all work that way, so every CLO test came back NO_DATA. The function now counts those as the fund's limit attribute. On the hosted project, no enrolled row is blank on such a rule, so no current result changes. Capacity parity (`npm run test:db`) agrees with the evaluator after the change.
- **Attributes (seed):** `CLO_COLLATERAL_MANAGER`, `CLO_TRUSTEE`, `CLO_SENIOR_MGMT_FEE_BPS`, `CLO_SUB_MGMT_FEE_BPS`, `CLO_BENCHMARK_RATE_PCT` on CLO_TRANSACTION. `CLO_MARKET_STATUS`, `CLO_OFFER_PRICE`, `CLO_OFFER_SIZE` on SECURITY. Reference lists `CLO_MARKET_STATUS` and `MOODYS_DIVERSITY_TABLE`.
- **Enrollment (seed):** every CLO fund of the sample client is enrolled in every CLO rule, the rule-library sample (`CLOS-FUND`) included. The rows are blank where the indenture holds the limit, and carry the rule's own number for the eligibility counts. Since `20261218100000_targets_are_thresholds_only` a blank row means no limit: run `supabase/seed/explicit_rule_targets.sql` after this seed to write each fund's indenture limit into its row (run on the hosted project on 2026-12-04).
- **Module (seed):** the `clo` surface and the three CLO record types join the Funds module, so a curated client with Funds can open the surface once its modules are saved again (the same pattern as `supabase/seed/performance_surface.sql`).
- **Diversity test (migration `20261129140000_clo_diversity_term` and seed `supabase/seed/clo_diversity_rule.sql`):** the engine gains a DIVERSITY measure-line kind, read by one interpreter, `compliance.clo_diversity_rows`: par by obligor group, units of min(1, par / average obligor par), each industry's units through `MOODYS_DIVERSITY_TABLE`. `eval_clo_term` is patched in place, so whichever definition is live keeps every other branch. The rule `CLO_DIVERSITY` (collateral quality, minimum from `CLO_MIN_DIVERSITY_SCORE`) is seeded, and enrolled wherever the CLO WARF test is. The surface's own diversity calculation is gone; it reads the engine.
- `performance-store.ts` now exports its shared read helpers (`walk`, `neighbours`, `values`, `defsFor`, `inChunks`), so the CLO store reuses them rather than copying them.

## Left out or changed

- **2026-11-27: opened per fund.** The Vehicles tab (every CLO side by side) is gone, and so is the CLO picker; a CLO is chosen from the fund list. The only cross-CLO view left is the comparison on the KPIs tab. Platform changes: `listed` on the manifest, `host.subject`, and handoffs (`supabase/migrations/20261127230000_surface_handoffs.sql`). Surface rules now match a relationship by its code as well as its type, so `relationship_present FUND_CLO_TRANSACTION` matches. Before this they matched only the relationship type, a display name, and no live rule tested a relationship.
- **Handoffs are not in the surface editor or the qualification studio yet.** They are read and resolved (`resolveSurface` returns `mountSurfaceCode` and `handoffs` with their traces), but written by seed only.

- **No Surface Builder handoff folder.** The surface was built from the request, with the Surface Builder's standards and process as the guide: the questions were asked first, the tabs are published, every value is bound and acceptance was measured. With no `views/`, there are no view counts to check bindings against, so `acceptance.js` runs with no minimum bound count.
- **Waterfall is simplified.** It does not model the reinvestment OC test, the incentive fee and its hurdle, caps on senior expenses, or interest reserve and smoothing accounts. An IC cure is sized as the share of covered par whose interest must go. Interest collections are each holding's expected interest for the period (`CLO_EXPECTED_INTEREST`), not the trustee's collection account. The tab says all of this.
- **Diversity score uses the classic Moody's table**, 0 to 10 units by industry, interpolated, and held at 4.0 above 10. Replace the `MOODYS_DIVERSITY_TABLE` rows with the indenture's own table where it differs. The test itself is in the compliance engine (`CLO_DIVERSITY`), so it has a status, history, pre-trade maintain-or-improve and capacity like the other CLO tests.
- **Pro forma buys add par without spending cash.** `evaluate_proforma` adds the bought loan's par and does not debit the principal account, so an OC improvement from a buy is overstated by the cash it would use. The ranking is a proposal; buying goes through the allocation and pre-trade flow.
- **Largest buy carries no expected interest.** The capacity probe has the offer price but no interest, so IC tests read it as earning nothing (the cautious side).
- **The drift tab shows the open CLO only**, not every CLO at once: each CLO costs nine engine snapshots, about eight seconds. Switching CLO loads its history.
- **Opportunities are capped at 40 offered loans per CLO** (60 at most through the query), because each is a pro forma.
- **No write-back.** Indenture terms and note figures are read-only by decision 4.
- **Sample data only.** The CLOs are seeded samples (`cloBookSample`). `20261127120000` and `supabase/seed/clo_book.sql` were applied to the hosted project on 2026-11-27, and `20261129140000` with `supabase/seed/clo_diversity_rule.sql` on 2026-11-29 (see `docs/MIGRATIONS.md`).

## Ratings used and the Moody's matrix (2026-12-14)

See `docs/CLO_RATINGS.md` for the whole design.

- **Ratings used.** Each security works out `CLO_MOODYS_DERIVED_RATING` and `CLO_SP_DERIVED_RATING` (calc kind RATING, `20270350110000_rating_derivation.sql`): the facility rating, else the corporate family or issuer rating, else the other agency's rating notched down, then one notch for a negative watch. The steps are data in the calc expression. `CLO_MOODYS_RATING_FACTOR`, `CLO_MOODYS_RATING_ORDINAL`, `CLO_SP_RATING_ORDINAL` and `CLO_IS_CCC` are now worked out from them through the rating scales' list properties (calc kind LIST_PROPERTY), so they can no longer be typed by hand. The Collateral tab's Used column shows them, bold where they differ from the facility rating.
- **Matrix.** The grid is the CLO transaction's `CLO_MOODYS_MATRIX` (JSON: `diversity` rows, `spread_bps` columns, `warf` cells), dated like any value. `cloBook` returns each vehicle's `matrix` (`matrixView` in `clo-book.ts`): every point against the engine's WARF, WAS and diversity. **Move to a point** calls `cloChooseMatrixPoint`, which runs `public.clo_choose_matrix_point` as the caller (`20270350120000_clo_moodys_matrix.sql`): it writes the point and its limits on the CLO transaction as manual values from the date, and moves the fund's targets for the rules tagged `clo_matrix_axis` (WARF, WAS, DIVERSITY) from that date, ending the old ones the day before.
- **Sample.** `supabase/seed/clo_matrix.sql` tags the three rules, gives each sample CLO a 6 by 6 grid around its current limits, and works out the ratings used for every security.

Left out or changed:

- **The matrix's recovery-rate modifier and interpolation between points** are not built: a point must be a cell of the grid.
- **Recovery rates are not derived** yet (`CLO_MOODYS_RECOVERY_RATE` stays a stored value): deriving them changes the samples' WARR, so it waits for the CCC and haircut phase.
- **Notching rules are shared**, one derivation per security, not per CLO. A CLO whose indenture notches differently needs its own rating attribute and calc.

## Model portfolio (warehouse), phase 1: data and query (2026-12-14)

Design: "CLO warehouse model portfolio: design" (Claude Doc, decisions taken 2026-12-14). Phase 1 is the data, the engine change and the `cloModel` query. The surface (Filled | Blended | Model switch and a Model tab) is phase 2; reshaping from the page is phase 3.

- **Records** (`supabase/migrations/20270300100000_clo_model_portfolio.sql`): `CLO_MODEL` (one live model per CLO, linked by `MODEL_FUND`), `CLO_MODEL_TARGET` (one security, `TARGET_PAR`, `TARGET_PRICE`, `TARGET_MAX_PRICE`, `TARGET_STATUS` ACTIVE or DROPPED, `TARGET_CHANGE_REASON`), `CLO_MODEL_BASELINE` (a label on a Known moment). Targets are bi-temporal values, so a reshape is a new value and the model as it stood is read at an earlier Known. A CLO's separate warehouse fund is linked by `CLO_WAREHOUSE_FUND`; its positions count as fills.
- **Three sets**, worked out in `packages/graphql/src/lib/clo-model.ts` (pure) and loaded by `clo-model-store.ts`:
  - *Filled*: the CLO's book, plus warehouse-fund fills as pro forma legs carrying the positions' own values.
  - *Blended*: Filled plus a buy of each active target's remaining par (target less filled, never below zero) at today's price (`CURRENT_PRICE`, else `CLO_OFFER_PRICE`, else the target price, counted as unpriced).
  - *Model*: the active targets alone at target par and price, scored with the book left out by `compliance.proforma_snapshot_alone` (`20270300110000_proforma_legs_alone.sql`). The legs-alone setting is transaction-local and the scenario gates (`legs_alone_ids`) honour it; with the fund's own holdings as legs it scores every rule exactly as the book (`scripts/db-tests/clo-model.ts`).
- **Tests across sets**: every enrolled CLO rule in each set, Blended minus Model signed so positive is better, a "slipping" flag when Model passes and Blended does not. Before the closing date, coverage tests on Filled are shown as informational: the notes are the planned notes.
- **Sample**: `supabase/seed/clo_model_sample.sql`, Cedar Point CLO 2027-1 in warehouse (42 targets, a reshape on 2026-11-16, 18 fills, four in its warehouse fund, one unplanned). Run after `clo_book.sql` and before `explicit_rule_targets.sql`.

Left out or changed in phase 1:

- **Planned buys are not discount obligations** (`CLO_IS_DISCOUNT_OBLIGATION` false), carry no default haircut, and **spend no cash**; on a leg `MARKET_VALUE` is its par, as for every pro forma.
- **A Known date before the rules were seeded reads "not scored"**: rule versions carry the moment they were written, as for the other CLO funds.
- **Concentration denominators** are each set's own par. A rule-metadata flag to use the target par instead can come later.

## Model portfolio, phases 2 and 3: Model tab and reshaping (2026-12-14)

- **Model tab** (first tab, and the default for a CLO in Warehouse or Ramp-up that has a model; shown only when the CLO has one). Four views, kept in the URL as `mview`:
  - *Summary*: Build (model par, filled toward the model, cost drift on fills, tests slipping), KPIs across Model, Blended and Filled, and Baselines.
  - *Targets*: every target and unplanned fill, with a side panel to reshape the chosen row.
  - *Distribution*: the three portfolios' headline figures and each bucket's share (industry, rating, maturity, price, spread), Blended less Model in points.
  - *Tests*: every enrolled test on each portfolio, filtered to failing or slipping by default.
- **Reshaping** (`supabase/migrations/20270370100000_clo_model_reshape.sql`): `clo_reshape_model` resizes, reprices, drops or adds targets from an effective date, with a reason code and a reason (required). A new target for a security that already has an active one is refused. `clo_save_model_baseline` labels the model as known now. Both write through `golden_master.write_value` as Manual values, so the model as it stood stays readable at an earlier Known. No approval step (decision of 2026-12-14). After the CLO's effective date the model is history and the panel is read-only.
- **Published to the assistant**: the Model tab's data (build, portfolios, KPIs, slipping and failing tests, targets, distribution) goes through `buildTabs`, and `read_surface` loads the model when the CLO has one.

Left out or changed in phases 2 and 3:

- **No ribbon switch that re-scopes the other tabs to Model or Blended.** The Model tab shows the three portfolios side by side instead; the other tabs stay on the book.
- **One change per apply** from the page; the function takes a list, so a bulk reshape can come later.
- **The sample's targets are sized near 2.6% of model par**, so the Single Obligor Cap (2.5%) fails in Model and Blended for most names. That is the sample data, not the engine.

## Acceptance (2026-11-27, hosted, signed in, after the per-fund change)

Opened as Granite Peak CLO 2023-1's page (`/funds/<id>/overview`, handed off by the fund surface). `acceptance.js` passed on all six tabs at 1440x900 and 1920x1080: every figure answers right-click, nothing is cut off, no text is below 12px, tall tables keep their header, each class is defined once, and the page never scrolls sideways.

| Tab | Figures | Bound | Derived |
|---|---|---|---|
| Indenture | 109 | 55 | 71 |
| Collateral | 398 | 517 | 255 |
| KPIs | 64 | 1 | 69 |
| Drift | 96 | 1 | 109 |
| Liabilities & waterfall | 154 | 81 | 116 |
| Opportunities | 98 | 121 | 69 |

The KPIs comparison read all five CLOs once the tab was opened. **Open fund page** goes to `?view=fund`, which shows the fund page itself. The CLO surface is no longer in the sidebar.

The earlier run (local stack, with the Vehicles tab) also passed on every tab.
