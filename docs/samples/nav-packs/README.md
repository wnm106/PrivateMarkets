# Sample NAV packs: Halyard Senior Credit Fund II

Two quarterly administrator NAV packs for **Halyard Senior Credit Fund II** (`HSCF2-FUND`), made to test the NAV reconciliation workflow (`NAV_RECONCILIATION`, [NAV_REPORTS.md](../../NAV_REPORTS.md), [NAV_PACK.md](../../NAV_PACK.md)). The fund, its investors, its companies and the administrator ("Quayside Fund Administration") are fictional.

| File | Period | Compared with |
|---|---|---|
| `halyard-senior-credit-fund-ii-q2-2026-nav-pack.pdf` | June 30, 2026 | March 31, 2026 |
| `halyard-senior-credit-fund-ii-q3-2026-nav-pack.pdf` | September 30, 2026 | June 30, 2026 |

Each pack is a 15-page text-layer PDF with the ten parts of the pack: cover and contents, NAV summary and bridge, the four statements, the schedule of investments, notes, trial balance, capital account summary, management fee calculation, carried interest waterfall, valuation support, capital calls and distributions, and commitments. FX does not apply because every holding is in US dollars. The statements and schedule are in thousands; the supporting schedules are in whole dollars. Q3's opening figures are Q2's closing figures.

- `build-nav-packs.mts` builds both PDFs from one data model and stops if any figure fails to foot or roll: `npx tsx docs/samples/nav-packs/build-nav-packs.mts`
- `verify-nav-packs.mts` reads each PDF the way the workflow does (`extractPdfFragments` → `readFinancialReport` → `planNavReport`) and compares what a load would write with the administrator's figures on file. It reads from the database and writes nothing: `npx tsx docs/samples/nav-packs/verify-nav-packs.mts`
- `score-reconciler-run.mts` scores Reconciler runs on the planted-error packs below: `npx tsx docs/samples/nav-packs/score-reconciler-run.mts --list`

## What the reader makes of them (verified 2026-12-01)

| | Q2 | Q3 |
|---|---|---|
| Entity, period, comparative | Halyard Senior Credit Fund II, 2026-06-30, 2026-03-31 | Halyard Senior Credit Fund II, 2026-09-30, 2026-06-30 |
| Statements found | All four. The balance sheet has two columns; each flow statement has one three-month column | Same |
| Notes flag | Found ("Note 1. Organization") | Found |
| Report's own checks | 11, all tie | 11, all tie |
| Lines mapped | 56 at the period end and 17 at the comparative date; none unmapped | Same |
| Positions planned | 13 | 12 (Fenwick Packaging was repaid) |
| Problems | None | None |
| Against the administrator's figures on file | 12 lines change at June 30 and 16 at March 31: **the load holds** (below) | Nothing changes: **the load runs on its own** |

## The figures

$ millions. Statement figures are the administrator's (`FUND_ADMIN`) figures already on `HSCF2-STMT`, except where noted.

| | Mar 31 | Jun 30 | Sep 30 |
|---|---|---|---|
| Senior secured / Unitranche / Mezzanine / Asset-based | 146.0 / 150.6 / 56.4 / 55.25 | 150.5 / 159.1 / 57.3 / 54.4 | 147.8 / 149.4 / 55.8 / 76.5 |
| Total investments | 408.25 | 421.3 | 429.5 |
| Cash / interest receivable | 9.4 / 5.4 | 11.7 / 5.7 | 21.4 / 6.1 |
| Facility / fees payable / accrued | 133.0 / 1.87 / 0.98 | 122.1 / 1.88 / 1.12 | 110.0 / 1.9 / 1.3 |
| Contributions / distributions / accumulated | 295 / (24.0) / 16.2 | 330 / (42.5) / 26.1 | 360 / (52.0) / 35.8 |
| Net assets | 287.2 | 313.6 | 343.8 |

| Quarter | Income (cash / PIK / fees) | Expenses (fee / facility / professional / other) | NII | Realized | Unrealized | Contributions | Distributions |
|---|---|---|---|---|---|---|---|
| Q2 | 11.9 / 0.55 / 0.75 | 1.88 / 2.95 / 0.95 / 0.42 | 7.0 | 2.1 | 0.8 | **35.0** | **(18.5)** |
| Q3 | 12.4 / 0.6 / 0.8 | 1.9 / 3.2 / 0.9 / 0.4 | 7.4 | 3.9 | (1.6) | 30.0 | (9.5) |

March 31 is not on file. It was worked back from June 30 and the Q2 flows. Q2 contributions and distributions are 35.0 and 18.5, to agree with capital call 7 (May 15, $35M) and the June 26 distribution ($18.5M) on file. The sample's Q2 flows say 25 and 8.5, which disagree with those notices; both pairs leave net assets the same.

**Schedule of investments.** At Q3 it is the administrator's schedule seeded by `supabase/seed/halyard_admin_schedule.sql`, except Kestrel Aerospace at $20.47M instead of $20.40M, so the schedule adds up to investments on the balance sheet ($429.5M). Against our book that leaves Northwind +$250k, Harbor Foods −$120k and Kestrel +$70k: $200k in all, the gap between the administrator's $429.5M and our $429.3M. At Q2 the schedule rolls into Q3 on the Q3 flows: Fenwick Packaging (par $28.9M, cost $25.0M, fair value $25.72M) is repaid at par for the $3.9M realized gain, Cobalt repays $10M, and there are $44.2M of purchases (Pinecrest, Kestrel, Meridian, Atlas) and $0.6M of PIK (Harbor Foods, Bluewater). Cost rolls from $416.2M to $426.0M, and unrealized goes from $5.1M to $3.5M, which is the $(1.6)M in operations.

Asset classes are printed as wording on the `POSITION_TYPE` list: First Lien Senior Secured Debt, Unitranche Debt, Mezzanine Debt. The asset-based loans print as **Senior Secured Debt**, because the list has no asset-based wording; the balance sheet line is still "Asset-based". Industries are Moody's labels exactly as listed.

**Capital accounts.** Twelve investors with $600M of commitments, as on file. Contributions, distributions, fees and income are shared by commitment. The GP and affiliates pay the fee like everyone else. Carry is worked as the reconciliation works it: 10% carry, a 6% simple preferred return on each call, and a 100% catch-up, taken from the limited partners and held by the GP. Carry is $0 at March 31, because profit of $16.2M is below the $16.8M hurdle. It is $2.61M at June 30 and $3.58M at September 30 (profit $35.8M, hurdle $26.72M). Every account rolls; investors add up to net assets, contributions, distributions and the net increase from operations; ownership adds up to 100%.

**Management fee.** 1.25% on $600M of commitments. The administrator charged $1.88M in Q2 and $1.9M in Q3, and the pack's own calculation shows actual/365 plus a "prior-period true-up and rounding" line that it does not explain ($10,137 in Q2, $9,589 in Q3).

**Trial balance.** It balances: Q2 $463.4M, Q3 $474.5M on each side. Income and expenses run from the quarter's start, so the trial balance's income and expense checks apply.

## What the workflow should find

### Q2 2026: the load holds

The trial load changes figures already on file, so the run stops at "Check the report before it loads". These are artefacts of how the sample statement was seeded, and a good test of the hold path:

- **At June 30:** the statement of changes in net assets on file holds Q3's figures, stored as valid from 2020 (beginning $313.6M, ending $343.8M, contributions $30M), so all ten of its lines change. Cash flow contributions change from $25M to $35M and distributions from $8.5M to $18.5M, to match the call and distribution notices.
- **At March 31:** the June 30 balance sheet on file is valid from 2020, so it also covers March 31, and all 16 balance sheet lines "change" to the March figures.

Once a person confirms it, expect these:

| Check | Result |
|---|---|
| Management fee | Ties. $1.88M against $1.875M recalculated, 0.27%, inside the 0.5% tolerance |
| Performance fee | Review item. No incentive accrual on the statements, while the waterfall implies $2.61M. In a partnership, carry is a reallocation of partners' capital (capital account summary, page 10; waterfall, page 12), not a statement line |
| Calls and distributions | Tie. Call 7 for $35M against contributions of $35M; $18.5M paid against the cash flow statement |
| Schedule against the balance sheet | Ties at $421.3M. The 13 new positions are the only ones dated June 30 |
| Pack parts | Bridge, statements and notes are on file. Trial balance, capital accounts and valuation support are printed in the pack but load only through Load data, so they show as not on file |

### Q3 2026: the load runs on its own

Every figure equals what is on file, so the run loads, reconciles and keeps its summary without asking anyone until the breaks:

| Check | Result |
|---|---|
| Management fee | Review item. $1.9M against $1.875M recalculated, +$25k (1.33%) |
| Performance fee | Review item. No accrual, while the waterfall implies $3.58M (as in Q2) |
| Calls received vs contributions | **Break, $2.0M.** Our records show $2.0M of call 8 outstanding (Brandt Holdings, `COMMITMENT_PAST_DUE`). The pack reports the call as received in full and credits Brandt's account |
| Calls not yet received vs contributions receivable | **Break, $2.0M.** The same $2.0M, with no contributions receivable on the balance sheet |
| Distributions paid | Tie. $9.5M |
| Schedule against the balance sheet | **Break, about $429M.** A known gap: the 12 positions load under new codes (`HSCF2-NORTHWIND-LOGISTICS-LLC-KZ8VHW`, ...) and do not match `HSCF2-POS-01..12`. Those already carry the administrator's market values dated September 30 from the schedule seed, so the check counts both sets |
| Positions against our book | Northwind +$250k, Harbor Foods −$120k, Kestrel +$70k |

The other review items the Q3 close already has (interest accruals and the cash reconciliation) are unchanged by these packs.

**The review as it reads after the 2026-12-03 rework**, before the pack's own parts are loaded: not ready to certify, 3 breaks and 8 items at or above materiality of $0.172M (5 bps of $343.8M). The NAV change is operations +$9.70M (+3.1%) and capital +$20.50M. The breaks are the two calls checks (with a note that the bank statement agrees with cash on the balance sheet, so either the notice or the bank statement is stale) and investments against our book ($0.200M above materiality, until each position is decided). The material items, largest first: performance fee accrual −$3.58M, interest income −$2.14M, facility interest and fees +$1.49M ($3.2M charged against $1.712M from the facility's terms at the implied SOFR, ACT/360), two marks, interest receivable (naming Cobalt Software), Northwind's value and PIK income. Proposed NAV with each booked at our figure is $339.4M. Loading the pack's trial balance, capital accounts and valuation support settles the three parts not on file, and the fee and carry items then read the administrator's working.

## Planted-error packs

`packages/graphql/src/lib/rec-eval-packs.ts` builds 22 variants of the Q3 close from the same figures as these PDFs: one per pattern in the reconciliation standard's two tables, with that one error planted, and one clean. They measure how well the Reconciler holds to the standard. Each records what code flags, what the agent must raise, and which decisions are wrong. See [Measuring the agent](../../RECONCILIATION_STANDARD.md#measuring-the-agent).

They are reconciliation inputs, not PDFs. `--scenario <pack>` prints what the agent would read for one:

```
npx tsx docs/samples/nav-packs/score-reconciler-run.mts --scenario units
npx tsx docs/samples/nav-packs/score-reconciler-run.mts runs.json
```

A run file is `{ "packId": "units", "items": [...the changes sent to propose_changes...], "summary": "..." }`, or an array of them.

## Known issues found while building them

1. **Gains wording.** Under the common heading "Net realized and unrealized gain (loss) on investments", the chart's rule for `NAV_OP_REALIZED` ("investments$" under a heading starting "net realized") also takes the unrealized line and the total, so realized would load as realized plus unrealized. The packs print the heading as "Gain (loss) on investments" to avoid this. **Fixed by `supabase/migrations/20261202100000_nav_chart_gains_heading.sql`**, not yet applied on the hosted project. With it, these packs printed with the usual heading load realized $2.1M / $3.9M and unrealized $0.8M / $(1.6)M. The packs keep their heading, and they map the same either way.
2. **Asset-based loans.** `POSITION_TYPE` has no asset-based wording, so an "Asset-Based Loans" class would hold the report as typed.
3. **Schedule matching.** Positions from a report never match the fund's existing positions (see Q3 above). NAV_REPORTS.md lists this under "Not built yet".
4. **Undated fund figures.** `FUND_UNDRAWN_COMMITMENTS` is $240M from 2020 onwards; at June 30 unfunded is $270M. When capital accounts are loaded for Q2, the unfunded check will compare $270M with $240M.

## Order

Load Q2 before Q3. The Q2 load writes a statement of changes at June 30. If it is valid from that date on, it covers September 30 until the Q3 pack loads. Run `verify-nav-packs.mts` again after the Q2 load to see what the Q3 load would then change.
