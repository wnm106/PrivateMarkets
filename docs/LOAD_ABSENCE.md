# Records a load leaves out

Some feeds send all of a population. An accounting system's position file lists what is held on its As Of date and leaves a position out once it is sold. A facility's collateral tape lists what is pledged and leaves a lease out once it is released. For those feeds, a record missing from the file means its amounts are now zero, or its link to the facility has ended. Other feeds send only what changed, and a missing record means nothing.

Before this, the loader only acted on what was in the file. A position that dropped out kept its last quantity and market value for every later As Of. Now a saved map can say what its files are complete for, and a load closes what they leave out.

## Parts

| Part | Where | What it does |
|---|---|---|
| Tables | `supabase/migrations/20270220120000_load_absence.sql` | `feed_maps.absence_scope` (kept in map versions), `load_absence_policies`, `load_batch_absences`, `load_batches.absence`, journal kind `LINK_REVISE` and its revert |
| Default rules | `supabase/seed/load_absence_policies.sql` | Shared rule for positions; the sample client's rules for leases and receivable pools |
| Rules | `packages/mcp-server/src/feeds/absence.ts` | Which records are absent, what closing each changes, and the guardrails. No database |
| Reading and writing | `packages/mcp-server/src/feeds/absence-store.ts` | Candidates, the plan, the writes, the batch's list |
| Loader | `packages/mcp-server/src/feeds/feed-loader.ts` (`closeAbsentRecords`) | Runs after a load's own rows. Stage, promote, Load now and feeds all go through it |
| Staging | `packages/mcp-server/src/feeds/load-batches.ts` | Proposed on stage, kept open by a person, closed or held on promote, held ones applied later |
| Screens | `apps/web/components/feeds/AbsentRecords.tsx`, Import maps Completeness tab | Not in this file on Load data; scope, rules and latest loads per map |
| Assistant | `get_import_map` (completeness tab), `get_load_batch` (absence), `promote_load_batch` (`closeAbsentAnyway`), `keep_absent_record`, `apply_held_absences` | |
| Tests | `absence.test.ts`, `import-map-tabs.test.ts`, `scripts/db-tests/load-absence.ts` | |

## Scope: what a file is complete for

Set on the map's Completeness tab. For each record type the map loads, a file is complete for nothing (the default), or for **each parent of a type the file names**: for example positions, for each fund in the file. The credit feed then only closes positions in the credit funds it sent, and the real estate feed only in its own funds. There is no list of funds to keep up to date, and a fund a file never names is never touched.

Only a parent the map has a column for can partition a record type. The scope is part of the map's version, with who changed it and why.

Two limits always apply:

- **Same source.** A record is closed only if it holds a value from the map's source on the As Of date (or a link this map wrote), and only that source's values change. A value from another source keeps its place in the golden record.
- **Same type.** A map that loads positions and securities closes positions only, unless securities have their own scope.

## Rules: what absence means for a type

`entity_instances.load_absence_policies`, one row per record type. A shared row (`client_id` null) is the default; a client's own row wins. A rule names:

| Field | Written at the file's As Of |
|---|---|
| `zero_attribute_codes` | Set to zero. The amount is known to be nothing, so sums come out right |
| `end_attribute_codes` | Ended the day before, with no value after. The figure is no longer known |
| `end_link_codes` | The link ends the day before. Collateral released from a facility; the record stays |
| `status_attribute_code`, `status_closed_value`, `status_open_value` | A dated status set to closed, and back to open when the record returns |

Everything not named keeps its history: cost, realized gain, dates, identifiers. A type with a scope but no rule closes nothing, and the load says so.

Shared default for positions: quantity, funded par, unfunded commitment and market value to zero. Leases and receivable pools: the link to the facility ends and the balance is zero.

## Dates

- **As Of.** A closure takes effect at the file's As Of: the file says the record was not held then. The real exit was between the previous file and this one; a trade or realization feed with the exact date can supersede it by source precedence.
- **Known.** Values change through `golden_master.apply_value_changes` (supersede) and new rows, links through `entity_instances.revise_relationship`. All are known from the load, so a report as known before it is unchanged.
- **Already closed.** A record whose amounts are already zero and links already ended has nothing to change, so the next file that also leaves it out is quiet.
- **Back again.** A record named by a later file gets that file's values from its As Of. The load warns that a record an earlier file closed is back, since the earlier file may have been short. A status goes back to open.
- **Revert.** Each change is journaled on the batch (`VALUE_SUPERSEDE`, `LINK_REVISE`), so reverting the batch takes the closures back as current knowledge and marks them `REVERTED`.

## Staging and review

Staging lists the records under **Not in this file**: each one, its fund or facility, what closing it changes, and its state. A person can **Keep open** a record with a reason (`KEPT`); the reason stays on the batch. Promote closes the rest (`APPLIED`).

## Guardrails

A short file is the main way this goes wrong. When any of these trips, the closures are held (`HELD`) and the rows in the file still load:

| Check | Default |
|---|---|
| A file older than one already promoted for the map | Always held |
| Records closing in one partition | More than 25 |
| Share of a partition closing (partitions of 10 or more records) | More than 10% |
| Rows against the last promoted load of the map | 20% fewer |

The limits are set per map on the Completeness tab. A partition in the last file and missing from this one is warned about; nothing under it closes, since the file does not name it.

On a staged batch, a reason typed before Promote closes them anyway. On a promoted batch (including an unattended feed), **Close held records** with a reason closes them later, still as of the batch's As Of. What each closes is worked out again from the data as it stands, so a record a later file named is left alone. Both need `load.promote`.

## Decisions taken on 2026-12-12

Bill approved the design without choosing among the open options, so the recommended ones were built:

1. Effective date: the file's As Of.
2. Positions: zero quantity, par, unfunded and market value; keep cost and realized gain.
3. Unattended feeds close automatically unless a guardrail trips.
4. Thresholds: 10% of a partition of 10 or more, 25 records, 20% fewer rows. Changeable per map.
5. Scope is set per map; none is set by default, so no load changes behaviour until a map's Completeness is set.

## Not built yet

- A declared population (a saved view) as the scope, to catch a whole fund going missing. Only by-partition scope is built.
- A feed delivered in several files for one As Of: each part is judged on its own, so set no scope on such a feed yet.
- Absence on a map whose source comes from a column (`sourceHintColumn`): only the map's own source is closed.
- A load that keeps no batch (the data specialist's `run_load_session`) lists what it would close but closes nothing, since it could not be reverted.
- A screen to edit absence rules. They are seed rows today (`supabase/seed/load_absence_policies.sql`).
