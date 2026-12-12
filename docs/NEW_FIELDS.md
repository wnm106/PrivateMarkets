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

## Assistant tools

`get_new_field` (list, or one with its tabs), `check_new_field`, `decide_new_field` (also undo and share), `fill_new_field`.

## Tables

`metadata_register.field_candidates`, `field_candidate_sightings`, `field_candidate_events` (client rows) and `attribute_cards` (catalog). Migration `20270200100000_new_field_candidates`. Tests: `scripts/db-tests/new-fields.sql`, `packages/graphql/src/lib/new-fields/check.test.ts`.

## Not built yet

- Promoting a field to shared does not fold in other clients' own versions of the same field.
- A wording found only by the assistant's `add_attribute_alias` goes straight to a shared alias, as before; it does not pass through the queue.
- Embeddings are refreshed when a check runs (up to 240 stale cards per check), not in the background.
