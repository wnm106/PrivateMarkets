# Codes unique per client: plan

Status: plan, not built. Nothing here has been applied to a database.

## Decisions (Bill, 2026-12-06)

- **The rule.** A code for a client's own item is unique within that client.
  Two clients may use the same code. No client code may equal a shared
  (global) code, and a shared code may not equal any client's code. This is
  the invariant below, confirmed.
- **Surfaces are an exception today, to settle with surface layouts.**
  `surface_code` and `component_code` (`20261103110000_surface_client_components`)
  let a client row with the same code replace the shared one. Surface layouts
  are a separate piece of work for now (`docs/SURFACE_LAYOUTS.md`), so the
  surface tables are left out of this plan until that work decides how a
  client's screen relates to the shared one.
- **Build after the scaling work.** This plan starts once these pieces of
  `docs/SCALING.md` are built, because it leans on them and none is in code
  yet: `tenancy.caller_scope()` (3.2), the expand-then-contract guard
  `-- guard: contract` (4.5), and `scripts/cells/tables.json` (4.6).

## Goal

Every code a client can create is unique within what that client can see, and
two clients can use the same code without knowing about each other. A client
that tries a code another client holds gets the same answer as for a free
code, and never learns the other client exists.

"What a client can see" is the shared rows (`client_id IS NULL`) plus its own.
So one invariant holds for every code table:

> **Read in one client, a code names at most one row.**

Two clients may each own `LEVERAGE_LIMIT`. Neither may own a code a shared row
already uses, and a shared row may not take a code any client owns.

## Where we are

Done, with this invariant:

| Code | Table | Migration |
|---|---|---|
| `entity_code` | `entity_instances.master_entities`, `UNIQUE (client_id, entity_code)` | `20261122165959_entity_codes_per_client` |
| `rule_code` | `compliance.rules`, unique index on `COALESCE(client_id, 0), rule_code`, guard trigger `compliance.guard_rule_code` | `20261122230000_rule_codes_per_client` |
| `rule_code` | `data_quality.dq_rules`, guard trigger `data_quality.guard_rule_code` | `20261129220000_client_dq_rules` |
| `map_code` | `entity_instances.feed_maps` | `20261113160000_import_client_scope` |
| `role_code` | `tenancy.roles` | `00026_tenancy_core` |

Still globally unique, though the table already has a nullable `client_id`
(`20261013145919_client_schema_scope`, `20261123170000`, and the earlier
dashboard, narrative and experience migrations):

| Code | Table |
|---|---|
| `domain_code` | `metadata_register.domain_types` |
| `attribute_code` | `metadata_register.attribute_register` |
| `template_code` | `metadata_register.domain_templates` |
| `relationship_code` | `metadata_register.relationship_types` |
| `list_code` | `metadata_register.reference_lists` |
| `dashboard_code` | `public.dashboard_templates` |
| `narrative_code` | `public.narrative_templates` |
| `experience_code` | `public.record_experiences` |

Globally unique, **client ownership not yet confirmed** (read each table before
planning it): `source_code`
(`entity_instances.source_registry`), `loader_code` and `connection_code`
(`entity_instances.data_loaders`, `data_connections`), `definition_code`
(`metadata_register.reconciliation_definitions`), `group_code`
(`metadata_register.domain_groups`), `intersection_code`
(`position_master.dimensional_intersections`), plus workflow, covenant,
agent and statement-template codes not surveyed here. A survey query is in
Phase 0.

`surface_code` is already per client, with partial unique indexes and a client
row allowed to replace the shared one; it is out of scope (see Decisions).
`template_code` has its own global `UNIQUE` as well as
`UNIQUE(domain_code, template_code)` (`00002`); both go in step 2.
`20261123170000_client_reference_lists` raises "Reference list % belongs to
another client", and `guard_rule_code` uses two messages; Phase 0 item 3
covers both.

The scope migration says why the first group stayed global: foreign keys
point at codes, and a partial unique index cannot be a foreign key target.

## What blocks it

1. **Code-targeted foreign keys.** 29 tables reference
   `metadata_register.domain_types(domain_code)`. `attribute_register(attribute_code)`
   is referenced by `calculated_attributes` (`attribute_code ... ON UPDATE CASCADE`)
   and by a weight attribute column (`00016`). `reference_lists(list_code)` is
   referenced by `00049`. Fixing the target means changing every one.
2. **Code strings used as lookups.** `attribute_code` appears in 219 migration
   files and 121 TypeScript files; `domain_code` in 241 and 152;
   `relationship_code` in 121 and 40; `template_code` in 72 and 24. Many are
   `WHERE attribute_code = '...'` with no client named.
3. **`domain_code` is also a discriminator.** `master_entities.domain_code`
   holds the type as a string on every record, and policies compare it
   (`master_entities_module_select` and friends).
4. **Information leak today.** A duplicate-key error on a global code names a
   row the caller cannot see. This is the leak `20261122165959` closed for
   entities. It is open for the first group above.

## Approach

Follow the pattern already proven for entities and rules. Do not invent a
second one.

### 1. Reference by id, resolve codes in the client

- Every code-keyed lookup goes through one resolver per table, shaped like
  `entity_instances.entity_id_for_code(p_code, p_client_id)`:
  `metadata_register.attribute_id_for_code(code, client_id)`, and likewise for
  domain, relationship, template, list.
- With `p_client_id` NULL: the caller's own clients, or every client for
  server code. More than one match raises a clear error naming the code, never
  picks one.
- A foreign key that points at a code points at the id instead
  (`attribute_id UUID`, `domain_type_id UUID`), with the code kept as a column
  for display and import.
- Attribute values already carry `attribute_id`, so the heaviest table needs
  no change.

### 2. Make the unique key per client, and forbid shadowing

For each table, after its readers use the resolver:

```sql
DROP the global UNIQUE (code) constraint;
CREATE UNIQUE INDEX <t>_client_code
  ON <t> (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), code);
-- plus a guard trigger, modeled on compliance.guard_rule_code:
--   a client row may not take a shared row's code, and a shared row may not
--   take a code any client owns.
```

The error for a refused code must say the code is unavailable without saying
who holds it. Use one message for both cases (taken by a shared row, taken by
the caller's own client).

### 3. Expand, then contract

The web app deploys once and talks to every cell, so a release must work
before and after each migration (`docs/SCALING.md` 4.5). So:

1. Add the id column and backfill. Keep the code column and the old key.
2. Ship readers that use the resolver.
3. In a later release, drop the old key and the code foreign key, with
   `-- guard: contract <release>` on the migration.

## Order

Easiest and most exposed first. Each step is its own release.

| Step | Codes | Why this order |
|---|---|---|
| 0 | Survey, guard, and the error leak | Cheap, and stops new global codes |
| 1 | `dashboard_code`, `narrative_code`, `experience_code`, `list_code` | Few inbound foreign keys; closes the leak for the objects clients create most |
| 2 | `template_code`, `relationship_code` | Moderate fan-out |
| 3 | `attribute_code` | Biggest client demand; values are already by id, and 219 and 121 files of lookups need the resolver |
| 4 | `domain_code` | Last. 29 foreign keys and the discriminator on every record |
| 5 | Remaining tables from the survey | After confirming each has `client_id` |

If step 4 proves too costly, a fallback exists: client-owned entity types get
an enforced prefix chosen by the platform (not the client) so global
uniqueness holds without a rewrite. That fails the stated goal (two clients
cannot both call a type `COVENANT`), so treat it as a fallback to decide on
with evidence, not a plan.

## Phase 0: before any migration

1. Run one query over `information_schema` for every column named `*_code`
   with a unique constraint or index, and whether its table has `client_id`.
   Fill in the "not yet confirmed" rows above.
2. Add a `npm run guard` rule: a new table with a `*_code` column that is
   unique must either be shared-only (no `client_id`) or use the per-client
   key and guard trigger. A new global unique code on a table with `client_id`
   fails.
3. Replace the duplicate-key messages on the first group with the one neutral
   message, through a check inside the save function (as the feed loader did
   when it stopped reading other clients' codes).
4. Add `scripts/cells/tables.json` classes for any table this plan touches.

## Per-table change list (repeat for each code)

1. Migration: add id column and backfill; add resolver; add guard trigger;
   add the new unique index beside the old constraint.
2. Move readers (SQL, then GraphQL, then web and surfaces) to the resolver.
   `grep` for the code column names and `WHERE ... = '<literal>'`. The
   guardrail "no code names a client, rule or entity by its code" already
   forbids literals in functions, so a hit is a bug to fix anyway.
3. Contract migration: drop old constraint and code foreign keys.
4. Seeds: confirm each seed row's `client_id` is set, because the new key
   treats NULL as the shared namespace.
5. Import paths (`import_instances`, feed maps, `stage_position_file_import`)
   resolve codes in the file's client.

## Tests

- `test:db`: two clients create the same code in each table; both succeed.
  A client taking a shared code fails; a shared row taking a client's code
  fails; the two failure messages do not differ by who holds the code.
- `test:db`: a lookup by code with two matches across the caller's own
  clients raises the "name it by id" error.
- `guard:db`: every table with a unique `*_code` and a `client_id` has the
  guard trigger.
- Seed replay: rebuild from migrations, run seeds, run `npm run guard:db`.
- `npm run perf -- --pending`: resolver calls on hot paths (value reads,
  catalog reads) must not add buffers. Cache the resolution per transaction
  the way `tenancy.caller_scope()` does.

## Risks

- A missed lookup resolves in the wrong client. The "more than one match
  raises" rule makes it loud rather than silent; keep it.
- A tenant admin who is not impersonating sees every client's rows. Resolvers
  must take a client when one is open, and fail when it is ambiguous.
- Moving a client between cells (`docs/SCALING.md` 4.6) copies by id, so
  id-based references move cleanly; code-based ones depended on global
  uniqueness and would not.

## Open decisions

- Whether `domain_code` is worth changing (step 4) or the entity-type names a
  client sees are display names over a platform-chosen code. The display
  name path already exists (`client_domain_settings`).
- Whether a client may reuse a code a shared row has *retired*.
- Case rules: codes are upper-cased today in the DQ and compliance savers.
  Make that one function for every table.
