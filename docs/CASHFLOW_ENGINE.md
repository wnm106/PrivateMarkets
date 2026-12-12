# Cashflow projection engine: design plan

Status: design agreed, 2026-11-30. Phase 1's engine is built (branch `cashflow-engine-phase1`); the `cashflow` schema is not yet. See "Phase 1 as built" under Phases. The decisions are recorded under Decisions at the end.

The cashflow engine projects every future cashflow of a bond, loan, ABS or other credit instrument from its terms, and then works out what each claim on that instrument and each position in it is owed. Terms come from the contract (credit agreement and interest contracts) or from the security master, whichever ranks higher for that term. The projection reads future base rates from forward curves and applies floors, caps, coupon and reset schedules, amortization and principal schedules, unfunded and other fees, PIK elections and future contract periods. When any input changes, the instrument and every position in it are recast.

## What we already have, and what this reuses

| Need | Existing piece | How the engine uses it |
|---|---|---|
| Interest terms, amortization, ABS factors, calls | `INTEREST_CONTRACT`, `AMORTIZATION`, `FACTOR_SCHEDULE`, `CALL_SCHEDULE` under a security (`20261103153000_security_rate_schedules.sql`): day count, reset method, lookback, observation shift, lockout, payment delay, credit adjustment spread, floor or cap boundary, PIK election, commitment and LC fees | The contract side of the terms resolver. No new terms schema for these |
| Future base rates and FX | `FORWARD_CURVE` / `FORWARD_RATE` and `FX_RATE` (`20261117004500_market_data_fx_and_forward_curve.sql`) | The curve provider reads them at the run's Knowledge date |
| Capital structure | `TRANCHE_DEAL`, `TRANCHE_SECURITY`, `POSITION_TRANCHE`, `POSITION_SECURITY`, `POSITION_FUND`; `TRANCHE_HOLD_PCT`, `TRANCHE_SIZE`, `TRANCHE_IS_UNFUNDED`, `TRANCHE_SENIORITY` | Which claims exist on an instrument and who holds them. Position links run both ways (bench funds); read them through the shared readers |
| Recast plumbing | `golden_master.calc_invalidations` (one coalesced pending row per calc and entity), `enqueue_for_attribute_change`, `write_derived_slices` (`20261014123530_calculated_attributes.sql`) | The same queue pattern for projections, and the write path for summary figures |
| IRR, MOIC, period ends | `xirr`, `performanceSeries`, `periodEnds` in `calc-engine.ts` | Forecast IRR and MOIC from actuals plus projection |
| Fund and portfolio totals | `calc-aggregate.ts` | Rolls position flows up to fund, strategy and portfolio |
| Actual cash | Cash rec (`cash-rec.ts`), `POSITION_CASHFLOW` | Actuals through the As Of date; expected vs received after |
| Margin grids | Borrower financials and covenant tests (`docs/COVENANTS.md`) | A leverage-based margin step reads the tested metric as an input |
| A payment-date waterfall | `clo-book.ts` | Moves onto the distribution interpreter over time (one interpreter per concept) |

What this replaces: `projectSchedule` in `packages/graphql/src/lib/servicing-schedule.ts` (and its copy in `apps/web/lib/servicing-schedule.ts`). It projects one facility monthly with one flat index rate, quarterly amortization as a fraction, and no floors, caps or contract periods. The deal servicing and performance tabs move to the engine in Phase 1, and `projectSchedule` is deleted, not kept beside it (`docs/GUARDRAILS.md`).

## The core idea: four levels, each read from the one above

```
Obligor flows      what the borrower or issuer pays on the instrument
      |  distribution rules (waterfall, AAL, participation, note-on-note)
      v
Claim flows        what each claim on the instrument receives
                   (tranche, first-out or last-out piece, senior note, participation)
      |  holding timeline (the position's share of claim face on each date)
      v
Position flows     what each position is owed, net of what it owes
                   (a claim the holder owes is a negative holding)
      |  calc-aggregate
      v
Fund, portfolio    liquidity ladder, expected income, unfunded exposure
```

A position never projects the instrument again. It takes its share of claim flows. So positions always add up to the claim, a trade reruns only the position level, and the "net cashflow due to the investment" falls out of netting without a special case for each structure.

## 1. Terms resolver

`resolveTerms(instrumentId, asOf, knowledge) -> InstrumentTerms` builds one typed, normalized snapshot of everything a kernel needs.

- **Contract or security master, by data.** Each term has a source ranking held as data, the same idea as golden-record source precedence. A private loan's contract rows outrank the security's headline coupon; a public bond's security master fields are the only source. No code branches on instrument type or client.
- **Lineage for each term.** The snapshot records which record and source supplied each term. Right-click on a projected figure opens it.
- **Gaps are assumptions, not zeros.** A missing term is filled from a stated default and flagged ("no amortization schedule; assumed bullet at maturity"). The flags are shown with the projection and published to the assistant.
- **A terms hash.** The hash of the snapshot lets a rerun skip work when nothing changed.

## 2. Market data and scenarios

- **Curve provider.** Forward rate for an index and tenor on a date, from the curve as known at the Knowledge date, interpolated between tenors. It implements each reset method on the contract: term rate fixed in advance; compounded or simple average in arrears with lookback, observation shift and lockout; last reset. Then the credit adjustment spread and rate rounding.
- **FX.** Flows in another currency are converted at the forward FX rate for the payment date.
- **Scenario.** A scenario record holds every assumption a projection makes beyond the terms:
  - the curve set (base, shocked, custom)
  - prepayment, default, severity and recovery lag for loans and ABS (CPR, CDR, PSA and the other speeds in `FACTOR_SPEED_TYPE`)
  - draw and utilization curves for delayed-draw and revolving commitments
  - PIK toggle elections for future periods
  - how future contract periods roll (the tenor elected at each rollover)
  - call exercise (yield to worst, never, or a stated date)

  `POSITION_SCENARIO_CODE` keys into it. Every run names its scenario; the base scenario is the default.

## 3. Date engine

Pure functions shared by every kernel: accrual periods from frequency, roll day and stub (short or long, front or back); business-day adjustment by convention and calendar; reset and observation dates; payment dates after payment delay; day-count fractions for the ISDA and ICMA set. Holiday calendars are data, versioned, and recorded as an input of each run.

## 4. Instrument kernels

One interface: `project(terms, market, scenario, window) -> FlowLine[]`.

Each period runs the same steps:

1. Opening balance.
2. Draws (delayed draw, revolver).
3. Rate fix: index plus credit adjustment spread plus spread, then the floor or cap on the index or on the all-in rate (`CONTRACT_RATE_BOUNDARY`), then any step-up or margin grid.
4. Accrual: balance x rate x day-count fraction.
5. Cash and PIK split; PIK is capitalized on the capitalization date.
6. Fees: commitment fee on undrawn, ticking, letter-of-credit, fronting, utilization.
7. Principal: scheduled amortization, mandatory sweeps, assumed prepayment, call, balloon at maturity.
8. Closing balance.

Families, each a kernel over the same loop:

| Kernel | Covers |
|---|---|
| Fixed bond | Fixed coupons, step coupons, calls |
| Floating note | Floating coupons with floors and caps |
| Term loan | Several contract periods running at once (each piece with its own interest period and rate election); future rollovers from the scenario |
| Commitment | Delayed-draw and revolving: commitment ladder, draws, repayments, unfunded fees, commitment expiry |
| Pool | ABS and MBS: the reported or expected factor schedule, or collateral flows from speed assumptions, then the deal's waterfall |

Every `FlowLine` carries its type (`INTEREST_CASH`, `INTEREST_PIK`, `COMMITMENT_FEE`, `LC_FEE`, `PRINCIPAL_SCHEDULED`, `PRINCIPAL_PREPAY`, `BALLOON`, `DRAW`, `CALL_PREMIUM`, `RECOVERY`), its accrual start and end, its payment date, and its drivers: balance, index value, adjustment, spread, whether the floor or cap bound, day-count fraction, the term rows read. The drivers are what right-click "how it is worked out" shows, so no projected figure is a bare number.

## 5. Distribution rules

How obligor cash is split among claims is data, read by one interpreter: `distribute(obligorFlows, rules, state) -> claimFlows`, in the same way rules are interpreted only by `compliance.evaluate_rule`.

Rule steps:

| Step | Meaning |
|---|---|
| `PRO_RATA` | Split by claim balance |
| `SEQUENTIAL` | Pay claims in priority order |
| `FIXED_RATE_CARVE_OUT` | A claim receives a stated rate on its balance before others |
| `RESIDUAL` | A claim receives what is left |
| `FEE_ALLOCATION` | Upfront, agent and other fees to named claims |
| Trigger | Changes the regime on an event, such as default or acceleration switching pro rata to sequential |

**Unitranche with an agreement among lenders.** The borrower pays SOFR + 600 on 100. The first-out piece is 60 at SOFR + 400 with priority on principal. The last-out piece is the residual: 100 x 600 - 60 x 400 = 36,000 bps of balance, which is SOFR + 900 on its 40. Principal follows the sequential step.

**A senior note on a loan you hold** (A/B note, note-on-note, back-leverage) is a claim with a carve-out step. The holder holds the whole loan and owes the senior note, so the net position flow is the residual with no special case. A fund-level leverage facility is its own instrument whose flows net the same way.

## 6. Positions: what the investment is owed

- **Holding timeline.** The position's face in each claim on each date, from its bitemporal quantity and its trade and settlement records. A payment applies the share at its record date: face held / claim face. Pro rata paydowns and PIK leave the share unchanged; trades change it. With no trade records, fall back to the hold percent (the `heldShare` rule in `servicing-schedule.ts` today).
- **Net due.** The sum of share x claim flows for claims held, less share x claim flows for claims owed (senior notes issued, participations sold).
- **Purchased accrual.** Interest accrued before settlement is paid to the seller at settlement. The first coupon after a purchase is split, so it is not counted as income.
- **Unfunded.** The position's share of the commitment. Its draws are outflows and its commitment fees are inflows.
- **Unallocated.** The claim face no tracked position holds is its own line, so every run checks the shares come to 100% of the claim.

## 7. Storage

Projected flows are not kept in the attribute ledger. Summary figures are.

**Why not the ledger.** The ledger is bitemporal and never deletes, and projections recast whenever a curve moves. For 500 instruments (about 900 flow lines each across the three levels, about 8 attributes a line) one full recast is about 3.6 million ledger rows, and a daily curve update would add over a billion a year that nobody reads. Every ledger write also runs golden-record resolution, data-quality rules and calc invalidation, none of which mean anything for a projected coupon, and every read pays row-level security per row. A larger database plan raises the size ceiling but does not change any of this. A projected flow is the output of a run with versioned inputs, not a fact a source asserted, so it is kept with its run.

New schema `cashflow`:

| Table | One row per | Holds |
|---|---|---|
| `cashflow.scenarios` | Scenario | The assumptions in section 2 |
| `cashflow.distribution_rules` | Rule step on a deal or instrument | Step kind, claims it applies to, priority, rate, trigger |
| `cashflow.projection_runs` | Run | Instrument, scenario, As Of, knowledge instant, terms hash, input versions, computed at, status, assumption flags |
| `cashflow.flows` | Flow line | Run, level (`OBLIGOR`, `CLAIM`, `POSITION`), claim or position, accrual start and end, payment date, flow type, amount, balance, currency, drivers (jsonb) |
| `cashflow.current_runs` | Instrument and scenario | The run that is current |
| `cashflow.dependencies` | Input a run read | Run, input kind (term record, curve, calendar, rule, scenario, covenant metric, holding), input id |
| `cashflow.invalidations` | Instrument, scenario and stage pending | Coalesced pending work, as in `calc_invalidations` |

**Retention.** Keep the current run for each instrument and scenario, and keep runs pinned at period ends, certifications and other dates a report reads. Drop other superseded runs after a retention window. Keeping every daily run would be about 160 million flow rows a year.

**Summary figures in the ledger.** Next payment date and amount, expected income over 12 months, WAL, yield, yield to worst, duration, spread duration and unfunded exposure are written as DERIVED attributes through `write_derived_slices`. That is a handful of rows per instrument per recast, and they get lineage, right-click and bitemporal history like every other attribute.

**Actuals and projection together.** A read stitches actual cash (cash rec, `POSITION_CASHFLOW`) through the As Of date, accrued but unpaid interest at the As Of date, and projected flows after it.

## 8. Recast

- **Dependencies recorded while projecting.** Each run writes what it read to `cashflow.dependencies`. A SOFR curve update enqueues only instruments whose runs read SOFR, not every floating instrument by type.
- **Two stages.**
  - Stage 1, kernel and distribution: on a change to terms, curves, calendars, distribution rules, scenario or covenant metric.
  - Stage 2, positions only: on a trade, settlement or holding change. It reuses the stage 1 claim flows.
- **Triggers.** Extend `enqueue_for_attribute_change` to the terms domains; add an enqueue on curve, FX and calendar saves, on distribution rule and scenario saves, and on position quantity and relationship changes. Writes only enqueue; the worker projects.
- **Fan-out control.** A curve move touches many instruments at once: coalesce, batch, run instruments shown on an open page first, and skip a run when its input hash is unchanged.
- **Where it runs.** Kernels, the date engine and the distribution interpreter are TypeScript in the worker. Long period loops and holiday calendars in PL/pgSQL would be slow and hard to test. Postgres holds terms, queue, dependencies and results, and does the aggregation.
- **Other As Of, Knowledge or scenario.** The current run answers today's question. Any other combination is projected on request in the worker and cached as a run, so it is never computed in a page.

## 9. Who reads it

- Deal servicing and performance tabs, replacing `projectSchedule`.
- Cash rec: expected vs received for each payment.
- The NAV reconciliation's income from positions (`income-check.ts`): each fund position is resolved by `resolveTerms`, with its average par as the face and its coupon as the pricing label, and accrued over the quarter with `buildRate` and `yearFraction`. Securities, contracts and curves come from `loadSecurityTermRecords` in `cashflow-engine-store.ts`. `parsePricing` reads a schedule's shorthand too: `S` and `L` are SOFR and LIBOR, and a spread with a percent sign is in percent (`S + 6.25%`), without one in basis points (`SOFR + 575`).
- Fund liquidity and unfunded commitment ladders.
- CLO WAL and coverage tests.
- Capacity and pro forma: a hypothetical position is projected the same way.
- Forecast IRR and MOIC through `xirr`.
- The assistant, through the surfaces' published tabs and `read_surface`.

Every surface that shows flows follows the repo rules: each value answers right-click (drivers and term sources), tabs publish through the tab builder (`docs/SURFACE_TABS.md`), pages carry their guide (`docs/APP_GUIDE.md`), charts draw in `ChartFrame`, and new slow calls get a case in `scripts/perf/cases.ts`.

## 10. Checks

Every run checks these, and a failure marks the run failed rather than writing it current:

- Scheduled principal sums to face, after PIK.
- Distribution conserves cash: obligor cash in equals claim cash out plus the residual.
- Position shares plus the unallocated line equal 100% of each claim.
- A rerun with unchanged inputs gives the same hash and the same flows.

Golden test cases: real agent payment notices, and bonds checked against a known bond calculator.

## Code layout

| Path | Contents |
|---|---|
| `packages/graphql/src/lib/cashflow-engine/terms.ts` | Terms resolver and source ranking |
| `packages/graphql/src/lib/cashflow-engine/dates.ts` | Date engine, day counts, calendars |
| `packages/graphql/src/lib/cashflow-engine/rates.ts` | Curve provider and reset methods |
| `packages/graphql/src/lib/cashflow-engine/kernels/` | One file per kernel |
| `packages/graphql/src/lib/cashflow-engine/distribute.ts` | The distribution interpreter |
| `packages/graphql/src/lib/cashflow-engine/positions.ts` | Holding timeline and net due |
| `packages/graphql/src/lib/cashflow-engine-store.ts` | Reads and writes the `cashflow` schema |
| Worker job `cashflow.project` | Drains `cashflow.invalidations` |
| `supabase/migrations/<ts>_cashflow_engine.sql` | Schema, queue, triggers |

## Phases

1. Terms resolver, date engine, curve provider, fixed bond, floating note and term loan kernels with floors, caps and amortization; the `cashflow` schema with runs and flows at the obligor level; deal servicing and performance tabs moved over and `projectSchedule` deleted.
2. Commitment kernel, PIK toggles and fees; holding timeline and net due at the position level; dependencies, the invalidation queue and triggers; summary figures written back.
3. Distribution rules: unitranche agreements among lenders, participations, note-on-note and back-leverage netting.
4. Pool kernel for ABS and MBS, calls and yield to worst, scenarios and stresses.
5. Expected vs received in cash rec; fund liquidity and unfunded ladders.

### Phase 1 as built (2026-11-30)

| File | What it does |
|---|---|
| `cashflow-engine/dates.ts` | Accrual periods (front or back stubs, roll day), business-day conventions, every day count on `CONTRACT_DAY_COUNT` |
| `cashflow-engine/rates.ts` | Curve provider (`FORWARD_CURVE` / `FORWARD_RATE`), in-advance and in-arrears index (simple average or compounded), floor and cap on the index or all-in rate, rounding, a contract's own fixing |
| `cashflow-engine/terms.ts` | The terms resolver and `TERM_RANKING`: contract, then security, then tranche pricing label, then the deal's servicing fields. Contract periods in sequence; the last one rolls to maturity |
| `cashflow-engine/project.ts` | One kernel for fixed bonds, floating notes and term loans with delayed draws: cash interest, undrawn fee and PIK accrued over slices split at month starts and principal dates; scheduled rows, a quarterly percent, or bullet; balloon at maturity; the two checks; the input hash |
| `cashflow-engine/monthly.ts` | Position flows by month and by payment date, at a share of the facility. Given our positions' cash flows on file, a month before As Of takes its principal, cash and PIK from them (accruals stay the terms'), and forecast months run at the balance held at the cut |
| `cashflow-engine/actuals.ts` | Actual months: cash flow types read by the accounting engine's event types, and each payment due set against what was received by the accounting true-up (Settled, Short, Unpaid, Owed back). Reads POSITION_CASHFLOW as of As Of and Known, never the ledger |
| `cashflow-engine/deal.ts` | `projectDealTranches`: every tranche of a deal, used by the Servicing tab, the Performance tab and the stored performance model |
| `cashflow-engine-store.ts` | Loads the records on the server through the shared readers |
| `apps/web/lib/deal-tabs/cashflow.ts` | Loads the same records through GraphQL for the tabs and `read_surface`, and our positions' cash flows on file (`loadRecordedFlows`, hypothetical positions left out) |

Moved earlier than planned, because the tabs needed them to replace `projectSchedule`: delayed draws, undrawn fees and PIK (Phase 2 in the plan).

Left for Phase 2: the `cashflow` schema (runs, flows, dependencies, invalidations), because it needs a migration applied to the hosted database first. Until then projections run on read and are not stored; summary figures are still stored by the performance model as before. Also left: holiday calendars (weekends only), concurrent funded contracts (a later contract replaces an earlier one, and the projection says so), and the term ranking as a database table rather than `TERM_RANKING`.

What changed in the figures, against `projectSchedule`:

- Interest accrues by day count over actual days, not a twelfth of the annual rate each month.
- A pricing label with no index, such as "12.0% cash", is a fixed coupon. Before, it was added to the index as a spread.
- A label's PIK ("+ 3.0% PIK") and floor ("1.00% floor") apply. Before, PIK came only from the deal and floors were ignored.
- The tranche's own commitment fee outranks the deal's undrawn fee.
- Payment dates move off weekends by the business-day convention.
- Each tranche is projected on its own terms and added up. Before, the "All tranches" view used the first funded tranche's spread for all of them.
- A draw's share is our allocation over the tranche size, falling back to the hold percent. Before, the hold percent came first for draws only.

### Reset periods, pay days and first-out / last-out (2026-12-03)

- `periods.ts`: `interestPeriods` cuts periods at the reset frequency (`leg.resetFrequency`, else the payment frequency) and marks each with `paymentEnd`, the end of the payment period it is paid in. The pay date is the contract's stated `CONTRACT_PAYMENT_DATE` (last period only), else the first `CONTRACT_INTEREST_PAYMENT_DAY` on or after `paymentEnd` on a business day (`dayOnOrAfter`), else `paymentEnd` plus the payment delay. `principalDates` gives scheduled principal's due and pay dates at `CONTRACT_PRINCIPAL_FREQUENCY` and `CONTRACT_PRINCIPAL_PAYMENT_DAY`, maturity left out.
- `project.ts`: PIK is capitalized at the end of each payment period; percent amortization falls on its own due dates and is paid on its pay dates.
- `distribute.ts`: the agreement-among-lenders split of section 5. `aalRulesOf` reads the rules from the security (`AAL_*`), `pieceLeg` gives a piece its rate leg, `principalSplit` shares principal pro rata or sequentially from the trigger date, and `distribute(projection, rules)` splits a projection into the first-out and last-out with checks that they add back to the loan. `projectDealTranches` splits a tranche with `TRANCHE_AAL_PIECE` set; the ledger accrues a position with `POSITION_AAL_PIECE` on its piece's rate.

### Rate adjustments and principal methods (2026-12-03)

- `adjustments.ts`: `adjustmentsOn(list, date, appliesTo)` gives the cash and PIK rate rate adjustments add on a day; `adjustmentCuts` gives the days a stretch is cut at. `project.ts` cuts its slices there and adds the rate; on-demand adjustments are paid at the adjustment's end (or the last pay date). Default interest on overdue amounts is not projected.
- `terms.ts` reads `CONTRACT_AMORTIZATION_METHOD`, `CONTRACT_AMORTIZATION_RATE` and `CONTRACT_PREPAYMENT_APPLICATION` into `InstrumentTerms.amortization` {method, quarterlyRate, prepayment}. `project.ts` works out each installment by method (SCHEDULE, PERCENT of original, PCT_OUTSTANDING, LEVEL_PAYMENT, BULLET) and applies prepayments and sweeps in inverse order, direct order (a credit against the next installments) or pro rata (every installment to come scaled down).

### Coupon schedules (2026-12-04)

- `coupons.ts`: a bond's coupon dates from the security. `couponSchedule` steps back from the anchor (`PENULTIMATE_COUPON_DATE`, else maturity) by the frequency to the coupon on or before the day it is needed from; with `COUPON_END_OF_MONTH` and an anchor on a month end, every date is a month end. A `FIRST_COUPON_DATE` is the first coupon; an `INTEREST_ACCRUAL_DATE` (dated date) starts the first period, before the first coupon or inside the first regular period. A first coupon with no dated date is taken as regular. Dates are unadjusted.
- `quasiCoupons` gives each period's regular (notional) coupon dates: stepping back from the period end, or forward from the penultimate coupon for an odd last period. `yearFraction` on `ACT_ACT_ICMA` with `context.quasi` sums each part's days over its regular period's length times the frequency, so a short or long first coupon is measured the ICMA way.
- `terms.ts` reads the four attributes (and `SETTLEMENT_CYCLE_DAYS`) into `InstrumentTerms.couponSchedule` and `settlementDays`, with sources `coupon:<code>`. `periods.ts`: with a coupon schedule, `interestPeriods` lays the periods on it (`bondPeriods`): the first period starts at the coupon on or before the books start, each pays on its end moved onto a business day, a floating rate note (`adjustAccrual`) accrues between adjusted dates, and periods are cut at rate-term boundaries, keeping their quasi dates. A security with none of the dates lays out its periods as before.

## Decisions

1. **Projected flows live in the `cashflow` schema, not the attribute ledger.** Summary figures are DERIVED attributes. Agreed 2026-11-30, after the database plan upgrade; the reasons are under Storage.
2. **Four levels, each read from the one above.** Positions never project an instrument themselves.
3. **One interpreter for distribution.** Waterfalls, agreements among lenders, participations and notes on loans are rule data. The CLO waterfall moves onto it.
4. **Kernels run in the worker, in TypeScript.** Postgres holds inputs, queue, dependencies and results.
5. **`projectSchedule` is replaced in Phase 1, not kept beside the engine.**

## Open questions

- Where agreement-among-lenders and participation terms are captured. The proposal is `cashflow.distribution_rules` under the deal, with steps as children, as compliance rules carry their measure lines; they could instead be a domain in the entity tree so they get sources and right-click like other terms.
- The retention window for superseded runs.
- Which source ranks first for each term when a loan also has a security master record with a headline coupon.
