# Narratives (v2)

A narrative is a sectioned, evidence-backed report attached to one or more entity types. The same definition is run by the app and handed to external chat clients over MCP, so a report reads alike whoever composes it.

## What a narrative is

`narrative_templates` holds: `persona`, `audience`, `rules`, `parameters`, `exposed_domains`, `allow_external_search`, and ordered `sections`. A template with no sections still runs as one section built from `instructions`, `data_queries` and `output_blocks` (the v1 form).

A **section** has:

| Field | Purpose |
|---|---|
| `key`, `title`, `purpose` | Identity, and the question the section leads with |
| `instructions` | What to analyse. Names the query keys it may cite |
| `dataQueries` | Declared data (same spec as dashboards) |
| `comparisons` | Re-run every query at other as-of dates: `{label, offset:{years,quarters,months,days}}` or `{label, param}` for an input such as an inception date. At most 13 (a monthly series over a year); validation rejects more |
| `measures` | Derived columns per row: `{query, alias, expr}` |
| `screens` | Thresholds applied to every row, computed not judged: `{key, label, query, when, severity}` |
| `scenarios` | What-ifs aggregated across rows: `{key, label, query, expr, agg, params, rankBy, top}` (rate shock, "two largest stop paying") |
| `blocks` | Expected output: markdown, hero, kpis, table, scorecard, chart (bar, line, pie, stacked, waterfall, heatmap), insights, callouts, sources |
| `layout` | `fixed` (default): produce exactly `blocks`, in order. `free`: `blocks` is a palette, and the writer designs the section (see below) |
| `agentic` | `{enabled, maxRounds}`: lets the section call read-only tools for what the queries cannot reach |
| `research` | `{queries, maxSources}`: web research. Runs only when the narrative sets `allow_external_search` |
| `dependsOn` | Sections written first. An executive summary depends on all the others; it is shown first and written last |
| `batch` | `{query, size}`: compose a long list a group at a time, then stitch (borrower-by-borrower) |
| `surface` | `{tabs?, surface?}`: evidence from the record's own page, each tab's story as the page tells it (`read_surface`). Works on any record type a surface opens on, so one design serves every type the narrative is exposed on. `tabs` names tab keys or labels to read in full; leave it out for every tab's headline figures. A Narrative tab is never read, so a report never quotes an earlier report |

Expressions (`expr`, `when`) are arithmetic, comparisons, `&& || !`, and `abs min max round coalesce if isnull days`. `days(from, to)` is the whole days between two dates, so a measure can annualise over a statement's own period: `NII * 365 / coalesce(days(STATEMENT_COMPARATIVE_DATE, STATEMENT_PERIOD_END), 91.25)`. There is no `eval`. A missing input makes a measure null and a test not evaluable; the run counts those and the composer reports them as "data not available".

### Designing a section (layout "free")
A fixed section always comes out the same shape, whatever its content. A free section lists a palette of blocks with guidance; the writer picks the blocks, their order and their width that tell that section's story, under `DESIGN_RULES` in `narrative-spec.ts`: open with the answer (a hero figure or one sentence), choose the visual from the shape of the content (a line for change over time, a horizontal bar for a ranking, a waterfall for a walk, a table with deltas and sparklines for before-and-after), say each figure once, and use as few blocks as the story needs. Batched sections keep their declared blocks, because batches are stitched by block key.

The tools a story uses:

| Tool | Where | What it does |
|---|---|---|
| `hero` block | any section | One large figure with a label, a delta coloured by `good`, and a sentence |
| `width: "half"` | any block | Two half blocks in a row sit side by side (they stack on a narrow screen) |
| `note` | any block | One line under the block saying what to take from it |
| Typed columns | table, scorecard | `{label, kind, format, good}`: `delta` (arrow coloured by whether the direction is good), `bar` (inline bar), `spark` (the cell is a series), `status` (pill), `number`; formats `usd_m`, `percent`, `pp`, `bps`, `multiple` |
| `highlights` | table, scorecard | `[{row, tone, note}]`: tinted rows with a numbered footnote |
| `spark`, `good` | kpis items | A sparkline under the card; arrows coloured by whether up is good |
| `format`, `highlight`, `annotations`, `orientation` | chart | Values and axes in $M or %; the subject in colour and the rest muted; labelled points on a line |

The renderer (`apps/web/components/reporting/NarrativeChart.tsx`, `StoryTable.tsx`, helpers in `lib/narrative-visual.ts`) lays a chart out at the width it is shown, turns bars with name labels and crowded waterfalls horizontal, wraps long labels instead of squeezing them, and draws tables of 40 rows or fewer as story tables (longer ones stay in the data grid). Older runs, written before these fields existed, render as before.

### Rules every section follows
Only use supplied figures; write "data not available" for gaps; state as-of dates; lead with the insight; pair weaknesses with actions; cite external claims with dates; quote computed screens and scenarios exactly. Add more per narrative in `rules`. The defaults live in `packages/graphql/src/lib/narrative-spec.ts` (`DEFAULT_RULES`).

## Exposing a narrative on entity types
`domain_code` is the primary type. `exposed_domains` adds more. The `narratives(domainCode)` query returns a template for its own type and every exposed type, so `EntityReports` shows it on each record page and runs it against the record being viewed. Queries start at that record (`start: CONTEXT`), so write them to make sense on every type you tick. Set it in the designer (Details tab) or with the MCP tool `assign_narrative_entity_types`.

## The Narrative tab on a record
`components/reporting/EntityNarratives.tsx` is a record's Narrative tab, for any record type: mount it with the record's id and domain code. The deal page mounts it as the `narrative` panel of `DEAL_PIPELINE` (seeded by `supabase/seed/deal_narrative.sql`), and the fund page as the `narrative` panel of `FUND_SURFACE` (`supabase/seed/fund_narrative.sql`). To add it to another record page: seed a `NARRATIVE` slot and component with panel key `narrative` on its surface, mount `EntityNarratives` hidden from the start so it publishes, and add the surface to `NARRATIVE_SURFACES` in `apps/web/lib/narrative-surface-reader.ts`. On the left, every narrative offered on the type (`narratives(domainCode)`), with the date of its latest report on the record, and the open report's sections to jump to; the open narrative is in the URL (`?narrative=CODE`). On the right, the report reads as a memo: kicker, record name, a byline (as of, written by, age, schedule, each answering right-click), then `NarrativeRunner` with each section under a banded heading.

The tab publishes every narrative to the assistant, not only the open one, through `apps/web/lib/narrative-tab.ts` (`loadNarrativeBook` and `narrativeTab`): each narrative's report with its sections as text (the open one in full, cut to fit; the others by title), who wrote it, untraced figures, the review's verdict and the schedules. Off the page the same builder answers: the deal page's reader (`lib/deal-surface-reader.ts`) reads it with the deal's other tabs, and every other surface gets it through `registerSurfaceTab` in `packages/graphql/src/lib/surface-reader.ts`, registered by `lib/narrative-surface-reader.ts`. An added tab is read when the surface rules open it and every tab or it is asked for; a section that reads the record's surface for evidence does not read it.

Each figure in a report answers right-click (`components/reporting/figure-how.tsx`, `lib/narrative-figures.ts`): which section wrote it and whether the figure check found it in that section's evidence. The review's checked figures say what the reviewer read and with what.

## Schedules
A narrative can be written for a record on a schedule. The tab's Schedule panel turns a plain choice (every day, weekday, week, month or quarter; day; hour; As Of rule) into a cron (`apps/web/lib/narrative-schedule.ts`) and saves it with `saveNarrativeSchedule`.

- **Storage.** A schedule is an `ops.job_schedules` row of job type `narrative.run`, payload `{narrativeId, entityId, asOf}` (migration `20261214100000_narrative_schedules.sql`). The functions `narrative_schedules`, `narrative_schedule_save` and `narrative_schedule_delete` let anyone who can read the record schedule a narrative on it, make only this job type, and let only the schedule's maker (or someone with `job.manage`) change it.
- **As Of.** `today`, `month_end` or `quarter_end`: the last month or quarter end that has ended on the day the job runs (`scheduledAsOf`), so a quarterly update is not written for a quarter in progress.
- **Running.** The worker's `narrative.run` handler (`packages/worker/src/narratives.ts`) checks that the schedule's maker still belongs to the client and can read the record, then writes the run as the client's workflow service account with `origin = 'SCHEDULE'`, `schedule_id` and `requested_by`. Only a workflow service account may write those fields (trigger `narrative_run_guard_schedule`). The run is read like any other: by anyone who can read the record. A run whose every section fails is retried once.
- **One sequence.** The app's route and the worker share the steps in `apps/web/lib/narrative-orchestrator.ts` (`startRun`, `composeRunSection`, `finishRun`, `reviewAndSave`, `runNarrativeToEnd`), so a scheduled report is written exactly as the tab writes one.

## How the app runs one
**A stored narrative on a record runs in the worker.** Generate and Run again call `POST /api/narratives/run` with `action: 'request'`, which queues a `narrative.run` job through `narrative_run_request` (migration `20261228110000_narrative_run_requests.sql`): payload `{narrativeId, entityId, asOfDate, origin: 'APP'}`, `requested_by` the person, one attempt. The worker writes the whole run as the client's workflow service account, for that person (`origin = 'APP'`, `requested_by`, their name as the author), after the same checks a schedule gets. Leaving the page does not stop it.

- **One at a time.** One run per narrative per record is in flight: a second request, by anyone, returns the job already queued or running (`dedupe_key`).
- **Following it.** `action: 'requests'` (`narrative_run_requests`) lists the record's narrative jobs that are queued or running, and those finished in the last hour. While one is open the tab polls every 4 seconds, opens the run the job started as its sections fill in, says "Waiting to start" or "Being written in the background", and opens the finished report when the job ends. Opening the page mid-run, from any browser, picks the run up. A failed job shows its error.
- **Needs a worker.** With no worker running, a request waits as "Waiting to start".

The step actions remain for a designer's unsaved draft, a narrative with no record, and re-running one section, which the browser drives:

1. `start` creates a `narrative_runs` row (status RUNNING) and one `narrative_run_sections` row per section.
2. `section` composes one section, or one batch of it: evidence, optional web research, a bounded read-only tool loop, JSON blocks, then verification. A saved run stores each section as it completes.
3. `finish` assembles the sections into the run (COMPLETED, or PARTIAL if some failed).
4. `review` runs the consistency review and stores it with the run.
5. `fix` runs one review-and-correct round (below). The browser repeats it while the answer says `again`.

One failed section leaves the rest intact. Any section can be re-run on its own.

**Verification.** Every figure in a section's blocks is traced to the evidence, tool results, earlier sections, or the brief. Figures that cannot be traced are listed on the section and in the run. This is advisory: derived arithmetic the model did itself will not trace, which is the point.

**Web research** sends company and industry names to a search provider, so it is off unless the narrative allows it. When off, sections say sentiment was not researched.

## How an external chat client runs one (MCP)
The server sends `SERVER_INSTRUCTIONS` on connect and serves the full method as `tapestrai://model/narrative-guide`. Prompts `compose_narrative` and `portfolio_review` start it in one step.

| Tool | Use |
|---|---|
| `list_narratives`, `get_narrative` | Find the saved narrative for a record's type; read the blueprint, rules, run order |
| `start_narrative_run` | Begin a stored run for a record and as-of date |
| `run_narrative_section_data` | Evidence for one section (and one batch): queries at every comparison date, measures, computed screens and scenarios, `mustDisclose` |
| `save_narrative_section` | Store the composed blocks; returns figures it could not trace |
| `finish_narrative_run` | Assemble the report; returns markdown, gaps, sources |
| `analyze_rows` | Whole-book analysis for any query: derived measures, screens, scenarios, coverage |
| `compare_asof` | One query at several dates, with change from the first |
| `get_data_coverage` | Which fields are defined and how many records have a value |
| `validate_narrative`, `save_narrative`, `assign_narrative_entity_types` | Design (tenant admin) |

When no narrative fits, the client plans sections that mirror the request, gathers evidence with `get_model_map`, `query_data`, `analyze_rows` and `compare_asof`, and may offer to save the plan.

Runs composed over MCP are stored (`origin = MCP`) and appear on the record page.

The MCP server runs as one signed-in user: set `TAPESTRAI_MCP_ACCESS_TOKEN` (see `docs/API.md`). Saving a narrative needs the tenant-admin role.

## Sharing runs
A run takes minutes and costs model spend, so a finished run is the shared report for its record, not a private result. Migration `20261113150000_narrative_run_sharing.sql` adds this.

- **Who can see a run.** The person who made it, tenant admins, and anyone who can read the record it is about. This is row-level security on `narrative_runs`; sections follow their run.
- **What a reader opens.** The record page lists finished runs (COMPLETED or PARTIAL) and opens, in order: the published run for the selected as-of date, the newest run for that date, then, only if none matches, the published or newest run on another date, with a warning that the date differs (`chooseRun` in `apps/web/lib/narrative-runs.ts`). A run that is RUNNING or FAILED is never opened by default.
- **Banner.** "Run by <name> <age> · as of <date>", plus a warning when the date differs from the one selected or the report is a week or more old. The name comes from the caller's session, set by a database trigger, so reports composed over MCP carry one too.
- **Run again** asks for confirmation when a finished report for the date already exists, and shows who made it and when.
- **Publish.** Anyone who can read the record can publish a finished run, optionally naming the version. One run per narrative and record is published at a time; publishing another replaces it. Publishing and unpublishing go through the database functions `publish_narrative_run` and `unpublish_narrative_run`, which check the caller may read the record and change only the publish fields.
- **History.** A picker lists earlier finished runs with who, when and as-of date; the published one is starred.
- **Stuck runs.** A run's clock moves forward each time a section starts or finishes. A RUNNING run that has not moved for 30 minutes is closed as abandoned (`close_stale_narrative_runs`), when a run starts and when runs are listed, so a closed tab never leaves a "latest" report behind.
- **External assistants.** `list_narrative_runs` shows finished runs with age, author, and whether each matches the wanted as-of date, with a suggestion; `get_narrative_run` returns the assembled report, section status, verification and data gaps; `publish_narrative_run` publishes on request. The guide and server instructions tell an assistant to look for an existing report before it starts a run.

## Consistency review
The figure check traces numbers. It cannot see a claim that is wrong without containing a number: a strategy nobody recorded, a status nobody assigned, an action described as underway, one section saying data is unavailable while another quotes it, or a value read from a different record that happens to share a name. A review step looks for those (`packages/graphql/src/lib/narrative-review.ts`).

- **When.** Automatically after a run finishes (then corrected, below), and on demand ("Check consistency" / "Review again"). The result is stored with the run (`narrative_runs.verification.review`), so everyone who opens the report sees it. Re-running a section finishes the run again, which clears the review: it applies to the text that was reviewed.
- **How.** A reviewer model is given each finished section's text, its recorded data notes, and what its tool gathering found. It works in two steps: list every "absent / unavailable / none" claim, then look through every other section, tables included, for a value of the same thing. It returns issues of six kinds: contradiction, gap-vs-figure, unsupported, record-mixup, stated-as-fact, other.
- **Every issue is anchored.** The reviewer must quote the exact words. Issues whose quote cannot be found in the report (ignoring markdown and punctuation) are discarded and counted, so every issue shown can be located in the text.
- **Acting on it.** Each issue lists the sections it touches, with a **Fix** button. Fix writes that section again with the reviewer's problems attached as instructions it must address. A fix that needs a figure from another section the writer cannot see will surface as an untraced figure; the figure check still applies.
- **Agentic review of figures and writing.** A narrative turns this on in its template's `metadata.review`: `{ "agentic": true, "maxRounds": 8, "language": true }`. With `agentic`, the reviewer first checks the figures the report leans on (hero figures and cards, what the summary repeats, bridge end points and steps, counts, untraced figures) against the data with the same read-only tools sections use, recomputing rates and annualisations, and records each check as confirmed, differs or could not check. A figure that differs becomes an `inaccurate` issue carrying what the data shows (`checked`), which Fix passes to the writer. With `language`, the reviewer also judges the writing against the narrative's own persona, audience and rules (buried lead, no "so what", hedging, jargon, padding, wrong register) and raises `language` issues whose suggestion is the sentence rewritten with the same figures. The checks are stored with the review and listed under it on the record page. Over MCP, `get_review_brief` carries the same voice and asks the assistant to check figures with its own tools.
- **Corrected before the report is finished.** After the review, a run corrects what it found before it is left for its reader (`fixAndSave` in `apps/web/lib/narrative-orchestrator.ts`; the worker's `runNarrativeToEnd` and the page's Generate both take these rounds). Each round: an editor model (one call, no tools) proposes exact replacements for the flagged words, given each issue with what the data showed; only edits that keep to the evidence are applied (`applyEdits`: the words must be in the named section, a language edit keeps exactly the same figures, any other edit may only use figures already in the report or in what the review found in the data, and a card value or cell is never blanked); the changed sections are saved, the run is assembled again, and a confirming review reads the corrected report. The confirming review reuses the figure checks the first review made against the data, so the costly tool loop runs once; a check whose figure was corrected is marked corrected and not put to the judge again.
  - **Bounded.** `metadata.review.fixRounds` (0 to 3, default 2) caps the rounds; `autoFix: false` turns it off. A round that corrects nothing ends it, and an issue the editor says it cannot correct (a record mix-up, a figure it does not have, a chart's plotted values) is left for a person with its reason and not tried again. Cost per round: one editor call and one judge call, no tool calls.
  - **The record.** The stored review keeps `corrections` (round, section, kind, the flagged words, was, now, and what the data showed), `fixRounds`, `foundAtFirst` and `leftForPerson`. The panel lists them under "Corrected before it was finished", each row right-clickable for why it changed.
  - **Still flagged.** The issues shown are what the confirming review found, plus any earlier issue that was not corrected and whose words are still in the report, even if the second review did not raise it again. Each keeps its Fix button, and **Correct flagged issues** runs one more round on request.
  - **Figure trace.** A corrected section's untraced figures drop the ones no longer in the text, and the new words are traced against the section's evidence, the other sections, and what the review found in the data.
- **Limits.** A review is a second opinion, not proof. It misses things (recall varies from pass to pass; a second pass found issues the first did not), and it can suggest the wrong side of a contradiction, because it cannot know which side the data supports. A person decides.
- **External assistants.** `get_review_brief` returns the same instructions and section digests; the assistant reviews the report itself and stores the result with `save_run_review`, which applies the same quote check.

### Records that share a name
A name is not an identifier. In the test data, 95 issuer names are held by two records each: the seeded issuer the positions link to, and a second record created by a position-file import whose code is the name. Industry values sat on the second record, so a lookup by name attached the wrong record's industry to a borrower. Guards: `list_entities` now warns when a page holds records with the same name; tool warnings are kept in the section's data notes so a reviewer sees them; and the rules tell writers to match records by id or relationship, never by name. The duplicates themselves are a data-quality matter (entity resolution), not something a narrative can fix.

Not built yet: a data-change fingerprint (a report is flagged stale by age and date only), per-run cost tracking, and pruning of old evidence.

## Seeded narrative
`FUND_LP_PORTFOLIO_REVIEW` was first seeded by `20261113140000_narrative_framework.sql`, redesigned for presenting to an investor by `20261121160000_lp_review_investor_redesign.sql`, and rewritten as the fund analyst's briefing to the Portfolio Manager before a prospective LP meeting by `20261129130000_lp_review_analyst_voice.sql` (the current definition, tested by `narrative-seed.test.ts`). Every section opens with a bold bottom line that answers its question with a figure and a window; every figure carries its consequence; the language is plain and decisive (the rules name the hedges to avoid); and the sections tell one story that the opening page pulls together. Its review is agentic and judges the writing. It reads in the order an allocator reads:

1. **The bottom line**: the thesis in one sentence, KPI cards, a 150-word story, three strengths to lead with and two watch items to get ahead of. Written last, from the other sections.
2. **NAV track record**: the fund's own NAV and gross asset value at 13 monthly dates, falling back to net assets from the fund's NAV statements; fund-level leverage as the statement's credit facility over net assets; positions against NAV once leverage is counted.
3. **Returns and income**: net and gross IRR from the fund; TVPI, DPI, income yield, distribution coverage and expense ratio as measures on the fund's NAV statement (`STATEMENT_FUND`), annualised over the statement's own period (`days(STATEMENT_COMPARATIVE_DATE, STATEMENT_PERIOD_END)`, a quarter when there is no comparative date), so a six-month 10-Q is not counted twice; a NAV bridge with net share transactions (contributions, reinvested distributions, repurchases) whose steps must reach ending NAV.
4. **What moved NAV**: an industry bridge (waterfall) over 12 months and the largest moves by borrower, from `compare_asof`.
5. **Where our capital sits**: industry mix now, a quarter ago and a year ago, with computed concentration screens.
6. **Concentration and downside**: computed top-N shares, a Herfindahl index (effective number of borrowers), and stress cases (largest name written off; two and five largest lose half), each against a year of income.
7. **The loan book**: lien, rate type, PIK and cov-lite mix; spread, coupon and mark weighted by marked value in the query (`WEIGHTED_AVG`); a maturity ladder and rate sensitivity as scenarios.
8. **Borrower credit quality**: weighted leverage and coverage now and a year ago, rating mix, non-accrual at fair value and cost, and a watchlist. A borrower's status is a measure (coverage under 1.5x, leverage over 6.5x or a mark under 90 is Watchlist), not the model's call. The PM's own view of a name comes only from the `watchlistNotes` input.
9. **Limits and liquidity**: undrawn commitments and credit line against unfunded borrower commitments, and every fund rule evaluated at the as-of date, tightest headroom first.
10. **What the LP will ask you**: six to eight questions, hardest first, each with the answer to give in the room. Never about data or systems.
11. **Appendix: data room readiness (internal)**: the only place gaps are discussed, with what to load next.

Positions are read the way every client links them: a position is the parent of its fund (`POSITION_FUND`) and of its security (`POSITION_SECURITY`), and a security the parent of its issuer (`SECURITY_ISSUER`). So a fund reaches its positions `UP`, and a position looks its security and issuer `DOWN`. The template first walked the other way, which only matched the bench funds removed on 2026-11-28.

Design choices that matter: industry is the issuer's Moody's industry (`iss.MOODYS_INDUSTRY_CODE`, looked up through the security), the one classification reports, surfaces and the assistant group by (`packages/graphql/src/lib/industry.ts`). A default rule tells every narrative never to classify a borrower itself or group by another field that looks like an industry; a borrower with none on file is unclassified. Concentration, stress, weighted averages and borrower status are query metrics, measures, scenarios and screens, so they are computed, not judged; only `drivers`, `limits` and the appendix use tools.

Test data: the Bench Fund 4 back-fill (`bench_fund4_lp_story.sql`) was removed with the rest of the bench records on 2026-11-28. Gaps are left out of cards, tables and charts (one "Not shown" line per section at most) and listed once in the appendix. A change in NAV is never called a return unless flows, income and fees are in the evidence. Money is shown in $M and shares in percent units, because the renderer prints numbers as given.

### Deal credit update (IC)
`DEAL_CREDIT_UPDATE` (`supabase/seed/deal_narrative.sql`) is the deal analyst's update to the Portfolio Manager for an IC review, generalized from a sample written on Project Brightwater. Its sections follow the IC memo: **Bottom line** (written last, from the others), **Company performance** (the deal's Financials and Performance tabs), **Peer comparison** (agentic: borrowers in our book in the same sector, compared through `get_borrower_financials` on the same quarter), **Industry update** (web research on the borrower's sector, never its name, so the template allows external search), **Covenant details** (agentic: each covenant's limit, value, status and cushion from `get_borrower_financials`, with the EBITDA cushion and a leverage chart), and **Perspective and recommendation** (what works, what to watch, a recommendation from a fixed list, and the questions IC will ask). Every section reads the deal through `surface`, so it runs on any deal.

### Fund review
`FUND_REVIEW` (`supabase/seed/fund_narrative.sql`) is the full rundown of one fund for its Portfolio Manager and the investment committee. Ten sections, each reading the fund's own tabs through `surface`, so it runs on any fund: **Bottom line** (written last), **NAV and returns** (NAV and Returns: the roll-forward, gross to net, multiples), **Portfolio and concentration** (Exposure and NAV: profile and every exposure against its limit), **Positions to watch** (agentic: up to four positions marked lowest, largest or near a limit, with their issuers' financials), **Capital deployment** (Capital pacing and Capital activity), **Liquidity and leverage** (Liquidity: coverage against the minimum, the facility, the four-quarter forecast), **Investors** (the base by type, statements on file, past-due calls), **NAV review and controls** (NAV statement review: variances and certification), **Market backdrop** (web research on the sectors the fund holds, found by a data query from the fund through its positions and securities to their issuers; never a name), and **Outlook and actions** (what works, what to watch, actions with an owner, and the committee's questions).

`BORROWER_FINANCIAL_REVIEW` (`supabase/seed/borrower_financial_review_narrative.sql`), "Borrower financial review", is designed for borrowers (`ISSUER`) and offered on deals, so it shows on the deal page's Narrative tab. The Financial review workflow queues it as its last step (`request_narrative_run`, on the borrower's deal, else the borrower). **How complete the review is** comes first and reads `get_financial_review`: its completeness checks are computed (`reviewCompleteness` in `financial-package/review.ts`) and the section reports them as they are, with the files, their extraction maps and the lines files give differently. **How the quarter went** and **Covenants and the certificate** read `get_borrower_financials`, marking figures the checks say are provisional; **What is left to do** turns each open check into an action; **Bottom line** is written last. No outside search.

## Files
- `packages/graphql/src/lib/narrative-spec.ts`: spec types, expression evaluator, screens, scenarios, block normalization, verification, export. Pure; safe in the browser.
- `packages/graphql/src/lib/narrative-engine.ts`: evidence gathering against the database as the caller.
- `packages/mcp-server/src/tools/narrative-tools.ts`, `src/lib/narrative-guide.ts`: MCP tools, guide, server instructions, prompts.
- `apps/web/lib/narrative-runner.ts`, `app/api/narratives/run/route.ts`: the app's runner; `apps/web/lib/narrative-orchestrator.ts`: the run's steps, shared with the worker.
- `apps/web/lib/narrative-tab.ts`, `narrative-schedule.ts`, `components/reporting/EntityNarratives.tsx`: a record's Narrative tab, its story for the assistant, and schedules. `apps/web/lib/narrative-surface-reader.ts`: the tab off the page on surfaces other than the deal page.
- `packages/worker/src/narratives.ts`: the `narrative.run` job.
- `apps/web/components/reporting/NarrativeRunner.tsx`, `NarrativeBlocks.tsx`: run UI and block renderers.
