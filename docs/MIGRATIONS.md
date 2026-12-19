# Migrations on the hosted project

On 2026-11-17 the hosted project's migration history was brought into line with `supabase/migrations`. Before that, most migrations had been applied under other version numbers, so `supabase db push` would have tried to replay them.

What was done:

- 80 history records whose version matched no file here were removed from `supabase_migrations.schema_migrations`. They were the same migrations applied under other versions, or in pieces. Each is kept, with the SQL it ran, in `supabase/remote-history/schema_migrations_removed_2026-11-17.json`. Removing a history record changes nothing in the schema.
- 105 files here were recorded as applied: 44 matched a removed record by name; 51 were checked by looking for every table, function, view, column, and index they create; 10 that only add data were checked by the codes they insert.
- Two pairs of files shared a version number. The second of each was renamed so every version is unique: `000611_entity_resolution_and_merge.sql` and `20261103153001_statement_line_attributes.sql`. Both were already applied.

`npx supabase db push --dry-run` now lists only what has not been applied.

## Still pending

`db push` would apply these 16. Look at each before pushing.

**Not applied.** What they create is missing on the hosted project:

| Migration | Missing |
|---|---|
| `00062_dq_set_based_evaluation` | 9 of its 10 data quality functions |
| `20261023140000_chat_skill_state` | `chat_conversations.skill_state` |
| `20261103090000_condition_expressions` | `compliance.rule_conditions.left_expression` and two compliance functions |
| `20261105160000_role_entity_security` | 6 of 10 tenancy access functions. **Changes who can see which records** |
| `20261114180000_chat_lessons_client_scope` | All of it |
| `20261031190000_fluid_surface_fund_records` | Most of the fund attributes it adds |
| `20261106160000_statement_import_attributes` | Most of the statement attributes it adds |

**Could not be checked.** These only update or backfill existing rows, so nothing shows whether they ran. Most are written to be safe to run again; read each first:

`20261026170000_market_cap_sums`, `20261028231000_fund_surface_sample_data`, `20261031140000_retire_legacy_position_framework`, `20261101153000_register_live_surfaces`, `20261104153000_position_roll_cashflows`, `20261105120000_nav_rec_source_backfill`, `20261113130000_market_cap_required`, `20261113170000_loader_identifier_grants`, `20261115131000_syndicate_status_backfill`.

To mark one as applied without running it: `npx supabase migration repair --status applied <version>`.

`20261206200000_nav_pack_reading`: the nine NAV statement attributes the pack reader writes (docs/NAV_PACK.md). Applied to the hosted project and recorded in `schema_migrations` on 2026-12-03.

`20261210100000_rec_suggestions`: the REC_DECISION value EXPLAIN and the five suggestion attributes on a decision record (docs/NAV_REPORTS.md, "Clearing breaks"). Metadata only. Applied to the hosted project with the seed `supabase/seed/reconciler_charter.sql` (which adds `suggest_rec_decision` to the Reconciler's tools) over pg in one transaction, after a rolled-back dry run, and recorded in `schema_migrations` on 2026-12-03. Its version is earlier than `20261210120000`, which was already applied, so `db push` would have skipped it.

`20270102100000_rec_findings_and_close_gate`: the REC_DECISION values VERIFIED and FIX, three finding attributes on a decision record, `CLOSE_SUBMITTED_BY` and `CLOSE_SUBMITTED_AT` on a close, and `FUND_CONTROLLER`, `FUND_NAV_APPROVER` and `FUND_CLOSE_TWO_PERSON` on a fund (docs/NAV_REPORTS.md, "Clearing breaks"). Metadata only. Apply it with the seed `supabase/seed/reconciler_charter.sql` (which adds `raise_rec_finding` to the Reconciler) before the code that reads it is deployed: until then a review cannot be submitted, so a close cannot be certified.

`20270104100000_rec_decision_evidence`: `DISPOSITION_EVIDENCE` on a decision record, the rows an agent's finding or suggestion rests on. Metadata only.

`20261222100000_heavy_work_limits` and `20261222110000_caller_scope` (docs/SCALING.md 2.1 and 3.2): not applied. The second replaces the value, record and link read policies, so run `npm run perf -- --pending` against hosted first.

## Applying a new migration

1. Dry-run it in a transaction that rolls back: `begin;` + the file + `rollback;`, run with `npx supabase db query --linked -f <file>`.
2. Apply it: `npx supabase db push` once nothing else is pending, or `npx supabase db query --linked -f <file>` followed by `npx supabase migration repair --status applied <version>`.
3. A request through `db query --linked` is cut off after about two minutes. A migration that does more than that, such as solving a formula for every record, has to be split, or run over a direct connection with `psql`.

**Not applied:** `20261202120000_fund_income_tolerance` adds the fund setting `FUND_INCOME_TOLERANCE_PCT` (metadata only). Without it the income check runs with its 5% default; only setting a fund's own tolerance needs it.

**Applied on 2026-12-04:** `20261212100000_accounting_bond_coupons` (docs/INVESTMENT_ACCOUNTING.md, "Bond coupon schedules and accrued interest"): security attributes Dated Date, First Coupon Date, Penultimate Coupon Date and End-of-Month Coupons; cash flow attributes Settle Date, Face Amount and Accrued Interest; event effects `INTEREST_BOUGHT` and `INTEREST_SOLD`; `event_types.accrued_interest`, returned by `setup_for`; `accounting_run_inputs` returns each event's `settleGiven` and `accruedInterest`. Seed: `supabase/seed/accounting_standard.sql` (the two event types, `accrued_interest` on Purchase and Sale, their posting rules and the cash flow types Accrued interest bought and sold). Run the seed after the migration. Applied with the seed over pg in one transaction and recorded in `schema_migrations`; the accounting db tests passed rolled back first, and Halyard re-ran on Cash and GAAP with every account total, entry, lot and flag unchanged.

**Applied on 2026-12-03:** `20261211100000_accounting_position_ledger` (docs/INVESTMENT_ACCOUNTING.md, "Book tabs on a position and a facility"): `accounting_activity` returns `broughtForward` and `accrualDays`. Function only, no seed. The accounting db tests, with it loaded, passed on hosted inside a rolled-back transaction, and `npm run perf -- --pending` passed (`accounting_activity` reads 222 buffers, up from 76, for the brought-forward balances). It was applied over pg in one transaction and recorded in `schema_migrations`.

**Applied on 2026-12-03:** `20261210110000_accounting_adjustments_methods` (docs/INVESTMENT_ACCOUNTING.md, "Rate adjustments, true-ups and principal methods"): the ADJUSTMENT contract kind, the ADJUSTMENT_REASON, ADJUSTMENT_APPLIES_TO, ADJUSTMENT_PAYS, PRINCIPAL_METHOD and PREPAYMENT_APPLICATION lists and six contract attributes, `accounting.accrual_segments` pay_date / payment_end / adjustment, `accounting.runs` true_ups and restated, `accounting.policies.security_id`, `accounting_write_run` writing them, `accounting_activity` returning `trueUps`, the read `accounting_restated`, and `accounting_set_policy` taking `p_security_id` and AMORTIZATION_RECAST. No seed. Its db test (`scripts/db-tests/accounting-adjustments.ts`) and the other accounting db tests, with it loaded, passed on hosted inside a rolled-back transaction, and `npm run perf -- --pending` passed. It was first numbered 20261210100000, which another branch's `20261210100000_rec_suggestions` already holds on hosted, so it was renumbered; it was applied over pg in one transaction and recorded in `schema_migrations` as 20261210110000. The worker was restarted and Halyard re-run on both bases with every account total and flag unchanged.

**Applied on 2026-12-03:** `20261209100000_accounting_borrowings` (docs/INVESTMENT_ACCOUNTING.md, "Borrowings, reset periods and first-out / last-out"): the BORROWING effect and AMOUNT amount key, `accounting.borrowing_segments`, `accounting.runs.sweeps`, the pay-day and first-out / last-out attributes, the AAL_PIECE list, the FACILITY_CONTRACT relationship, `accounting_write_run` writing borrowings and the sweep, and the read `accounting_borrowings`. Apply it with the seed `supabase/seed/accounting_standard.sql`, which adds the borrowing event types, roles, accounts 2200, 2210, 5100 and 5110, their map rows and rules. Its db test (`scripts/db-tests/accounting-borrowings.ts`) passed on hosted inside a rolled-back transaction, and `npm run perf -- --pending` passed. It was applied with the seed over pg in one transaction and recorded in `schema_migrations`.

**Applied on 2026-12-17:** `20270550100000_portfolio_overrides` with the seed `supabase/seed/portfolio_overrides.sql`. A manager can override an open attribute (Industry first) for one portfolio; `compliance.group_membership` and `compliance.clo_diversity_rows` read the override beside the global value, and `public.set_portfolio_override` / `public.clear_portfolio_override` write it. It was first numbered `20270470100000`, which the hosted history already had as `crm`, so it was renumbered past the latest version. Before it ran, the hosted definitions of the two re-issued functions were compared with the ones it starts from and matched. A rolled-back dry run of the migration and seed came first. They were then applied through the Management API in one transaction with a 3s `lock_timeout`, together with the `schema_migrations` row. `scripts/db-tests/portfolio-overrides.ts`, `guard:db` and `npm run perf -- --pending` were not run (no `DATABASE_URL` in this session).

## Applied on 2026-12-03: 20261208100000_accounting_currency_fees and supabase/seed/accounting_standard.sql

Its db test (`scripts/db-tests/accounting-currency.ts`) passed on hosted inside a rolled-back transaction first, and `npm run perf -- --pending` showed no change to the accounting reads. The migration and the seed were then applied in the same way as the commitments migration below: one transaction over `DATABASE_URL`, a 20s `lock_timeout`, and the `schema_migrations` row. The migration adds:

- the UPFRONT_FEE and EXIT_FEE effects, and the FEE face move cause;
- each journal line's `currency` and `local_amount`, each lot's `currency` and `redemption`, each relief's `fx_gain`, and each amortization segment's `redemption`, written by `accounting_write_run` and returned by `accounting_activity` and `accounting_transactions`;
- the interest contract attribute CONTRACT_EXIT_FEE_RATE, in a new Fees section;
- NO_FX_RATE in the flags that stop `accounting_lock_day`.

The seed added these shared rows:

- the up-front fee and exit fee event types;
- accounts 2150 Deferred fee income, 4510 Realized foreign exchange gain (loss) and 4610 Net change in unrealized foreign exchange gain (loss), with their roles and map rows;
- the posting rules for both fees;
- the UPFRONT_FEE and EXIT_FEE CASHFLOW_TYPE values.

Halyard Senior Credit Fund II was re-run on Cash and GAAP afterwards on a restarted worker. Every account total, the entry counts (36 and 408), the flags, the lots and the reliefs are the same as before. See [INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md), "Currencies and fees".

## Applied on 2026-12-03: 20261207100000_accounting_commitments and supabase/seed/accounting_standard.sql

Its db test (`scripts/db-tests/accounting-commitments.ts`) passed on hosted inside a rolled-back transaction first. The migration and the seed were then applied in the same way as the ledger migration below: one transaction over `DATABASE_URL`, a 20s `lock_timeout`, and the `schema_migrations` row. The migration adds:

- the COMMITMENT_INCREASE and COMMITMENT_DECREASE effects;
- `accounting.commitment_segments`, written by `accounting_write_run`;
- the `commitments` array that `accounting_activity` returns.

The seed added these shared rows:

- the commitment fee, loan-funded interest, commitment increase and decrease, and commitment fee accrual event types;
- accounts 1120 Fee receivable and 4110 Commitment fee income;
- their posting rules;
- four CASHFLOW_TYPE values.

Halyard Senior Credit Fund II was re-run on Cash and GAAP afterwards. See [INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md), "Commitments, unfunded fees and loan-funded interest".

## Applied on 2026-12-03: 20261206100000_accounting_ledger and supabase/seed/accounting_standard.sql

Its db test (`scripts/db-tests/accounting-ledger.ts`) passed on hosted inside a rolled-back transaction first. The migration and the seed were then applied over a direct connection (`DATABASE_URL`) in one transaction with a 20s `lock_timeout`, together with the migration's `supabase_migrations.schema_migrations` row. The migration adds:

- amortization segments;
- account headings (`is_header`);
- `accounting_transactions` and `accounting_setup`;
- the `accounting_set_policy` that stamps settings with `clock_timestamp()`.

The seed re-ran the shared chart (11 headings) and the amortization rules. Halyard Senior Credit Fund II was re-run on Cash and GAAP afterwards, and both succeeded. See [INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md), "The ledger views".

## Applied on 2026-12-03: 20261203140000_fund_rec_materiality and supabase/seed/reconciler_charter.sql

Both were dry-run together in one transaction that rolled back, then applied in two transactions with a 3s `lock_timeout`: the migration first, recorded with `migration repair`, then the seed. The migration adds the fund setting `FUND_REC_MATERIALITY_BPS` (metadata only, on the one fund template); no fund sets it yet, so every fund uses the 5 basis point default. The seed rewrote the shared Reconciler to the reconciliation standard ([RECONCILIATION_STANDARD.md](RECONCILIATION_STANDARD.md)): a 4,437-character charter and 24 tools. No client had its own copy of the Reconciler, so every client's reconciliation runs read it. Published workflows keep their version: a client gets the Reconciler on its reconciliation steps when it publishes the templates again.

## Applied on 2026-12-02: 20261203100000_operations_hub and supabase/seed/operations_hub.sql

A rolled-back dry run came first: the migration, the seed and a scoring of the 18 facility rules in one request that ended by raising its results, so everything rolled back; a read afterwards confirmed nothing was left. The first dry-run check found `PAYMENT_STATUS` already on `CASH_FLOW` (from `00017`), which the migration's upsert would have moved onto `PAYMENT`; the payment's status was renamed `PAYMENT_BANK_STATUS`, and the attribute upsert no longer moves a field that belongs to another record type. The migration was then applied through the Management API in one transaction with a 3s `lock_timeout`, together with its `supabase_migrations.schema_migrations` row, and the seed in a second transaction. It is schema and metadata only (five record types, their fields, lists and links, and the Funds module's new contents); the seed added 132 records, 1,315 values and 178 links in BILL_MCMahON (Halyard SCF II Funding I under Halyard Senior Credit Fund II, its revolver and 36 pledged loans, bank balances, payments, transfers and borrowing base reports) and the 18 facility rules. The facility rules were scored once for 2026-12-02, so the Operations hub opens with stored results: borrowing base $257.9m against the $258.4m reported, second lien and the rate schedule in breach. `cashflow` `PAYMENT_STATUS` stayed on `CASH_FLOW`. `npm run perf -- --pending` was not run: this session had no `DATABASE_URL`. The migration adds no function, index or policy.

## Run on 2026-12-01: supabase/seed/nav_pack_document_template.sql

Dry-run in a transaction that rolled back, then run over a direct connection. It published the shared NAV statement document template, version 1 (16 sections for the parts of the NAV pack, 7 topics). Minutes later its five statement and schedule sections were made top-level in place (they had been nested under a "Financial statements" heading packs do not print), its search routes were cleared to be rebuilt, and the seed file was changed to match; no other document had used it. The Halyard Senior Credit Fund II Q2 and Q3 2026 packs and the T. Rowe Price OHA Select 10-Q were then kept as NAV statements of their funds and read again, so each is tagged by part. The NAV reconciliation was republished for BILL_MCMahON as version 3, with the "Keep the report for search" step.

## Applied on 2026-12-01: 20261202110000_match_rule_auto_score

Dry-run in a transaction that rolled back, then applied over a direct connection in one transaction together with the match-rule block of `supabase/seed/001_seed_data.sql`, and recorded with `migration repair`. Renumbered from `20261201230000` so it comes after the version above. It adds `auto_score` and `domain_codes` to `metadata_register.match_rules` and grants the service role read access to the rules and their clauses, which the file loader had been refused. The seed gave `LEGAL_ENTITY`, the only rule, the types FUND, ISSUER and INVESTOR; its auto score is left blank (97). Afterwards the loader read the rule with its five clauses, and a check of Halyard Senior Credit Fund II's positions matched an exact name and suggested a close one (95%). See [MATCHING.md](MATCHING.md).

## Applied on 2026-12-01: 20261202100000_nav_chart_gains_heading

Dry-run in a transaction that rolled back, applied with `db query --linked -f`, checked, and recorded with `migration repair`. It replaces the match rules of three NAV chart lines (`NAV_OP_REALIZED`, `NAV_OP_REALIZED_OTHER`, `NAV_OP_UNREALIZED`) so that, under the usual "Net realized and unrealized gain (loss)" heading, unrealized gains no longer load as realized. It changes no record.

**Older and not applied:** `20261201220000_compliance_certificate_document_type` is on this branch but not on the hosted project. Its version is now earlier than the latest recorded one, so a plain `db push` passes over it. Apply it by hand (`db query --linked -f`, then `migration repair --status applied`), or push with `--include-all`.

## Applied on 2026-11-30: 20261201130000_grid_summaries

Applied over a direct connection (`pg` with `.env` `DATABASE_URL`) in one transaction with a 3s `lock_timeout`, under version 20261202140000. That version was already recorded for `20261202140000_view_scope_matching_ids`, so the hosted history kept that row and has none for real estate credit. The file was renamed to 20261202160000 when it was merged with view scopes, and that version was recorded as applied on hosted on 2026-12-02, with the file's SQL, without running it again. Before it ran, the script checked that `reporting.grid` was still the definition the migration was built from. It replaces only that function, adding summary views (group by, totals, orderings, key filters), and keeps the population filter. Afterwards `scripts/db-tests/view-summaries.ts` and `npm run perf` passed. A later change to `reporting.grid` starts from this version.

## Applied on 2026-11-30

`20261201120000_dq_rules_follow_entity_types` was applied over a direct connection (`pg` with `.env` `DATABASE_URL`; the Management API was returning 502s) in one transaction with a 3s `lock_timeout`, and recorded in `supabase_migrations.schema_migrations` with its SQL. Before it ran, the script checked that `rule_applies_to_client`, `rule_visible_to_caller`, `dq_rules_for_client` and `dq_rule_save` were the definitions the rolled-back dry runs had used. It only replaces functions and adds `tenancy.client_domain_on`. Afterwards Harbor Lite (curated) listed 91 rules on its six types with rules, down from 179 on 36, and Bill McMahon (full catalog) still listed 179. It was applied ahead of `20261130120000_restricted_attributes`, `20261201090000_review_item_choices` and `20261201110000_buy_amount_attributes`, which are still pending. None of them redefines a function this one changes, so applying them later keeps it.

## Applied on 2026-11-29

`20261129180000_dq_dashboard_receipts_join` was applied over a direct connection in one transaction with a 3s `lock_timeout`, and recorded in `supabase_migrations.schema_migrations`. A rolled-back run first returned the same dashboard result as the old definition for four scopes. It edits `public.data_quality_dashboard` in place, so a later redefinition has to keep the `golden_master.value_receipts` join.

`VACUUM (FULL, ANALYZE) entity_instances.master_entities` was then run, in under a second. A large delete had left 5,149 rows in 3,106 pages (314 afterwards; indexes 4,863 to 406), which made `npm run perf` fail on the sidebar counts. Autovacuum does not give that space back, so after another mass delete compare the table's pages with its rows. It locks the table while it runs, and the lock timeout has to be set on a session connection (the pooler's port 5432, not 6543).

`20261129140000_clo_diversity_term` and `supabase/seed/clo_diversity_rule.sql` were applied together through the Management API, in one transaction, and the migration was recorded in `supabase_migrations.schema_migrations`. A rolled-back dry run against the live definitions came first. The migration was first numbered `20261127130000`, but the hosted history already had `20261127130000_certified_populations`, so it was renumbered past every applied version before it ran.

The migration patches `compliance.eval_clo_term` in place: it inserts the DIVERSITY kind ahead of the function's final unknown-kind error, so the live definition (which carries unmerged work, see below) keeps every other branch. Every function it calls was checked against the hosted signatures first.

The seed created the rule `CLO_DIVERSITY` and enrolled the five CLO funds already scored on CLO WARF. Afterwards, the engine scored Granite Peak 32.41 (minimum 30), Harborview 31.16 (minimum 32, breach), Lakeshore 33.14, Summit Ridge 33.17 and the rule-library sample 30.62 (minimum 55, breach). A pro forma buy of a Utilities loan cured Harborview (32.15), and the breakdown summed to the engine's score. No pro forma records were left behind.

The hosted history still holds migrations from `20261124140000` to `20261129130000` that are not in this repository, apart from `20261128050000`.

## Applied on 2026-12-02

`20261202160000_real_estate_credit` was applied through the Management API, in one transaction with `supabase/seed/re_credit_deals.sql`, after a dry run of both in a rolled-back transaction, and recorded in `supabase_migrations.schema_migrations` with its SQL. It adds the real estate credit record types (property, property period, lease, milestone, covenant, reserve), their attributes and links, and the seven deal tabs shown only for Real Estate Credit deals. The seed added five sample deals to the client that holds the pipeline samples (135 records, 1,191 values, 136 links). The tabs need the web app built from the same change.

`20261203110000_property_operating_statement` was applied over a direct connection (`pg` with `.env` `DATABASE_URL`) in one transaction with the updated `supabase/seed/re_credit_deals.sql`, after a dry run of both in a rolled-back transaction, and recorded with `migration repair`. It is metadata only: the Budget basis, the period's months covered, and the operating statement's lines on the property period (concessions, credit loss, recoveries, parking, eleven expense lines, replacement reserves, tenant improvements, leasing commissions, non-recurring capital, interest and principal); the existing totals are renamed "(Reported Total)". The seed re-ran the five sample deals with every line, an underwriting year for stabilized properties, a 2026 budget and a nine-month year to date (154 records, 2,442 values, 155 links; 50 periods, every expense total equal to its lines). `npm run perf -- --pending` did not measure it, because it locks metadata tables the app reads; it adds no function, index or policy.

## Applied on 2026-12-04

`supabase/seed/explicit_rule_targets.sql` was run first (176 blank rows filled, 114 rows added: 290 rows noted "when targets became explicit"), then `20261218100000_targets_are_thresholds_only` through `db query --linked`, recorded with `migration repair --status applied`. Both were dry-run together in a rolled-back transaction that scored all 116 active rules before and after: limits and statuses matched except HSCF2 Fund's per-strategy targets (now scored; Senior Secured is a hard breach) and four OCIO empty-book results (now carry the sleeve's target). Every active rule was then rescored as of 2026-12-04 and 2026-12-05 (the database clock's date): 1,390 results each.

## Applied on 2026-11-28

`20261128050000_dq_blank_shortcut_again` was applied through `db query --linked` after a dry run in a transaction that was rolled back, and recorded in `supabase_migrations.schema_migrations` with its SQL. `migration repair` could not record it, because the file was on a branch the linked checkout did not have. Before it ran, two hosted functions still treated a rule written "ATTRIBUTE IS NULL OR ..." as passing a blank: `public.data_quality_dashboard` and `public.load_batch_quality`. Both now ask `data_quality.rule_passes_when_blank`, and signed-in users can still run them. `npm run perf -- --apply` showed no case changing by more than 0.1% of its baseline.

## Applied on 2026-11-27

`20261127120000_blank_fund_row_reads_limit_line` was applied through the Management API after a dry run in a transaction that was rolled back, and recorded in `supabase_migrations.schema_migrations`. The live `compliance.resolve_threshold` was first compared with the `20261121120000` definition the migration starts from, and the two matched: none of the migrations applied here since 2026-11-24 had changed it. Before the change, no enrolled row on the hosted project was blank on a rule with a limit line, so no existing result changed.

`supabase/seed/clo_book.sql` was then run, after a rolled-back dry run that scored Harborview CLO 2021-2 through the engine. The first dry run failed and wrote nothing: `CLO_CONC_CCC` has four active versions here, and the enrollment insert made one row per version. The seed now enrolls each rule from its version in force. The run created 457 `CLOB-*` records with their values and links, and 140 enrollment rows: the five CLO funds of the client that owns `CLOS-FUND`, in every CLO rule, plus each fund's rank-2 industry row. It also added `clo` and the three CLO record types to the Funds module. Afterwards every one of the five CLOs scored on every CLO rule, with no NO_DATA lines.

`20261127230000_surface_handoffs` was applied with `db query --linked -f`, after a rolled-back dry run, and recorded with `migration repair` once the table and its two row-security policies were confirmed. It only adds `public.surface_handoffs`, so no existing result changes. `supabase/seed/clo_handoff.sql` was then run: one handoff, `CLO` → `clo`, on the platform `FUND_SURFACE` (no client has its own copy). From then on a fund with a `FUND_CLO_TRANSACTION` link opens on the CLO surface.

Note: the hosted history holds 35 migrations from `20261124140000_client_catalog_tree` to `20261127100000_score_rules_once_over_funds` that are not in this repository's master or in any branch on GitHub. Bring them into the repository before the next `db push`.

## Applied on 2026-11-25

`20261125200000_coverage_through_links` was applied through `db query --linked` and recorded as applied, after dry runs in transactions that were not committed. Each dry run included `scripts/db-tests/coverage-walk.sql`. It was first written as `20261125180000`, which `20261125180000_consensus_resolutions` already used, and was renamed before it was recorded. It adds `relationship_types.coverage_from_side` and sets it for all 77 relationship types on the hosted project. A parent covers its children: an issuer covers its securities, and a security and a fund each cover their positions. It makes `ops.responsibility_lineage` walk by that setting, in either direction and from many records at once. It adds upstream records (the parents of covered records) to `ops.in_universe`, and adds `public.universe_records`. The one fund responsibility on the hosted project now covers 5 funds and 1,638 positions; before, it covered nothing under the fund. Four types with no links are left unset: `BENEFICIAL_OWNER`, `COUNTERPARTY`, `ENTITY_FACILITY`, `PARENT_ENTITY`.

`20261125210000_fund_structure_attribute` was dry-run in a transaction that did not commit, applied in one transaction through `db query --linked`, checked, and recorded with `migration repair`. It adds the `FUND_STRUCTURE` list (Public BDC, Closed-end, Open-end), registers the `FUND_STRUCTURE` field on funds as a dropdown, and assigns it beside Fund Type on `FUND_STANDARD`. It changes no record. The fund overview's Capital accounts and Shareholder filings tabs read it; the page used to guess the structure from the fund's name. `20261031190000_fluid_surface_fund_records` is no longer needed for this field. It is still not applied, and applying it would add its two sample funds and `LISTING_STATUS` and `ACCOUNTING_BASIS`.

`supabase/seed/fund_structure.sql` was run after it. It records the structure of 15 Halyard sample funds (2 public BDCs, 13 closed-end), skips any fund that already has one, and can be run again. Every other fund has none, so its overview shows neither tab until someone sets it.

## Applied on 2026-11-24

`20261124090000_required_parents` was applied through `db query --linked` after a dry run in a transaction that was not committed, and recorded as applied. It adds `relationship_types.required_unless_attribute_code`, exempts library covenants from needing a deal, and links four sample securities to their sample issuers. `supabase/seed/ocio_harbor_lite.sql` was run again after it: Harbor Lite now has 22 issuer records with its 113 securities linked to them, and the Securities, Market Data and Deals modules turned on. One record on the hosted project still has no required parent, by decision: the cash match `HSCF2-FUND-MATCH-20260930-HSCF2-BTX-11-mw46kev8`.

## Seed re-applied on 2026-11-23

`supabase/seed/ocio_harbor_lite.sql` was run again on the hosted project, after a dry run in a transaction that was not committed. It replaces Harbor Lite's two JSON attributes (`OCIO_TARGET_MATRIX`, `OCIO_PACING_OVERRIDES`) with the `OCIO_TARGET` entity type: one Allocation Target record per fund, hierarchy and level, linked by `OCIO_TARGET_FUND`, with each minimum, target and maximum as its own attribute. It created 74 records holding 175 values and deleted the two attributes and their 18 seeded values; no hand-entered value existed. No migration was involved.

## Applied on 2026-11-21

`20261114160000_compliance_capacity_and_proforma` (never applied before; the new capacity path needs its proforma functions) and `20261121130000_capacity_reads_the_evaluator` were applied together in one transaction through the Management API, after a dry run in a rolled-back transaction, and recorded in `supabase_migrations.schema_migrations`.

Later the same day, 18 more files were brought into line, in one transaction, after a rolled-back dry run. A regression guard compared the rule evaluator's results for two deals across every allocation-eligible fund before and after (362 rows, identical) and would have rolled back on any difference:

- Applied: `00062_dq_set_based_evaluation`, `20261023140000_chat_skill_state`, `20261103090000_condition_expressions`, `20261106160000_statement_import_attributes`, `20261109180000_client_auth_requirements`, `20261113130000_market_cap_required`, `20261114180000_chat_lessons_client_scope`, `20261117150000_import_resolution_status`, `20261120120000_attribute_dropdown_lists`, `20261120170000_security_directory_parent`. `condition_expressions` also redefines `compliance.eval_operand`, which the later, already applied `20261113090000_read_functions` owns; the live definition was kept.
- Recorded as applied without running, because their effect was already there: `20261026170000_market_cap_sums`, `20261113170000_loader_identifier_grants`, `20261115131000_syndicate_status_backfill`, and five applied before under other versions with identical SQL: `20261120143000_entity_search_enabled`, `20261120153000_search_main_entity_types`, `20261120154500_search_hide_market_parties`, `20261120201000_dq_scores`, `20261120214500_dq_consensus`.

`client_auth_requirements` gives every client the permissive default (password allowed, no MFA). The access-token hook it adds is not active until it is turned on in the project's Auth settings.

Still to do:

- `20261121130100_retire_old_capacity_path` drops `compliance.fund_security_capacities`. The deployed app no longer calls it; apply when you want it gone.
- `20261121120000 fund_thresholds_only` is applied on the hosted project but is in no branch of this repo. Its SQL is in `supabase_migrations.schema_migrations.statements`. Add it here as a file so a fresh database matches.
- Not applied, and need a decision:
  - `20261028231000_fund_surface_sample_data` would delete and rewrite 1,044 attribute values of the HSCF2 sample fund.
  - `20261031190000_fluid_surface_fund_records` adds two sample funds (6 records, 3 attributes).
  - `20261105120000_nav_rec_source_backfill` adds 3 records and 150 values for NAV reconciliation.
- Fail on the hosted project as written:
  - `20261031140000_retire_legacy_position_framework`: the view `public.position_master` still depends on `read_projections.position_master`. The legacy tables are empty.
  - `20261101153000_register_live_surfaces`: its `ON CONFLICT` target has no matching unique constraint on hosted.
  - `20261104153000_position_roll_cashflows`: the HSCF2 cash flows it inserts are already there (41 rows), and the insert hits its own duplicate.

## Applied on 2026-11-22

Each was applied through the Management API in its own transaction and recorded in `supabase_migrations.schema_migrations`. The first two had a dry run on the hosted project in a rolled-back transaction first.

| Migration | What it does |
|---|---|
| `20261122100000_nav_report_chart` | The NAV chart lines a filed report needs, the report wording on every chart line (115 lines), the statement's comparative date and report checks, and three fund settings (capital model, management fee basis, performance fee basis). Metadata only. The web app deployed before it shows every chart line on the NAV statement tab, so the new lines show there empty until the app built from the same change is out |
| `20261122110000_report_trigger` | The `REPORT` trigger source: a stored file read as a filed report records one `REPORT_RECEIVED` event, and a trigger that fits starts one run given that file. `workflow_trigger_save`, `job_run_workflow_triggers` and `workflow_triggers_wake_events` are copied whole from their last version with only the REPORT branches added; before applying, the live functions were compared with those copies and differed only there. Tested by `scripts/db-tests/report-trigger.ts` |
| `20261122120000_attribute_aliases_service_role` | Lets the service role read field aliases. Since `20261119190500_semantic_aliases`, every Load data upload that needed a fresh column plan failed on the hosted project with "permission denied for table attribute_aliases" |
| `20261122130000_position_type_report_wording` | The asset classes a schedule of investments prints ("First Lien Debt", "Common Stocks") as synonyms on the position type list, so positions from a filed report get a type on the list |
| `20261122140000_position_link_direction` | Sets `POSITION_FUND` and `POSITION_SECURITY` to the position-as-parent definition `00009_entity_relationships` gives. See below |
| `20261122180000_provisional_scopes` | Step 1 of [PROVISIONAL_RECORDS.md](PROVISIONAL_RECORDS.md): `provisional_scopes`, held-record columns on `load_batch_records` (and `action` widened to 12 characters), `load_batch_links`, and `entity_instances.scope_for_caller`. Schema only; nothing writes to it yet. A dry run on the hosted project in a rolled-back transaction came first: the 11 existing batch records passed the new checks, and neither `anon` nor `authenticated` can reach the new tables |

### Found on the hosted project

- **Position links defined the other way round.** On the hosted project, `POSITION_FUND` and `POSITION_SECURITY` had the fund or security as the parent (one to many) since the project was created on 2026-10-02, against `00009_entity_relationships` and every reader. The loader orients a new link by that definition, so a load wrote links the readers did not see. `20261122140000` corrects the definition. Links already stored were not changed, except the 390 the OHA report load wrote that day, which were turned round to match.
- **Still to do:** 6,138 `POSITION_FUND` and 7,776 `POSITION_SECURITY` links from 2026-10-02 and 2026-10-23 are stored the other way round. The fund page, the fund and cash reconciliations and allocations do not see those positions. Turning them round is a change to records: decide first whether the positions they link are still wanted.
- **Still to do:** `DEAL_FUND` is defined in the migrations but missing on the hosted project, and `Deal_Security` is on the hosted project but in no migration.
- **Still to do:** the service role cannot read 17 other tables a signed-in user can (among them `entity_instances.source_attribute_values` and `metadata_register.template_attribute_assignments`). Nothing in the NAV reconciliation needs them. Grant them only where a service-role reader needs them.

## The 2026-11-20 security migrations

`20261120100000_tenancy_hardening` to `20261121000000_reconcile_audit_with_master` came from the tenant-isolation audit (merged 2026-11-22). They were written on a branch cut before master's later migrations, so `20261122150000_notify_collect_client_and_open_check` puts together the one function both sides replaced (`public.job_run_notify_collect`: the client id from the audit, the open-step check from `20261121150000`). Apply it after them on the hosted project too.

The audit also edited a dozen applied migrations so the chain builds on an empty database. Those edits were not kept: an applied migration is never edited. A fresh build is `scripts/db-replay/replay.sh`, and where a file cannot apply there, `scripts/db-replay/legacy.txt` says how it is applied. Three of the audit's fixed copies are used that way, mode `patched`, from `scripts/db-replay/patches/`: `20261024140000_dq_compiled_rule_sql`, `20261105160000_role_entity_security` (it creates `tenancy.entity_ancestors`, which the security migrations need) and `20261109181221_scope_unassigned_attributes`. The files in `supabase/migrations` are as they ran on the hosted project.

## Function grants

PostgREST exposes every function in the API schemas, so a function's grants are the first check on who can call it. Since `20261120101000_function_lockdown.sql`:

- A new function is not executable by PUBLIC or anon. The migration that creates it grants what it means to open.
- A function created in `public` still reaches `authenticated` and `service_role` through Supabase's default grant. A function created in any other schema (`tenancy`, `compliance`, `ops`, `golden_master`, ...) gets no grant at all: `GRANT EXECUTE ON FUNCTION ... TO authenticated` (and/or `service_role`) explicitly, or it cannot be called.
- Never `REVOKE ... FROM PUBLIC` alone. Supabase also grants anon and authenticated directly, so revoke from each role you mean: `REVOKE ALL ON FUNCTION f(...) FROM PUBLIC, anon, authenticated;` then grant back what is needed.
- The only functions anon may run are `public.workflow_portal_get(text)` and `public.workflow_portal_submit(text, text, jsonb, text)`.
- A SECURITY DEFINER function sets its own `search_path`, and checks the caller first: `PERFORM tenancy.assert_entity_access(p_entity_id, 'READ')` for a record id, or its own client check.

`supabase/tests/09_function_grants.sql` checks all of this over the whole catalog, and `10_definer_sweep.sql` calls every SECURITY DEFINER function a signed-in user can call with another client's ids and fails on any of that client's data in the answer.

## Upserting links

Since `20261120108000_relationship_history.sql`, `entity_instances.entity_relationships` keeps a link's history: an ended link stays as a row, and the four-column UNIQUE constraint is replaced by a unique index on current links only (`WHERE system_to = '9999-12-31 23:59:59+00'`). A new migration that upserts current links must name that index's predicate, or Postgres finds no matching constraint:

```sql
INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_code, valid_from, ...)
VALUES (...)
ON CONFLICT (parent_entity_id, child_entity_id, relationship_code, valid_from)
    WHERE system_to = '9999-12-31 23:59:59+00'
DO NOTHING;
```

Older migrations that use `ON CONFLICT` on the four columns alone ran before this one and are left as they are. API callers can only end a link; to change one, use `entity_instances.revise_relationship`.

## Pushing what is pending

Push in version order, all at once (`npx supabase db push --include-all`, after the dry run), not the 2026-11-20 files on their own:

1. The pending files listed above, and anything `db push --dry-run` lists from after the 11-17 snapshot, in version order. `20261031140000` comes before `20261105160000`, which has to run before the security migrations: it creates `tenancy.entity_ancestors`, and its `tenancy.is_entity_restricted` is replaced by 20261120100000. Run after them, it would put the old function back.
2. `20261118210000_agents` and `document_refile` shared a version. `document_refile` is now `20261118210001` (see "Versions made unique on 2026-11-23" below).
3. The 2026-11-20 security migrations, last, in order: `20261120100000_tenancy_hardening` (needs `tenancy.client_auth_requirements` from 20261109180000 and `ops.workflow_service_accounts` from 20261116130000), `20261120101000_function_lockdown`, `20261120102000_compliance_tenant_scope`, `20261120103000_shared_table_reads`, `20261120104000_job_queue_scope`, `20261120105000_merge_entities_repair`, `20261120106000_bitemporal_integrity`, `20261120107000_worker_scope`, `20261120108000_relationship_history`, `20261120130000_compliance_rule_version_atomic` (and any later 20261120 file). Several replace a function "with the body already in the database"; those bodies assume every earlier file has run.

## Testing the chain

`npm run db:replay` builds a database from the migrations on plain Postgres with pgvector (`scripts/db-replay/shim.sql` stands in for what a Supabase project provides, with Supabase's starting grants). CI then runs `npm run guard:db`, `npm run test:db` and `bash scripts/db-test.sh --db-url "$DATABASE_URL"`, which checks every version is recorded (a file `legacy.txt` lists as broken may be missing), loads `supabase/tests/fixture.sql` (two clients, A and B) and runs `supabase/tests/NN_*.sql`. Each test file runs in a transaction that rolls back and fails on any check that fails.

`scripts/db-test.sh` without `--db-url` builds its own throwaway cluster from `supabase/tests/supabase_stub.sql` and applies every file as the Supabase CLI would. It refuses to start if two files share a version, and it stops at the migrations `legacy.txt` lists, so use the replay for a full build.


## Applied on 2026-11-22: 20261122200000_nav_pack

The NAV pack's record types (trial balance lines, capital accounts, valuation support, FX translation), their lists, links, templates and column headings, the fund's pack and FX settings, a fee step-down, and the notes flag on a statement. Metadata only: no records. Every code it adds was checked to be new on the hosted project first, so its `ON CONFLICT ... DO UPDATE` touched nothing already there, and it runs twice without change. Applied through the Management API after a dry run in a rolled-back transaction, and recorded.

It was first dated `20261122150000`, which `20261122150000_notify_collect_client_and_open_check` already uses, and the hosted project had `20261122160000` to `20261122190000` applied, so it was redated to run after them.

Found on the hosted project: `20261122160000_entity_views`, `20261122170000_surface_blueprints`, `20261122180000_provisional_scopes` and `20261122190000_relationship_reads_set_check` are applied there but are in no file on master. Their SQL is in `supabase_migrations.schema_migrations.statements`. `20261122150000_notify_collect_client_and_open_check` is on master and not applied there.

## Applied on 2026-11-23: the audit migrations and everything after them

The web app deployed from master called functions the hosted project did not have. The first one seen was `golden_master.write_value`, which every manual override now writes through. The others were `create_rule_version`, `revise_relationship`, `evaluate_rule_for_client`, `job_run_notify_claim` and `workflow_worker_entity_access`. The 2026-11-20 security migrations had been merged without being applied.

These 26 were applied in version order, in one transaction, through the Management API. A dry run in a rolled-back transaction came first, with `lock_timeout` 10s and `check_function_bodies` off, as `pg_dump` does:

`20261120100000` to `20261120108000`, `20261120130000`, `20261121000000`, `20261121130000`, `20261121130100`, `20261121150000`, `20261121170000`, `20261122004300`, `20261122150000`, `20261122160000_feed_loads_keep_history`, `20261122170000_entity_codes_per_client`, `20261122180000_golden_source_as_known`, `20261122190000_explain_golden_source`, `20261122200000_population_preview_in_database`, `20261122210000_reresolve_golden_in_batches`, `20261122220000`, `20261122230000`, and `20261123052600_entity_restricted_fast_path_scoped`.

Three things differ from a plain `db push`:

- **Six versions are taken on the hosted project.** `20261122160000` to `20261122210000` are recorded there for other migrations (`entity_views`, `surface_blueprints`, `provisional_scopes`, `relationship_reads_set_check`, `nav_pack`, `dq_rules_describe_exceptions`), so master's files with those versions are applied but not recorded. `db push` sees those versions as applied and will not run them again.
- **`20261120103000_shared_table_reads` ran in a hosted edition.** The hosted project has no `data_connections`, `data_loaders`, `import_maps` or `import_executions`, although `00015` is recorded there. The policy changes on those four tables were wrapped in `to_regclass(...) IS NOT NULL`, so they did nothing there. The SQL that ran is what `statements` records.
- **`20261123052600_entity_restricted_fast_path_scoped` is new.** `tenancy_hardening` counts only the owning client's grants. The hosted project had already restored the no-grants shortcut (`20261120234000 entity_restricted_fast_path`, in no file here). Applied in order, the hardening would have dropped that shortcut. The new migration keeps both, so a fresh database ends the same.

Before: no grant crossed clients and no support session was open, so the audit's two data clean-ups changed nothing. After: all six functions exist, `metadata_register.evaluate_*_formula` run for the service role only, and the 20 free versions plus `20261123052600` are recorded.

Still not applied on the hosted project: the six older migrations under "Still pending" above, left as they were.

## Versions made unique on 2026-11-23

Merging master into the provisional-scopes branch left eight versions used by two files each (three for `20261122200000`). The hosted project records one row per version. For each version, the file it recorded is the one named in `supabase_migrations.schema_migrations.name`, and that file kept its version. The other file was renamed. Where it sorted before the recorded file, it moved to one second before the shared version. Otherwise it moved to one second after. That way the replay order did not change.

| Was | Now | On the hosted project |
|---|---|---|
| `20261118210000_document_refile` | `20261118210001` | applied (`public.document_refile` exists), recorded by repair |
| `20261122160000_feed_loads_keep_history` | `20261122160001` | applied (`golden_master.supersede_value`), recorded by repair |
| `20261122170000_entity_codes_per_client` | `20261122165959` | applied (`entity_instances.entity_id_for_code`), recorded by repair |
| `20261122180000_golden_source_as_known` | `20261122175959` | applied (`golden_master.golden_source_history`), recorded by repair |
| `20261122190000_explain_golden_source` | `20261122185959` | applied (`golden_master.explain_golden_source`), recorded by repair |
| `20261122200000_certifications` | `20261122195959` | was not applied (no `golden_master.certifications`); applied and recorded the same day |
| `20261122200000_population_preview_in_database` | `20261122200001` | applied (`compliance.preview_population`), recorded by repair |
| `20261122210000_reresolve_golden_in_batches` | `20261122210001` | applied (`golden_master.reresolve_golden_sources`), recorded by repair |
| `20261122220000_grid_lookup_entity_id` | `20261122220001` | was not applied (`reporting.grid` did not return `<alias>.entity_id`); applied and recorded the same day |

The recorded files kept their versions: `agents`, `entity_views`, `surface_blueprints`, `provisional_scopes`, `relationship_reads_set_check`, `nav_pack`, `dq_rules_describe_exceptions` and `chat_held_action_uses`.

`20261122195959_certifications`, `20261122220001_grid_lookup_entity_id` and `20261123120000_compliance_results_as_of` were then applied in version order, in one transaction, after a dry run that rolled back, and recorded.

`20261123150000_statement_review_notes` was applied on 2026-11-23 after a dry run that rolled back, and recorded. It registers `STATEMENT_REVIEW_NOTES` and `STATEMENT_REVIEW_OUTCOME` on the statement period and assigns them to its template, for the Borrower financials workflow's review notes ([WORKFLOWS.md](WORKFLOWS.md#borrower-financials)). It changes no function and no value.

The merge also brought 11 database functions with direct reads that were not on `scripts/guard/direct-reads.txt`. Master wrote most of them before the list existed. Two came from this branch's own new files (`latest_results_as_of`, `relationship_endpoint_ids`). They were added to the list, so the static guard flags those 11 lines once, on that commit.

## Applied on 2026-11-23: OCIO for Harbor Lite

Each was dry-run in a transaction that rolled back, then applied with `npx supabase db query --linked -f <file>` and recorded with `migration repair`.

- `20261123170000_client_reference_lists` gives `metadata_register.reference_lists` a nullable `client_id`, like entity types and attributes. A list's values follow their list. Reads and writes use `tenancy.schema_row_visible` and `tenancy.can_write_schema_row`. An attribute may draw only from a global list or its own client's list.
- `20261123190000_proforma_for_signed_in_users` makes pro forma and investment capacity work for signed-in users. `compliance.cleanup_proforma` deletes a hypothetical position's values and links before the position, and only positions marked `proforma`, so `guard_entity_delete` no longer refuses it. `compliance.materialize_proforma_legs` sets `golden_master.trusted_writer` for its own inserts, and `entity_instances.guard_relationship_rows` now honours that mark as the value guard does, so the trade is known at the caller's Knowledge date rather than at `now()`. `compliance.proforma_snapshot` checks each leg's security on its own; the join it replaced ran `has_entity_access` over every record (5.6s of 6.5s). A signed-in one-leg snapshot went from failing after 6.6s to about 1s.
- `20261123180000_proforma_temp_deletes_have_where` changes four bare `DELETE FROM <temp table>;` statements in `compliance.evaluate_proforma` and `compliance.deal_capacity_observations` to `WHERE TRUE`. The API runs with safe updates on, so every pro forma from a signed-in user failed with "DELETE requires a WHERE clause". The functions are otherwise the definitions in force on the hosted project.

`supabase/seed/ocio_harbor_lite.sql` was applied the same way. It writes only Harbor Lite rows: four tree lists, 31 `OCIO_*` attributes on the global FUND, SECURITY, POSITION and DEAL_FUNDING_PLAN types, 249 sample records (`OCIO-*`), 22 compliance rules (`OCIO_*`) with per-sleeve thresholds, and the `ocio` module granted to Harbor Lite. It can be run again. `OCIO_OWNERSHIP_PCT` was created by the first run and then removed; the fund-size rule now divides by the underlying fund size itself.

A later run on 2026-11-23 added Harbor Lite's Fund security template, `OCIO_SECURITY_FUND`. It also added the Harbor Lite list and attribute `OCIO_ASSET_TYPE` (Fund, Direct / Co-Investment, Separate Account), derived from each security's investment type. Primary funds, secondaries and funds of funds are Fund. The template has four sections: Identification, OCIO classification, Fund terms, and Geography and sector. Its 25 fields are every `OCIO_*` security attribute plus the global fields that describe a fund (name, manager, manager record, currency, description, investment company). Asset type and currency are required. The 84 sample securities whose asset type is Fund use it, including 10 pipeline-deal securities. A rerun keeps each record's template in line with its asset type.

## Applied on 2026-11-24: 20261123200000_small_scope_reads_by_record

Dry-run in a transaction that rolled back, then applied with `npx supabase db query --linked -f <file>` and recorded with `migration repair`.

An entity list for a client with few records was as slow as one for a client with many, because two reads went through every client's attribute values:

- `golden_master.persisted_attribute_values` and the by-source read in `reporting.view_values` filtered with `= ANY(COALESCE(ids, '{}'))`. The grid reaches them without the ids known at plan time, and Postgres does not run a `COALESCE` ahead of the row security check, so the filter could not be an index condition. They now filter with `= ANY(ids)`. A null list still matches nothing.
- `public.data_quality_dashboard`, which every entity list loads for its Data Quality tab, joined the values table to the records in scope with nested loops off, so both of its value reads scanned the whole table. It now finds the records in scope first and filters both reads on that list. The scope rule is unchanged.

The dry run ran old and new in one transaction as a signed-in user, each call twice. For Harbor Lite's 113 securities the grid went from 1,311 and 666 ms to 505 ms, and the Data Quality call from 2,410 and 478 ms to 502 and 151 ms. For 725 securities the grid went from 4,909 and 1,529 ms to 1,022 ms, and the Data Quality call from 2,796 and 816 ms to 483 and 469 ms. Results were the same, except that the dashboard's entity list can order records that tie on count and name differently; that order was already arbitrary.

Timings on the hosted project swing several times over between runs, so compare old and new in the same transaction.

## Applied on 2026-11-24: 20261124120000_client_catalog_presentation

What a client calls an entity type and the shared fields it hides ([ALIASES.md](ALIASES.md), "Per client"). It adds `client_domain_settings` and `client_attribute_settings`, `tenancy.presentation_client_id`, and replaces the views `public.domain_types` and `public.attribute_register` and the function `public.get_attributes_with_aggregation`. No record changes.

A dry run on the hosted project on 2026-11-24, in a transaction that rolled back, applied it and checked it as a member of one client, as staff simulating a client, as the service role and signed out. Reading the catalog took the same time before and after (the views' two lookups run once per statement).

It was applied in one transaction with `npx supabase db query --linked -f <file>` and recorded with `migration repair`. Afterwards all 61 entity types read under their catalog names and all 1,204 attributes were returned, with no client setting stored.

Since it was applied, `domain_name` and `is_visible` cannot be written through the public views. An app built before this change writes them there (the entity type edit form, and the Visible box on an attribute), so those two actions fail in that build until the app from this change is deployed. It writes the catalog tables instead. Nothing else in the older build is affected.

## Applied on 2026-11-24: 20261124130000_client_aliases

A client's own aliases ([ALIASES.md](ALIASES.md), "A client's words"). It goes after `20261124120000_client_catalog_presentation`: it reads that migration's tables and replaces its `public.client_catalog_settings`. It adds a nullable `client_id` to `domain_aliases`, `entity_name_aliases` and `attribute_aliases`, replaces each list's unique index with one for shared aliases and one per client, recreates the three public alias views with `client_id` at the end, and adds `metadata_register.alias_words`, `public.session_alias_words`, `public.add_client_domain_alias` and `public.remove_client_domain_alias`. No record changes.

A dry run on the hosted project on 2026-11-24 applied both migrations in one transaction that rolled back. With no client words, `session_alias_words` returned the 90 shared aliases the three tables hold. A client word for another type replaced the shared one for that client only, and a member could not write a shared alias or another client's.

It was applied the same way, straight after the first. Afterwards a signed-in member read the same 90 shared aliases as before (10 for entity types, 10 for record names, 70 for fields), with no client alias stored, and the import screen's catalog returned the same 2,344 targets through the new reader.

This one has no order to keep with the app. The app reads the words through one loader that falls back to the three tables when the function is missing, so it works before and after.

## Applied on 2026-11-25: 20261124140000_client_catalog_tree

A client's catalog managed as a tree, an entity type turned off for one client, and a client's own name for a field ([ALIASES.md](ALIASES.md), "Per client"). It adds `client_domain_settings.is_hidden` and `client_attribute_settings.display_name`, replaces the views `public.domain_types` and `public.attribute_register` and the functions `get_attributes_with_aggregation`, `alias_words` and `reporting.field_meta`, and adds `public.client_catalog_tree` and the `public.client_set_*` functions that change one named client. No record changes. It goes after `20261124130000_client_aliases`.

A dry run on the hosted project on 2026-11-24, in a transaction that rolled back, applied it and checked it as a member of one client, as staff simulating a client, and as the service role. The whole tree for a client was 27 KB and one entity type with its fields 13 KB. A grid column heading costs about one millisecond more per column, for the lookup of the client's field name.

A second rolled-back dry run on 2026-11-25 matched the first. The first apply that day failed to connect ("password authentication failed for user cli_login_postgres") while `migration repair` still recorded the version, so the history said applied before anything ran. It was applied again in one transaction and checked: the new columns and functions exist, and a signed-in member read 59 active entity types and 1,157 visible fields, as before, with no client setting stored. After an apply, check that its objects exist; a recorded version does not prove it ran.

Since it was applied, `attribute_name` and `is_active` cannot be written through the public views either. An app built before this change creates attributes through `public.attribute_register` (the entity type page, statement templates and the assistant's create-attribute tool), so creating an attribute fails in that build until the app from this change is deployed. The app from this change writes the catalog tables.

## Applied on 2026-11-25: 20261125120000_client_member_directory_text

`tenancy.client_member_directory`, which the Members & Roles tab on Admin, Clients, Users & Roles reads, had failed with "structure of query does not match function result type" (42804) on every call since `00028_tenancy_functions`: it returns `display_name` as `TEXT`, and `tenancy.profiles.display_name` has been `VARCHAR(255)` since `00026_tenancy_core`. The migration recreates it from the live definition with one change, `p.display_name::TEXT`, and states its grants again (`authenticated` and `service_role`). No other function returns that column into a text result; `tenancy.entity_access_rows` reads it into jsonb, which is fine. No record changes. Tested by `supabase/tests/22_client_member_directory.sql`.

A dry run on the hosted project, in a transaction that rolled back, showed the 42804 before the change and, after it, a signed-in client admin listing their client's 2 members with email and name and refused another client's (42501). It was then applied in one transaction through `db query --linked`, checked (the live body has the cast; a signed-in client admin reads 2 of 2 members, each with an email and a name), and only then recorded with `migration repair`.

## Applied on 2026-11-26

`20261126130000_my_records_and_person_filter` was applied with `db query --linked` and recorded. It adds `p_mine` to `data_quality_dashboard`, `stale_attributes` and `dq_availability_detail`, adds `p_user_id` to `responsibilities_list`, and moves the nearest-assignment rule into `ops.responsibility_nearest`.

## Seed applied on 2026-11-27: security_bond_template

`supabase/seed/security_bond_template.sql` was applied with `db query --linked`. It writes rows for every client, none for one client: the value `Bond` on the global `ASSET_CLASS` list, and the security template `SECURITY_BOND` ("Bond"), based on `SECURITY_STANDARD`, which a security qualifies for when its Asset Class is Bond (qualification priority 60). It has five sections (Identification, Coupon and maturity, Call and put, Pricing, Yield and risk) and 37 fields. Price has the template sequence Bloomberg, then WSO; every other field keeps the attribute or data-source sequence. A rerun moves any Standard security whose Asset Class is Bond to the template and resolves its Price again. No hosted security had Asset Class Bond, so none moved. `scripts/db-tests/bond-price-sequence.ts` (in `npm run test:db`) checked the waterfall before and after the apply.

## Seed applied on 2026-11-30: Harbor Lite sees only OCIO

The module block at the end of `supabase/seed/ocio_harbor_lite.sql` was run on its own with `db query --linked`, after a dry run that raised at the end so nothing was kept. Harbor Lite stays curated, and `ocio` is now its only module: the `funds`, `deals`, `securities` and `market_data` modules came off, and with them the Deal Pipeline, Fund Index and Investors surfaces, the Fund surface, Reconciliation and Workflows tools, four shared workflows and about 60 entity types. Its grants are now exactly the `ocio` module's: the entity types Fund, Position, Issuer, Security, Deal, Deal Tranche, Deal Funding Plan and Allocation Target, the surface `ocio` and the tool `/s/ocio` (73 grants before, 10 after). All 352 Harbor Lite records are of those eight types, so none is hidden. Only grants were deleted; no record or value changed. A full rerun of the seed keeps Harbor Lite to the one module.

## Applied on 2026-11-30: 20261201100000_client_feature_switches

Applied with `db query --linked` after a dry run, signed in as staff, in a transaction that rolled back, then recorded with `migration repair`. It adds `tenancy.client_feature_choices` (one surface, tool, workflow or entity type a tenant admin switched on or off for a curated client), `tenancy.set_client_feature`, `tenancy.client_features` for the switches on Admin, Clients, Users & Roles, Features & Entities, and `tenancy.rebuild_client_grants`, the one place a curated client's grants are worked out: its saved modules' contents, plus items switched on, less items switched off. `set_client_modules` now rebuilds through it, so single choices survive saving modules; going back to the full catalog clears them. It adds the `compliance` module (tool `/admin/compliance`, which the sidebar now hides from a curated client that does not have it) and gave the one curated client, Harbor Lite, Compliance as a choice of its own, so it kept the links it had. Tested by `supabase/tests/23_client_feature_switches.sql`.

Afterwards Data Quality (`/quality`) was switched on for Harbor Lite from the new Tools group; its sidebar then showed Data Quality and both Compliance links, and the Data Quality page loaded. `supabase/seed/ocio_harbor_lite.sql` now sets Harbor Lite to the OCIO module only the first time it runs, and afterwards only refreshes the grants, so a rerun keeps what an admin turned on.

## Seed applied on 2026-11-30: OCIO split into Client Management and Commitment Pipeline

The `ocio` module upsert from `supabase/seed/ocio_harbor_lite.sql` was run on its own with `db query --linked`, after a dry run that raised at the end so nothing was kept, and then `tenancy.rebuild_client_grants` for Harbor Lite. The module is now named OCIO client management and pipeline and carries two surfaces, `ocio` (Client Management, `/s/ocio`) and `ocio-pipeline` (Commitment Pipeline, `/s/ocio-pipeline`), with both tool links. Harbor Lite's surface and tool grants are now `surface:ocio`, `surface:ocio-pipeline`, `tool:/s/ocio`, `tool:/s/ocio-pipeline`, and its own choices `tool:/admin/compliance` and `tool:/quality`. Its entity types did not change. No migration, record or value was involved.

## Applied on 2026-11-30: 20261130180000_record_surfaces

`20261130180000_record_surfaces` was dry-run with `scripts/db-tests/record-surfaces.sql` in a transaction that rolled back, applied in one transaction through `db query --linked`, checked, and recorded with `migration repair`. It adds `public.record_surfaces` (the surface each entity type's records open on, per client), `public.record_surfaces_effective()` and `tenancy.can_manage_record_surfaces()`. The table was empty after the apply, so every record still opened on its own page. At that time `20261130120000_restricted_attributes`, from another branch, was not recorded as applied: it has the earlier version, so `db push` would need `--include-all` for it.

## Applied on 2026-11-30: restricted attributes, review choices, buy amounts, same-type merges, experience writes

`20261130120000_restricted_attributes`, `20261201090000_review_item_choices`, `20261201110000_buy_amount_attributes`, `20261201140000_merge_same_type_only` and `20261201150000_record_experiences_client_writes` were applied over a direct connection (`pg` with `.env` `DATABASE_URL`), each in its own transaction with a 3s `lock_timeout`, and recorded in `supabase_migrations.schema_migrations` with its SQL. Before the apply, all five ran in order in one rolled-back transaction, followed by `scripts/db-tests/restricted-values.sql` and `experience-client-scope.sql`, which passed; the functions they replace matched the hosted definitions apart from the intended changes.

Two fixes came first. The restricted-value policy compared `attribute_id` with a subquery that returned an array, which fails (`uuid <> uuid[]`); the subquery is now cast to `uuid[]`. The record experiences migration shared version `20261129120000` with `registered_industry_values`, so it was renumbered to `20261201150000`.

`ANALYZE metadata_register.attribute_register` was run after the apply. For a few minutes `npm run perf` showed extra reads (the hidden-attribute list scanned the whole table, and `period_returns` rose about sevenfold); later runs passed on every case.

`supabase/seed/forecast_quarters_as_plans.sql` turns a borrower's forecast quarters that were stored as reported quarters into plans. A statement linked as reported (`STATEMENT_ISSUER`) whose period end is after the day that link was recorded cannot be a report, so it becomes a plan of the borrower (`STATEMENT_PLAN_ISSUER`, `STATEMENT_PLAN_BASIS = FORECAST`). The borrower statements seed had stored each of the 12 Halyard sample borrowers' quarters from December 2026 to September 2027 that way, 48 statements in all; Cormorant Supply's 3Q26 workbook forecast matches its four figure for figure.

It was run on hosted on 2026-12-01 over a direct connection, after rolled-back dry runs: first for Cormorant Supply's four statements alone (a seed since folded into this one), then for the other 44. The reported links were ended and the plan links and basis started at 2026-12-01 00:00 UTC, so a knowledge date before then still reads the statements as they were. Nothing was deleted. Every borrower now has reported quarters through 2026-09-30 and four forecast quarters. A second run changes nothing.

## Applied on 2026-12-03: 20261203150000_statement_period_key, 20261203160000_identifier_view_parent_parts

A statement period is known by its issuer, period end, period type and basis (`STATEMENT_KEY`; [MATCHING.md](MATCHING.md#a-key-with-a-parent)). `20261203150000` adds `parent_domain_codes` and `is_required` to `entity_identifier_definitions`, the `STATEMENT_PERIOD_TYPE` field, and renames `STATEMENT_PLAN_BASIS` to `STATEMENT_BASIS` in place. `20261203160000` replaces `public.entity_identifier_definitions`, a `SELECT *` view whose columns were fixed when it was made, so the admin identifiers list and the import-map validator see the two new columns.

Both were run on hosted over a direct connection after a rolled-back dry run, and recorded with `supabase migration repair`. `supabase/seed/statement_period_keys.sql` ran in the same transaction as the first: 156 statements given Quarter, 108 reported ones given Actual, the 48 forecasts kept as Forecast, every statement with an issuer and no two with the same key. `npm run perf -- --pending` passed; it did not measure these two, which take locks, and they change no function.

A dry-run load of Cormorant Supply's stored workbook (`out/cormorant/source/check-key-load.ts`) matched all 13 statements on file. A row with the right key under a made-up code matched by key; "Forecast" and "6/30/2027" matched FORECAST and 2027-06-30; an LTM at the same quarter end was new; a new quarter with no basis was refused.

## Applied on 2026-12-03: 20261210120000_view_scope_my_follows

My Follows, the view scope every person has ([VIEW_SCOPES.md](VIEW_SCOPES.md#my-follows-the-scope-everyone-has)). It adds `view_scope_choices.system_scope`, `public.followed_entity_ids` and `public.entity_master_among`, and replaces `public.view_scope_for_caller(text)`. It was dry-run as Bill McMahon in a rolled-back transaction over a direct connection, measured with `npm run perf -- --apply ... --allow-locks --only` the three view scope cases, applied through the Management API (`db query --linked -f`), checked (the column and the three functions present), and recorded with `supabase migration repair`. The perf baseline for `view_scope_for_caller`, `view_scope_my_follows` and `view_scope_deal_list` was recorded afterwards.

## Applied on 2026-12-04: 20261213100000 to 20261213140000, the accounting bridge

The books and the entity model ([INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md), "The books and the entity model"): `20261213100000_accounting_client_of_reader`, `20261213110000_accounting_as_known_runs`, `20261213120000_accounting_position_figures`, `20261213130000_accounting_watch` and `20261213140000_accounting_elections`, with `supabase/seed/accounting_standard.sql`. Before the apply, each ran with the seed in a rolled-back transaction over a direct connection, followed by the accounting db tests, `npm run perf -- --pending --apply supabase/seed/accounting_standard.sql --allow-locks` and the direct-reads query (no new direct read). They were applied in one transaction over a direct connection with a 20s `lock_timeout`, each recorded in `supabase_migrations.schema_migrations` with its SQL.

Afterwards: 8 measures, 5 watch paths, 5 election keys, 16 figure attributes and 10 election attributes. Halyard Senior Credit Fund II and the Bond Test Fund were run once: Halyard's ledger (account totals and run counts) matched the snapshot taken before; 1,682 figures were written on 14 positions. The worker was restarted, and `accounting.watch` runs every minute. The perf baseline was re-recorded: `accounting_book` and `accounting_activity` touch about three and six times the buffers they did (about 6ms), because they now look up each entry's lines by index rather than scanning every client's journal lines.

`20261213150000_accounting_known_run_none` followed the same day, after asking for Halyard as known on 1 December (before its coverage was set) queued the as-known job again on every ask of the page (15 jobs, each finding nothing). It replaces `accounting_request_known_run` only. Tested in a rolled-back transaction (`scripts/db-tests/accounting-as-known.ts`), applied over a direct connection and recorded with its SQL. The page then said there were no books as known then and queued nothing.


`20261220100000_bdc_model` was applied on 2026-12-06 through the Management API in one transaction, together with `supabase/seed/bdc_book.sql` and `supabase/seed/bdc_handoff.sql`, and recorded in `supabase_migrations.schema_migrations`. A dry run in the same form came first and aborted on purpose after counting what it wrote. The migration was first numbered `20261215100000`, but the hosted history already had `20261215100000_accounting_workflows`, so it was renumbered past every applied version. It adds rows only (the `BDC_QUARTER` and `BDC_FINANCING` record types, their attributes, templates, relationships and reference lists, the BDC fund terms, and `bdc` in the Funds module); no function, index or policy changes. Afterwards there were 18 `BDCQ-*` quarters, 9 `BDCFIN-*` and 3 `BDCFAC-*` instruments and 1,144 sample values on Harbor Senior Income and Meridian Credit Fund I, plus one handoff, `BDC` → `bdc`, on `FUND_SURFACE` for funds whose `FUND_STRUCTURE` is `PUBLIC_BDC`. The BDC book built from the hosted data matched the one built locally figure for figure.

**Not applied:** `20270560100000_portfolio_override_reads` replaces `public.set_portfolio_override` so it finds the portfolio and the record through `entity_instances.record_client_id` instead of reading `master_entities` (`guard:db` refused the direct read on the PR). Same behaviour. A rolled-back dry run on hosted compiled it. Apply it by hand (`db query --linked -f`, then `migration repair --status applied 20270560100000`); until then the hosted function reads `master_entities` directly and works the same.

## Applied on 2026-12-19: document analysis and clause library

`20270711100000_document_analysis` (docs.frameworks, docs.playbooks, docs.families, docs.family_members, docs.extractions, docs.extracted_fields and the `document_*` functions), `20270712100000_clause_library` (docs.clause_library, docs.clause_drafts and their functions) and `20270713100000_pe_drop_balance_sheet_tab` (removes the PE Balance sheet tab metadata) were first dry-run with `supabase/seed/credit_agreement_framework.sql`, `supabase/seed/clause_library.sql` and `scripts/db-tests/document-analysis.sql` in one rolled-back transaction over a direct connection. They were then applied in one transaction with a 3s `lock_timeout`, the two seeds were applied in a second transaction, and all three versions were recorded with `supabase migration repair --status applied`.

Afterwards the hosted project has the 8 docs tables and 61 public `document_*` functions, one shared published credit agreement framework and house playbook, 81 active shared reference clauses, and no `PE_COMPANY_BALANCE_SHEET` slot. `scripts/db-tests/document-analysis.ts` passed against hosted inside its rolled-back transaction. `npm run perf -- --update` recorded the new `document_analysis_index` and `document_analysis_read` cases and refreshed the existing baseline for data growth since 2026-12-18.
