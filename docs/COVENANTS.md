# Covenants

A deal's financial covenants are tested from the borrower's quarterly statements, under that deal's own definition. Two hundred deals can define net leverage two hundred ways and still share one calculation.

## Where things live

| Question | Where it is answered |
|---|---|
| How is a covenant calculated in general? | One `DEFINITION` calc, `golden_master.covenant_evaluate` |
| How does this deal define it? | The covenant's `COVENANT_COMPONENT` records (the Definition tab) |
| What is the limit, and when does it change? | `COVENANT_LEVEL` on the covenant, one dated value per step-down |
| When does testing start? | `COVENANT_FIRST_TEST`. Earlier quarters are shown for monitoring and are not scored. |
| What did each quarter give? | The statement's Covenant section (`STATEMENT_COV_*`) |
| Did it pass? | The `COV_*` compliance rules, anchored on `STATEMENT_PERIOD` |

## A definition

Each component is one line of the credit agreement's definition:

- **Statement line**: any line on the borrower's statement, such as term loan, unrestricted cash, EBITDA, or an add-back in the Covenant memo section.
- **Side**: numerator or denominator. A covenant with no denominator lines is an amount, such as liquidity.
- **Sign**: add or subtract.
- **Period**: last four quarters, the test quarter, the test quarter × 4, or the balance at the test date.
- **Cap**: none, an amount, or a percent of the side's uncapped lines (an add-back limited to 15% of EBITDA).
- **Effective from / to**: an amendment closes the old lines and adds new ones, so a past quarter keeps the definition it was tested under.
- **Clause**: where the agreement says so.

Uncapped lines on a side add up to that side's base. Each capped line is limited before its sign is applied. The value is numerator ÷ denominator.

## The library and the house standard

Library definitions are `DEAL_COVENANT` records with `COVENANT_IS_LIBRARY` and no deal. A covenant's Test tab copies one from a first quarter you choose; lines in force on that date end the day before.

One library definition per metric is also `COVENANT_IS_HOUSE`. It is computed for every deal with that metric next to the deal's own value, so deals can be compared and a large gap (a generous EBITDA definition) stands out.

## Which dates a quarter is read at

Two dates answer every test, and the Test tab, the stored value, `deal_covenant_tests`, the statement Covenant section and compliance all use them.

| Read on | What |
|---|---|
| The quarter end (the test date) | The definition's lines, caps and effective dates, the level, and the first test |
| The As Of date | The statement figures, and which statements are on file |

So a figure dated after the quarter end counts from its date: a restatement or correction, or a statement loaded after the quarter. An earlier As Of date shows the quarter as the figures stood then. A definition change or a level dated after the quarter end does not touch that quarter.

The quarter end is the latest calendar quarter end on or before the As Of date, or the borrower's own period end when that falls in the same month or later. `golden_master.covenant_test_date` is the one place this is decided.

`covenant_test` and `deal_covenant_tests` also take a quarter (`p_quarter`), to test an earlier quarter with the figures on file on `p_as_of`. The borrower financials view reads that way.

The Test tab does not apply the Knowledge date: it reads what is on file now. Stored values keep their earlier rows, so an earlier Knowledge date still reads them as they were known.

## Values

- `COVENANT_CURRENT` on the covenant is the calculated value. The borrower's compliance certificate is another source on the same attribute (`BORROWER_CERTIFICATE`). The calculation stays the golden value; a manual entry overrides it.
- Each statement's Covenant section holds, per metric, the value under the deal's definition for that quarter and the limit in force on that quarter end. The limit is blank before the first test.
- Both are stored with a new period on each date the answer can change (a quarter end, a period end, a statement figure starting or ending), so the value stored for a date is the value the Test tab shows for it (`golden_master.calc_output_dates`). A statement linked or unlinked on a date no figure shares starts a period on the day of the recalculation, so an As Of date between the two can still differ.

Editing a component or a statement line queues the covenant and the borrower's statements for recalculation. The covenant's Test tab warns when Recalculate would change the stored value, and can recalculate it at once (`recalculate_covenant`), which also rewrites the borrower's statements.

## Compliance

`COV_NET_LEVERAGE`, `COV_TOTAL_LEVERAGE`, `COV_INTEREST_COVERAGE`, `COV_FIXED_CHARGE`, and `COV_LIQUIDITY` read the statement's value as the numerator. Since `20261218100000_targets_are_thresholds_only` the limit is the statement's own target in `compliance.rule_thresholds`, as on every other record: a statement with no target is not scored. `supabase/seed/explicit_rule_targets.sql` wrote each scored statement's target from its limit attribute (`hard_limit_attribute_code`, the warning at `soft_limit_factor` of it) as of 2026-12-04. The rule's limit attribute and soft limit factor are now read only when trying the rule in the builder.

**Targets are written when the limits are stored** (`20261228120000_covenant_targets_from_limits`). Each covenant rule's version metadata names the value its target is written from: `"target_from": {"attribute": "STATEMENT_COV_NET_LEVERAGE_LIMIT", "warning_share": 0.9}` (no `warning_share` for the minimums). Whenever a statement's covenant section is stored, `compliance.write_targets_from_record` writes the statement's own plain row in `compliance.rule_thresholds` for each such rule: the hard limit is the stored limit, the warning is the limit times the share, the direction is the rule's. So a quarter loaded from a borrower's package or compliance certificate is scored without anyone typing a target, once its quarter end passes the anchor filter.

- Both writers of the covenant section call it: `golden_master.refresh_statement_covenants` (run by `recalculate_covenant`, which the Borrower financials load, `set_up_covenants` and the Test tab's Recalculate use) and `golden_master.process_calc_invalidations_each` when a queued calculation changes a limit.
- A restated limit updates the row in place; its notes keep the old numbers. The same numbers leave the row alone. Group and rank-band rows are never touched.
- A blank limit (a quarter before the first test) writes no row and changes none. Nothing is deleted.
- The notes say what set the row: `recalculate_covenant(p_set_by)` names the load or certificate (`recalculateBorrowerCovenants`, `setUpCovenants`), else "recalculating covenant …", else "when the value was stored".
- The engine still reads only `compliance.rule_thresholds`; nothing here is a fallback in `resolve_threshold` or `evaluate_rule`. A rule is driven by its metadata, not its code. `supabase/seed/covenant_targets_from_limits.sql` sets the metadata and writes the rows missing since 2026-12-04. `scripts/db-tests/covenant-targets` tests it.

These rules still carry `score_all_anchors` in their version metadata. It no longer enrolls anything: the backfill read it to find the statements that were being scored.

The rule editor shows the anchor filters and the limit attribute as fixed parts of the rule, and saving a new version keeps them, along with the soft limit factor, the version metadata (including `score_all_anchors`) and fund consolidation.

## The assistant

The covenant Test tab publishes the test as it shows it (value, level, status, certificate, house standard, each line and the quarter-end history) through `covenantTabPayload` in `apps/web/lib/covenant-tab.ts`. The record page keeps that tab mounted while it is closed, so the assistant can answer about it from any tab. The deal's Servicing tab publishes each covenant's calculated, certificate and house values.

The assistant sets covenants up with one tool, `set_up_covenants` (`packages/graphql/src/lib/covenant-setup-store.ts`), and reads what it needs first with `get_covenant_options`. One call carries every covenant asked for, and each must have its calculation: the lines of the deal's definition, or a library definition the person chose. The tool links the covenant to the deal, dates the link, level and lines from the start of its history, stores the calculation, and reads back what each covenant gives now. A certificate figure goes to the certificate's source; the tool never writes the calculated value. `create_entity` refuses covenant records in the chat.

Before anything is written the person sees the setup in words (the tool's `review`): the test, later levels, first test, each side of the calculation, and where it came from.

**Restating a covenant.** A deal has one covenant per metric, so a second one is refused. When the terms change (a borrower's compliance certificate gives a different limit or definition, or the covenant on file was switched off), pass the covenant on file as `replaces`. It may be active or inactive, but must be on the deal and of the same metric. The new covenant is set up whole, then the old one and its lines are made inactive. Its values and history stay, so earlier quarters read as they were known.

**From a certificate.** `get_borrower_compliance` reads each covenant a certificate certifies down to the statement lines its schedule is calculated from ([FINANCIAL_PACKAGES.md](FINANCIAL_PACKAGES.md#certificates)). It sets each covenant against the one on file (missing, inactive, a different level or direction, lines added or left out) and values each line from the statements on file. When they differ it proposes the `set_up_covenants` call that restates them, with `replaces` and the certified figure. A line the statements keep with the opposite sign (capital expenditure as a negative, debt repaid as a fall in the balance) is signed so it adds up the way the certificate does. A percent cap is measured the platform's way, on the side's other uncapped lines. When the certificate measures it on EBITDA before any adjustment, the check says so.

## The workflow

The Borrower financials workflow ([WORKFLOWS.md](WORKFLOWS.md#borrower-financials)) takes a borrower's quarterly statements through the standard file import, stores the covenants again, and sets each test beside the certificate. Its tools read `deal_covenant_tests` and `covenant_test` and calculate nothing themselves. `record_borrower_covenant_value` writes a certificate reading on `COVENANT_CURRENT` under the `BORROWER_CERTIFICATE` source, the same place the Test tab reads it from.

## Functions

- `public.covenant_test(covenant, as_of, history, quarter)`: one covenant, line by line, with quarter-end history.
- `public.deal_covenant_tests(deal, as_of, quarter)`: every covenant on a deal.
- `public.covenant_library(as_of)`: definitions to copy from.
- `public.copy_covenant_definition(covenant, from, effective_from)`: copy a definition from a date.
- `public.recalculate_covenant(covenant)`: store the covenant and its borrower's statements again.
