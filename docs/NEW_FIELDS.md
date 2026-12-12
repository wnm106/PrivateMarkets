# New fields: alias, new field, or set aside

A column or a statement line that no field holds is a **new field candidate**. It is queued per client on Import maps (`/maps`, tree section **New fields**), checked for duplicates, and decided by a reviewer. Nothing becomes a field on its own, and a model match alone never becomes an alias.

## Where candidates come from

| Source | How | Recorded as |
|---|---|---|
| A load map, after a load is saved (`processImportInstance` → `noteLoadMapSightings`) | A column set to ignore that holds values | `unplaced` |
| | A column a person mapped by hand whose header is not already an alias | `person_confirmed`: kept at once as the client's alias (`keep_confirmed_wording`), status **Added from a load**, for a reviewer to keep or undo |
| | A column placed only by the model or at low confidence | `model_only` |
| A borrower financial file read for an issuer (`readFinancialPackage` → `noteStatementSightings`) | A line no field holds (`not_in_model`) | `not_in_model` |
| | A line matched only by another name (`renamed`) | `renamed` |

Each file counts once per wording (`field_candidate_sightings`, one row per import instance). A wording is keyed by client, record type and its normalised phrase. A wording decided **This file only** reopens when another file shows it; **Ignore always** never does.

## The duplicate check (`packages/graphql/src/lib/new-fields`)

Four tests, combined in `combine()` into one suggestion with its reasons:

1. **Words**: the field's name, its aliases (client and shared, as Known now), the finance-wording groups of `vocabulary.ts`, and word overlap. A wording that is a field plus a qualifier ("Adjusted EBITDA", "LTM revenue") is **a version of** that field, never an alias.
2. **Meaning**: each field has a card (name, description, unit, section, aliases) embedded with Voyage (`VOYAGE_API_KEY`, the same key document search uses) into `metadata_register.attribute_cards`. `nearest_attribute_cards` returns the closest. Without the key the test is skipped and says so.
3. **Figures**: the values the file printed for the wording against the fields read beside it in the same file and period. Equal in every period both hold is an alias; equal to a sum or difference of two fields is **worked out**.
4. **Model**: Gemini judges among the closest fields only (it can only name a field it was shown). The model alone is capped at 75% and never decides.

Order of strength: exact name or alias, equal figures, worked out, qualified, synonym, model, meaning ≥ 0.88, else new.

## Reviewer actions (`decide_field_candidate`)

| Action | Effect |
|---|---|
| Alias of a field | Adds an alias (`match_kind` manual) known from now. Later files load the wording into the field. |
| New field | Makes the field in the record type's template and keeps the wording as its alias when it differs. If the check said it is an alias, **How it differs** is required. Its code must be free. |
| Worked out | Keeps the formula; nothing stored. |
| This file only | Leaves it out; asked again on another file. |
| Ignore always | Never asked again for this client. |

**Scope**: **This client** (the default) writes the client's own alias or field. **Shared** writes the shared catalog and is for platform staff only (`is_tenant_admin`); the database refuses anyone else. **Make shared** later moves a client's field and alias to shared.

**Undo** (`reopen_field_candidate`) retires the alias it added: `known_to` is set, the row stays, so a report as Known before the undo reads the file the same way. A field it made is kept.

## Known dates

`attribute_aliases.known_from / known_to` and `attribute_register.known_from` say from when a word or field was known. `attribute_aliases_known(client, known, domain)` reads the aliases as of a Known date. No stored value is rewritten by a decision.

## Filling a field from past files

**Fill from past files** (`fillNewFieldFromFiles`) loads each file listed on the Files tab again with only the decided field's column (identity columns kept, everything else ignored), each at the file's own As Of, known from the fill. Statement files are read again with the current catalog first. The saved map is not changed.

## The guard on making a field

`guardNewField` runs the words, meaning and model tests before a field is made by hand:

- GraphQL `createAttribute` (the Admin form) answers `LOOKS_LIKE_EXISTING` when the field looks like an existing one (alias at 80% or more) and no `notSameReason` is given; the form asks how it differs.
- The assistant's `create_attribute` returns `created: false` with the field it looks like.
- The load specialist's "New attribute" question names the duplicate it found.

## Merging fields

A field that turned out to be a duplicate is merged into another, as duplicate records are merged on `/merge`. **Merge** sits on each row of Admin > Entity management > a type > Attributes (`FieldMergeDialog`), and the assistant has `merge_fields`.

- **What can merge**: a client's own field into a shared field, or into another of the same client's fields, on the same record type and holding the same kind of value (any two of decimal, number, integer and currency count as the same). A shared field is never merged away.
- **What stops it** (`attribute_merge_preview` lists these, and `merge_attributes` refuses while any stands): the field is worked out by a calculation; a calculation, compliance rule or source-order rule names it; another field is weighted or controlled by it; a staged load holds values for it; a shared data quality rule checks it.
- **What moves**, for that client only (`merge_attributes`):
  - Current values, source values and intersection values: each current row of the merged field is closed (`system_to` now) and copied under the kept field with the same As Of dates, known from now. Copies name where they came from (`metadata.merged_from_attribute_code`). Where both fields hold a value for the same record and overlapping dates, **keep** decides: the kept field's value (default; the merged field's row stays only as history) or the merged field's (the kept field's row for those dates is closed and stays as history).
  - Aliases: the client's aliases of the merged field, and its own name and code, become the client's aliases of the kept field from now; the old rows are closed with a Known date.
  - Saved maps: the client's file maps and extraction maps that send a column or line to the merged field send it to the kept field, as a new map version with the reason.
  - Template places, open source pins, the client's own data quality rules and decided new-field wordings move to the kept field.
- The merged field is marked `merged_into_id`, hidden, and keeps its code. `metadata_register.attribute_merges` records each merge with who, when, why and what moved.
- Nothing is rewritten, so a report as Known before the merge reads both fields as they were.

Not built: undoing a merge (the history needed is kept: the closed rows and the merge record); past files' own stored column lists (`import_instances.column_mappings`) still name the merged field, so loading an old file again without its saved map sends that column nowhere.

## Assistant tools

`get_new_field` (list, or one with its tabs), `check_new_field`, `decide_new_field` (also undo and share), `fill_new_field`, `merge_fields` (preview, then merge with confirm).

## Tables

`metadata_register.field_candidates`, `field_candidate_sightings`, `field_candidate_events` (client rows) and `attribute_cards` (catalog). Migrations `20270200100000_new_field_candidates` and `20270200110000_attribute_merge` (table `attribute_merges`). Tests: `scripts/db-tests/new-fields.sql`, `scripts/db-tests/attribute-merge.sql`, `packages/graphql/src/lib/new-fields/check.test.ts`.

## Not built yet

- Making a field shared does not on its own fold in other clients' versions of it; each client's own field is merged into the shared one with Merge.
- A wording found only by the assistant's `add_attribute_alias` goes straight to a shared alias, as before; it does not pass through the queue.
- Embeddings are refreshed when a check runs (up to 240 stale cards per check), not in the background.
