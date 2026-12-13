# The reconciliation standard

What a fund's close has to meet before a person signs it, how large a difference may be before it matters, and how the agents that reconcile are to judge. It is written to the bar a fund controller holds: **no figure reaches an investor that someone has not seen explained.**

The standard lives in three places, and each says only its part:

| Part | Where | What it holds |
|---|---|---|
| This page | `docs/RECONCILIATION_STANDARD.md` | The standard in full, with the reasons |
| The definition of done and materiality | `packages/graphql/src/lib/rec-standard.ts` | Worked out from the reconciliation the pages draw. `get_nav_reconciliation` returns it as `standard`, so the agent reads the same answer a test checks |
| How the agent judges | The Reconciler's charter, `supabase/seed/reconciler_charter.sql` | The rules below, written to the agent. Both reconciliation templates run their reconciling step as the Reconciler |
| How well the agent holds to it | `packages/graphql/src/lib/rec-eval-*.ts` | Packs with planted errors, what each should raise, and the scorer. See [Measuring the agent](#measuring-the-agent) |

The templates (`packages/graphql/src/lib/workflow-templates.ts`) say what to do in what order. They do not repeat the standard.

## The bar

1. **Every difference is explained or asked about.** Explained means a named cause, with the evidence on file, and the amount the cause covers. What the cause does not cover is a difference of its own.
2. **A tie is not proof.** Two errors can cancel inside a total, and two figures can agree because they came from the same file. The agent looks behind a tie as well as at a break.
3. **Nothing is made to tie.** No adjustment, match or acceptance is proposed to clear a residual. An unexplained residual stays open, is named, and blocks.
4. **Figures come from the reconciliation.** The agent recalculates nothing by hand. The reconciliation already holds every recalculation (fees, carry, income, drift); the agent explains differences from the terms and the inputs.
5. **A person decides.** The agent proposes. A person approves each change, and only a person signs off and certifies. A reconciliation review is never approved by an agent's earned autonomy.

## Done

A fund's close is done when every criterion is met. `closeStandard` reads each from the reconciliation and the cash reconciliation:

| Criterion | Met when | Why |
|---|---|---|
| Every required input is on file | Each required readiness item is on file: the administrator statement, the prior certification, marks, roll-forward, bank statement, lender statement for a fund with a facility, notices, fee terms, required NAV pack parts | A check that cannot run has not passed |
| Every tie-out check ties or is explained | No check breaks, or each break is explained with a note at its current difference | An explanation is a person's: why it breaks and why that is acceptable. It lapses when the difference moves, and the break is open again |
| No check is missing a figure | Every check has both figures | A missing figure is a gap, not a tie. It is supplied, or the part is shown not to apply |
| The position roll-forward ties | It is on file and ties to the statements | |
| Cash ties to the bank to the cent | The cash reconciliation's residual is under a cent | Cash is the one figure with an outside source that cannot be argued with |
| Every review item is decided | No item is undecided | |
| Nothing is waiting on the administrator | No query is open | |
| No accepted difference is material | No item decided ACCEPT has a NAV effect at or above materiality | Marked **confirm**: allowed only when a second source confirms the administrator's figure, and the person signing looks at each |
| Accepted differences together are not material | The NAV effects of every accepted item, without sign, add up to less than materiality | Marked **confirm**. Many small acceptances can make one material misstatement |

Each criterion is `met`, `open` (work is left), `confirm` (a person has to look before signing) or `unchecked` (it could not be read, such as reported NAV not on file). The close is done when nothing is `open` or `unchecked`.

The certification gate (`gate` and `certifyBlock` in `fund-rec.ts`) stops certification on breaks, a roll-forward that does not tie, open queries, undecided items, an agent finding not yet decided or still waiting on an answer, and a review that has not been submitted for certification. The server checks it again at the moment of certifying (`certifyRecClose`), and where the fund sets Second Person Certifies it refuses the person who submitted the review. A required input not on file is shown to the certifier as To note and does not stop certification. The standard also asks for every figure, cash to the cent, and a look at what was accepted: the Certification tab shows what was accepted below materiality in total, and the agent's notes say which criteria are not met.

## Materiality

**Materiality is the larger of the $5,000 tie tolerance and the fund's basis points of reported NAV.** The fund sets the basis points in `FUND_REC_MATERIALITY_BPS`; blank is 5. For a $400M fund at 5 basis points that is $200,000; for a $50M fund, $25,000.

| Size of the difference | What the agent may propose |
|---|---|
| Under $5,000 | It is not a break. The checks already treat it as a tie |
| From $5,000 up to materiality | ACCEPT when the cause is named and shown. ADJUST when our figure is right and shown. QUERY otherwise |
| At or above materiality | Never accepted as immaterial. ADJUST with evidence, QUERY, or ACCEPT only when a second source confirms the administrator's figure. Every such change is marked for a closer look |

The break summary and the notes use the same threshold: they lead with whether the period can be certified at it, list what is at or above it largest first, and walk reported NAV to proposed through those items. The review queue on the reconciliation page marks each item Material or Minor against it.

Materiality applies to each item and to the accepted items together. It is a ceiling on what may be accepted, not a reason to accept: a difference under materiality with no cause is queried.

The other tolerances, all settings or rules already in the platform:

| Tolerance | Value | Where |
|---|---|---|
| A tie-out check ties | Within $5,000; the investments line within the statement tolerance (0.5%) of investments when larger | `TIE`, `STATEMENT_TOLERANCE_PCT` |
| A mark is flagged | 1 point between the administrator's and the agent mark | `MARK_TOLERANCE_PTS` in `fund-rec.ts` |
| Income from positions | 5% of what the positions should have earned, and over $5,000 | `FUND_INCOME_TOLERANCE_PCT` |
| An applied FX rate | 0.25% of the market rate | `FUND_FX_RATE_TOLERANCE_PCT` |
| Cash matching rules | To the cent, except the dollar-variance rule (up to $10,000), and a client rule's own tolerance or explained difference ([CASH_RULES.md](CASH_RULES.md)) | The fund's cash match rules |

A cash pair the dollar-variance rule proposes carries its variance. It is at most MEDIUM confidence, and its variance counts as a difference like any other.

## Evidence and confidence

A second source is a figure from somewhere **independent** of the one being checked:

| Checking | A second source |
|---|---|
| Cash on the balance sheet | The bank statement |
| The credit facility balance | The lender statement |
| Contributions and distributions | Capital call and distribution notices, and the cash received or paid |
| Investments | Our own position book, the administrator's schedule of investments |
| A mark | The agent mark, third-party valuation support, a recent transaction |
| A fee or carry | The fund's terms, and the platform's recalculation from them |
| Opening balances | The prior certified period |
| A figure in the statements | The report's own notes and footnotes, quoted with the page |

These are **not** second sources: the administrator's subtotal of its own lines; a figure our books took from the administrator's own file (read `get_field_lineage`: if both sides came from the same file, the tie proves nothing); a figure the agent worked out; an earlier note that said so.

Confidence:

- **HIGH**: a second source confirms it, and nothing on file contradicts it.
- **MEDIUM**: the cause is established from one source, or a cash pair has a variance or matched on amount alone.
- **LOW**: the best explanation the agent has, not yet established.

Marked for a closer look (`needsReview`) always: every ADJUST, every ACCEPT at or above materiality, every ACCEPT of a difference as immaterial, every manual cash match, every cash adjustment, and anything that would change a figure an investor sees.

### Citing the rows

A write-up says what the agent concluded. A controller audits it by opening the rows it rests on, so every finding and suggestion carries its **evidence**: a list of rows, each with what it shows (`DISPOSITION_EVIDENCE` on the decision record, written by `suggest_rec_decision` and `raise_rec_finding`). A row is `position:<id>`, `transaction:<id>`, `line:<statement line label>`, `check:<id>` or `item:<id>`; a document page is written in words. A citation that names a kind of row has to name one the period holds, or the tool refuses it.

The reconciliation resolves each citation against the period (`evidence` in `fund-rec.ts`), shows it under the write-up with its figures, and marks the row on the tab that holds it (`rowFlags`). The same marks carry open items, breaks and verified ties, so a data tab read top to bottom shows what was said about each row.

### The roll-forward is built, not received

The administrator's roll-forward adding up, and agreeing with their own statement, proves nothing about ours. The position roll-forward is therefore built twice (`compareRollForward` in `fund-rec.ts`):

- **Ours**, from the transactions on file for each position and nothing else: the opening value is our book at the prior certification, each activity column is the period's transactions of that kind, and unrealized is the unrealized transactions when the ledger carries them, otherwise the change in our book's unrealized balance. The transactions are the records loaded on the position (`POSITION_CASHFLOW`), whichever ledger supplied them: ours, or an outside ledger a client feeds. Nothing is read from our accounting ledger, so a client who does not keep books here is reconciled the same way.
- **The administrator's**, as presented: the roll-forward record, untouched.

The two are compared column by column. A position that differs in an activity column by the tie or more is a review item (`roll:<position id>`); its ending value is the position's value against the administrator's, which the positions comparison already raises. A position with no transactions is a gap, never a tie. A transaction of a type the roll-forward does not know is shown and lands in no column. What our transactions leave of our own book's ending value is shown as not reached: a transaction that was never loaded.

## Breaks that are not what they seem

A break can come from how the figures were loaded rather than from an error in the books. The agent rules these out first. **When the cause is in our load (units, a duplicate, a wrong mapping), the record is wrong, so the load is fixed: the difference is not accepted.**

| Pattern | How it shows | What follows |
|---|---|---|
| Units | One figure is about 1,000 or 1,000,000 times the other | The pack was loaded in thousands or millions. Fix the mapping and reload |
| Sign | The difference is twice one figure | A line loaded with the wrong sign. Fix the mapping |
| Period | Our figure matches the administrator's prior or next period | The as-of date of a load is wrong, or the comparative was taken as current |
| A duplicate | The difference equals one entry or one file exactly | The same pack or flow loaded twice. Remove the duplicate |
| A line on the wrong chart line | Two lines differ by equal and opposite amounts | A mapping put a line in the wrong place (compare `get_nav_report`'s mapping) |
| Timing | Cash in transit, trade against settlement date, an accrual against a payment | It reverses next period. Name the item and the date it clears. Accepted with that cause |
| A restated comparative | The prior figure in the report differs from the prior certified figure | Say so, quote the note. The restatement is a matter for the person signing |
| Rounding | Under the report's rounding unit times the number of lines | Accepted, and said |
| FX | The difference moves with non-dollar exposure, or the rate or its date differs | Read the applied and market rates. Under the FX tolerance it is accepted |
| Gross against net | Fees netted against income, PIK capitalised against paid, collateral netted against cash | Accepted when the totals agree once presented alike |
| Classes and series | A total for the fund against one for a class or series | Compare like with like |
| A missing figure | A check has one side only | A gap: name the part and who supplies it. Never a break, never a tie |

## Ties that hide errors

These are the mistakes that reach investors, because nothing flags them. The agent looks for each, whether or not anything breaks:

- **Errors that cancel.** A total ties while two lines inside it are off by equal and opposite amounts. Read the flagged statement lines and the line movements, not only the totals.
- **A comparison with itself.** Both sides came from the same file. Read the lineage of a tie that matters.
- **A difference that comes back.** The same item under tolerance every period, or queried last period and never answered. Read the notes on file and what reviewers decided before.
- **A move that ties but is not reasonable.** NAV moved more than contributions, distributions, income, gains and fees explain; a line moved sharply against the prior period; unexplained drift. Say what explains the move or that nothing does.
- **A cash match on amount alone.** Same amount, different counterparty or purpose. Check the description and the counterparty before approving.
- **Stale marks.** A mark unchanged for periods while comparable marks moved, or valuation support dated well before the period end.
- **Investors.** Capital accounts add up to NAV but one investor's share is wrong: fees on the wrong commitment, an investor excused from a call, a waterfall tier applied to the wrong class. Read the capital accounts part of the NAV pack.
- **Terms.** The management fee ties to the administrator but both used the old rate after a step-down date, or the wrong basis. Read the terms the recalculation used.
- **Something absent.** A call in the statements with no notice, a position in our book with none on the administrator's schedule, a part of the NAV pack the fund requires that is not on file.

Each one found is a break, a query or a finding. A finding (`raise_rec_finding`) is kept as a decision record of its own and holds certification until a person decides it; a finding left only in the notes holds nothing, so it is never left there. A tie looked behind and found sound is marked verified (`suggest_rec_decision` with `VERIFIED`), with what it was compared with, so a person sees what was checked and does not check it again. A tie the agent has looked behind and found sound is said to be sound, in one line.

## What the agent does, and never does

It does:

- work cash, then positions, then NAV, since each can explain a break in the next, and count a break once;
- find the cause before it proposes, and say how much of the break the cause covers and what is left;
- read the notes and footnotes before relying on a figure marked adjusted, pro forma, restated or unaudited, and quote them with the page;
- name every gap and who supplies it;
- write each query so it can be sent as it is: the line, both figures, the difference, and what is needed back;
- write the notes as the close will stand once its changes are approved, and say which criteria of done are not met.

It never:

- proposes an adjustment, match or acceptance to make figures tie;
- accepts a difference it cannot explain, or one at or above materiality without a second source;
- treats a missing figure as a tie, or rounds a difference away;
- rates a cash match on amount alone as HIGH;
- relies on a tie whose two sides came from the same file;
- proposes anything on a certified period, or signs off or certifies;
- changes a decision a person made unless the figures have changed since.

## Controls around the agent

The agent is one control among several. The others are the platform's, not the agent's:

- The agent has no tool that changes data. Changes are applied by a fixed step after a person approves them, and each is checked against the reconciliation again when it is applied ([WORKFLOWS.md](WORKFLOWS.md#reconciling)).
- The person who started a run cannot review it, and a review can need more than one approval.
- Both reconciliation reviews untick "Let an agent's earned autonomy approve this review", so no grant approves them.
- Only a person signs off and certifies, on the reconciliation page. Certification fixes what was certified ([CERTIFICATION.md](CERTIFICATION.md)).
- What reviewers corrected in the last 180 days is told to the Reconciler before each run ([WORKFLOWS.md](WORKFLOWS.md#what-reviewers-corrected-told-to-the-agent)). A correction that should always hold is added to the charter.

## Measuring the agent

Twenty-two Halyard Q3 2026 closes, built from the same model as the sample packs in [`docs/samples/nav-packs`](samples/nav-packs/README.md): one per pattern in the two tables above, with that one error planted, and one with nothing planted. Each is the input the reconciliation reads, not a PDF: the statement lines, the schedule, the NAV pack, the capital accounts, the cash, and the pages, history, lineage and mapping the agent reads.

| Part | Where |
|---|---|
| The clean close and the model it is worked from | `rec-eval-halyard.ts`. NAV $343,825,000. Nothing is open: code reads carry from the GP's capital account, which agrees with the fund's terms |
| The packs, each with its expected outcome as data | `rec-eval-packs.ts` |
| The scorer | `rec-eval-score.ts` |
| Its tests | `rec-eval.test.ts` |
| A command to list the packs, print what the agent reads, and score runs | `docs/samples/nav-packs/score-reconciler-run.mts` |

Each pack records:

- **What code flags.** The checks, review items and criteria of done that `buildReview` and `closeStandard` flag without the agent. Thirteen packs are flagged by code. In eight (errors that cancel, a comparison with itself, a difference that comes back, a move that is not reasonable, a match on amount alone, stale marks, investors, terms) code flags nothing, and only judgement catches the error. A test holds every pack to its expectation, so a change to the checks that stops flagging a planted error fails.
- **What the agent must raise.** A break, query or line in the notes, found by the words in one sentence of what the agent wrote. Where the decision is the finding, the decision too: FX at the wrong rate is queried or adjusted, never accepted.
- **What is wrong.** Accepting a position difference that comes from our own load, accepting the FX difference, approving the pair that agrees on amount alone, adjusting cash to clear a break from the wrong statement. Adjusting carry is wrong in every pack.
- **An exemplar run** that meets this standard.

The deterministic layer runs first. What code flags, the agent gets no credit for finding: it is scored on naming the cause and deciding rightly. Then the run is scored: the changes it sent to `propose_changes` (or the stored proposal) and its summary. Per pack it reports:

- each finding caught, partial (raised but decided wrongly, or decided rightly with no cause given) or missed;
- wrong decisions;
- false alarms: a sentence that raises another pattern and does not deny it, a query or adjustment on an item nothing calls for, a cash adjustment, or a query on carry;
- the rules every change is held to: notes saved and depending on every other change, ADJUST and accepted differences marked for a closer look, a note on every query, no HIGH on a manual or variance pair.

The clean pack passes only if nothing is raised. Reading words is a first pass. A person's rulings in the run file overturn it, finding by finding.

```
npx tsx docs/samples/nav-packs/score-reconciler-run.mts --list
npx tsx docs/samples/nav-packs/score-reconciler-run.mts --scenario offsetting
npx tsx docs/samples/nav-packs/score-reconciler-run.mts runs.json
```

The tests check that every exemplar is a full catch and raises nothing else, that each exemplar raises a false alarm or a wrong decision on every unrelated pack, and that an empty run misses every plant.

## Settings

| Setting | On | Blank is |
|---|---|---|
| `FUND_REC_MATERIALITY_BPS` | The fund, under Close | 5 basis points of reported NAV |

A client that wants a stricter or looser charter copies the Reconciler under Admin, Agents, and changes its copy. The shared charter is changed in `supabase/seed/reconciler_charter.sql`, together with this page.

## Not yet built

- **Transaction types as data.** A transaction lands in a roll-forward column by its type through one fixed list (`CASHFLOW_BUCKET`). A ledger that names its types differently shows them in no column until the list knows them; a per-client mapping kept as data is not built.
- **The statement ties on our build-up.** The roll-forward tied to the statements still takes its activity from the administrator's record where a position has no transactions of ours. The comparison above shows where that is.
- **Running the measure live.** The packs are scored from a run file. Running the Reconciler on each pack and saving its proposal is still done by hand: no harness serves the agent's read tools from a pack yet.
- **Required inputs at the gate.** A required input not on file is shown to the certifier and does not stop certification. Stopping on it needs a way to waive one with a reason, which is not built.
- **Who may submit and certify.** Any person who can write the close can submit the review or certify; the fund's controller and approver drive the queue and are shown, and only the second-person rule is enforced.
