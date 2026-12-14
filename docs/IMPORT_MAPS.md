# Import maps: see and fix where imported values go (design)

Status: design only, written 2026-12-04. Nothing is built. The open questions were answered on 2026-12-04; the answers are under "Decisions" at the end.

## The problem

Every import decides two things for each value it reads: which field it goes to, and, for a field drawn from a list, which list value it means. Today a person can change those choices only while a load is open, and only for file loads. Once a choice is saved, no screen shows it, and some choices can't be changed in the app at all.

| Import | How it decides the field | Where a person can change it today |
|---|---|---|
| File loads (Load data, the "Map the file" workflow step, feeds) | A saved map per set of column headings: `entity_instances.feed_maps.assignment_template`, one `ColumnAssignment` per column (field, role, parent, filter, cleanup, value translations) | Only in the column grid of a load ([LoadReview.tsx](../apps/web/components/feeds/LoadReview.tsx)). Confirming overwrites the saved map with no history ([load-maps.ts](../packages/mcp-server/src/feeds/load-maps.ts) `saveLoadMap`). No screen lists the saved maps or shows what is in one. Admin, Feeds only picks a map by name |
| Fund reconciliation, "Map the packs" | An agent proposes `load_position_file_table` with a column map, and approving it saves the map as above | The approval screen shows `columnMappings` as raw JSON text ([ReviewPanel.tsx](../apps/web/components/workflows/ReviewPanel.tsx) `coerce`). In practice it can only be approved or rejected |
| NAV reconciliation (filed reports and administrator statements) | Wording rules on each NAV chart field, `validation_rules.navLine.match` (regular expressions), shared by every client and set by migrations ([nav-report-map.ts](../packages/graphql/src/lib/nav-report-map.ts) `mapStatement`) | Nowhere in the app. "Check the report before it loads" ([NavReportStage.tsx](../apps/web/components/workflows/stages/NavReportStage.tsx)) shows the lines behind each figure and the lines left out, read-only. A report that loads on its own skips that screen |
| Financial packages | Phrase groups plus field aliases, `metadata_register.attribute_aliases` | A renamed line is reported for a person to confirm and keep as an alias |
| List values inside a field | `reference_list_values.synonyms`, plus a column's own `transform.values` on a saved map | Synonyms on the Lists page. A map's value translations only in a load |

So a wrong choice is found only by its effect: a value on the wrong field, or a report line left out. To fix it, someone has to wait for another file of that shape and remap it, or change a migration.

## What the design must hold to

1. **One store per kind of choice, and one interpreter.** Column choices stay on `feed_maps`. "This wording means this field" stays in `attribute_aliases`, the store financial packages, statement templates and import mapping already read (`docs/ALIASES.md`). The NAV reader learns to read it. We don't add a third store of wording.
2. **No code names a client, map or field** (`docs/GUARDRAILS.md`). A client's fix is a row with its `client_id`. Shared rows (`client_id` null) stay read-only to clients, as built-in maps are now.
3. **Nothing is lost.** Every change to a map is a new version, with who, when and why. A load records which version it used. As-known reads of values loaded before a fix still see those values.
4. **Imports always load.** A fixed map is used for every later load. Re-loading a past file is a person's choice, never automatic.
5. **The screen rules hold:** a tree to choose the map and tabs to view it (`docs/NAVIGATION.md`), every tab published (`docs/SURFACE_TABS.md`), every value answers right-click (`surfaces/README.md`), and a guide for the page (`docs/APP_GUIDE.md`).

## The design

### 1. A Maps page

The new page, **Import maps** at `/maps`, sits next to Load data in the sidebar. Load data lists files; this page lists the choices those files are read with. They are different things, so they get their own page, each linking to the other.

**Tree (left):** what is being chosen is a map.

- **File maps**, grouped by source. Each saved map shows its name and how many files used it. Built-in maps (Position File) are marked as shared.
- **Report wording**, with one item per chart: NAV statement. Financial statements follow once the same tabs work for NAV.

The selected item is `?map=<code>`, and the open tab is `?tab=`.

**File map tabs:**

| Tab | Purpose (published) | What it shows and lets you do |
|---|---|---|
| Columns | Where each column of this file shape goes | One row per column: the field, its role (identity, name, field, parent link, ignore), its parent, its row filter and its cleanup. Edited with the same row controls the load grid uses, taken out of `LoadReview` into a shared component so the two can't drift. **Save changes** asks for a reason and writes a new version |
| Values | How the values in a list field are read | For each column that loads a list field: the map's own translations (`transform.values`, from → to), editable here, then the list's synonyms that also apply, read-only with a link to the list on the Lists page. A file value that matched nothing in the last load is listed first |
| Files | Which files were loaded with this map | Each file: received, as of, map version used, who loaded it, and records matched, created and refused. Select a file loaded with an older version to see **Reload with this map** (section 4) |
| History | How the map changed | Each version: who, when, why, and the columns that changed (field before → after). **Restore this version** writes the old version back as a new version |

A shared map can't be edited by a client. Its Columns tab offers **Make a copy for this client**, which saves a client copy under the same headings. `preferOwnMap` already prefers that copy on the next load.

**Report wording tabs (NAV statement):**

| Tab | Purpose | What it shows and lets you do |
|---|---|---|
| Lines | Which report wording each NAV chart line takes | One row per chart line, in chart order. The shared rules appear in plain words ("a line reading *management fee*, not under *waived*"), read-only. Under them is this client's own wording for the line, which can be added, edited and removed |
| Left out | Report lines that went to no chart line | Left-out wording across this client's recent reports, most frequent first, with the last report and fund for each. **Send to…** picks a chart line and saves the wording as this client's own (section 2) |
| History | How this client's wording changed | Each added, changed or removed wording: who, when, why |

### 2. A client's own wording for a report line

A client's fix to a report line is a row in `metadata_register.attribute_aliases`:

- `client_id`: the client.
- `attribute_id`: the chart line.
- `alias_label`: the wording as the report prints it.
- `match_kind`: `manual`.

This is the same row a financial package keeps when a person confirms a renamed line, and the same row `alias_words` already gives import mapping.

`mapStatement` takes the client's aliases for the statement type as a second input. A report line whose normalized label (`normalizeReportLabel`) equals a client alias goes to that chart line *before* the shared rules are tried. It is listed as "your wording" in the lines behind the figure. Everything else maps as now. The read step, the load step and the tests still share one pure function. Only `chartOf` reads one more table.

Section and total settings (`navLine.single`, `combine`, `fallback`) stay on the shared rules. A client alias only says where one line of wording goes.

**Narrowed to one administrator.** A client's wording applies to every fund's reports unless it names an administrator, and then only to reports of funds that administrator serves. Administrators word the same line differently, so a fix for one shouldn't move another's line. Today no record says who administers a fund (every administrator load uses the one `FUND_ADMIN` source), so this needs:

- A fund field **Fund administrator**, drawn from a list `FUND_ADMINISTRATOR` the client can add to (seeded empty; values added in Lists or from the Move to… dialog).
- `attribute_aliases.scope_value`: the administrator's list value code, null for client-wide.

When both apply, the administrator's wording is tried before the client-wide wording, and both before the shared rules. A report whose fund isn't found yet (the check screen's fund choice) maps with the client-wide wording only, and is mapped again once the fund is chosen. **Move to…** defaults to the fund's administrator when the fund has one, with **All administrators** as the other choice.

### 3. Fixes from inside a run

People find a wrong choice in a run, so each place a run shows a mapping links to the fix, and lets them make it there.

- **Load grid (Load data, the "Map the file" step):** the note "This file matches the saved map X" gains **Open map**. When the person changes a column the saved map had placed, the row says so. On confirm they choose **Update the saved map** (a new version, with their reason) or **This file only**. The choice is asked every time a confirmed column differs from the saved map; a load with no saved map saves one as today. **This file only** keeps the column choice on the load (`import_instances.column_mappings`) and leaves the map as it was.
- **"Check the report before it loads"** and its loaded view (`NavReportLoaded`): each report line behind a figure, and each left-out line, gets **Move to…**. Choosing a chart line saves the client's wording (section 2) and reads the report again, so the figures, checks and holds on screen are recomputed before anyone loads. On the loaded view, where the values are already written, the move also offers **Reload the report** (section 4).
- **Fund reconciliation, "Approve the packs to load":** a `load_position_file_table` proposal draws the Columns editor, not JSON text. Each changed column goes through the review's existing edit path (`editedArgs`), so what is approved is what loads, and the saved map takes the reviewer's version.

### 4. Values a wrong map already loaded

**Reload with this map** runs the stored file through the load again with the current version, as one load whose note names the version it replaces.

- Values on the right fields are written as usual. Matching values refresh their received date, per the imports-always-load rule.
- Values the earlier load wrote to a field the new version no longer fills are closed by the reload: each is ended as known from now (`system_to`), never deleted, so a Known date before the reload still reads it. Only values that load wrote are closed (matched by the load's own source receipt), never a value another load or a person wrote to the same field. The reload's note lists every value it closed, field by field, and the Files tab shows that list for the reload.

The reload needs the same permission as promoting a load (`requireLoadPromote`).

### 5. Storage

| Change | Where |
|---|---|
| `entity_instances.feed_map_versions` (map id, version, `assignment_template`, `changed_by`, `changed_at`, `reason`) | A migration. `saveLoadMap` writes a version on every save; the live template stays on `feed_maps` |
| `import_instances.feed_map_version` | A migration. Set when a load saves or uses a map |
| Client wording for report lines | Existing `attribute_aliases` with `client_id`, plus a nullable `scope_value` (the administrator). Add/remove through `public.client_add_attribute_alias` and `client_remove_attribute_alias`, each checking the caller may edit the client, like the domain alias functions in `docs/ALIASES.md` |
| Alias history | `metadata_register.attribute_alias_changes` (alias id, client, attribute, wording, scope, action `ADDED`/`CHANGED`/`REMOVED`, who, when, reason), written by those two functions. The History tab reads it |
| Fund administrator | An attribute on `FUND` drawn from a new list `FUND_ADMINISTRATOR`. The attribute and empty list go in the migration; any values go in `supabase/seed` |
| Values a reload closed | Listed on the reload's `import_instances` row (`closed_values` JSON: field, record, value, earlier load), so the Files tab and the note read one place |

The shared NAV wording rules stay where they are and are changed only by migration. The Lines tab shows them read-only to everyone, staff included.

### 6. The assistant and the guide

- The page publishes every tab with `usePublishTabs`, from one tab builder in `packages/graphql/src/lib/import-map-tabs.ts`, the same builder a new `get_import_map` tool reads. That lets the assistant answer "why did *Accrued management fee* go to Other liabilities?" with the page closed: the rule or alias that took the line, from which version, and since when.
- `howToRead` explains shared rules versus your wording, and what a version is.
- Admin config screens are exempt from the tab rule, but this page tells a story about the data, so it publishes.
- A `PageGuide` for `/maps`, with tasks: "Change where a column goes", "Fix a report line that went to the wrong place", "Reload a file after fixing its map". The Load data guide and the NAV reconciliation stage text name **Open map** and **Move to…**.
- A case in `surface-routing-cases.ts` if the page is registered as readable.

## Phases

1. **File maps:** the page, the Columns/Values/Files/History tabs, versions, **Open map** from the load grid, and the Columns editor in the fund reconciliation approval.
2. **Report wording:** client aliases read by `mapStatement`, the Lines and Left out tabs, and **Move to…** on the report check screen and its loaded view.
3. **Reload:** reloading a past file with the current map, and closing the values the old version wrote.

The Fund administrator field is in phase 2. Until a fund has one, its reports use client-wide wording only.

## Decisions

Answered 2026-12-04.

1. **A changed column during a load:** ask each time. **Update the saved map** (a new version, with a reason) or **This file only** (section 3).
2. **Values a wrong map already wrote:** the reload closes them automatically, ending them as known from now, and lists them in its note. Nothing is deleted, and earlier Known dates still read them (section 4).
3. **Scope of a client's report wording:** client-wide, or narrowed to one administrator. That needs a Fund administrator field on the fund (section 2).
4. **Alias history:** a change table, `attribute_alias_changes`. Not asked; chosen as the default because inactive rows can't show a change of wording or scope (section 5).
5. **Shared NAV wording rules:** changed only by migration, and read-only in the app for staff too.

## Completeness

A tab added after this design: what a file read with the map is complete for, what a record left out means for its type, and what the latest loads closed or held. See [LOAD_ABSENCE.md](LOAD_ABSENCE.md).
