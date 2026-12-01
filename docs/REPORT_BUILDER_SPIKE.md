# Phase 0 spike: one layout engine versus Office and Chromium

2026-11-30. Spike for [docs/REPORT_BUILDER.md](../../docs/REPORT_BUILDER.md), Phase 0. Throwaway code. It is not a workspace and nothing here ships.

## The question

Can one layout engine of our own (pure TypeScript, real font metrics) produce a PDF, a Word file and a PowerPoint file that all look the same as the browser preview? Or should headless Chromium lay the report out instead?

## What was built

| Part | File | What it does |
|---|---|---|
| Text measuring and line breaking | `src/text.ts` | Measures text with the font file itself (`fontkit`), with kerning and ligatures off, and breaks lines at Unicode break points (`linebreak`) |
| Layout | `src/layout.ts` | Documents flow over pages: a heading stays with what follows it, paragraphs keep at least two lines on each side of a break, tables repeat their header with "(continued)" in the caption, a group's header row stays with its first row, and "Page x of y" is filled in once every page is placed. Decks place frames at fixed positions, shrink text that doesn't fit, and continue a long table onto copies of the slide |
| Sample reports | `src/reports.ts` | A quarterly fund report for a fund with 86 positions (4 pages) and one with 11 (2 pages); a landscape covenant schedule with long text that wraps inside cells (4 pages); a deal deck with three slides per deal for four deals, plus a 46-row position table that continues onto a second slide (14 slides). The data is made up, in a realistic shape |
| Writers | `src/writers.ts` | PDF (`pdfkit`, used as the reference). PowerPoint (`pptxgenjs`): every box is a text box at its exact position. Word (`docx`): every box is an absolutely positioned frame on its page. Browser preview in two forms: absolutely positioned HTML, and SVG text |
| Chromium's own layout | `src/flow-html.ts` | The same documents written as ordinary HTML and CSS (`@page`, a repeating `thead`, `orphans`, `widows`), so Chromium does the line breaking and pagination itself |
| Office round trip | `src/office-export.ps1` | Opens each file in PowerPoint or Word on this machine through COM, and saves it as PDF with Office's own renderer |
| Measuring | `src/measure.ts` | Reads text and positions back out of every PDF (`pdfjs-dist`) and looks for each line our layout placed: same page, same words. Measures the baseline, start and width of each line. Then rasterizes every page and counts the pixels that differ (`pixelmatch`) |

Run it with `npm install` and then `npm run spike` in this folder. You need Windows with Office installed, and Playwright's Chromium.

Two outputs were written for each application:
- **Our line breaks:** each line is ended explicitly and the application's own wrapping is turned off. This is how the product would work.
- **Its own wrapping:** the application gets the unbroken text and wraps it itself. This measures whether it would have broken the lines where we did.

## Results

All results are after calibration, which is explained below. Distances are in points (1/72 inch). The Pixels column is the share of pixels that differ from our PDF at 108 dpi.

| Output | Lines broken the same | Baseline, p95 | Start of line, p95 | Line width, p95 | Pixels differing, worst page |
|---|---|---|---|---|---|
| Preview, SVG text (our layout) | 100% | 0.00 | 0.01 | 0.00 | 0.00% |
| Preview, positioned HTML (our layout) | 100% | 0.25 to 0.38 | 0.01 | 0.14 | 0.24% to 1.11% |
| Word, fixed layout, our line breaks | 100% | 0.07 to 0.08 | 0.10 | 0.25 | 0.08% to 0.38% |
| Word, fixed layout, its own wrapping | 100% | 0.07 to 0.08 | 0.11 | 0.25 | 0.10% to 0.38% |
| PowerPoint, our line breaks | 100% | 0.05 | 0.11 | 0.79 | 0.70% |
| PowerPoint, its own wrapping | 98.5% | 0.05 | 0.11 | 0.73 | 0.72% |
| Chromium laying out by itself | 95.7% to 99.4% | 16.9 to 24.4 | 0.04 | 0.07 | 4.78% to 8.15% |

Every output had the same page or slide count as ours. The full table for each report is in `out/results.calibrated.md`, and the figures before calibration are in `out/results.uncalibrated.md`.

Laying out and writing each report took 140 to 350 ms on this laptop, including the PDF and two Word or PowerPoint files. The Word and PowerPoint files are 14 to 65 KB.

## What we learned

1. **Our own layout engine can be pixel-perfect across all four outputs.** Word and PowerPoint broke every line where we did when they were left to wrap the text themselves, apart from 1.5% of PowerPoint's lines. That is the measurement holding against Office's own text engines. Once each writer passes its lines exactly, every baseline lands within 0.08pt of ours. That is a ninth of a pixel at 72 dpi.

2. **The preview must draw text as SVG, not as positioned HTML.** SVG `<text>` is placed by its baseline, which is what the layout records, so the preview prints identically to the PDF: zero pixels differ. Positioned HTML is off by up to 0.5pt, because Chromium snaps each line box to whole device pixels. SVG text still carries `data-attr` and still receives right-click, so binding and inspection work unchanged.

3. **Chromium as the layout engine is rejected.** It broke 0.6% to 4.3% of lines differently from Office, so a Chromium layout would not match the Word or PowerPoint files. It put page breaks in different rows, which moved content by up to 30pt. CSS has no way to write "(continued)" into a repeated caption. And it would put a browser in the worker.

4. **Kerning and ligatures must follow one rule everywhere.** Word does not kern by default. PowerPoint kerns text of 12pt and larger, through `kern="1200"`, which `pptxgenjs` writes into the slide master. Chromium kerns. Before the fix, kerning made PowerPoint's 14pt lines up to 4pt shorter than ours. The writers now turn kerning off in every output, and the engine measures without it.

5. **Each application places the baseline inside an exact line in its own way, and the offset can be measured once.**
   - Word puts the baseline at about 80% of an exact line height, at every size measured (8pt to 20pt).
   - PowerPoint follows no single rule. Its offset depends on the size and the line height, from 0.6pt to 1.75pt here.
   - Measured once for each font, size and line height, then subtracted in the writer, the remaining error is under 0.1pt.
   - In the product, the calibration sheet is printed through each application when a theme is set up, and stored with the theme. The COM pipeline used here does that on any Windows machine with Office. Word's rule may be enough without a Windows machine at all.

6. **PowerPoint drifts slightly along long lines.** It places glyphs on its own grid, so a 14pt line 880pt long drifted up to 1.8pt by its end. That is 0.2% of its length, and it is the rest of the 0.7% pixel difference. It is too small to see by eye and never re-breaks a line, because wrapping is off. Making frames 0.3% wider than the longest line they hold keeps it from ever touching a frame edge.

7. **Word needs a little slack.** Word frames are made 2pt wider than the text so Word never re-wraps a line we placed. The slack goes on the left for right-aligned text, or it shifts numbers right. That was a bug found and fixed during the spike.

## Not tested yet

These are still open before Phase 0 is finished:

- **Real client reports.** The plan calls for three real client reports. These samples are realistic in shape, but they use made-up data and our own house style.
- **Calibration on reports it wasn't fitted to.** The offsets were fitted and checked on the same four reports. Word's 80% rule held at every size, which suggests it is a general rule, but PowerPoint's offsets need a check on reports outside this set.
- **Fonts.**
  - Only Calibri was tested, because it is installed on every Windows machine with Office.
  - A client font that is missing on the reader's machine makes Word or PowerPoint substitute it and re-break the text. Embedding fonts in .docx and .pptx is untested.
  - Calibri itself may not be embedded in files we generate on a server, so the product will need fonts the client licenses to us, or open fonts.
- **Editability.**
  - Tables were drawn as frames, cell by cell. They look exact, but nobody can edit them as a table in Word or PowerPoint.
  - Native tables with exact row heights are next: `w:trHeight` with `hRule="exact"` in Word, and row heights in PowerPoint.
  - Word's flow mode (editable, Word paginates) is a separate output and is not tested.
- **Native PowerPoint and Excel charts.** The bars here are drawn as shapes. Excel is not tested at all.
- **More kinds of text.**
  - Mixed fonts within one line, such as an inline bold figure.
  - Justified text, hyphenation, scripts other than Latin, and right-to-left text.
- **Other Office versions.** Office for Mac (a different text engine), Word and PowerPoint for the web, and Google Slides. Office's PDF export stood in here for how Office draws on screen.

## Decision for the design plan

The engine is our own pure TypeScript layout: real font metrics, kerning and ligatures off, and each writer passing our line breaks with the application's own wrapping turned off. The preview draws that layout as SVG text. Each theme carries a baseline calibration for each application. Chromium is not used for layout.

---

# Part 2: three example reports on platform data

2026-11-30. Three real report templates, run against the records in the hosted database, rather than made-up samples.

## The reports

| Template | Belongs to | Run for | Output |
|---|---|---|---|
| Investment Committee review | DEAL | Every deal with an investment memo: 12 deals, one deck each | 6 slides per deal (72 in all), PowerPoint and PDF, plus one PDF book of all 72 |
| Report to investors | FUND | Halyard Senior Credit Fund II (full NAV statement, commitments, capital activity); Meridian DL IV: Onshore LP (capital accounts, headline NAV only) | 4 pages and 3 pages, Word and PDF |
| Schedule of investments | FUND | T. Rowe Price OHA Select Private Credit Fund (390 positions); Halyard Senior Credit Fund II (13 positions) | 20 pages and 2 pages: a summary page, then a schedule that runs to 19 pages for one fund and fits on one for the other. Word and PDF |

The IC deck's slides are:
1. Summary
2. Thesis and returns
3. Risks and mitigants
4. Borrower financials
5. Structure and covenants
6. Funding, approvals and open items

The investor report has:
- A headline and a sentence on the quarter, whose figures come from the statements.
- The three NAV statements, each with a tie-out.
- The portfolio by industry, and the largest holdings.
- Commitments, capital calls and distributions, and partners' capital.

## How it runs

| Step | File | What it does |
|---|---|---|
| Data | `src/examples/queries.ts` | Each template's data as DataQuerySpecs: the spec narratives already store, starting at the subject record and walking the tree. The deck reads the deal, its borrower, its sponsor, tranches, memo points, covenants, approvals, open items, funding plans by fund, and the borrower's statements, which are two levels down (deal > borrower > statement periods). There is no SQL in a template |
| Bind | `src/examples/extract.ts`, `src/bind.ts` | Runs every query through `public.report_grid` as a signed-in member, in one READ ONLY transaction that is rolled back. Records the As Of date and one knowledge instant, and the winning source of every value read |
| Templates | `ic-deck.ts`, `investor.ts`, `positions.ts` | Turn bound rows into slides or document blocks. Every figure drawn is a binding (`bindings.ts`): a value read from a record, or a figure worked out from others with its formula and inputs |
| Run | `src/examples/render.ts` | Lays out every subject; calibrates Word and PowerPoint from a generated sheet of every text style used; writes PDF and PowerPoint or Word; opens each file in Office, saves it as PDF, and measures it |
| Preview | `src/examples/viewer/` | Draws each report as SVG text from the same layout. Right-click any figure: a value opens its record, attribute, winning source, precedence, and when it was valid and known; a worked-out figure opens its formula and inputs, marks the inputs on the page, and opens each input in turn |

To run it: `npx tsx src/examples/extract.ts` (reads hosted), then `npx tsx src/examples/render.ts` (Windows with Office). Then serve `out/examples` and open `/viewer/`. The `out/` folder holds client data and is ignored by git.

## Results

| | |
|---|---|
| Bound figures | 5,518 across the 16 reports: 4,645 read from records and 873 worked out (totals, shares, EBITDA, headroom, tie-outs). Every value read from a record traces to its winning source, apart from 457 record names, which are not sourced values, and 39 cells with no value on file, which show as n/a |
| Sources behind them | Fund administrator 2,254; Test 1,501; Internal Systems 160; Calculated Values 112; Deal Performance Model 108; Manual Entry 13; Borrower Compliance Certificate 1 |
| Read time | 0.4 to 1.5 s per subject, run one after another (the 390-position fund took 1.1 s) |
| Layout and writing | 12 to 300 ms to lay out a report; 105 to 950 ms to write its PDF and Word or PowerPoint file |
| Office fidelity | Every file has the same page count as ours, and 100% of lines break where ours do. Baselines are within 0.07pt (PowerPoint) and 0.16 to 0.18pt (Word) at p95, and at most 0.47% of pixels differ on the worst page. The table for each report is in `out/examples/fidelity.md` |
| Tie-outs | All three statements of Halyard Senior Credit Fund II tie: changes in net assets, operations, and assets and liabilities |

The calibration was measured on a generated sheet, not on these reports, so these results are out of sample. That answers the open question from Part 1.

## What the real data taught the engine

Rules found by looking at the printed pages and added to the engine for every report:
- **A total never stands alone at the top of a page.** The last row before it moves with it.
- **An empty table is one quiet line** under its caption ("No capital calls or distributions are recorded for this fund"), not a header over nothing. This is the same rule surfaces follow.
- **A column with no value in any row is left out** (when the table asks), and its width is shared among the rest. The 13-position fund has no lien, coupon or maturity on file, so its schedule drops those columns rather than printing columns of n/a.
- **A group of one position has no subtotal**, because it would only repeat the row. A schedule starts on its own page. With both, the 13-position fund's schedule fits on one page and the 390-position fund's runs to 19.
- **Text is never below 9pt (12px).** The house rule moved the engine's small text up from 8pt.
- **A paragraph can be bound.** A tie-out line opens its check; the investor report's sentence on the quarter opens the eight figures it quotes.

## Found in the data

These are data quality items, shown faithfully rather than hidden:

- **Halyard Senior Credit Fund II's positions** have fair value but no par, cost, lien, coupon or maturity.
- **61 of the 390 positions in the T. Rowe Price fund** have no Moody's industry on their issuer. They print as Unclassified, and the report says so; it never assigns one.
- **The T. Rowe Price fund's latest NAV statement is for 30 June 2026**, so a report as of 30 September uses June net assets for its percentages. The report says so on its first page.
- **Meridian DL IV: Onshore LP's NAV statement** carries only headline net assets. Its latest capital accounts are for Q2 2026, and the Q3 report labels them Q2.
- **All 12 deals have the same IC date, 24 Feb 2027.** That includes five that are Closed, with target close dates between October 2023 and February 2026.
- **One covenant has no level**: Project Halyard's maximum net leverage.

## Found about running reports

- **A run must read as its owner's own session, not a support-mode one.** The first member the reader picked was a tenant admin in support mode on another client, so every read returned that client's records. The run would have printed the wrong client's data with no error. A report run must record the client it read, and refuse to run, or say so, while its owner is impersonating.
- **Lookups must return the related record's id** (`sec.entity_id`, `iss.entity_id`), so a value from a security or issuer can open that record's sources. `report_grid` already does when asked. The design should ask for it on every lookup, never by name.

## Not done yet

- **Figures inside a sentence** open together through the paragraph, not one by one. Single inline fields need text runs carrying their own binding through layout and every writer.
- **Editing a formula in the preview** and seeing the report recalculate. This needs the engine bundled for the browser with the font files.
- **Excel output**, native PowerPoint and Word tables and charts, and Word's editable flow mode.
- **Writing the files on a Linux worker.** The Office round trip here uses COM on Windows.
