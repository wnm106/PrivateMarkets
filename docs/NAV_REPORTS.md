# NAV reconciliation from a filed report

A fund's own filing (a 10-Q, a 10-K, an annual or semi-annual report) is the administrator's NAV in its fullest form: the four primary statements, the NAV per share by class, and the schedule of investments. The NAV reconciliation workflow takes one such file from Load data to a committed NAV with each break written up, for a person to clear on the reconciliation page.

The reconciliation also checks the rest of the administrator's NAV pack, part by part: the NAV bridge, trial balance, capital accounts, fees, waterfall, valuation support, calls and commitments, and FX. See [NAV_PACK.md](NAV_PACK.md).

The run needs no one until there is something only a person can decide. A report that arrives is read, matched to its fund, loaded, reconciled and summarized on its own. A person is asked for one thing only during the run: to look at a report the run could not trust (the hold reasons below). The run does not wait for breaks to be decided. It loads the NAV, keeps the notes, writes up each break and open review item with a suggested decision, and ends. A person clears the breaks afterwards on the reconciliation page, where the Funds tree lists every fund in the close, so ten funds' breaks are cleared on one screen rather than in ten runs ("Clearing breaks" below). A period where everything ties ends with its notes kept and no one asked.

## Parts

| Part | Where | What it does |
|---|---|---|
| Report reader | `packages/graphql/src/lib/import-intake/financial-report.ts` | Finds the statements by their titles and the schedule by its column headings, and reads them with the cell each value came from |
| Chart rules | `supabase/migrations/20261122100000_nav_report_chart.sql` | The NAV chart's lines, and on each the report wording it takes (`navLine.match`) |
| Mapper | `packages/graphql/src/lib/nav-report-map.ts` | A report onto the chart and the fund's positions, and the plan of what a load writes |
| Load | `packages/mcp-server/src/feeds/nav-report.ts` | Reads a stored report back, and loads it through the standard loader as one batch |
| Reconciliation | `packages/graphql/src/lib/fund-rec.ts`, `fund-rec-store.ts` | The same engine every fund close uses |
| Break summary | `packages/graphql/src/lib/nav-breaks.ts` | What breaks, what is missing, what is open, with the cause, the next step and the owner |
| Tools | `packages/mcp-server/src/tools/nav-report-tools.ts` | `get_nav_report`, `keep_nav_report`, `load_nav_report`, `get_nav_breaks`, `save_nav_notes` |
| Screen | `apps/web/components/workflows/stages/NavReportStage.tsx` | Check a filed report (`nav.report`), only when a report is held; the same view, read-only and without a trial load, on a run's "Load the report" step once it has loaded (`STEP_VIEWS` in `stages/index.tsx`) |
| Report trigger | `supabase/migrations/20261122110000_report_trigger.sql` | A stored report starts a run (trigger source `REPORT`) |
| Page | `surfaces/fund-rec/src/components/Workspace.tsx` (reads `fundRecClose`, `packages/graphql/src/lib/fund-rec-close.ts`) | The Breaks tab of the fund's reconciliation |

## Reading a report

An upload in Load data that is a PDF with a text layer is first tried as a filed report. When at least a balance sheet and one other primary statement are found by their titles, the file is stored as tables and nothing is sent to LlamaParse or Azure, however long it is:

| Table | Holds |
|---|---|
| Statement of assets and liabilities, operations, changes in net assets, cash flows | One row per line: its label, the heading it sits under, and one column per period. Each column says its date and the months it covers |
| Schedule of investments, one per date | One row per investment: asset class, industry, company, footnotes, reference rate and spread, rate, maturity, currency, par, cost and fair value. Industry subtotals, class totals and the portfolio total are rows of their own |
| Checks the report makes of itself | Each industry subtotal, class total and portfolio total against the rows above it; the schedule against investments on the balance sheet; each share class's NAV per share times its shares; the classes against total net assets |
| About the report | The entity, the form, the period end and the comparative date |

What the reader handles: labels wrapped over two or three lines (with the amounts on the first line or the last), headings over two rows ("For the Six Months Ended" over "June 30, 2026"), several amounts in one run of text (`$ 2,868,101 $ 2,815,947`), company names that wrap, schedule headings stacked over three rows, and amounts printed in thousands except share counts and per-share figures. Line numbers printed in a page's margin are ignored.

A scan has no text layer, so it is not read this way.

## Mapping onto the NAV chart

Every NAV chart line carries the report wording it takes, as data on the attribute (`validation_rules.navLine`):

| Setting | Meaning |
|---|---|
| `match` | Rules tested in order: a label pattern, and optionally a heading the line must or must not sit under. A rule marked `total` takes the report's own total; the lines under it are then kept as detail |
| `fallback` | A heading pattern. A line under it that matched nothing else lands here: Other assets, Other liabilities, Other operating expenses |
| `priority` | Lower is tested first, so "Total expenses before fee waivers" is not taken for total expenses |
| `single` | Only one report line can fill it |
| `combine` | `sum` (the default) adds the lines that fill it, such as three share classes' share transactions; `equal` takes a per-share amount only when every class agrees |
| `unit` | `AMOUNT`, `SHARES` or `PER_SHARE` |

Labels are compared in lower case with "(decrease)", "(loss)" and the like taken out, and with any parenthesis that holds an amount or a note reference taken out. A line that matches nothing is listed with the reason: supplemental disclosure, share-class detail, or no chart line takes the wording. The mapper has no wording of its own; to take a new administrator's wording, add a rule to the chart line. A later migration changes a line's rules with a dollar-quoted JSON block tagged `nav_match`, keyed by chart line, as `20261202100000_nav_chart_gains_heading.sql` does. `nav-report-map.test.ts` reads the chart's migration and then every such block in order, so the rules tested are the rules shipped.

A rule's heading is the nearest heading above the line, and most reports print realized and unrealized gains under one heading ("Net realized and unrealized gain (loss) on investments"). So a realized rule that relies on its heading leaves out labels that say "unrealized", and the unrealized rule leaves out "realized and unrealized" (the heading's own total).

### Which columns load

The balance sheet loads at the period end and at the date it is compared with. The flow statements load for the span between them: a 10-Q for June compares with the last fiscal year end, so its six-month columns load, not the quarter's. The statement records the comparative date (`STATEMENT_COMPARATIVE_DATE`), and the reconciliation compares the period with that date instead of the previous quarter end.

### What a load writes

All as the administrator's figures (`FUND_ADMIN`), through the loader every file uses, as one batch that Load data can revert:

- The fund's NAV statement record (its existing one, or `<fund code>-STMT`): every mapped line at the period end and at the comparative date, the period end, the comparative date, the received date, a label, and the report's own checks (`STATEMENT_SOURCE_CHECKS`: every check that does not tie, and the headline totals).
- One position per investment in the schedule at the period end, linked to the fund. An investment whose company is one of the fund's positions on file (by its name, its security's or issuer's name, an alias, or a close name) loads onto that position and keeps its code, name, security and issuer; the rest are new. Each carries its type, par, cost, fair value, coupon, currency, and the schedule's date (`METRIC_DATE`). The type is the broad one on the position type list (Debt, Equity): the schedule's asset class ("First Lien Debt", "Common Stocks") is a synonym on that list. A class the list does not take holds the report, with the wording to add. A position's code is the fund code, the company, and a short hash of its class, maturity and spread, so the same tranche gets the same code next quarter.

Loading the same report again changes nothing already on file.

## The reconciliation

The reconciliation is the one every fund close gets. What a filed report needed from it, all decided from data:

| | |
|---|---|
| Comparative date | Prior figures are read at the statement's comparative date when it has one. Fees and annualized ratios use the months between |
| Statement footing | Assets, liabilities and capital lines each add up to their total. Only lines with a figure count |
| Net assets roll | A statement that prints its total change rolls on it, and operations plus distributions plus share or capital transactions must equal that change |
| Investments roll | Uses capitalized PIK from the cash flow statement when it has it, and accretion of discount |
| Cash | Opening cash plus the net change plus the effect of exchange rates |
| Schedule | The administrator's positions dated the period end add up to investments on the balance sheet |
| The report's own checks | Each that fails is a break with both figures; the readiness list says how many tie |
| Capital model (`FUND_CAPITAL_MODEL`) | `EVERGREEN` funds issue and repurchase shares, so contributions are not tied to call notices |
| Management fee basis (`FUND_MGMT_FEE_BASIS`) | `COMMITMENTS`, or `NET_ASSETS` or `TOTAL_ASSETS` averaged over the span |
| Performance fee basis (`FUND_PERF_FEE_BASIS`) | `WATERFALL` (carried interest), or `INCOME`: the carry rate on pre-incentive net investment income over the preferred return as a hurdle on opening net assets, with the catch-up. Pre-incentive income is before the incentive fee and before class distribution and servicing fees |
| Income from positions (`FUND_INCOME_TOLERANCE_PCT`) | What the fund's positions should have earned over the period at their own par and terms, against interest and PIK income in the statement of operations (`income-check.ts`). Each position is accrued by the cashflow engine's own rules: its interest contract, its security's terms or its coupon (`S+575`, `12.5% fixed`, `S + 5.50% (2.00% PIK)`), the rate built with floor and cap, and the day count, on the average of opening and closing par. A floating position uses a forward curve when one is loaded; otherwise, stated as an assumption, the index the administrator's schedule implies (its all-in rates less their spreads, the median). Our book's par and coupon come first and the administrator's schedule fills in. A non-accrual position earns nothing. A difference beyond the tolerance (blank is 5%) and above $5,000 is a review item on Marks and accruals; the agent and the break summary explain it like any other |

Lines of the chart with no figure are not shown, so a partnership's pack and a BDC's 10-Q each show only their own. Working capital lines whose move the cash flow statement accounts for (unsettled trades, accrued liabilities) are not flagged as unexplained drift when they tie to it.

### Large funds

A schedule brings hundreds of positions. The readers behind the reconciliation now read ids in batches of 100 and page through results, because PostgREST returns at most 1,000 rows a request without saying there were more (`packages/graphql/src/lib/read-batches.ts`).

## The break summary

`summarizeBreaks` reads the reconciliation and leads with a verdict: whether the period can be certified, at the reconciliation's materiality (docs/RECONCILIATION_STANDARD.md). It then lists checks that break and review items at or above materiality, ordered by the dollars of NAV at stake; reported NAV walked to proposed, each material item booked at our figure; items below materiality; checks that cannot be made because a figure is missing; and inputs not on file. Each entry has both figures, the difference, what it does to NAV, the cause, the next step and who takes it. The NAV change is split into capital (calls, distributions, other capital) and operations, the performance. Checks that tie are a count.

The `get_nav_breaks` tool returns it with a markdown version. The Breaks tab of the fund's reconciliation page shows the same summary and publishes it to the assistant, and `read_surface` reads it with the page closed.

The notes are kept on the close as one value of at most 4,000 bytes (`NOTES_LIMIT_BYTES`): a longer value fails the database's index. The markdown shortens each cause to its first sentence, then drops causes, to stay under it. `saveRecNotes` refuses longer notes, `save_reconciliation_notes` declares the limit as `maxLength`, and an agent step refuses a proposed change whose text is over its tool's `maxLength`, so the agent shortens it before a person approves it. A step that fails on a database or network error shows what went wrong and what to do in plain words (`plainError`); the raw message stays in the run's record.

## The workflow

Template `NAV_RECONCILIATION`. A trigger starts it (below), or a person starts it with the stored file:

```json
{ "importInstanceId": "<stored file id>", "periodEnd": "" }
```

Records are optional. The fund comes from the report: the entity name it gives is matched to a fund's name or one of its aliases, ignoring case, punctuation, legal suffixes and "&" against "and", and then to a close name scored by the match rules ([MATCHING.md](MATCHING.md)). A close name at the rule's auto score loads on its own; a closer call holds the report with the close funds first. A fund the run was started on, or one given as `fundId`, wins over the name.

| Step | Kind | What it does |
|---|---|---|
| Select records | Fixed | The fund, when the run was started on one |
| Read the report | Fixed | `get_nav_report`: the fund, how the report maps, a trial load, and whether anything holds it (`autoLoad`) |
| Keep the report for search | Fixed | `keep_nav_report`: every page kept as a searchable document, filed as a NAV statement of the fund the report names, dated and tagged with its period and form. Never fails the run |
| Can it load on its own? | Fixed | Goes straight to the load when nothing holds the report |
| Check the report before it loads | Stage | `nav.report`, only for a held report: why it was held, the fund to choose, the mapping, the report's own checks, the lines left out, the schedule and a trial load. Confirming loads it as checked by that person |
| Load the report | Fixed | `load_nav_report`. Refuses a held report no one confirmed. Opened on the run page, it shows the report beside where each line went, so a report that loaded on its own can still be looked over |
| Find the breaks | Fixed | `get_nav_breaks` |
| Keep the summary | Fixed | `save_nav_notes`: the summary as the period's reconciliation notes, written from the reconciliation, not by a model. Refused on a certified period |
| Review and write up | Agent | Runs on every pack, clean or not, as the Reconciler, to the reconciliation standard ([RECONCILIATION_STANDARD.md](RECONCILIATION_STANDARD.md)). Writes up each break and open item with `suggest_rec_decision`: the cause, the evidence, the decision it suggests and its confidence. Names one cause behind several entries, and raises what no check carries, with `raise_rec_finding`: a finding holds certification until a person decides it. Marks each tie it looked behind as `VERIFIED`, with what it compared it with. Rewrites the notes. It decides nothing |
| Keep the write-ups | Fixed | Keeps the suggestions and the notes without a review: they decide nothing (docs/WORKFLOWS.md, "Keeping write-ups") |
| Where the NAV stands now | Fixed | `get_nav_breaks` again |

No step decides a break, signs off or certifies.

### Submitting a pack on the reconciliation page

On `/s/fund-rec`, a fund's **Pack in** point opens Rec inputs, which starts with **Submit the administrator's pack**. The person picks the file and the period end and chooses **Submit pack and start the review**:

1. The file is stored through the standard loader (`POST /api/feeds/position-file/upload`, the same checks and stored file as Load data; 20 MB at most).
2. `submitNavPack` (`packages/graphql/src/lib/rec-pack-intake.ts`) starts the client's workflow that takes a stored report, with the run pinned to the fund: `{ filters: { domainCode: 'FUND', entityIds: [fund] }, importInstanceId, periodEnd }`. The fund the run was started on wins over the name in the report.
3. **Review runs on this fund** lists each run with its status and the step it stands at, and links to the run. The page looks again every few seconds while a run is open and reads the reconciliation again when it ends.

Which workflow: the one whose start inputs take a stored report (`importInstanceId`), found by what it does, never by its code. A client's own workflow wins over a shared one, then one a report trigger already starts. No such workflow shows the reason and a link to Workflows.

One file is never reviewed twice. A file with an open run starts nothing more. Where an active report trigger starts the workflow on its own, the pack is stored and left to the trigger; **Start the review now** starts it by hand when the trigger does not cover the report.

## Clearing breaks

The reconciliation surface (`/s/fund-rec`) is the close work queue, and `/s/fund-rec?fund=<fund id>` is where a person decides what the run wrote up. A close goes through four sign-off points, read from `recStages` (`rec-stages.ts`) on the queue and on the fund's page alike:

| Point | Who | Done when |
|---|---|---|
| 1. Pack in | Agent | The administrator's pack is loaded and every required input is on file |
| 2. Agent review | Agent | The agent has been over the period: write-ups, findings and verified ties are on file |
| 3. Controller review | The fund's controller (`FUND_CONTROLLER`) | Nothing needs a person or waits on the administrator, and the review is submitted for certification (`submitRecReview`, kept as `CLOSE_SUBMITTED_BY` and `CLOSE_SUBMITTED_AT`) |
| 4. Certify | The fund's approver (`FUND_NAV_APPROVER`) | The NAV is certified (`certifyRecClose`, then the certification itself). With `FUND_CLOSE_TWO_PERSON` set, whoever submitted cannot certify |

The queue lists every fund by who has its close now, the signed-in person's funds first (My funds: the funds that name them as controller or approver). The Funds tree beside a fund groups the same way: Needs a person, Ready for sign-off, With the administrator, With the agent, Certified.

Every entry of the break summary (`summarizeBreaks`) is in a lane that says who has it now:

| Lane | What is in it |
|---|---|
| Needs you | Agent findings, breaks, and review items that are material, not confirmed by a second source, or that the agent suggests adjusting or querying |
| Confirm in a batch | Below materiality, the agent's suggestion at HIGH confidence, and nothing moves in NAV (accept an item, explain a break). **Confirm as suggested** records each as its own decision, as the signed-in person |
| Waiting on the administrator | Queried and not yet answered; the pack itself while it is not in (one entry, not one for every check that cannot run) |
| Not on file | A figure or document a check could not run without. It does not hold certification; the certifier sees it noted |

An agent finding is a decision record whose item is `finding:<key>`, with `DISPOSITION_TITLE`, `DISPOSITION_AMOUNT` and `DISPOSITION_COVERS`. It is decided Accept (noted, nothing changes), Adjust or Query admin, each with a note. The entries it covers are worked under it. A finding that suggests `FIX` (the cause is in our own load) holds the items it covers, so none is adjusted or accepted one by one, keeps them out of the NAV bridge, and closes itself once they have cleared; setting it aside with a note releases them.

The Decision desk tab is the only place a decision is recorded. The panel beside the list shows the entry picked: its figures, the write-up and the suggestion, the cause and next step from the checks, and the controls:

- **Record the suggestion** records what the agent suggested, with its note. A suggestion is kept on the same decision record a decision is, in its own attributes (`DISPOSITION_SUGGESTED*`), and never counts as a decision.
- A review item is decided **Accept**, **Adjust** or **Query admin**, as before.
- A break (a check that does not tie) is cleared by **Explain**, with a note saying why it breaks and why that is acceptable. The decision is `EXPLAIN` on a decision record whose item is `check:<check id>`; `DISPOSITION_EFFECT` keeps the difference it was explained at. An explained break stops blocking certification. When its difference moves by more than $1 it is open again, and the panel says so.

The page records each decision through the `recordRecDecision` mutation, which runs the same action as the assistant's `record_rec_decision` (`packages/graphql/src/lib/rec-actions.ts`). Choosing the decision again (Undo, or Reopen on a break) clears it: the decision, its note and its effect are ended from the As Of date, so the record has none from then, and the history keeps what was there. The suggestion stays. A break's note box starts empty unless the agent suggested an explanation; a suggested query is a question for the administrator, not an explanation. The breaks of the NAV pack (calls received, subsequent events, capital accounts) take write-ups and explanations like every other break.

A change a tool makes (a decision, a suggestion, a cash pair, the notes) is valid from the earliest date anywhere on earth (UTC−12). Each person reads the reconciliation as of their own today, so a change an agent makes at 11pm in New York is in effect that evening rather than from tomorrow.

Next and Previous move through what is left; the open tab and the item picked are in the URL. The page publishes the tab to the assistant with each entry's `decisionId`, lane, decision and suggestion, so the assistant can record one with `record_rec_decision` when asked. The assistant and agents cannot submit a review or certify: those two mutations take the signed-in person from the request and are not tools.

A decision recorded after the review was submitted takes the submission back, as does reopening a certified close, so what is certified is always what was submitted.

### When a report is held

A report loads on its own unless one of these is true. Each is a reason a load could be wrong without anyone seeing it:

| Hold | Why a person is needed |
|---|---|
| No fund, or more than one, has the report's name | Which fund's books it goes on. Accepting a close fund under Close matches, or adding the name as an alias of the fund, lets the next report find it |
| An investment in the schedule is close to a position the fund holds but not the same | Whether it is that position. Accept loads it onto the position; otherwise it loads as a new one |
| A statement has no column for the period, or the flow statements do not span to the date the balance sheet is compared with | The figures would load at the wrong dates |
| Nothing maps at the period end | The report was not read |
| One of the report's own subtotals or totals does not add up | The report may have been read wrong |
| A line of a primary statement has no place on the chart | A figure would be left out. Supplemental disclosures, share-class detail and blank lines do not hold |
| The trial load refuses a record, matches one to more than one stored record, or changes a figure already on file for the period | A restatement, or a collision, someone should see before it is written |
| A value is not on its list or names no record, so it would be stored as typed | The list needs the wording as a synonym, or the value is wrong. The hold names the values and the closest on the list; Accept adds the wording as a synonym |

The reasons are in the run's step output and at the top of the screen, and confirming records who checked them.

### Starting on its own

A stored file read as a filed report (by upload, feed or email) records a `REPORT_RECEIVED` event with the entity, the form and the period end. A workflow trigger with source `REPORT` ("A filed report arrives") starts one run for each such report, given as `importInstanceId`. Its match lists entity names (`{ "entityNames": ["OHA SELECT"] }`), each matched anywhere in the name the report gives; an empty list takes every report. As with every trigger, the next report waits while a run is open.

### Setting up a fund

The fund needs a close calendar (`FUND_CLOSE_FREQUENCY`, `FUND_CLOSE_LAG_DAYS`) to have a reconciliation. For fee recalculation it needs its terms: the management fee rate and basis, and for a performance fee the rate (`FUND_CARRY_PCT`), the hurdle (`FUND_PREF_RETURN_PCT`), the catch-up and the basis. An evergreen fund or BDC sets `FUND_CAPITAL_MODEL` to `EVERGREEN`.

### Turning it on for a client

1. Publish the workflow: `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/publish-file-intake.mts <client code> NAV_RECONCILIATION`. Running it again publishes the template's latest version.
2. On the workflow's page, under **Start automatically**, add a trigger with source "A filed report arrives". Leave the names blank to take every report: a report whose fund is not on file waits for a person to choose it.
3. Give each fund its close calendar and terms (above), dated from the fund's start so the reconciliation reads them at every period end.
4. Keep a job worker running (`docs/JOBS.md`). The "Explain the breaks" agent step needs `ANTHROPIC_API_KEY` where the worker runs. Without it, the step fails after the load, the reconciliation and the notes are done, and Retry on the run page continues from it once the key is set.

## Not built yet

- Loading the per-class net assets, shares and NAV per share as records of their own. They are checked when the report is read, and the fund's total shares and its NAV per share (when every class agrees) load onto the statement.
- Loading the prior period's schedule of investments. It is read and checked, not loaded.
- Ending a position that has left the schedule. The schedule check counts only positions dated the period end.
- Fund terms from the report's notes. They are set on the fund record.
- Creating the fund from a report that names none on file. The run holds and a person chooses it.
- Keeping the lien or seniority of each investment. A position has only its broad type; the full asset class stays in the stored report's schedule. Lien priority is a field of a security record, which the load does not create.
