# Report builder: design plan

Status: design agreed, 2026-11-30. The eight decisions are recorded under Decisions at the end. Phase 0 (the spike) is partly done; Phase 1 is built on branch report-builder-phase1 (see "Phase 1 progress").

A report is a pixel-perfect document (Word, PDF), deck (PowerPoint) or workbook (Excel) that belongs to an entity type, is read against one record of that type, and is previewed as a live surface: every figure answers right-click, every worked-out figure shows its formula, and a formula edited in the preview recalculates the report at once. The same definition runs for one record (a preview) or for every record in a population (a batch), and each run is kept exactly as it was produced.

## What we already have, and what this reuses

| Need | Existing piece | How the report builder uses it |
|---|---|---|
| Read any layer of the entity tree from a record | `DataQuerySpec` in `packages/graphql/src/lib/data-query-engine.ts`: `start: CONTEXT`, `path` hops `UP`/`DOWN`, `recursive`, `lookups` (`iss.MOODYS_INDUSTRY_CODE`), metrics, `WEIGHTED_AVG`, run set-based in `reporting.grid` as the caller | The only way a report reads data. A report adds nested context (a repeat makes each row the new `CONTEXT`), nothing else |
| Bi-temporal reads | As Of and Knowledge dates on every query | Every run records both, plus the exact knowledge instant |
| A population of records | Certified population filters (`population-filters.ts`, `compliance.entity_matches_condition_set`) | The population a batch run covers |
| Pinning what was signed off | `golden_master.certifications` (`docs/CERTIFICATION.md`) | A run can read at a certification's As Of and knowledge instant, and a template can require one before it publishes |
| Right-click on values | `inspectAttribute` and `inspectDerived` on the surface host | Every bound value in the preview calls them; derived values pass their formula and inputs |
| Formulas | `expression-library.ts` and its database catalog (`20261014132853_expression_function_library.sql`) | The report formula language extends this one evaluator. It is not a new one (`docs/GUARDRAILS.md`, one interpreter per concept) |
| Comparison dates, measures, screens, scenarios | Narrative sections (`narrative-spec.ts`) | Same spec shapes for a report's prior-period columns and derived measures |
| Written commentary | Narratives (`docs/NARRATIVES.md`) | A narrative section becomes a block type a report can place; the figure check and review still apply |
| Charts at the size shown | `ChartFrame` in `@tapestrai/ui` (`docs/CHARTS.md`) | Charts are laid out in points at the frame's printed size, the same rule in a different unit |
| Long-running work | Jobs and the worker (`docs/JOBS.md`), run-as the owner | `report.render` and `report.batch` job types |
| Approvals and triggers | Workflows (`docs/WORKFLOWS.md`) | Review and sign-off of a run; "close certified, so run the quarterly pack" |
| Restricted values | `restricted-values.ts`, `20261130120000_restricted_attributes.sql` | A restricted value is masked in the preview and in every output; it never reaches a file a session could not read |
| Live Excel | `=TAP` and synced tables (`docs/EXCEL_ADDIN.md`) | An Excel output can carry `=TAP` formulas so the workbook stays live after it is sent |

What we should not build on: the HTML dashboards' sandboxed frame (`DashboardFrame.tsx`, `frameRuntime.ts`). It has no access to the host, so a value inside one cannot answer right-click, and free HTML cannot be laid out the same way in Word or PowerPoint. Dashboards stay, and move onto the same bound blocks as reports. Existing ones keep working until each is rebuilt (see "Dashboards and reports" under Decisions).

## The core idea: one layout, many writers

Pixel-perfect across four formats fails if each format lays itself out. Word reflows text, PowerPoint does not, and a browser does neither the way the other two do. So the report builder lays the report out itself, once, and every output, including the preview, draws that one layout.

```
Report definition (template version)
        |  bind: run every query for the subject at the run's dates
        v
Bound report (values, each with its source or formula)
        |  calculate: formula graph, checks, overrides
        v
Calculated report
        |  lay out: measure text with the template's fonts, paginate, split tables, repeat
        v
Laid-out report (pages > boxes, positions in points, every run of text broken into lines)
        |
        +--> Preview (React, SVG text placed by baseline, bindings live)
        +--> PDF writer
        +--> PowerPoint writer
        +--> Word writer (fixed or flow mode)
        +--> Excel writer (from the workbook model, not the page layout; see below)
```

The layout step is pure TypeScript with no React and no browser, in `packages/graphql/src/lib/report-engine/`. It lays a report out once, on the server, and the preview draws those same pages, so the page you preview is the page that prints. Text is measured with the template's own font files through `fontkit` (the shaping library `pdfkit` uses), not with the browser's text engine. Fonts are files stored with the theme and embedded in every output; nothing is fetched at render time, because a missing font silently changes every line break (we have already seen Inter fall back on the dev server).

Why not lay out in headless Chromium and print? The Phase 0 spike measured both ([REPORT_BUILDER_SPIKE.md](REPORT_BUILDER_SPIKE.md), 2026-11-30). With our own layout, Word and PowerPoint drew every line where we broke it, with every baseline within 0.08pt of ours. Chromium laying out by itself broke up to 4.3% of lines differently, put page breaks in different rows, and cannot write "(continued)" into a repeated caption. The layout is our own. Three rules came out of the spike and are part of the design:

- **Kerning and ligatures are off in every output**, and the engine measures without them. PowerPoint's defaults kern text of 12pt and larger unless the writer turns it off.
- **Writers pass our line breaks and turn the application's own wrapping off.** Left to wrap by itself, PowerPoint re-broke 1.5% of lines.
- **Each theme carries a baseline calibration for each application**, measured once by printing a calibration sheet through that application. Word puts the baseline at about 80% of an exact line height; PowerPoint varies by size and line height.

The preview draws the layout as SVG text placed by its baseline, which printed identically to the PDF. Positioned HTML is up to 0.5pt off, because Chromium snaps line boxes to device pixels.

### Three canvas kinds

A template picks one. They are different because their outputs are different.

| Canvas | Unit of layout | Primary output | Also exports to | Grows? |
|---|---|---|---|---|
| Document | Page (A4, Letter, legal, custom; portrait or landscape per section) | PDF, Word | PowerPoint not offered | Content flows to new pages |
| Deck | Slide (16:9, 4:3, custom) | PowerPoint | PDF (one page per slide) | Never inside a slide; content that does not fit spills to a continuation slide or fails the check |
| Workbook | Sheet of cells | Excel | PDF (each sheet's print area) | Rows grow; columns are fixed by the template |

A template that wants both a deck and a workbook (a board deck with its backing data) is two templates in one package, run together, sharing one bound and calculated report. That keeps every figure identical in both files.

## The report definition

Stored as versioned JSON, validated by `report-engine` before it saves. A sketch:

```ts
interface ReportTemplate {
  code: string;                       // QUARTERLY_FUND_PACK
  name: string;
  domainCode: string;                 // the entity type it belongs to: FUND
  exposedDomains: string[];           // other types it can also run on, as narratives do
  canvas: 'document' | 'deck' | 'workbook';
  theme: string;                      // fonts, colors, logos, slide masters, page masters
  parameters: ReportParameter[];      // period end, currency, share class...
  dates: { asOf: 'PARAM' | 'CERTIFIED'; certificationProcess?: string };
  queries: DataQuerySpec[];           // read from the subject (start: CONTEXT)
  names: NamedFormula[];              // report-level formulas: NAV_CHANGE = NAV - prior.NAV
  checks: Check[];                    // tie-outs: positions total = NAV on the statement
  body: Band[];                       // the pages, slides or sheets, in order
}

type Band =
  | { kind: 'page' | 'slide'; master: string; frames: Frame[] }         // fixed: one page or slide
  | { kind: 'flow'; master: string; blocks: Block[] }                   // document only: blocks flow over pages
  | { kind: 'repeat'; over: string; sort?: SortSpec; body: Band[] }     // once per row of a query
  | { kind: 'when'; test: Expression; body: Band[] }                    // only if the test holds
  | { kind: 'sheet'; name: string; grid: SheetGrid };                   // workbook only
```

A **frame** is a box at an exact position on a page or slide (points from the top left), holding one block. A **block** is one of: text (rich text with inline fields), field (one value), table, chart, image, narrative section, page reference, table of contents, spacer, page break.

**Inline fields** are the Workiva idea that matters most. "Net asset value rose 4.2% to $412.3M" is text with two fields in it, not a sentence with numbers typed in. Each field is a binding (an attribute value or a formula), carries its format, and answers right-click like any other value.

### Reaching any layer of the tree

A query starts at the subject and walks the relationship graph with `path` and `lookups`, exactly as a narrative does today. Positions are read the way every client links them: a fund reaches its positions `UP` over `POSITION_FUND`, and a position looks its security and issuer `DOWN` (`docs/NARRATIVES.md`, the paragraph on how positions are read). The designer shows the relationship graph from the template's entity type as a tree, so a person picks "Fund > Positions > Security > Issuer > Moody's industry" instead of writing a path.

**Reading the subject's books.** A query with `reader` reads the subject's accounting books instead of the tree: `{ "key": "tb", "start": "CONTEXT", "reader": "accounting.trialBalance" }`. The readers are in `packages/graphql/src/lib/accounting/report-readers.ts`: `accounting.trialBalance`, `accounting.assetsAndLiabilities`, `accounting.operations`, `accounting.changesInNetAssets`, `accounting.scheduleOfInvestments`, `accounting.capitalAccounts`, `accounting.consolidatedPosition` and `accounting.consolidatedResult`. Each returns the rows the matching Accounting tab draws, with named fields (`ACCOUNT`, `CLOSING`, `LINE`, `AMOUNT`, `OWNER` and so on), so a table, a total or a formula uses them like any other query's fields. `basis` names the basis (GAAP when left out); the period ends on the report's As Of and starts on `periodFrom` (a date, or the name of a parameter), or on the first of that month. A reader cannot run per row, and its values are worked-out figures, so they carry no record source.

Inside a `repeat`, each row becomes the subject for the queries in its body. A fund pack that repeats over the fund's deals runs the deal queries with `start: CONTEXT` at each deal. Repeats nest (fund > deals > tranches). The bind step collects every query a repeat needs and runs it once for all rows (one `reporting.grid` call per query, filtered to the row ids), not once per row. A report that reads 40 deals makes as many database calls as one that reads one deal.

## Repeats and pagination

| Case | How it is written | What the layout does |
|---|---|---|
| Three slides for every deal | `repeat` over the `deals` query, body of three `slide` bands | Three slides per deal, in the query's order, each with the deal as its subject |
| A position table that spans pages for one fund and fits on one for another | A `table` block in a `flow` band | Rows are placed until the page's content area is full, then the table continues on the next page with its header repeated and "(continued)" in the caption |
| The same table on a slide | A `table` in a frame with `overflow: 'continue'` | The slide is repeated with the next rows; the continuation slides share the slide's other frames or a lighter continuation master |
| A table that must not split a group | `keepTogether: 'group'` on the group level | A group header and its rows move to the next page together; a group longer than a page splits with its header repeated |
| Subtotals at a page break | `carry: 'forward'` | "Carried forward" at the foot of the page and "Brought forward" at the head of the next |
| A cover, a landscape appendix | Bands with their own `master` | The page size, orientation, header and footer change at the band |
| Page x of y, a table of contents, "see page 12" | `pageRef`, `toc` blocks | Laid out twice: the second pass fills page numbers once every page is placed. The table of contents reserves its own height first, so numbers never move |
| Text that does not fit a fixed frame | `overflow: 'shrink'` with a minimum size, `'continue'`, or `'fail'` | Shrink lowers the font in steps to the minimum (never below 12px equivalent, the house rule), continue flows to a linked frame, fail marks the run. Nothing is ever clipped silently |
| Orphans, widows, a heading left alone at a page foot | Defaults on every flow | A heading keeps with the next block; at least two lines of a paragraph on each side of a break |
| A section only when it applies | `when` band | "Show the non-accrual page only if any position is on non-accrual" |
| Footnotes | Footnote marks on fields or rows | Collected per page, numbered per page or per report as the theme says |

An empty table is one line ("No positions on non-accrual at 30 September 2026"), the same rule surfaces follow; it is not a header over nothing.

## The interactive preview

The preview is a surface. It follows every surface rule in `AGENTS.md`: tabs published, values bound, acceptance measured.

### What you can do in it

- **Pick the subject.** A record picker scoped to the template's entity type, with As Of, Knowledge and the template's parameters. Changing any of them re-binds and re-lays out the report in place.
- **Right-click any value.** A value read from an attribute opens its sources (`inspectAttribute`): which source won, its precedence, when it was known. A worked-out value opens how it is worked out (`inspectDerived`): the formula, each input with its own value, and the records behind an aggregate. Selecting an input opens its sources over that summary. This holds for every table cell, inline field, chart point, header and footer value.
- **See and edit formulas.** Selecting a worked-out value shows its formula in a bar above the page, like a spreadsheet. Precedents and dependents are highlighted on the page. A person who can design the template edits the formula there; the report recalculates and re-lays out immediately, and the edit is a change to the draft template, not to the run.
- **Drill down.** A total opens the rows behind it in the side rail; a row opens the record.
- **Tie-outs.** Each `check` shows on the page beside the values it ties: a green tick when they agree, the difference when they do not. Checks are listed together in a Checks tab, failed first.
- **Compare.** Pick an earlier run or an earlier As Of date; changed figures are marked on the page and listed with old and new values. Text changes show as a redline.
- **Comment and review.** Comments anchor to a value, a block or a page, and carry through to the run's review.
- **Override, with a reason.** A person overrides one value in this run only (decision 2). The override is listed, shown with a mark on the page, and kept in the run's audit trail. It never changes the source data.

### Page layout of the builder

Per `docs/NAVIGATION.md`: pick a thing in a tree, a view of it in tabs.

- **Reports** page (`/reports`): tree on the left of entity type > template. The panel shows one template with tabs **Design**, **Data**, **Preview**, **Checks**, **Runs**.
- **Design**: the canvas, with a tree of bands, pages and frames beside it (the band tree is the tree; there can be hundreds of frames). A property rail on the right that can be hidden.
- **Data**: the template's queries, named formulas and parameters, each with a live result for the selected subject.
- **Preview**: the laid-out report for the selected subject at the selected dates, interactive as above.
- **Checks**: tie-outs and the run linter (below) for the selected subject.
- **Runs**: finished runs, batch runs and their outputs, with who, when, dates and template version.
- On a record's page, the existing Reports tab (`EntityReports.tsx`) lists report templates alongside dashboards and narratives, and opens the preview for that record.

The selected template, subject, tab and selected frame are in the URL.

### Publishing to the assistant

The preview publishes every tab (`usePublishTabs`). Preview publishes the report's story, not its pages: each section's headline figures, the checks that fail, values that are stale or overridden. The tab builder is a plain function in `report-engine` with no React, registered as readable (`surface-reader.ts`), so `read_surface` can read a report for a record whose page is not open. A case goes in `apps/web/lib/chat-evals/surface-routing-cases.ts`.

## The formula language

Report formulas extend the expression library, so a function means the same thing in a calculated attribute, a data quality rule and a report.

- **References**: an attribute of the subject (`NAV`), of a lookup (`iss.RATING`), a query column (`positions.MARKET_VALUE`), a named formula (`NAV_CHANGE`), a parameter (`@PERIOD_END`), a comparison (`prior.NAV`, `yearAgo.NAV`), a cell in a workbook (`Summary!C7`).
- **Aggregates over a query**: `SUM(positions.MARKET_VALUE)`, `WAVG(positions.SPREAD, positions.MARKET_VALUE)`, `COUNT(positions WHERE NON_ACCRUAL)`, `TOPN(...)`, `SHARE(...)`.
- **Graph**: the engine builds the dependency graph across the whole report, refuses cycles at save, and recalculates only what an edit touches. A missing input makes the result null and the field shows the template's "not available" text, counted on the Checks tab.
- **Rounding**: values are rounded only for display, and a table can be set to "foot to the rounded total", which places the rounding difference on its largest row and lists that adjustment, so a printed column always adds up.

Today there are several evaluators (`narrative-spec.ts`, `calc-engine.ts`, `statement-book.ts`, `dq-expression.ts`, `expression-library.ts`). Phase 1 makes `expression-library` the one the report builder calls and does not add another. Folding the others into it is a separate piece of work, noted here so it is not forgotten.

## The four writers

| Output | Library (all MIT) | How it is written | What a person can do with the file |
|---|---|---|---|
| PDF | `pdfkit` (with `fontkit`), `pdf-lib` (already a dependency) to merge, bookmark and encrypt | Every box drawn at its laid-out position; text placed line by line as broken by the layout; fonts embedded and subset | Read and print. Tagged PDF for accessibility; PDF/A-2b for archive when the theme asks for it |
| PowerPoint | `pptxgenjs`, or direct OOXML where it falls short | Each slide on the theme's slide master; each frame a shape at its exact position; text as editable text boxes; charts as native PowerPoint charts with their data embedded, so they stay editable | Edit text, restyle a chart, present |
| Word | `docx` | **Fixed** mode: each page its own section, frames as anchored text boxes and tables at exact positions, identical to the PDF. **Flow** mode: headings, paragraphs and tables in reading order with the theme's styles, so the person can edit and Word reflows; pagination then belongs to Word | Fixed: annotate, light edits. Flow: rewrite and extend |
| Excel | `exceljs` | From the workbook model: sheets, styles, number formats, merged cells, freeze panes, outline groups, print areas, named ranges, native charts. Formulas are written as real Excel formulas with their calculated values cached, so the file opens with numbers and stays live. Bound values can be written as `=TAP(...)` so the add-in refreshes them; the add-in writes them again as `=TAP(...)` when the workbook opens with its pane | Recalculate, extend, refresh from Tapestrai |

The `xlsx` package at 0.18.5 that the import code uses is only for reading. It does not write styles, and that version has a published prototype-pollution advisory; the report writer does not use it.

The PDF is the reference: every other output is checked against it (below).

### Starting from a client's own files

Most clients arrive with a PowerPoint master, a Word letterhead and an Excel model they already send. The theme imports them:

- A `.potx` or `.pptx`: its slide masters and layouts become the theme's slide masters, with their placeholders as frames to bind.
- A `.dotx` or `.docx`: its page size, margins, header, footer and styles become a page master and text styles.
- An `.xlsx`: its sheets, styles and layout become a workbook grid, and a person marks the cells to bind.
- Fonts that the files use are uploaded with the theme. A font the client cannot license to us is substituted and the substitution is shown on the Checks tab, because it changes line breaks.

## Running reports

### One record (preview and single runs)

The preview is bound, calculated and laid out on the server, and the browser draws the pages it gets back. Laying out the 4-page investor report takes about 130 ms, so a designer's formula edit comes back in well under a second. The browser never measures text, so it needs no font files and cannot break a line differently. **Run** sends the same request to the worker (`report.render`), which produces the chosen outputs, stores them and records the run. A single run finishes in seconds; the browser follows its progress.

### A population (batch runs)

**Run for population** picks a population filter on the template's entity type (or all records of the type, or a hand-picked list). The worker:

1. Resolves the population at the run's As Of and knowledge instant, and stores the member list with the run, so a batch is reproducible even if the filter later changes.
2. Binds the whole population a slice at a time (one query per slice, about 50 records), not one record at a time. A 30,000-row import once restarted the hosted database; reads this wide need the same care, and each slice gets a case in `scripts/perf/cases.ts`.
3. Lays out and writes each record's outputs concurrently (`WORKER_CONCURRENCY`), stores each as it finishes, and keeps going when one record fails. A failed record can be run again on its own.
4. Produces, as the template asks: one file per record, one combined file (a book with a table of contents and a bookmark per record), and a zip.

### Reproducibility

A run stores: the template version, the engine version, the As Of date, the exact knowledge instant (or the certification it read at), the parameters, the population members, every bound and calculated value with its source reference (the run's figure ledger), every override with who and why, the check results, and the output files with their hashes. Re-opening a run shows those values, not today's. Re-rendering a run (to fix a typo in the theme, say) reads at the stored knowledge instant and compares the figures with the ledger; any that differ are listed, the same backstop certification uses.

### Gating on certification and data quality

- A template can require a certification (`dates.asOf: 'CERTIFIED'`, `certificationProcess: 'FUND_CLOSE'`). It then reads at the certified dates, and a record whose period is not certified is held with that reason instead of being run on uncertified numbers.
- Before a run is final, a preflight lists bound values that are stale, come from a low-precedence source, fail a data quality rule, or have an open conflict. The template says which of these warn and which hold the run.

## Review, approval and distribution

- **Status**: Draft > In review > Approved > Distributed, with Reopened. Each step is recorded with who and when. An approved run is immutable; changing it means a new run that supersedes it.
- **Workflow**: review and approval run through the workflow engine, so a quarterly pack can be a workflow step with assignees, due dates and reminders (`workflow.reviews_due`), and a trigger can start the batch when the close is certified.
- **Sign-off by section**: a template can name an owner per section (performance, portfolio, compliance); the run is approved when every section is.
- **Distribution**: to the investor portal (`/portal`), by email (`notify.deliver`), to a client's SFTP or document store. Recipients come from the subject's relationships (an investor's contacts) or a list on the template. Each recipient's file can be watermarked with their name.
- **Bursting**: one investor statement per commitment, each to its own investor, is a population run whose subject is the commitment. The recipient is read from the subject, so one investor never receives another's file.
- **Schedules**: a template can be put on a job schedule (quarterly, month-end plus five business days) or a workflow trigger.

## Security

- Every read runs as the caller, or in the worker as the run's owner (job run-as), so row-level security and tenancy apply to every query.
- A run records the client it read. It refuses to run while its owner is in support mode on another client, unless the run says it is for that client. In the example reports, a support-mode session silently read the wrong client's records.
- Every lookup a template uses returns the related record's id (`sec.entity_id`), so a value from a related record opens that record's sources. Records are never matched by name.
- **Audience scope.** A report for an outside audience (an LP letter) can be marked so its queries may only reach records related to the subject, checked at save and at run. Otherwise a person who can see every fund could send one LP another LP's positions.
- Restricted values are masked in the preview, the figure ledger and every file, unless the run's owner can read them and the template allows them in output. The assistant is never told them.
- Output files sit in a private `reports` storage bucket under the client, reached by signed links that expire, the way documents are.
- PDFs for outside audiences can be password protected and marked no-copy; every download is logged.

## Formatting and locale

- Number formats from the attribute, overridable per field: scale ($M, $K), decimals, negative style (parentheses, minus, red), percent and basis points, multiples.
- Currency: the reporting currency is a parameter; values in another currency are converted at a named FX rate and date, and the rate used is footnoted automatically.
- Dates and numbers by locale; labels in several languages with the template's text kept per language.
- Automatic as-of and source footers ("Source: administrator NAV, as of 30 September 2026, known 14 October 2026").

## Checking a run: the run linter

The surface acceptance script measures a screen. The run linter measures a report, on every run, and its results are on the Checks tab and stored with the run:

- Text shrunk below the template's minimum, or overflowing a frame with `overflow: 'fail'`.
- A font substituted, or a glyph missing from the font.
- A table split leaving a header alone, or a group split against `keepTogether`.
- An empty page, an empty slide, a continuation slide with fewer than the minimum rows.
- Images below print resolution at their printed size.
- Values not available, overridden, stale or failing data quality.
- Failed tie-outs.
- **Output fidelity**: each output is rendered to images (PDF pages directly; PowerPoint and Word converted with LibreOffice in the worker) and compared with the PDF page by page. A difference above the threshold is listed with the page. This is the only way "pixel perfect" is measured rather than claimed.

Templates also get golden-file tests in CI: a template rendered against seeded records and compared with stored page images.

## The assistant and MCP

- The preview publishes its tabs and is readable off its page (above).
- MCP tools: `list_report_templates`, `get_report_template`, `preview_report` (bound and calculated figures for a record, no files), `run_report`, `list_report_runs`, `get_report_run` (figures, checks, links). Saving a template needs the designer role.
- A narrative section placed in a report is written by the narrative engine with its verification, and its figures are checked against the report's own figure ledger as well.
- Designing with the assistant: "Build a quarterly LP pack for this fund like last year's PDF" proposes a template (bands, queries, bindings) in the draft, which a person reviews in Design. The assistant never publishes a template.
- Every page gets its guide in `app-guide.ts` (`docs/APP_GUIDE.md`); every MCP tool its description.

## Data model

New schema `reporting` (tables reached only through functions, as `docs` and `ops` are):

| Table | Holds |
|---|---|
| `report_themes` | Fonts (as stored files), colors, logos, page masters, slide masters, text styles, imported source files |
| `report_templates` | Code, name, entity type, exposed types, canvas, current draft and published version |
| `report_template_versions` | The definition JSON per version, who saved it, a change note. Append-only |
| `report_runs` | Template version, engine version, subject or population, dates, knowledge instant, certification id, parameters, status, owner, batch id |
| `report_run_members` | For a batch: each record, its status, error, outputs |
| `report_run_values` | The figure ledger: binding key, value, formatted value, source reference or formula and inputs |
| `report_run_overrides` | Value, previous value, who, when, reason |
| `report_run_checks` | Tie-outs, preflight and linter results |
| `report_run_outputs` | Format, storage path, hash, size, page count |
| `report_comments` | Anchored comments on a template or a run |
| `report_distributions` | Recipient, channel, sent at, opened at |

Seeded themes and templates go in `supabase/seed`; schema in migrations (`docs/GUARDRAILS.md`). No template, client or entity is named in code.

## Code layout

| Part | Where |
|---|---|
| Engine: definition types and validation, formulas, bindings, checks, interpreter, layout, typesetter, theme, formats | `packages/graphql/src/lib/report-engine/` (pure, tested). It sits beside the narrative spec, not in a package of its own, because the GraphQL package calls it and it uses the expression library that lives there |
| Formula text | `packages/graphql/src/lib/expression-text.ts`: the one parser, shared with calculated attributes; report formulas turn on dotted names and comparisons |
| Writers | `report-engine/pdf.ts` now; `pptx.ts`, `docx.ts`, `xlsx.ts` in their phases. Node only, imported by path |
| Fonts | `report-engine/fonts-node.ts`: the house theme uses Inter (open licence), the app's own typeface. The browser draws previews with the same bytes, from the static files at `/report-fonts/<slug>.ttf`, which `scripts/copy-report-fonts.mjs` copies from the packages before each build (`font-files.json` names them). The Worker reads them through its ASSETS binding the first time a report needs them; under Node they are read from the packages. For the same reason `scripts/patch-worker-packages.mjs` runs before the web build, and `pdf.ts` loads no built-in PDF font |
| Shipped templates | `report-engine/templates/*.json`: definitions are data; they reach the database as seed records |
| Bind (queries for a subject or a slice of a population) | `packages/graphql/src/lib/report-bind.ts`, calling `data-query-engine` |
| GraphQL | `packages/graphql/src/resolvers/reports.ts`, added to `typeDefs.ts` by hand (it is hand-edited) |
| Jobs | `report.render`, `report.batch` in `job-types.ts` and the worker |
| Preview canvas and designer | `apps/web/components/reports/` (`ReportCanvas`, `ReportDesigner`, `FormulaBar`, `ChecksPanel`) |
| Pages | `apps/web/app/reports/` and the record page's Reports tab |
| MCP tools | `packages/mcp-server/src/tools/report-tools.ts` |

## Phases

| Phase | Delivers | Done when |
|---|---|---|
| 0. Spikes (2 weeks) | Layout engine versus Chromium on three real client reports; fontkit measurement matching PowerPoint and Word line breaks; `pptxgenjs` and `docx` fixed-position fidelity; LibreOffice comparison in the worker | A written decision on the layout engine, with page-image diffs. **Partly done** ([REPORT_BUILDER_SPIKE.md](REPORT_BUILDER_SPIKE.md)). Done so far:<br>- The engine decision.<br>- Fixed-position fidelity.<br>- Three example templates run on hosted data: an IC deck for 12 deals, an investor report, and a schedule of investments, with every figure bound and an interactive preview.<br>- Calibration checked on reports it wasn't fitted to.<br><br>Still open: client fonts and font embedding, native tables and charts, Excel, Office for Mac, writing on a Linux worker, inline fields one by one, and formula editing in the preview |
| 1. Document to PDF, interactive | The shared layer dashboards also use: definition, bind with nested repeats, bindings, the formula graph, checks. Then document layout with flowing tables and page masters, the PDF writer, a preview with right-click, a formula bar for designers and drill-down, and single runs stored with the figure ledger | A real quarterly fund report previews against any fund, every value answers right-click, and the PDF matches the preview |
| 1b. Dashboards on the shared layer | Dashboards as surfaces built from the same queries, bindings and formulas, with scrolling sections, filters, sorting and drill; "Make a report from this dashboard" with its "Left out or changed" list; existing HTML dashboards rebuilt one at a time | A dashboard's every value answers right-click, and a report made from it shows the same figures |
| 2. Decks | Slide canvas, continuation slides, slide master import, native charts, PowerPoint writer | "Three slides per deal" and a position table over continuation slides, matching the PDF |
| 3. Population runs | Batch job, slices, books, zips, per-record retry, certification and preflight gating | A pack for every fund in a population, with perf cases and no hosted database strain |
| 4. Workbooks | Workbook canvas, Excel writer with live formulas, `=TAP` option, sheet-per-row repeats | An Excel backing book whose formulas recalculate in Excel to the same figures |
| 5. Word | Fixed and flow writers, letterhead import | A Word file matching the PDF (fixed) and one a person can edit (flow) |
| 6. Review and distribution | Statuses, workflow steps, section sign-off, portal, email, bursting, watermarks, schedules | An LP statement run sent to each investor through the portal, approved first |
| 7. Comparisons and overrides | Run-to-run compare and redline, overrides with audit, rounding to totals | Changes since last quarter shown on the page |

### Phase 1 progress

Branch `report-builder-phase1`, 2026-11-30. Phase 1 is built and running against the hosted database.

| Part | Where | State |
|---|---|---|
| Engine: definitions as data, validation, formulas through the shared parser and the expression library, bindings, checks, conditions, repeats with per-row queries, document layout, PDF | `packages/graphql/src/lib/report-engine/` | Done; 16 tests |
| One formula parser for calculated attributes and reports | `packages/graphql/src/lib/expression-text.ts` | Done; the web editor's tests pass unchanged |
| Bind on the server as the caller, through `report_grid`, with exact As Of and knowledge instants | `packages/graphql/src/lib/report-bind.ts` | Done. Per-row queries run once per parent row, six at a time; one batched read for all rows is Phase 3 |
| Tables, row security, `report.design`, the private `reports` bucket, `publish_report_template` | `supabase/migrations/20261130170000_report_builder.sql` | Applied to hosted 2026-11-30 and recorded in the migration history |
| The shipped template as seed, written from the JSON with a drift test | `supabase/seed/report_templates.sql`, `report-engine/template-seed.ts` | Applied; hosted is at version 3, the same definition as the repo |
| Preview and run, laid out on the server (fonts and pdfkit stay out of the Workers schema) | `apps/web/app/api/reports/route.ts`, `packages/graphql/src/lib/report-service.ts` | Done |
| Templates, drafts, publishing, runs, file links | GraphQL `reportTemplates`, `reportTemplate`, `reportRuns`, `reportRunFileUrl`, `saveReportDraft`, `discardReportDraft`, `publishReportTemplate` | Done |
| The Reports area: tree of type and template, record picker, Preview, Data, Checks and Runs tabs; URL holds template, record and tab | `apps/web/app/reports/page.tsx`, `components/reports/` | Done |
| Right-click on every figure opens the app's own sources panel; designers click a figure to edit its formula, preview, save a draft and publish | `ReportCanvas.tsx`, `ReportWorkspace.tsx` | Done |
| The record page's tab, renamed Reports, lists report templates beside dashboards and narratives | `components/reporting/EntityReports.tsx` | Done |
| Page guide, published tabs, readable off the page, eval case, perf case | `app-guide.ts`, `report-tabs.ts`, `surface-tools.ts`, `surface-routing-cases.ts`, `scripts/perf/cases.ts` | Done |

What was checked live, on the branch's dev server, signed in:
- A preview, a right-click on a worked-out figure, a formula edit previewed and discarded, a run kept with its 25 figures, and the PDF downloaded from its signed link.
- The template published twice through the app (versions 2 and 3).
- The acceptance script on every tab at 1440x900 and 1920x1080. The script now also checks figures drawn as SVG text on report pages (`svg[data-figures]`).

Every layout check passes. "The tab shows data" fails on Preview, Checks and Runs, for a reason in the data: the pane was in support mode on Harbor Lite, whose funds carry no market values or NAV statements, so the report prints n/a and quiet lines there. The figures themselves were checked against real data off-screen: for Halyard Senior Credit Fund II, every figure matches the example template and all three statements tie. Re-run the acceptance script on a BILL_MCMahON fund when the pane is not in support mode.

Not done in Phase 1:
- `npm run eval:surfaces` needs an eval token, so the new case has not been run.
- The perf case is measured (about 175 buffers, 30 ms), but not in the baseline: recording one case rewrites the whole file's dates. It goes in at the next full re-record.

### The visual designer (Design tab)

Built 2026-11-30 on branch `report-designer`, after the user asked for visual designers with drag and drop, expression builders, a font designer, table builders and chart builders. The order agreed: the document designer first, then decks (PowerPoint), then workbooks (Excel). See decisions 9 to 11.

| Part | Where | What it does |
|---|---|---|
| Design tab | `apps/web/components/reports/ReportDesigner.tsx` | Outline and Fields on the left, the page as it prints in the middle (laid out on the server ~450 ms after each change, fit to the width), the selected block's properties on the right (can be hidden). Undo and redo. The selected block or setting is `band` in the URL |
| Outline | `designer/OutlinePanel.tsx` | Template settings (Page and theme, Header and footer, Named formulas, Checks) and the bands as a tree. Drag a band to move it, into "Only when" and "For each row" too; drag a block from Insert, or click it to add it after the selection |
| Fields | `designer/FieldsPanel.tsx` | "In this report": every field the queries read, named formulas, parameters, the run's values. "From the entity tree": the relationship graph from the template's type; a field no query reads is added to the query with that path, or a new one, with lookups for later hops (`addTreeField`) |
| Drops | `ReportDesigner.tsx` | A field dropped on a block: a table gets a column, a chart a series or step, cards a card, text a `{{ field }}`. Between blocks: a figure card. On a formula, text or list: put there |
| Expression builder | `designer/ExpressionBuilder.tsx` | Fields and functions (report totals, logic, and the expression library's row functions) inserted at the caret, operators, live parse check, and "Try it for this record", which works the formula out with the report's own evaluator on the server (`probes` on the preview request) |
| Table builder | `designer/TableBuilder.tsx` | Columns (reorder by drag, widths by dragging dividers in a strip, fit to page), rows (query, filter, sort, limit, empty text), groups, subtotals and total |
| Chart builder | `designer/ChartBuilder.tsx`, `report-engine/chart-layout.ts` | Column, bar, line and waterfall; series grouped or stacked, colours, top n with the rest folded, value labels, axis format, height. Drawn in points; every bar, point and value label is bound; axis labels answer right-click with how the scale is chosen |
| Theme and font designer | `designer/ThemeDesigner.tsx`, `report-engine/theme.ts`, `fonts.ts` | The report font, each text style (font, weight, size, line height, colour), the palette and series colours, page size and margins. Stored as `theme` in the definition; never below 9pt |
| Fonts | `report-engine/fonts.ts`, `fonts-node.ts`, `font-files.json`, `/report-fonts/<slug>.ttf` | Inter, Source Serif 4 and IBM Plex Mono (OFL), shipped as npm packages. The typesetter and the PDF writer load every family; the preview draws with the same files |
| Edits as data | `report-engine/edit.ts` | Insert, move, duplicate and remove bands by pointer; new blocks that lay out against the template's queries; the outline; field and function lists. 11 tests added with the chart and theme tests (27 in the engine) |
| Assistant | `report-tabs.ts` | A Design tab story (blocks, charts, queries, named formulas, checks, page, theme) from the same tab builder, read off the page too; eval case "report design" |

Acceptance, 2026-11-30, on Halyard Senior Credit Fund II, signed in, at 1440x900 and 1920x1080, with each rail open (fonts and styles, colours, page, header and footer, named formulas, checks, the three table builder tabs, cards, the three chart builder tabs, fields): every line passes except "Charts drawn at their shown size", which flags the report pages themselves. A page is a drawing in points shown zoomed (fit to width in Design, 100% = 1.33 px a point in Preview), so it never matches 1:1; Preview fails the same line. The script needs an exception for `svg[data-figures]` pages, or the line stays as a known failure.

Not done yet: client font upload (needs `report_themes`), dragging frames at exact positions (that is the deck canvas, next), and saving a template from the designer was not tried against hosted (Save draft and Publish are the Phase 1 mutations, unchanged).

### Phase 2: decks (PowerPoint)

Built 2026-11-30 on the same branch, after the designer.

| Part | Where | What it does |
|---|---|---|
| Slides and frames as data | `definition.ts` (`SlideDef`, `FrameDef`, `SLIDE_SIZES`, `SLIDE_MASTERS`) | `canvas: 'deck'`: the body is slides (in "Only when" and "For each row" too); a slide has a layout (content, title, section, blank), a title, and frames, each a block at x, y, w, h in points with an overflow rule (shrink, continue, fail). Validation refuses a slide in a document, a block loose in a deck, and a frame off the slide |
| Interpreter | `interpret.ts` | A frame's block is built by the same code as a document's (a switchable sink), so it binds and right-clicks the same way |
| Deck layout | `deck-layout.ts` | Masters, frames at their positions, text shrinking to fit (never below 9pt, overflows counted), a slide's first continuing table onto copies titled "(continued)" with group headers kept with their rows, charts drawn at the frame's size and listed on the page for native writers, footer and slide number. `deckTheme` is the house theme at slide sizes |
| PowerPoint writer | `pptx.ts` (pptxgenjs, jszip) | Editable text boxes with our line breaks and PowerPoint's wrapping off, shapes at exact positions, kerning off, and native charts with their data: columns and bars (grouped or stacked), lines, and waterfalls as a stacked column on an invisible base. Number formats from the report's formats (`officeNumberFormat`); zero segments print nothing |
| Office-width fonts | `fonts.ts` (`officeName`), Carlito and Arimo | Open-licence families with exactly Calibri's and Arial's widths. A deck in Carlito is written as Calibri, so any PowerPoint draws it with our line breaks. The shipped IC deck uses Carlito |
| Runs | `report-service.ts`, `resolvers/report-templates.ts` | A deck run writes the PDF and the PowerPoint (loaded lazily) and keeps both: the PowerPoint beside the PDF, listed in `layout_events.outputs` at insert (the run's update grant does not cover that column). `ReportRun.formats`, `reportRunFileUrl(runId, format)` |
| New template | `createReportTemplate`, `starters.ts`, `components/reports/NewTemplate.tsx` | From a blank document or deck or a copy of a shipped example, for the caller's client, under the existing row security; it opens on the Design tab |
| Shipped IC deck | `templates/IC_DECK.json`, in the seed | Eight slides on a deal: title, summary, thesis and returns, risks (continues), the borrower's financials (a native chart), structure and covenants, our position (two native charts and cards), approvals and open items with a funding check |
| Designer for decks | `ReportCanvas.tsx`, `ReportDesigner.tsx`, `designer/Properties.tsx`, `OutlinePanel.tsx`, `ThemeDesigner.tsx` | Insert offers slides and blocks; a block dropped on a slide gets a new frame where it drops; a field dropped on a frame goes into its block. Select a frame to drag it or its eight handles (snapped to 4pt, position shown while dragging). The rail sets a frame's place, size, overflow and order, then its block's builder; a slide's title and layout; the slide size; the footer |
| Tests | `report-engine.test.ts` | 35 in the engine, 8 of them on decks: validation, frame positions, continuation, minimum sizes and bindings, native chart list, a .pptx with one slide per page, three charts and no kerning, Office number formats, frame edits |

Checked 2026-11-30:
- PowerPoint 16 opened the written deck through COM: 8 slides at 960 × 540 pt, three native charts, text in Calibri, every line where the layout broke it. Exported slides were compared with the layout by eye.
- The IC deck was previewed on hosted for Project Halyard as an unsaved edit: every query read rows; nothing overflowed. The funding check is off by $36.0M, which is the data, not the check.
- With the user's go-ahead, "Investment Committee deck" (INVESTMENT_COMMITTEE_DECK, v1) was made through New template in the client the pane was in (support mode). In the browser: a frame resized and moved by its handles and body (to 128, 232, 384 × 232 pt), a waterfall dropped onto a slide at a point, and a field dropped into a cards frame. None of these edits were saved.
- Acceptance at 1440x900 and 1920x1080 on every Design state, Data and Checks: all pass but "Charts drawn at their shown size", the report pages themselves (see above). Preview is over three screens because it is the whole deck.

- With the user's go-ahead, a deck run on hosted for Project Halyard (run bbbf6307, 2026-11-30): 8 slides, 379 figures, kept as PDF (37.8 KB) and PowerPoint (60.5 KB), both listed in the run's formats. Both signed links returned their files. The PowerPoint, opened in PowerPoint 16, had 8 slides, 3 native charts and the deal's real figures. The funding check is off by $36.0M (funding planned is $90.0M against a hold of $126.0M), which is the deal's data.

Native charts are drawn by PowerPoint, so they match the PDF in data and colours, not to the point. `nativeCharts: false` writes them drawn instead. Charts native in PowerPoint are drawn by PowerPoint, so they match the PDF in data and colours, not to the point; `nativeCharts: false` writes them drawn instead.

**Before this branch merges to master.** Master's Worker fix (c8f6d60) was merged in on 2026-12-01.
- All fifteen font files were packed into code (3.1 MB). Dec 15 they moved out to static files (`scripts/copy-report-fonts.mjs`, `/report-fonts/<slug>.ttf`): the Worker compiles its whole script on every cold start, and only report layout used them. `fonts-node.ts` loads a file only on first use.
- The service loads only the families a template's theme uses (`familiesFor`), so a report in the house font parses three files.
- `pdf.ts` keeps the fix's `font: null`.
- Still to do: run the PDF, deck and workbook writers once in a local Worker, because pptxgenjs, jszip and exceljs have not run in one.
- Still to do: retest a signed-in preview on the live site. It returned Cloudflare 1102 (CPU or memory) on master even with only Inter, so the cause is not the number of fonts; retest after the plan upgrade.

### Phase 4: workbooks (Excel)

Built 2026-11-30 on the same branch, after decks.

| Part | Where | What it does |
|---|---|---|
| Sheets as data | `definition.ts` (`SheetDef`, `SHEET_BLOCKS`, `tap`) | `canvas: 'workbook'`: the body is sheets (in "Only when" and "For each row" too, so a sheet per row). A sheet's blocks go down it in order: headings, text, figure cards, tables, statements and checks. Charts are refused on a sheet, because they are not written to Excel yet. Sheet names are checked against Excel's rules |
| Interpreter | `interpret.ts` | A sheet's blocks are built by the same code as a document's, into the sheet's own list |
| Cell model | `workbook-model.ts` | Each block as cells. Every cell keeps its raw value (dollars, a ratio, a date) and the Excel number format of its report format. Text and headings span the sheet's width; long cells wrap. The first table's header row is frozen, and a table without groups gets a filter. Sheet names are made legal and unique (a sheet per row) |
| Live formulas | `excel-formula.ts` | Report formulas become Excel formulas where Excel can work them out from the sheet. A column worked out from other columns of its row becomes `=(B5-C5)`. A total over a column becomes `SUBTOTAL(9,…)`, which skips the subtotals between groups. A total of totals becomes `SUBTOTAL(9,B…)-SUBTOTAL(9,C…)`, and a weighted average `SUMPRODUCT/SUM`. Anything that reads outside the sheet (a named formula, a record's value) stays a value. Every formula keeps the report's figure as its cached result |
| =TAP | `tap` on the definition, ticked under Workbook and theme | Figures read from records are written as `TAPESTRAI.TAP(attribute, record, 'Live settings'!$B$4)`, so the add-in refreshes them; the add-in writes them again as `=TAP(...)` when the workbook opens with its pane |
| Following the record | `followRecord` on the definition (JSON only for now), `workbook-follow.ts` | With `tap`, each figure from a query row is written as `TAPESTRAI.ROWFIELD(query, field, n, Record, As of, Template id)` over the Record cell on Live settings, cards and text as formulas over `TAPESTRAI.ALLROWS` (the add-in writes them as `=TAPROW`, `=TAPROWS`, `=TAPCOUNT` once the workbook opens with its pane), and each plain table keeps room for `reserve` rows (or its query's `limit`, else 10), blank past the record's last. Kept rows are `spare`: the PDF leaves them out. A table with groups, subtotals, its own `where` or `limit`, or another order than its query keeps the run's records with a note. See docs/EXCEL_ADDIN.md, "Tables that follow a record" |
| Excel writer | `xlsx.ts` (exceljs, MIT; loaded lazily) | Values, formulas with results, number formats, the theme's fonts under their Office names, header and group fills, total rules, merges, frozen rows, filters, tab colours, landscape fit-to-width print setup |
| PDF and preview | `workbook-layout.ts` | Each sheet's print area as landscape pages, columns fitted to the width, continuing with "(continued)". Every figure is bound and answers right-click |
| Runs | `report-service.ts`, `resolvers/report-templates.ts` | A workbook run keeps the PDF and the .xlsx (`formats: ['pdf','xlsx']`), with the count of formula and =TAP cells in its layout events |
| Designer | `ReportDesigner.tsx`, `designer/Properties.tsx`, `ThemeDesigner.tsx`, `OutlinePanel.tsx` | Insert offers Sheet and the sheet's blocks. A sheet is a container in the outline, so blocks drag into and between sheets; a block dropped on a sheet's own row goes to its end. A sheet's rail sets its name, frozen header and tab colour. Workbook and theme holds the =TAP switch |
| Shipped example | `templates/FUND_BACKING_BOOK.json`, in the seed; New template offers Blank workbook and Copy of Fund backing book | Six sheets on a fund: Summary (cards and the three statement checks), Statements, Holdings by industry (subtotals), Commitments, Partners' capital, and Activity, with live totals |
| Shipped example on a company | `templates/COMPANY_TEAR_SHEET.json`, in the seed; New template offers Copy of Company tear sheet (record type Issuer) | With =TAP on, so record figures refresh through the add-in and the formulas over them follow. Three sheets on a portfolio company: Tear sheet (one printed page: profile, credit figures and covenant cushions as cards, company and deal with a revenue and EBITDA by quarter chart beside it, facilities and our hold), Financials (eight quarters with gross profit, EBITDA and margin as live formulas over the row, and covenant tests from the first tested quarter with live cushions), and Positions (our positions by security and fund, with subtotals). It reads up and down the tree from the company: deals over `DEAL_ISSUER`, their tranches and sponsor, statements over `STATEMENT_ISSUER` up to As Of, and positions over `SECURITY_ISSUER` then `POSITION_SECURITY` |
| Tests | `report-engine.test.ts` | 40 in the engine, 5 on workbooks: validation, a sheet per row, raw values and formats, live formulas for columns, subtotals and totals, =TAP, pages with bound figures, and an .xlsx read back with its formula and cached result |

Checked 2026-11-30:
- Excel 16 opened a test workbook (24 positions, three groups, five columns, two of them worked out). After a full recalculation, all 60 formula cells came to exactly the report's figures, with no errors, the formats shown as printed and the header row frozen.
- With the user's go-ahead, "Fund backing book" (FUND_BACKING_BOOK, v1) was made through New template and run once for Halyard Senior Credit Fund II (run 25f96ef4): 8 pages, 454 figures, PDF (36.9 KB) and Excel (15.1 KB). Both links returned their files.
- Excel opened that run's file with its six sheets. All 12 formulas (Holdings' nine industry subtotals and its total, and the Commitments and Activity totals) recalculated to the same figures, with no errors; the Holdings total shows $429,430,000. Partners' capital is empty because the fund has no capital accounts on file, so its caption's quarter prints n/a.
- In the designer, a Heading clicked in Insert landed in the Holdings sheet after its table, and a Sheet landed after Holdings. Both were undone and discarded.
- Acceptance at 1440x900 and 1920x1080 on Design (a sheet, workbook settings, footer, the table builder, a statement), Preview, Data, Checks and Runs: all pass but "Charts drawn at their shown size", the pages themselves. Preview is over three screens because it is every sheet.

Company tear sheet, 2026-12-06: rendered from Halyard Systems' records at As Of 30 November 2026 (read from the hosted project's golden values; the template is not yet seeded there). Tear sheet on one page, 3 pages in all, both checks tie, 52 formulas. With the cached results removed, LibreOffice worked out all 52 to the report's figures. The render turned up a blank "(continued)" page when a sheet's last table filled its page exactly; a blank row no longer starts a page (`workbook-layout.ts`).

Excel charts, 2026-12-06: a sheet takes column, bar and line charts (not waterfalls). exceljs does not write charts, so `xlsx-charts.ts` adds them to the file it writes as native DrawingML charts, anchored over the chart's cells, with the categories and values the report worked out as literals (the chart opens as it prints and stays editable; it does not re-read the sheet's cells). A chart goes under the block above it, or with "Beside the block above" (`beside`) to its right over its rows when the sheet has room; the block's caption then keeps to its own columns. The PDF draws the same chart in the same cells with `drawChart`, every mark bound.

Live workbooks, 2026-12-07: after every sheet is built, `workbook-live.ts` writes each worked-out figure that is still a value (a card, a statement line, a table cell such as a share of a named total) as an Excel formula over the cells that hold its inputs, on any sheet, but only when that formula over those cells' values gives the printed figure. A chart that reads a table's rows points its categories and series at that table's cells. With =TAP (on by default for a new workbook), each TAP call's third argument is the As of cell itself, `'Live settings'!$B$4` (a sheet left out of the PDF), so changing one cell rolls the workbook and a reader can follow the reference. In the file the call is stored as `_xldudf_TAPESTRAI_TAP(...)`, the name Excel itself saves an add-in function under. If Excel still read the cells before the add-in loaded (they show #NAME? or `=@TAPESTRAI.TAP`), opening the add-in's pane or clicking Refresh TAP formulas writes each such cell again as `=TAP(...)`, which is what typing into it did. A field printed as words or a quarter is not tapped, since =TAP would bring back its raw code or date. The company tear sheet has every number as a formula: 173 =TAP cells and 91 Excel formulas for Halyard Systems; LibreOffice recalculated all 91 (with =TAP off) to the report's figures.

Not done: waterfalls on a sheet, rows that grow when records are added after the run, text and headings that quote a figure or the As Of date, a sheet laid out cell by cell from a client's own .xlsx (the import in "Starting from a client's own files"), and named ranges between sheets. A formula reading another sheet stays a value.

Each phase meets the house checklists before it is finished: tabs published and readable, guides written, acceptance run at 1440x900 and 1920x1080, `npm run guard`, `npm run perf -- --pending` for any database change.

## Things not in the request that the plan includes

Listed so they can be cut deliberately rather than missed:

1. Run reproducibility: template version, engine version, knowledge instant and a figure ledger kept with every run.
2. Certification gating, and reading at the certified instant.
3. Data quality and staleness preflight before a run is final.
4. Tie-outs between figures on different pages, shown on the page.
5. Rounding that foots to the printed total.
6. Template versioning, drafts and a change history.
7. Review, section sign-off and approval through workflows.
8. Distribution, bursting by recipient, watermarking, schedules and triggers.
9. Audience scope so an outside report cannot reach unrelated records.
10. Restricted value masking in every output.
11. Client file import: PowerPoint masters, Word letterheads, Excel models, fonts.
12. Fonts stored with the theme, and substitutions reported.
13. Table of contents, page references, footnotes, carried-forward subtotals, orphans and widows.
14. Currency conversion with the rate footnoted, locale formats, multi-language labels.
15. Native, editable charts in PowerPoint and Excel.
16. Live Excel through cached formulas and `=TAP`.
17. Accessibility (tagged PDF, alt text) and PDF/A for archiving.
18. A run linter and image comparison that measure pixel fidelity.
19. Golden-file template tests in CI.
20. Combined books with bookmarks, and zips for batches.
21. Run-to-run comparison and redlines.
22. Comments anchored to values.
23. Assistant reading, running and drafting reports over MCP.
24. Batch reads in slices, with perf cases, so a population run does not strain the hosted database.

## Decisions

Decided 2026-11-30.

| # | Question | Decision |
|---|---|---|
| 1 | Word: fixed layout, flow, or both | **Both, chosen per template; fixed first.** Fixed matches the PDF and is proven by the spike. Flow follows for documents people rewrite, such as IC memos |
| 2 | Overrides in a run | **In the run only, with a reason.** An override is marked on the page and kept in the run's audit trail. It never changes the source data |
| 3 | Excel | **Values with real Excel formulas between them; `=TAP` is optional per template.** The file works anywhere; a template that asks for it stays live through the add-in |
| 4 | Dashboards | **Dashboards stay, and become first-class.** See "Dashboards and reports" below |
| 5 | Where it lives | **A top-level Reports area, plus each record's Reports tab.** The area is a tree of entity type > template, with Design, Data, Preview, Checks and Runs tabs. The record tab previews and runs that record's templates |
| 6 | Libraries | **Open source (MIT), revisited only on a specific gap** that cannot be closed, such as native charts or Excel-identical formulas |
| 7 | Outside distribution | **Internal first.** The first release covers preview, runs, approval and download inside the platform. The portal, email and per-investor bursting come in Phase 6 |
| 8 | Who edits formulas in the preview | **Template designers only.** Everyone sees every formula on right-click; an edit changes the draft template |
| 9 | Order of the designers and formats (2026-11-30) | **The document designer first, then decks (PowerPoint), then workbooks (Excel).** The designer edits the definition as data, so decks and workbooks reuse its fields, expression builder, table and chart builders and theme |
| 10 | Fonts in the first designer (2026-11-30) | **Styles on shipped open-licence fonts**: Inter, Source Serif 4 and IBM Plex Mono. A client's own font files come later, stored with a theme |
| 11 | Chart types in the first chart builder (2026-11-30) | **Bars and columns (grouped or stacked), lines over time, and waterfalls.** Donuts were left out |
| 12 | Fonts in PowerPoint (2026-11-30, while building decks) | **Ship Carlito and Arimo, which have Calibri's and Arial's widths, and write the Office name into the file**, so a deck breaks its lines the same way in any PowerPoint without embedding fonts. Found when PowerPoint without Inter drew another font. Inter and the others still work; PowerPoint substitutes them where they are not installed |

### Dashboards and reports

Dashboards are interactive. They answer right-click, scroll past any page, and have sections and behaviours that a page does not allow: filters, sorting, expanding a row, drilling into a total. A report is fixed pages. The two share everything except layout:

| Shared by both | Dashboard only | Report only |
|---|---|---|
| Queries (DataQuerySpec from the subject, along the tree) | Scrolling sections and panels that grow with their content | Pages, slides and sheets at exact positions |
| Bindings: every value opens its sources, every worked-out figure its formula | Filters, sorting, expand and drill, chosen live by the viewer | Pagination: continued tables, repeats per row, page masters |
| One formula language (the expression library) and its dependency graph | Live reads at the viewer's As Of and Knowledge dates | Runs kept with their figure ledger, approvals and distribution |
| Named formulas, checks and tie-outs | Responsive layout at any window width | Word, PowerPoint, Excel and PDF |
| The right-click inspector, and publishing every tab to the assistant | | |

**A dashboard is a starting point for a report.** "Make a report from this dashboard" copies its queries, named formulas, checks and blocks into a new draft template, and the designer lays them on pages. Anything with no meaning on paper goes into a "Left out or changed" list with the draft, never dropped quietly: a live filter becomes a parameter, an expandable row becomes a repeat or a detail table, and a scrolling list becomes a paginated table.

**What this changes in the build.** Today's HTML dashboards run in a sandboxed frame, so their values cannot answer right-click. Dashboards therefore move onto the same host-rendered blocks as reports, as surfaces that follow the surface rules (tabs published, every value bound, acceptance measured). Existing HTML dashboards keep working until each is rebuilt, and none is removed without being rebuilt. The shared layer is built once, in Phase 1, so dashboards and reports never get separate binding or formula code (`docs/GUARDRAILS.md`, one interpreter per concept). Dashboards on it are their own phase (1b).
