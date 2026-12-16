# Financial packages and compliance certificates

A borrower sends its quarter as a package: statements, a reconciliation of adjusted EBITDA, a cash flow, a debt schedule, an outlook. With it comes a compliance certificate. No two borrowers lay these out the same way. Lines run down the side or across the top, figures come in thousands or millions, and columns mix quarters, year to date, last twelve months, budget, forecast and variance. The same figure goes by many names.

The reader in `packages/graphql/src/lib/financial-package/` reads any of them the same way. Nothing in it names a borrower, a layout or a page. The Borrower financials workflow uses it ([WORKFLOWS.md](WORKFLOWS.md#borrower-financials)), and so can the assistant.

## Where the tables come from

| File | Read by |
|---|---|
| A PDF with a text layer | `page-lines.ts` and `page-tables.ts`, on the server. Nothing leaves it |
| A scan, a picture, a Word file | The tables the outside reader stored with the file (LlamaParse, Azure) |
| A spreadsheet, a CSV | Its sheets as stored |

**Lines.** Two runs of text share a line when their boxes overlap by half the smaller height, so a label and its figures stay together even when one is set a point higher. A short raised run in smaller type (1, 2, A, *) is a footnote mark. It is kept apart from the words.

**Tables.** No table is found by its title. A table is a run of lines whose figures line up in the same columns. Its headings are the lines just above whose words sit over those columns. Its title and context are the short lines above them, and its notes are the numbered lines below. A heading line between figure lines ("Assets", "Operating activities") is a section of the table. A second row of column headings starts a table of its own. Two tables printed side by side (assets on the left, liabilities on the right) are cut apart at the last label before the next run of figures. A label that wraps onto a second line ("Prepaid expenses and other current" above "assets") is joined to its row. A line repeated at the same place on most pages, such as a running head or page number, is left out of every table. Every figure keeps its box on the page.

The fund 10-Q reader (`import-intake/financial-report.ts`) reads only a fund's report: one with a schedule of investments, or net assets. Any other report goes to the readers above, so its columns are not taken for a fund's.

## Statements

`statement-reading.ts` turns tables into one statement per quarter end and basis.

**Columns** (`periods.ts`). Each heading is read for the date it ends on, how many months it covers, and whether it is actual, budget or forecast, or a change between other columns. It reads forms such as "Q3 2026", "3Q26", "Q3'26", "Sep 30, 2026", "9/30/2026", "Three months ended September 30" above "2026", "YTD 2026", "Nine months ended", "LTM", "TTM", "FY 2026E", "Q4 2026F", "Budget", "Fav / (unfav)" and "% chg". A budget or forecast column with no date of its own covers the period of the dated column beside it. A table with one row per period, whether from a period end column or with periods as its row labels, is turned so its periods run across the top. A two-digit year is read as this century ("9/30/26"), and a quarter can be written out ("Third quarter 2026"). A table or sheet named as a budget, plan, forecast or outlook is read as that basis even where its columns carry only dates, so a forecast sheet never loads as reported quarters.

| Column | Used for |
|---|---|
| A quarter, or balances at a quarter end | A statement for that quarter and basis |
| A date and no span, in an income or cash flow table, or a period end column | The quarter to that date, reported for review (`period_assumed`) |
| Year to date, last twelve months, a full year | A check: the sum of its quarters (or, for a balance, the balance at its end) |
| A change, a variance, a month | Nothing |

**Units.** A figure is multiplied out by the table's scale ("USD in thousands", "($ in millions)", "$000s"), taken from the words nearest above it or the page's title lines. Percents, multiples, days and counts are left as they are. A deduction printed in brackets under a "Less:" label is the line itself. On an income statement, a cost line printed in brackets in every column ("Cost of goods sold (11,418)") is read as a positive cost, because every statement on file keeps costs positive and EBITDA subtracts them; results such as a loss or "Income before taxes" keep their sign, and the reading says which lines it turned. A line flipped on the extraction map is flipped after this, so a real credit can be kept negative. A table with no scale is read as printed, and that is reported.

**Lines.** A label is matched with its number, footnote marks, sign words ("plus", "Less:"), references ("(lines 1 + 2)", "(clause (v))") and trailing dates and pricing taken off. It is matched to a field of the statement record in this order:

| How | When | Reported as |
|---|---|---|
| name | The field's own name or code, or the same words | Nothing |
| alias | A stored alias of the field (`attribute_aliases`) | `known_alias`, for information |
| synonym | The label and the field fall in the same group of finance wording (`vocabulary.ts`: net sales and revenue, cost of sales and cost of revenue, capex and capital expenditures) | `renamed`: confirm, and keep the label as an alias |
| similar | Nearly the same words | `renamed` |
| none | No field holds it | `not_in_model`: a figure the data model has no place for |

Lines reported `renamed` or `not_in_model` on a file read for a borrower are queued on Import maps under New fields for a reviewer ([NEW_FIELDS.md](NEW_FIELDS.md)).

Words are matched in any order and without filler ("expense", "net", "outstanding"), so "Sales, net" is net sales and "Selling and marketing expense" is selling and marketing. A movement in a balance ("(Increase) decrease in trade receivables", "Change in accounts receivable") matches that balance's movement, never the balance, and an opening balance ("Cash at beginning of period") never matches the closing one. A label never matches a field without a word that changes what the figure is: "Adjusted EBITDA" is not EBITDA, and "LTM revenue" is not revenue (`QUALIFIERS`). Units must agree, so a percent never matches an amount. Among fields of the same name, the one on the table's own statement wins: net income on a cash flow statement is the cash flow's. When two fields fit nearly as well, the line is reported as `ambiguous`.

**What is loaded.** Every line that matches a field is loaded, the lines the platform calculates (gross profit, EBITDA, net debt) included, as the borrower reported them. A calculated line is also checked against the platform's own formula on the file's figures (`calculation_differs`). The calculation is the value in use whenever it works out, and the reported figure is kept beside it, with its source and received date, for the record and for comparison: the record's Calculation tab lists it under Also reported. When the calculation has no result (its inputs are missing), the reported figure is the value. The database readers (`golden_numeric`, `golden_literal`) and the record screen (`on-read-values.ts`) apply the same rule. When the same figure for the same quarter is printed rounded on one page ("$46.2 million") and in full on another (46,197), the finer one is kept and no conflict is reported. A running total such as retained earnings is not checked, because a file never holds every quarter since the first. A line printed two ways for the same quarter is a `conflict`. Each figure may differ from another by half its printed step from rounding alone: a whole figure in thousands is good to 500, and 51.5 in millions to 50,000.

## Against the statements on file

Every figure a file holds is loaded, whether it matches what is stored or not. Once the borrower is known, `on-file.ts` sets each quarter read against the borrower's statement for that quarter and basis, so the person who approves the load sees what it will do:

| What the file prints | When it loads | Reported as |
|---|---|---|
| The figure the statement holds | It is received again, so its received date is refreshed (`golden_master.value_receipts`); no new value row | `matches_file` |
| The stored figure rounded (66,782 in thousands for $66,781,731.84) | The rounded figure takes the exact one's place; the exact one stays in the record's history | `rounded_on_file`, with examples |
| A figure further from the stored one than its rounding | The file's figure, as provided; the earlier one stays in history | `restated`, with both figures |
| A figure for a field the statement does not hold yet | The file's figure | Counted as new |
| The quarter dated a day or two from the stored date, in the same month (December 31 against December 30) | Onto the same statement, with the file's date | `period_end_on_file` |

Nothing is taken out of the load or changed. A file that only repeats the quarters on file still goes through the import, so each figure it holds is received again.

**The borrower.** Before the borrower is known, the names the document repeats (its cover, running heads and captions) are offered for the issuer search. A cover that sets a name in spaced-out letters ("C O R M O R A N T  S U P P L Y") is read as the name. A file whose pages never name the borrower, as most spreadsheets do not, is searched by the name its file name gives ("Cormorant_Supply_3Q26_Financial_Data.xlsx" is Cormorant Supply). A workbook is read sheet by sheet from the stored file, not only the sheet the upload mapped.

## Extraction maps

Every package or data workbook is read through an extraction map (`extraction-map.ts`, stored in `entity_instances.extraction_maps`, migration `20270190100000_financial_extraction_maps.sql`). The reader above still makes every choice; the map keeps them, so a person can see how a file is read and change it once for every later file of the layout.

| Part | What it is |
|---|---|
| Fingerprint | The layout: each table's title and each line's label with dates and figures taken out (`shapeText`). Next quarter's file of the same layout has the same fingerprint |
| Rules | A person's overrides, applied before the reader's own choices: a table skipped, read as another statement or at another scale; a column (known by its place in its table) read as another basis or used otherwise; a line sent to another field, left out on purpose, or its sign flipped |
| Last reading | The map as it was last applied to a file: tables, columns, lines (field, how matched, confidence, overridden) and each loaded figure's path from its page and box to its field and statement. The Import maps page draws it without reading the file again |

**Choosing the map.** `read_financial_package` takes the map named (`extractionMap`), or the most alike layout at 60% of keys shared or more (`SAME_LAYOUT`), the borrower's own maps first when they are as alike. Once the borrower is known, a layout no map reads gets a map of its own with no overrides, named for the borrower and the file. The file is stamped with the map and version that read it (`import_instances.extraction_map_id`, `extraction_map_version`). A line a map sends to a field matches by `map`; a line it leaves out is not reported as missing a field.

**Versions.** A change to the rules, the name or the fingerprint is a new version with who and why, written by trigger (`extraction_map_versions`), as feed maps are. Restoring writes an older version back as a new one.

**The page.** Import maps (`/maps`), under Financial extraction maps, by borrower. Tabs: Extraction (each figure's path: page, table, column, line, field, value, with the file beside it boxing where it is printed), Lines, Periods, Files, History. The tabs are built by `extraction-map-tabs.ts`, which `get_extraction_map` also returns.

## Financial review

The Financial review workflow ([WORKFLOWS.md](WORKFLOWS.md#financial-review)) reads every file a borrower sent for a quarter at once, where Borrower financials takes one. Its record is `entity_instances.financial_reviews` (same migration), kept by `packages/mcp-server/src/feeds/financial-review.ts`.

| Step | Tool | What it does |
|---|---|---|
| Read | `read_financial_review` | Indexes each file and reads it through its extraction map (above). A file with statements is settled as the borrower's financial statement when that is sure (`confirm_file_when_sure`); one without is read as a compliance certificate, or kept for reference. The files' figures are set side by side (`review.ts`, `combineFiles`): the quarters each gives, the lines they agree on to the coarser figure's rounding, and the lines they give differently |
| Check | `fin.review.maps` screen | Each file with what it is, its map and version (new or existing, with a link to Import maps), lines placed, left out and without a field, quarters, and the differences. Reading again after a map changes keeps the same review |
| Stage | `stage_financial_review` | Each statement file stages as its own batch, dated at the quarter end, so every value keeps the file it came from |
| Approve | `fin.review.quality` screen | Each file's batch with its checks and corrections; all are approved together |
| Load | `promote_financial_review` | Promotes the batches in load order. A refused batch stops the rest |

**Load order.** The person orders the files when handing them over. A later file loads later, so where two files give a line differently, its figure is the latest received; the earlier figure stays in the line's history. Every difference is listed before anything stages.

`get_financial_review` returns a review by id, or a borrower's latest for a quarter (a deal is read as its borrower), with **completeness**: eight checks computed from the review (`reviewCompleteness`), each `DONE`, `WATCH` or `OPEN` with its detail: every file read, the quarter reported, each file read through a map, every line with a field, the files' own totals tie, the files agree, every statement file loaded, a certificate among the files. The load is complete when none is open. The Borrower financial review narrative reports them as they are.

## The table the import loads

`load-table.ts` turns the statements into one table, "Statements by period", kept on the stored file beside "Lines in the file":

| Column | Goes to |
|---|---|
| Statement | The statement's code: the issuer's statement with the same key, or a new code shaped like the issuer's others |
| Statement name | Its name |
| Borrower | The issuer, as a reported statement (`STATEMENT_ISSUER`) |
| Plan of | For a budget, forecast or underwritten quarter: the issuer as a plan (`STATEMENT_PLAN_ISSUER`) |
| Period end | `STATEMENT_END` |
| Period type | `STATEMENT_PERIOD_TYPE`: Quarter, since statements are kept by quarter |
| Basis | `STATEMENT_BASIS`: Actual, Budget, Forecast or Underwritten |
| As of | The date each row's figures are dated from: its own quarter end, so a restated quarter restates that quarter |
| One per field | The figure, with the box it was read from |

**The statement's key.** A statement period is known by its issuer, period end, period type and basis: the identifier `STATEMENT_KEY` (`20261203150000_statement_period_key.sql`), whose issuer part is a parent (`parent_domain_codes`), by either link. The import matches each row on it ([MATCHING.md](MATCHING.md#a-key-with-a-parent)), so a row loads onto the statement on file with the same four whatever code it carries, and a forecast never lands on the quarter it forecasts because the two differ in basis. The key is required: a row without all four makes no statement. The reader still names the record it expects in the Statement column, and offers the issuer's statement in the same month by its code, so a quarter end the borrower moved by a day or two is restated rather than filed twice.

Each column carries a hint (role, field, the link it makes), which the mapping screen shows for a person to confirm. A plan statement is a statement of its own, so a reported quarter that arrives later never lands on its forecast. Readers of reported statements (the statement book, the covenant tests, the borrower review) follow `STATEMENT_ISSUER` and leave plans out. Where a reader projects past the last reported quarter (the deal's Financials tab, the borrower review), the projection is the borrower's forecast: `withForecastQuarters` in `statement-book.ts` takes its FORECAST plans for the quarters after the last one reported that have not yet ended, so a reported quarter always wins over its forecast and a budget is never shown as one.

**Our underwritten case.** Budget and Forecast are the borrower's plans. The case we underwrote the loan on is a third kind of plan, basis `UNDERWRITTEN` (`20270430100000_underwritten_statements.sql`), with `STATEMENT_CASE_DATE` naming the day it was set. Load it from the underwriting model like any package: a column headed "Underwritten", "Underwriting case", "IC case" or "Base case", or a sheet so named, is read as that basis, and the extraction map can set it by hand. The key allows one case per quarter, so re-underwriting loads onto the same statements: the latest case is the one in force, and an earlier Known date reads the case as it stood then. The deal's Financials tab lays every view out latest first: the last twelve months, then the latest period and each one before it going right (`newestFirst`). The borrower's forecast, and the case's quarters after the latest actual one, are hidden until Forecast is turned on, and then sit left of the twelve months, furthest first. The tab shows the case under Show: Underwritten, and Against underwriting sets every reported quarter and the last twelve months beside it (`financialsView` in `apps/web/lib/deal-tabs/financials.ts`). `supabase/seed/underwritten_case_sample.sql` writes a sample case for each sample borrower.

## Certificates

`certificate-reading.ts` reads a covenant wherever the certificate states it:

| Where | Read as |
|---|---|
| A summary row: "(a) Maximum Total Leverage Ratio 7.11(a) Not more than 5.00:1.00 3.55:1.00 ☒ Yes" | Metric, direction and level from the words beside the figure, the certified figure, the clause, the ticked box |
| Prose: "Total leverage was 3.55x against a 5.00x maximum", or "2.81 to 1.00, compared with a minimum required ... of 2.75 to 1.00" running onto the next line | The same. A part, annex or item number ("Part 1") is never read as a level |
| A schedule: a table titled by the covenant, or a part of one table headed by it ("Part 2. Interest Coverage Ratio (Section 6.11)") | Each step of its calculation, with its line number (1, 4(a), A, (ii)), sign and references ("(line C ÷ line F)", "(D + E)", "(Annex II, line H)"). A row that says "Minimum required" or "Maximum permitted" is the limit, not a step. An amount covenant that ends on a line pointing at one other ("Liquidity (line H)") is certified at that line's figure |
| A spreadsheet row per covenant | Columns for the covenant, the certified figure, the limit, the requirement and the result |

The metric comes from the words (`METRIC_WORDS`). A covenant the platform does not test, such as senior secured leverage, debt service coverage or minimum EBITDA, is kept and reported as `covenant_not_in_model`. The certificate's own arithmetic is checked: each subtotal against the lines it names, each ratio against its two lines, and the compliance answer against the figure and the limit.

**Down to the statement lines** (`definitionOf`). A schedule's final ratio names its numerator and denominator lines. Each is followed through its references: "(lines 1 + 2)" to those lines, "(Schedule 3, line 10)" to that schedule's line, and a line with the same words as one that has references elsewhere to that line. The walk stops at a line that is a statement field, even when the certificate also shows how it is built ("EBITDA (lines 1 to 4)"). A cap ("Limit: 10% of EBITDA ... (line 5)") applies to the add-back named just above it. A cap written as a note ("Limit on line F: restructuring charges added back may not exceed 10% of EBITDA (line E)") applies to the line it names. A balance tested at a date ("Liquidity at September 30, 2026") is a point in time, not twelve months. A step that comes down to no field is reported, and that covenant is not restated from the certificate.

`covenant-check.ts` sets each certified covenant against the covenants on the deal, and says how far inside its limit each runs by the platform's watch rule (`covenantCushion` and `WATCH_CUSHION` in `covenant-test.ts`, the Servicing tab's rule). One that passes inside the cushion is `on_watch` ("passes with 2.1% headroom"); one past its limit is `breach`. `get_borrower_compliance` returns the result ([COVENANTS.md](COVENANTS.md#the-assistant)).
