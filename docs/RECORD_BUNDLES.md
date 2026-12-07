# Record bundles: onboarding and maintaining related records together (design)

Status: build step 1.1 (database) built 2026-12-04 and applied to hosted the same day; step 1.2 (GraphQL) built 2026-12-04, its migration `20261214170000` applied to hosted the same day; the rest is design. Written 2026-12-04. Decided the same day: a bundle is a draft from its first release (see [Build order](#build-order)), promoted from its staged rows (see [Promoting a draft with no file](#promoting-a-draft-with-no-file)).

## The problem

Records arrive in groups. A new deal often needs a new issuer. A new security needs its contracts, and a fund needs its child funds and share classes. Today each record is created on its own page:

- `/<domain>/new` ([EntityCreatePage.tsx](../apps/web/components/forms/EntityCreatePage.tsx)) creates one record, then returns to the list.
- Its parent picker ([CreateParentFields.tsx](../apps/web/components/forms/CreateParentFields.tsx)) can **choose** an existing parent, but cannot **create** one. If the issuer does not exist, the user leaves, creates it, comes back and starts again.
- Each step writes live. If the deal fails after the issuer was saved, an orphan issuer is left behind, and a half-onboarded deal shows up in lists, reports, compliance and the assistant while someone is still typing.
- Updating facts that span related records (the rate terms of every tranche of a deal, the fiscal year end of every child fund) means opening each record in turn.
- Names are typed freehand, so this is where most duplicates come from. The fuzzy matcher only runs later, when duplicates are found to merge.

The goal is **one connected screen** where a person builds or maintains a record together with its related records, sees what is missing, and commits everything at once.

## What the design must hold to

1. **No code names a domain** (`docs/GUARDRAILS.md`). The relationship graph and client data decide which related records the screen offers. A Deal and a Fund go through the same code.
2. **Nothing goes live until the person commits.** An abandoned bundle leaves nothing behind.
3. **One write path.** A committed bundle is written the way a staged load is written, so bitemporal stamps, receipts, calculation and workflow triggers, data quality and revert behave the same for a file and for a person.
4. **Onboarding and maintenance use the same screen.** The only difference is whether the anchor record exists yet.
5. **It follows the screen rules:** a tree to choose a record and tabs for its facets (`docs/NAVIGATION.md`), every tab published to the assistant (`docs/SURFACE_TABS.md`), every value answers right-click (`surfaces/README.md`), and a training guide (`docs/APP_GUIDE.md`).

## What already exists

| Piece | Where | What it gives the bundle |
|---|---|---|
| Relationship metadata | `metadata_register.relationship_types` (`is_required`, cardinality) and intersection members | Which parents a record needs and which children it can have |
| Parent slots | [create-parents.ts](../apps/web/lib/create-parents.ts) `createParentSlots` | Works out the parents to ask for while creating, including the members of an intersection such as Position |
| Record experiences | `public.record_experiences`, [experience.ts](../apps/web/lib/experience.ts), [RecordWorkspace.tsx](../apps/web/components/experiences/RecordWorkspace.tsx) | A screen anchored on one record, with sections that follow a relationship up or down. A grid section can already add a related record (`addRelated`), though it takes only a name and makes up a code |
| Staged batches | `entity_instances.load_batches`, `load_batch_records`, `load_batch_values`, `load_batch_links`; [load-batches.ts](../packages/mcp-server/src/feeds/load-batches.ts) | Holds records, values and links that are not live, runs data quality on them (`batchQuality`, `promoteBlockers`), lets a person edit a staged value (`editStagedValue`), and reverts a promoted batch (`load_batch_revert`) |
| Provisional scopes | `entity_instances.provisional_scopes`, `docs/PROVISIONAL_RECORDS.md` | Placeholder ids (`provisional_entity_id`) for records that do not exist yet, and links between them. Default reads never see them |
| Match rules | `packages/graphql/src/lib/entity-resolution/match.ts`, `metadata_register.match_rules` | Scores a typed name against stored records |

The pieces were built separately. The bundle joins them.

## The design

### 1. The relationship graph is the outline

A bundle is anchored on one record. From the anchor's type, the screen follows the relationship metadata:

- **Parents** it needs: relationships where the anchor is the child, required ones first (a Deal's Issuer).
- **The anchor** itself.
- **Children** it can have: relationships where the anchor is the parent, "many" cardinality shown as a list (a Security's contracts).
- **Intersections** it is a member of (a Deal's positions in each fund).

Each related record can itself be opened as a level of the outline, so a Security under a Deal shows its own contracts. A relationship from a type to the same type (Fund to child Fund) repeats the same level.

By default the outline is everything the metadata allows, to one level. A **blueprint** (below) narrows and orders it.

### 2. Pick or create at every slot

Wherever the bundle needs a record (a required parent, a new child, an intersection member), the person can:

- **Pick** an existing record, as the parent picker does today, or
- **Create** one. Its form opens in a drawer beside the outline, without leaving the page, and the new record joins the bundle as a draft.

While a name is typed, the slot scores it with the match rules for that type (`match.ts`, one interpreter: the bundle calls it, it does not copy it): "Acme Holdings II LP looks like **Acme Holdings 2** (92). Use it?" Picking the suggestion switches the slot from create to pick.

Codes for new records come from the type's identifier rules, never from a made-up stamp like `addRelated`'s `SEC-xxxx`.

### 3. A draft that commits once

Everything the person adds or changes is held in a **bundle draft**, which is a staged batch:

| What | Stored as |
|---|---|
| The draft | A `load_batches` row, `origin` `BUNDLE`, with a `provisional_scopes` row of a new kind, `MANUAL` |
| A new record | A `load_batch_records` row, action `CREATE`, with a `provisional_entity_id` that other rows can point at until it exists |
| A record that already exists | No record row. Its changed values point at its live id |
| A value set or changed | A `load_batch_values` row (action `INSERT` or `UPDATE`), with the value it replaces (for the diff) |
| A link added | A `load_batch_links` row. Either end may be a live id or a `provisional_entity_id`. Ending a live link is not built yet (see below) |

Because the draft is a batch:

- **Nothing is live** until it is promoted. Default reads never see the batch tables (`docs/PROVISIONAL_RECORDS.md`, rule 1).
- **Data quality runs on the draft** through `batchQuality`, and `promoteBlockers` stops a promote that breaks a blocking rule unless an override reason is given, as for a file.
- **It can be saved, left and resumed.** Drafts expire as provisional scopes do.
- **A committed bundle can be reverted** with `load_batch_revert`.
- **Review can be added later** as an approval on the draft, without changing how it is built.

#### Promoting a draft with no file

Today `promoteBatch` does not write the staged rows. It replays the original file through the loader (`processImportInstance`, with the column mappings and the cell edits). A bundle has no file, so it needs another way to promote.

| Option | For | Against |
|---|---|---|
| **A. Promote from the staged rows.** A database function writes the batch's records, links and values, with values going through `golden_master.apply_value_changes(p_items, p_load_batch_id)`, so receipts, triggers and revert behave as for a load | The rows the person reviewed are exactly what is written. Nested new records (deal, then security, then contract) are natural | A second way to promote. File batches still replay the file |
| B. Serialize the draft as a canonical "file" with a built-in feed map, and promote through `processImportInstance` | Literally one write path | A feed map is flat rows. Chains of new records that point at each other do not fit, and the person would review one thing while another is written |

**Decided: A**, designed so that file batches can move onto it later.

How records, links and values are written today (checked 2026-12-04):

| Write | Loader ([feed-loader.ts](../packages/mcp-server/src/feeds/feed-loader.ts)) | `createEntity` ([entity.ts](../packages/graphql/src/resolvers/entity.ts)) |
|---|---|---|
| New record | Direct insert into `entity_instances.master_entities`, stamped with `load_batch_id` | Direct insert with the person's client, so row security applies |
| New link | Direct insert into `entity_instances.entity_relationships`, stamped with `load_batch_id` | Direct insert |
| New value | Direct insert into `golden_master.entity_attribute_values`, stamped with `load_batch_id` | Direct insert |
| Changed value | `golden_master.apply_value_changes(p_items, p_load_batch_id)` (supersede or touch) | Through `updateEntity` |

There is no shared database function for creating a record or a link, so the bundle's promote function is the first. `public.load_batch_revert` undoes a batch by retiring and deleting what carries its `load_batch_id` and replaying `entity_instances.load_batch_journal` (`VALUE_SUPERSEDE`, `LINK_CLOSE`, `RECORD_RENAME`) backwards.

What was built (`supabase/migrations/20261214160000_record_bundles.sql`, applied to hosted 2026-12-04):

- **`public.bundle_promote(batch)` runs as the caller**, so row security decides every write, exactly as it does for `createEntity` and a value save. No permission check is copied. The batch tables are service-role only, so the caller reaches them through small definer functions that each check the caller may use the draft (its author, or someone with `load.promote` in its client): `entity_instances.bundle_draft` reads it, `bundle_claim` marks it `PROMOTING`, `bundle_finish` marks it `PROMOTED` and resolves its scope.
- **A new record is created with the id the draft gave it** (`provisional_entity_id` on its `CREATE` row), so links and values in the draft already point at it and no ids are swapped. Records, then links, then values, all stamped with the batch id. One transaction: any failure (row security, a taken code, a conflict) leaves the draft `STAGED` and writes nothing.
- **Values go through `golden_master.write_value`**, the shared value writer, not `apply_value_changes`: a person's change takes effect from a date, and the parts of the replaced row before and after it stay. While a bundle is being promoted (the transaction setting `golden_master.write_batch`, honoured only for the caller who claimed that bundle), `write_value` also stamps those parts with the batch id and journals each row it retires as `VALUE_SUPERSEDE`. `load_batch_revert` then puts a promoted bundle back exactly, with no change to revert. Measured on hosted: one `write_value` touches the same buffers before and after the change.
- **Not built yet:** ending a live link. That goes through `entity_instances.revise_relationship`, and revert has no journal entry for a revised link, so a draft only adds links for now.

The data quality gate (`promoteBlockers`) and the required-parents check (`assertRequiredParents`) stay in the application, called by `promoteBundle` before the database function, as they are for a file load and for `createEntity`.

How a draft is changed (`supabase/migrations/20261214170000_record_bundle_edits.sql`, build step 1.2):

- **`public.bundle_start(client, title, as of)`** opens a draft for a member of the client who reads records: a `MANUAL` scope and a staged batch of origin `BUNDLE`.
- **`public.bundle_edit(draft, changes)`** applies a list of changes, all or none, for whoever may use the draft, while it is staged, and answers the draft: `title`, `put_record` (a new record by the id it will have, or a live one), `remove_record` (with its values and links), `put_value` (one per record and attribute), `remove_value`, `put_link` (one end in the draft), `remove_link`. It only shapes the draft; what may be written is decided at promote, by row security.
- **`public.bundle_discard(draft)`** and **`public.bundle_list(all)`**, the caller's own drafts.
- `scripts/db-tests/record-bundle-edits.sql` checks who may start, change and list a draft, that a list of changes is all or none, that a new record stays new, that taking a record out takes its values and links, that discard closes the draft and its scope, and that a draft built only this way promotes.

The application side is [bundle-store.ts](../packages/graphql/src/lib/bundle-store.ts), served by [resolvers/bundles.ts](../packages/graphql/src/resolvers/bundles.ts) with the person's own session (never the service client):

- **Reading:** `bundle(id)` and `myBundles(all)`. `BundleDraft.check` runs every check a promote runs, without promoting: conflicts, required parents, and the data quality gate. It is a field so a plain read of the draft does not pay for the quality check.
- **Changing:** `startBundle` (with an optional live record to start from), `bundleAddRecord`, `bundleUseRecord`, `bundleRemoveRecord`, `bundleSetValue`, `bundleRemoveValue`, `bundleLink`, `bundleUnlink`, `renameBundle`, `discardBundle`. Each answers the whole draft. A new record gets a code from its entity type when none is given, and a code already used in the draft or by a live record is refused. A link is checked against the types its relationship joins. A value is written as a record save writes it (`personValueColumns` and `personValueSourceCode` in `golden-write.ts`, shared with `updateEntity`): typed in by hand it is a `MANUAL` override. On a live record it keeps the value the person sees on that date, for the conflict check. An empty value takes a new record's value out, and ends a live record's value from its date.
- **`promoteBundle(bundleId, overrideReason)`** reads the draft, refuses with every reason if any check fails (writing nothing), then calls `public.bundle_promote`, and then runs, for each value written, the follow-up a record save runs (`afterDealValueWrite`: a deal's new stage books its allocation). Database refusals come back in words to act on: a conflict, a record the person may not write, a taken code.
- **The data quality gate moved** from `packages/mcp-server/src/feeds/load-batches.ts` to [batch-quality.ts](../packages/graphql/src/lib/batch-quality.ts) (`checkBatchQuality`, `promoteBlockers`), so a file load and a draft are stopped by the same rule. `load-batches.ts` imports it, and its batch list leaves out drafts.
- **Required parents for a draft** are worked out from the draft itself: a new record's parents are the records the draft links it to, new or live, and its values decide an "unless" attribute.

Once it exists, the loader's create-record and create-link steps and `createEntity` can call it too, so there is one writer for records and links. That move is not part of this work.

#### Conflicts

Each value a draft changes on a live record keeps the winning value the person saw: its source, valid from and text (`seen_source_id`, `seen_valid_from`, `current_value`). If the value winning on that date now is a different one, it is a conflict. `public.bundle_conflicts(batch)` lists them (what they saw, what wins now, the draft's value), read through the shared reader `golden_master.winning_attribute_values`, and `bundle_promote` refuses while there are any (error `40001`, with the list as its detail). The Changes tab shows them for the person to choose. A maintenance draft that changes nothing someone else changed promotes without asking. Comparing per value, rather than against the time the draft started, means a change someone made to a value the draft does not touch is no conflict.

#### Dates

A draft has one **As Of** date, which becomes the `valid_from` of its values and links. A link or value can override it (a child fund that started earlier). The commit button shows the date it will use.

### 4. Blueprints

A client may want "a direct lending deal" to mean: an issuer, one term-loan security, one contract, and positions in two named funds. That difference is data, kept on the record experience the bundle opens, not code.

Extend `record_experiences.sections` (already per client, already an anchor plus sections that follow relationships) with optional fields per section:

| Field | Meaning |
|---|---|
| `createWith` | Offer create as well as pick in this slot |
| `required` | The checklist flags this slot until it has a record, even when the relationship itself is not required |
| `minCount`, `maxCount` | How many records a list slot expects |
| `defaults` | Attribute values a new record in this slot starts with |
| `children` | Sections nested under this one, for the next level of the outline |

An experience with none of these behaves as it does today. The Experience designer gains the new fields. A type with no experience uses the default outline from section 1.

### 5. The screen

One page, at `/bundles/<anchor type>/<anchor id or new>`, laid out by `docs/NAVIGATION.md`:

- **Tree (left):** the outline. The anchor, then its parents, children and intersections, with a count on each list. Draft records are marked "new"; a slot still empty that the checklist needs is marked missing. The selected item is in the URL (`?item=`).
- **Panel:** the selected record's form, laid out by its template, with tabs for its facets. Every value answers right-click: a live value opens its sources, a draft value opens the draft row and what it replaces.
- **Side rail:** the checklist for the whole bundle (section 6).
- **Top bar:** "Commit N changes", the As Of date and a reason, then Save draft and Discard.

The bundle's own tabs, each published to the assistant whether open or not:

| Tab | Purpose | Data |
|---|---|---|
| Record | The selected record's values, live or drafted | The record's fields, each with its value, whether it is drafted, and the value it replaces |
| Compare | One kind of related record side by side | A grid of the selected list (every tranche, every child fund) with the chosen attributes as columns. Editing a cell adds to the draft. Rows can be pasted from Excel |
| Changes | Everything the draft will write | One line per record, value and link added, changed or ended, with old and new values and any conflict |
| Checks | What stops or warns the commit | Missing required records and attributes, data quality results, conflicts |

`howToRead` explains that a drafted value is not live, and that a conflict means someone changed the value after the draft started.

The record page (`/<domain>/<id>`) gets an "Edit with related records" button that opens the bundle on that record. `/<domain>/new` opens the bundle with a new anchor, so there is one create screen.

### 6. A checklist, not a sequence

People onboard in the order the documents arrive, so the bundle does not force steps. The checklist is worked out from data:

- required relationships (`is_required`) and blueprint `required` / `minCount`,
- required attributes on each record's template,
- data quality results on the draft,
- conflicts.

The rail shows each open item with a link to the record it is on, and suggests the next one ("Next: add a contract to Term Loan B"). The commit is allowed when nothing blocking is open.

### 7. The assistant

- The page publishes its tabs, so the assistant can explain what the draft will do and what is missing.
- A tool `propose_bundle` fills a draft from what the person gives it, for example a term sheet read by the financial package reader. The person reviews and commits in the bundle as usual. The assistant never promotes.
- `read_surface` reads a draft by its id when the page is not open (`docs/SURFACE_TABS.md`), with a case in `apps/web/lib/chat-evals/surface-routing-cases.ts`.

### 8. Permissions

Each record, link and value in the draft is written as the person at promote, so row security checks it as it checks any write of theirs. A person who may create a Deal but not an Issuer can still draft the Issuer, but the draft cannot be promoted until someone with the right approves it. Until approval exists (build step 3), the Checks tab says which records the person may not write, and promote refuses.

Reverting a promoted bundle is `public.load_batch_revert`, which a signed-in person may call only with `load.promote` in the client, as for a file load.

## What changes where

| Area | Change |
|---|---|
| Database (built) | `provisional_scopes.kind` gains `MANUAL`; `load_batches.origin` gains `BUNDLE`; a `CREATE` row may carry `provisional_entity_id`; `load_batch_values` gains `valid_to`, `value_columns`, `seen_source_id`, `seen_valid_from`; `load_batch_links` gains `is_primary`; `bundle_draft`, `bundle_claim`, `bundle_finish`, `bundle_conflicts`, `bundle_promote`; `write_value` stamps and journals for a bundle; `scripts/db-tests/record-bundles.sql`; three entries in `scripts/guard/provisional-readers.json` |
| Database (step 1.2, built and applied) | `bundle_start`, `bundle_edit`, `bundle_discard`, `bundle_list`; `scripts/db-tests/record-bundle-edits.sql`; three more entries in `provisional-readers.json` |
| GraphQL (built) | `lib/bundle-store.ts` and its tests, `resolvers/bundles.ts`, the bundle types in `typeDefs.ts` (edited by hand); the quality gate moved to `lib/batch-quality.ts`; `personValueColumns` shared with `updateEntity` |
| Web | The bundle page, the drawer form (reusing `EntityForm`), pick-or-create slots, Compare grid, the record page button, `/<domain>/new` routed to the bundle |
| Experiences | The new section fields and their editors |
| Guide | A guide in `packages/graphql/src/lib/app-guide.ts` covering `/bundles/*`, naming controls as the screen labels them |
| Performance | A `scripts/perf/cases.ts` case for reading a large bundle (a fund with many child funds) and for promote |

## Build order

Decided 2026-12-04: the bundle is a draft from its first release. There is no stage where it writes live, so it never leaves orphans and never behaves two ways.

1. **The draft and the bundle screen**, in this order:
   1. *Database.* **Built and applied to hosted 2026-12-04.** The shapes, the promote function and its helpers (section 3), and `scripts/db-tests/record-bundles.sql` in `npm run test:db`, which passes on hosted inside a rolled-back transaction. It checks that a new record linked to a live one, with a value, and a change to a live value promote whole, as the author under row security; that only the author (or `load.promote`) reads a draft; that a value someone else changed is reported and stops the promote; that a reader without `entity.write` promotes nothing; that a taken code leaves nothing written and the draft staged; that a draft does not promote twice; that `write_value` will not stamp for a draft nobody is promoting; and that revert puts the live value back whole and deactivates the new record.
   2. *GraphQL.* **Built 2026-12-04; migration `20261214170000` applied to hosted the same day.** Create, read, edit and discard a draft; `promoteBundle`, which runs the data quality gate (`batchQuality`, `promoteBlockers`) and `assertRequiredParents` before `public.bundle_promote`; conflicts through `public.bundle_conflicts`. Unit tests in `bundle-store.test.ts`; `scripts/db-tests/record-bundle-edits.sql` in `npm run test:db` passes on hosted inside a rolled-back transaction. Tried through GraphQL on hosted, signed in, on 2026-12-04: a draft started from a live issuer, a new deal and a new tranche added, the deal linked to the issuer, a value set, a taken code and a wrongly typed link refused, `check` naming the tranche's missing deal and then only its missing security once linked, the quality check run, and the draft discarded with nothing written live. Not promoted, to keep trial records out of hosted data. In `check.quality`, the `recordId` of a missing value or failure is the draft row's id, `BundleRecord.rowId`, not the record's id.
   3. *Screen.* Outline from the metadata, pick-or-create with match scoring, codes from identifier rules, the drawer form, and the Record, Compare, Changes and Checks tabs, published to the assistant and readable with `read_surface`. The record page's "Edit with related records" button, and `/<domain>/new` opening the bundle. The page's guide.
   4. *Checks.* `npm run guard`, `npm run perf -- --pending`, and the acceptance script on every tab at 1440x900 and 1920x1080.
2. **Blueprints.** The section fields and the designer, client defaults, Excel paste into Compare.
3. **Assistant and approval.** `propose_bundle`, filling from documents, approval of a draft by someone with the rights it needs.
4. **Pro forma.** Once the scope-aware readers exist (`docs/PROVISIONAL_RECORDS.md` steps 3 and 4), compliance and capacity read the draft, so a new deal can be scored before it is committed.

## Open questions

- Should file batches, the loader's record and link writes, and `createEntity` move onto the promote function, so there is one writer for records and links? It would make the reviewed rows the written rows for files too, but changes paths that work.
- Ending a live link from a draft: add a journal entry for a revised link to `load_batch_revert`, then have promote call `revise_relationship`.
- `bundle_draft` returns a draft's values to anyone who may use the draft, including someone with `load.promote` who lacks a restricted attribute's permission. Should it mask restricted values the way the value readers do (`golden_master.mask_restricted`)?
- Codes are unique per client, but `entity_master` has no client column, so `bundleAddRecord` refuses a code any record the person can read has. Someone working in two clients could be refused a code that is free in the draft's client. Promote still catches a real clash.
- How deep should the default outline go when there is no blueprint: one level, or every level with a required relationship?
- Should committing a draft that only confirms existing values (no change) record a receipt, as a person's confirmation does (`public.confirm_attribute_receipt`)?
- Should a draft be visible to other people in the client, so two people can see that a deal is being onboarded, or only to its author until it is submitted?
