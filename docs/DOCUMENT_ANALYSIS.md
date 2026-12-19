# Document analysis

Documents keeps an agreement's words ([DOCUMENTS.md](DOCUMENTS.md)). Analysis reads them into a fixed set of fields, scores them, and follows them across versions and deals. A document type is analyzed when it has a **framework**: the fields its documents are read into and the rubric they are scored on. Credit agreements have one; any other type gets one the same way, as data.

The score is deterministic. A model reads the document into fields, each with the document's own words as evidence; the rubric, the hard caps and the playbook are rules applied to those fields, so the same fields always give the same score, and every point can be traced to a clause.

## Parts

| Part | Where | What it does |
|---|---|---|
| Tables and functions | `supabase/migrations/20270711100000_document_analysis.sql` | `docs.frameworks`, `docs.playbooks`, `docs.families`, `docs.family_members`, `docs.extractions`, `docs.extracted_fields`, reached only through the `document_*` functions |
| Credit agreement framework and house playbook | `supabase/seed/credit_agreement_framework.sql` | The shared rows every client starts from |
| Engine | `packages/graphql/src/lib/document-analysis/` | Pure code with tests: the condition interpreter, scoring, the amendment overlay, diffs, drift, the comparison matrix, and the extraction plan |
| Reads | `packages/graphql/src/lib/document-analysis-store.ts` | A document's scorecard and family, a diff, a comparison, at the user's dates |
| Tabs | `packages/graphql/src/lib/document-analysis-tabs.ts` | What the Scorecard, Terms, Versions and Compare tabs tell the assistant; registered for `read_surface` as `DOCUMENT_ANALYSIS`, and Compare on `DOCUMENTS` |
| API | `packages/graphql/src/resolvers/document-analysis.ts` | What the screens call |
| Job | `packages/worker/src/document-analysis-job.ts`, `document-analyzer.ts` | `document.analyze`: Claude reads each domain of the framework |
| Strengthening | `document-analysis/improve.ts`, `precedents.ts`, `draft.ts`, `packages/graphql/src/lib/document-improvement-store.ts`, `supabase/migrations/20270712100000_clause_library.sql`, `packages/worker/src/document-draft-job.ts` | What to change, precedents, the clause library and drafted language (`document.draft`) |
| Screens | `/documents/:id` (Scorecard, Terms, Versions, Negotiation), `/documents` (Compare), `/admin/document-templates` (Framework, Playbook, Clause library) | |

## Frameworks

A framework (`docs.frameworks.definition`) has:

| Part | What it is |
|---|---|
| `domains` | Groups of fields, each with the template topics and words that find its clauses. Credit agreements: Economics and structure; Financial covenants and EBITDA; Negative covenants and baskets; LME and structural protections; Reporting and defaults |
| `fields` | Each canonical field: code, domain, label, type, guidance for the reader, options for a choice, which way is better for the lender, and how large a change is material |
| `pillars`, `criteria` | The rubric. A criterion reads some fields and has tiers (Strong, Market, Weak), each with a test; the first tier whose test passes is the criterion's tier. The criteria's points add up to 100 |
| `hardCaps` | Ceilings on the total when a test passes, so strong economics cannot hide a fatal flaw |
| `leakage` | The baskets whose day-one capacity adds up to leakage, the field for EBITDA at closing, and the statement line for the borrower's LTM EBITDA |
| `autoAnalyze` | Analyze every new document of the type once it has been read into passages |
| `instructions` | What the reader is told first |

Field types: `boolean`, `number`, `usd` (whole dollars), `bps`, `pct` (25 is 25%), `multiple` (turns), `months`, `days`, `date`, `enum`, `list`, `text`, `basket` and `schedule`. A **basket** is `{fixedUsd, growerPctEbitda, testType, leverageCondition, reclassificationAllowed}`, `testType` being `GREATER_OF`, `LESSER_OF`, `FIXED`, `GROWER`, `RATIO` or `UNLIMITED`. A **schedule** is a list of `{period, value}` steps: a covenant's levels, a pricing grid, sweep step-downs.

A test is `{field, op, value}` with `op` one of `eq`, `ne`, `in`, `notIn`, `lt`, `lte`, `gt`, `gte`, `present`, `missing`, `isTrue`, `isFalse`, combined with `all`, `any` and `not`. `field` can reach into a basket (`incremental_free_clear.growerPctEbitda`), and `measure: "xEbitda"` tests a basket's day-one size in turns of EBITDA (`capacityUsd` in dollars). A basket the agreement does not have measures zero; one the reading did not find fails every test but `missing`. `evaluateCondition` in `conditions.ts` is the one interpreter of these tests (GUARDRAILS rule 2).

A framework is versioned like a template: a draft is edited, then published, which retires the version before it. A client may publish its own, which is used for its documents instead of the shared one. `frameworkProblems` refuses one whose fields, tiers or caps do not fit together, or whose criteria do not add up to 100.

### The credit agreement rubric

| Pillar | Points | Criteria |
|---|---|---|
| LME and collateral protection | 30 | J.Crew 8, Serta 8, Chewy 6, Plenum and double-dip 4, Sacred rights 4 |
| Financial covenants and EBITDA quality | 25 | Maintenance covenant 8, Add-back cap 7, EBITDA definition 5, Equity cure 5 |
| Negative covenants and basket tightness | 25 | Incremental 7, Unrestricted subsidiaries and investments 6, Restricted payments 6, Asset sale sweep 3, Reclassification and stacking 3 |
| Economics, control and reporting | 20 | MFN 6, Call protection 5, Change of control 3, Reporting 3, Assignment and disqualified lenders 3 |

Hard caps: no Serta blocker, at most 64; no J.Crew blocker, at most 69; no maintenance covenant with add-backs above 25% (or uncapped), at most 59. A blocker the reading cannot find counts as missing.

## Playbooks

A playbook is the house standard: the tier the house expects on each criterion, and how the score is read.

| Setting | Meaning |
|---|---|
| `targets` | The house tier for each criterion |
| `tierShares` | The share of a criterion's points each tier earns. Shared: Strong 1, Market 0.6, Weak 0.15, Absent 0 |
| `riskBands` | Bands for downside variance. Shared: 0 none; up to 8 minor (deal team lead approval); up to 18 material (IC exception memo); above that severe (credit committee veto) |
| `leakageBands` | Bands for day-one leakage in turns of EBITDA. Shared: up to 1.0x tight; up to 1.75x market; above that loose |
| `materialShortfall` | A criterion short of the house by this share of its points or more is a Material drift. Shared: 0.5 |
| `materialChange` | A figure the rubric does not score is material when it moved against the lender by this share of its old value. Shared: 0.25; a field can set its own |

The shared playbook is a seeded row. A client's own is laid over it by `docs.playbook_at`: a client sets only the targets and settings it changes (GUARDRAILS rule 6). It is changed on Document templates, Playbook. Nothing in code fills a missing setting: a playbook without one cannot be published, and a document cannot be scored without one.

## The score

For each criterion, `S_deal` is its points, `S_house` the points of the house tier and `M` its maximum.

- **Score** is the sum of the criteria's points, then held under every hard cap that applies (`rawScore` before, `score` after). A criterion is `ABSENT` when nothing in the document settled any of its fields: it earns nothing, and says so, until the document is read again or a person sets the field.
- **Net variance**, `V_net = Σ (S_deal − S_house)`: above zero beats the house.
- **Downside variance**, `V_risk = Σ max(0, S_house − S_deal)`: only the shortfalls, so tight call protection cannot hide a missing blocker. Read against `riskBands`.
- **Material drift** on a criterion when `(S_house − S_deal) / M` is at least `materialShortfall`, whatever the total.
- **Day-1 leakage** is the day-one capacity of the free-and-clear incremental, the unrestricted subsidiary investment basket and the general restricted payments basket, over EBITDA. A grower basket is sized on the same EBITDA. EBITDA is the borrower's LTM EBITDA at the As Of date from its statements (the deal's Financials tab reading, `STATEMENT_LTM_EBITDA`) when the document is linked to a borrower with four quarters on file; else what the agreement states at closing; else what its grower baskets imply ($X is Y% of EBITDA, the median across baskets); the source is shown. A basket the reading could not size is left out of the total and the total is marked incomplete; an unlimited one makes leakage loose with no ceiling.

Every figure answers right-click with how it is worked out: a criterion lists each tier's test and what it read.

## Reading a document

`document.analyze` reads one document:

1. Its passages are loaded, and every definition passage (`term:` tag) goes into a graph of defined terms: a definition refers to every other defined term it uses, capitalized, plural or possessive.
2. For each domain, the passages that hold its fields are ranked by the domain's and fields' words, more for a heading, and the template topics; the best are taken up to a budget and put back in document order. The definitions they use are added, followed three deep ("Consolidated EBITDA" to "Permitted Acquisition" to "Unrestricted Subsidiary"), as are definitions named by the domain's words.
3. Claude (`DOCUMENT_ANALYSIS_MODEL`, default `claude-opus-5-5`, medium effort, recorded as `document.analyze`) answers every field of the domain with a status, a value in the field's type, quotes with the passage they come from, a note and a confidence.
4. Each quote is looked up in its passage, ignoring spacing, case and curly quotes. Found, it is a verified citation with its offsets in the document; not found, it is kept and marked unverified. A value that does not fit its field's type (an option that is not listed, a date that is not a date) makes the field `UNCLEAR`, with why. The definitions the cited clauses lean on are kept as chains.
5. The fields are stored as the document's current reading.

Statuses: `FOUND`, the document settles it; `ABSENT`, it has no such provision; `NOT_ADDRESSED`, an amendment that does not touch it; `UNCLEAR`, the words do not settle it.

Analyze on the Scorecard tab queues a reading; one is open per document at a time. A type whose framework sets `autoAnalyze` is analyzed as soon as `document.process` has read it, once. Without `ANTHROPIC_API_KEY` on the worker the reading fails with that reason. The file's words go to the model here, and only the passages and definitions chosen for each domain.

## Families and versions

A family groups a credit agreement with its amendments, side letters, fee letters, intercreditor, commitment letter, term sheet and drafts. Each member has a role, a place in the chain and an effective date (the document's date unless set).

| Role | Effect |
|---|---|
| Original agreement, Amended and restated | A whole text in force: the state starts again from it |
| Amendment, Side letter, Fee letter, Intercreditor, Other | Changes only the fields it addresses |
| Term sheet, Commitment letter, Draft | Not in force: a version to compare |

An amendment is read knowing what is in force before it and asked only for what it changes, with the whole new value. **The agreement in force** at a date is the last full text in force then with every later amendment in force laid over it in order (`effectiveState`). Each field keeps the document it came from, so Terms says which amendment set it.

A family is analyzed with its own type's framework, so an amendment filed as another type is read and scored the same way.

### Two timelines

- **Effective date** (the As Of date): which members are in force, so the agreement as closed or as of Amendment No. 6.
- **Knowledge** (the Known date): which reading of each document was on file, which version of each field (a person's correction supersedes the model's answer at a moment), which framework and playbook were published, and which members had been added. Readings, fields, frameworks and playbooks are never overwritten: each has `recorded_at` or `published_at` and is superseded or retired.

### Score drift

- **Across versions**: the Versions tab scores each member in order: an executed member as the agreement in force once it took effect, a draft or term sheet as itself. Each point says what moved against the one before.
- **Across readings**: the same document read again (a new framework version, a better model) is scored on each reading's fields as they stood while it was current.

### Differences

Two members, or two documents, compared field by field and criterion by criterion (`compareVersions`), each classed:

- **Exact match**: both say the same.
- **Favorable variance**: a criterion it feeds gained points, or an unscored figure moved the lender's way.
- **Minor deviation**: lost points short of the material share, an unscored figure moved against the lender by less than its material change, or a change the framework gives no direction for.
- **Material drift**: a criterion it feeds lost at least `materialShortfall` of its points, or an unscored figure moved against the lender by at least its material change.

The rubric decides first. Against the house, every criterion's variance and Material drift flag is on the Scorecard.

## Comparing deals

Compare on the Documents page sets up to 12 analyzed documents side by side. A document in a family is shown as its agreement in force at the As Of date, one column per family. Each column gives the score, the house score, both variances, leakage and the caps that bind; each row a criterion (tier and points, with how many deals drift materially) or a field (each deal's value in words, and for a figure the lowest, middle and highest). Documents of one type are compared at a time.

## Corrections

On Terms a person with `document.manage` can set any field of the document's own reading: its status, its value and a note. The model's answer is kept, superseded; the person's is marked as theirs and is carried into every later reading of the document over the model's answer. A field set by another member of the family is corrected on that member.

## Strengthening an agreement

The Negotiation tab on a document says what would make the agreement score better, shows where stronger terms have been used, and drafts language for them.

### What to change

`improvementPlan` (`improve.ts`) works from the rubric, with no model. For every criterion below Strong, and for each better tier, `solveCondition` finds the fewest field changes that make the tier's test pass:

- a choice moves the least way that passes (from Unrestricted reclassification to One way, not to None);
- a figure moves to the limit (an add-back cap of 30% to 25% for Market, 15% for Strong);
- a basket is cut to its turns of EBITDA and keeps its shape (the greater of $75m and 75% becomes the greater of $50m and 50% for 0.5x);
- `any` takes the branch with the fewest changes; `missing` means the provision goes.

Each set of changes is applied to a copy of the agreement's fields and the whole agreement is scored again, so a recommendation's gain is the real one: points after hard caps (adding a Serta blocker to an agreement capped at 64 is worth 36 points), caps lifted, downside variance and Material drift cleared, leakage after. A change the rubric does not then confirm is dropped; a tier no field value can reach is listed as unreachable. Recommendations are ordered by points gained, then downside variance cleared. `toHouse` is every change that brings a criterion up to the house, made together.

### Where stronger terms have been used

For each criterion with a recommendation (and every criterion short of Strong), `documentImprovements` gathers reference points and `rankPrecedents` orders them:

| Kind | From | Text |
|---|---|---|
| Your deal | The client's other analyzed agreements of the type, outside this document's family, scored the same way, where the criterion reaches the tier | The cited clause, in that agreement's own words, opening at its place |
| Your model clause | The client's own rows in the clause library | As the firm wrote it |
| Public filing | The shared rows in the clause library, seeded from credit agreements filed on SEC EDGAR (`supabase/seed/clause_library.sql`) | Verbatim from the filing, with the borrower, date, section and link |

The client's own deals rank first (terms its counterparties accepted), then its model clauses, then public filings; within each, the stronger tier, wording closer to this agreement's own clause, and the more recent. Each precedent also says the tier the criterion would reach here with its terms (`tierHere`, by laying the fields it sets over this agreement's and scoring); one that would not reach the target goes after the rest. Precedents only ever come from the caller's own client and the shared library.

### The clause library

`docs.clause_library` holds reference clauses by criterion and tier, each with the fields it sets, where its words come from (source name, URL, date, section) and notes. Shared rows (no client) are public filings seeded for everyone; a client adds its own model clauses on Document templates, Clause library. A clause is retired, not deleted, so what was offered at a Known date can be read again. Shared rows are changed by a tenant admin.

The public filings are short provisions quoted verbatim from credit agreements filed with the SEC, each linked to its filing. They are reference points, not advice and not the house's language: check the source before relying on one.

### Drafting language

Draft language queues `document.draft` for one criterion and tier. What the model is given is worked out when it is asked for and kept with the draft (`docs.clause_drafts.request`): the criterion and the tier's meaning, the field changes, the agreement's own clauses with the text around them, the defined terms they lean on, the three best precedents, and the agreement's fields. Claude (`DOCUMENT_DRAFT_MODEL`, default `claude-opus-5-5`, high effort, recorded as `document.draft`) drafts replacement or additional language in the agreement's own style and defined terms, adapting the precedents rather than pasting them, and says what it changes and where it goes.

The draft is then checked (`checkDraft`): its words are read back the way an amendment is read, laid over the agreement's fields and scored. It is shown as reaching the tier only when the score says so; otherwise it says what it reads as. A draft is a model's language for the deal team and counsel to work from, never the agreement's words, and is labelled so.

## Permissions

Any member of a client reads its analyses. `document.manage` analyzes documents, corrects fields, builds families, drafts language, keeps the client's clause library and changes its framework and playbook. A shared framework or playbook is changed by a tenant admin.

## Not built yet

- History of a member's role, order and effective date. Changing them changes the family as it is known now, not only from now.
- Comparing documents of different types, or a draft against the playbook's own target text.
- Highlighting a citation on the page image. A citation keeps its page and its offsets in the text.
- An assistant tool to analyze or correct; the assistant reads the tabs with `read_surface`.
