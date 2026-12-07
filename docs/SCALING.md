# Scaling to 50 clients over 5 years

Four designs, in the order to build them:

1. [Record grants decided per client](#1-record-grants-decided-per-client): one client's settings must not change another client's speed.
2. [Heavy work cannot take the database down](#2-heavy-work-cannot-take-the-database-down): loads, scans and long reads share the database fairly.
3. [Values read in sets, access decided once](#3-values-read-in-sets-access-decided-once): a screen that reads 300 figures pays the access check once, not 300 times.
4. [Client groups](#4-client-groups): clients spread over several databases, one release for all of them, and a database of its own for a client who needs one.

The first three keep one database healthy as it grows. The fourth is how
the platform grows past one database. Each design ships on its own.

## Built so far

| Piece | Where | Not yet |
|---|---|---|
| 2.1 `max_heavy_runs`, job weights, `heavy_budget` | `20261222100000_heavy_work_limits.sql`, `scripts/db-tests/heavy-runs.sql`, docs/JOBS.md | `max_rows_per_load`; a time limit per job type |
| 3.2 `tenancy.caller_scope()` | `20261222110000_caller_scope.sql`, `scripts/db-tests/caller-scope.sql`, perf case `golden_numeric_one_by_one`, `guard:db` rule on `tenancy.*` settings | Measured on hosted |
| 4.5 The contract guard | `npm run guard` (`scripts/guard/check-static.mjs`, rule 7) | `npm run promote` |
| 4.6 Table classes | `scripts/cells/tables.json` and its README, checked by `npm run guard` and `npm run guard:db` | `cells:move`; the tables its notes mark "Open" |

## Where things stand (hosted, read on 2026-12-03)

| Measure | Value |
|---|---|
| Clients | 4 (values in two of them) |
| Database size | 1.7 GB, of which about 1.1 GB holds no live data (see 2.2) |
| Value rows | 68k, in per-client partitions |
| Golden source history rows | 443k, about 6.5 per value row |
| Record grants (`tenancy.entity_grants`) | 0 |
| Time limit, signed in | 8 s (`authenticated`); 3 s (`anon`); none for `service_role` |

Time spent in functions, totalled since the counters were last reset
(`pg_stat_user_functions`):

| Function | Calls | Total | Per call |
|---|---|---|---|
| `period_returns` | 8 | 91 s | 11.3 s |
| `performance_formula` | 30 | 90 s | 3.0 s |
| `golden_numeric` | 5,820 | 46 s | 7.8 ms |
| `entity_open_client_ids` | 11,104 | 44 s | 4.0 ms |
| `current_client_ids` | 44,691 | 43 s | 1.0 ms |
| `active_impersonation_client_id` | 67,207 | 40 s | 0.6 ms |
| `is_tenant_admin` | 78,599 | 38 s | 0.5 ms |
| `golden_date` | 5,276 | 38 s | 7.2 ms |
| `session_has_mfa` | 78,599 | 23 s | 0.3 ms |

The functions that decide who the caller is and what they may read cost
about as much as the figures they guard. Design 3 is about that.

---

## 1. Record grants decided per client

### The problem

A client may restrict records with grants (`tenancy.entity_grants`). Where
a client uses none, its members read every record by permission alone,
which is fast. Where it uses some, `tenancy.has_entity_access` decides each
record, which walks the record's parents.

The value and record read policies already decide this per client
(`20261124230000_value_client_id.sql`, `20261126180000_record_reads_by_client.sql`):
`tenancy.entity_open_client_ids()` lists the caller's clients that use no
grants, and `tenancy.entity_grant_client_ids()` those that do.

Eight functions still ask whether *any* client has a grant:

| Function | Defined in | Used by |
|---|---|---|
| `tenancy.is_entity_restricted` | `20261123052600` | The record read policy, every record read |
| `tenancy.relationship_endpoint_ids` | `20261122190000` | The relationship read policy |
| `tenancy.readable_entity_ids` | `20261026194000` | Older readers |
| `tenancy.readable_among` | `20261125130000` | Anchor and candidate checks |
| `public.data_quality_dashboard` | `20261130120000` | Data Quality screen |
| `public.dq_availability_detail` | `20261130120000` | Data Quality drill-down |
| `public.dq_rule_preview` | `20261130120000` | DQ rule editor preview |
| `public.stale_attributes` | `20261130120000` | Stale data check |

Each has the form `EXISTS (SELECT 1 FROM tenancy.entity_grants)`. Today no
grant exists, so every client takes the fast path. The first grant saved
by any client sends every client's record reads, link reads and DQ screens
down the record-by-record path.

### The change

One migration replaces the eight definitions. Each takes the rule the
value policy already uses:

```sql
-- in place of: CASE WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
--               THEN tenancy.has_entity_access(me.id, 'READ') ELSE TRUE END
(
  me.client_id IN (SELECT tenancy.entity_open_client_ids())
  OR (me.client_id IN (SELECT tenancy.entity_grant_client_ids())
      AND tenancy.has_entity_access(me.id, 'READ'))
)
```

- `is_entity_restricted` keeps its walk, and its fast path asks about the
  record's own client: `NOT EXISTS (SELECT 1 FROM tenancy.entity_grants g
  WHERE g.client_id = <the record's client>)`. `idx_entity_grants_client`
  already serves it.
- `readable_entity_ids`, `readable_among` and `relationship_endpoint_ids`
  return the union of two sets: every record in the open clients, and the
  records `has_entity_access` allows in the grant clients. The write level
  keeps its own permission (`entity.write`), as today.
- The four DQ functions are long. The migration copies each body from
  `20261130120000` and changes only the access clause. The check below
  proves nothing else moved.

### Proof

- **Same rows.** In one rolled-back transaction on hosted, for the seven
  caller states used by `20261127200000` (two members, no membership,
  admin, admin without MFA, support mode, curated catalog), hash what each
  of the eight functions returns before and after. They must be identical.
- **Same text.** `pg_get_functiondef` before and after differ only in the
  access clause, for each of the four DQ functions.
- **The isolation itself.** A new `test:db` case adds a grant in client A
  inside the transaction, then reads as a member of client B: the rows are
  unchanged and `pg_stat_xact_user_functions` shows no call to
  `has_entity_access`.
- **Perf.** A new case in `scripts/perf/cases.ts`,
  `grant_elsewhere_record_page`, runs the record list page after adding a
  grant in another client. Its buffers must match `entity_master_page`.
  `npm run perf -- --pending` passes.

### The guard

`npm run guard:db` fails on any function whose body reads
`tenancy.entity_grants` with no condition on `client_id`
(`scripts/guard/check-db.ts`, new rule `grant-scope`). The allowlist
mechanism takes a reasoned exception, as for the other rules.

### Size

One migration, one guard rule, one test, one perf case. No application
change.

---

## 2. Heavy work cannot take the database down

### Already done

The 2026-11-24 restart (a 30,000-row upload sent as one row) led to these,
all applied:

| What | Where |
|---|---|
| The file goes to the `import-files` storage bucket, not the row | `20261124200000_import_file_storage.sql`, `packages/mcp-server/src/feeds/import-file-store.ts` |
| Parsed rows are written and read 1,000 at a time | `entity_instances.import_rows`, same module |
| Value changes are written in chunks | `golden_master.apply_value_changes`, called from `feed-loader.ts` |
| A file of 5,000 rows or more is staged and promoted by the worker, one load at a time per client | `20261124260000_serial_load_jobs.sql` (`serial_key = 'load:<client>'`) |
| A finished batch's staged rows are cleared | `20261124250000_clear_finished_batch_rows.sql` |

A single client can no longer flood the worker with loads. What is left is
the space those incidents left behind, work that no rule limits, and slow
figures computed during a web request.

### 2.1 Limits are data, per client and per kind of work

Salesforce stops any transaction that passes a fixed budget. Here the
budget is data, so it never names a client (docs/GUARDRAILS.md rule 1):

| Setting | Where | Default | Read by |
|---|---|---|---|
| `max_heavy_runs` | `tenancy.clients` | 1 | `job_claim` |
| `max_rows_per_load` | `tenancy.clients` | 50,000 | The Load data screen and `stage_position_file_import`; a larger file is refused with the limit in the message |
| `weight` | the job type list, as a column of a new `ops.job_type_settings` table | 1; loads, DQ scans and report runs 3 | `job_claim` |
| `heavy_budget` | a new `ops.worker_settings` (one row) | 6 | `job_claim` |

`job_claim` already claims one run per serial key under one lock. It adds
two conditions: a client's running heavy runs stay under its
`max_heavy_runs`, and the summed weight of every running run stays under
`heavy_budget`. A run that would pass a limit waits in the queue; nothing
fails. The 50-client month-end peak then queues instead of piling onto the
database.

As built: a run is heavy when its type weighs more than 1, and only heavy
runs count against `heavy_budget`, so light work (notices, workflow steps) is
never held behind a load. When nothing heavy is running the next heavy run
starts whatever it weighs, so a weight above the budget cannot stall the
queue.

Each job also sets its own time limit as it starts (`set_config
('statement_timeout', …, true)` from the job type's setting), because
`service_role` has none.

### 2.2 Reclaim the space

| Table | Live rows | Size | Action |
|---|---|---|---|
| `golden_master.entity_attribute_values_unpartitioned` | 64k (the copy kept for swap-back) | 739 MB | Drop it in a migration, with `apps/web/scripts/unpartition-values.sql`. The partitioned table has served since 2026-11-28 |
| `entity_instances.load_batch_values` | 12 | 253 MB | `VACUUM FULL` in a quiet window (needs your approval) |
| `entity_instances.import_rows` | 287 | 112 MB | Same |
| `entity_instances.import_instances` | 29 | 9.5 MB | Move the files and rows of imports stored before 2026-11-24 to storage with `import-file-store.ts`, then empty `source_base64` and `parsed_rows` |

That frees about two thirds of the database, and with it most of what the
cache was spent on.

### 2.3 Slow figures are not computed in a web request

`period_returns` (11 s a call) and `performance_formula` (3 s) run while a
screen waits, under the 8 s limit or around it. Design 3 makes them
cheaper. Beyond that:

- A figure that takes more than 2 s is computed by the worker and kept with
  the inputs it was computed from (the values' `system_from`, the As Of and
  Knowledge dates). A screen shows the kept figure and its age, and asks for
  a fresh one. The freshness signal is the value change queue that
  `golden_master.enqueue_value_change` already writes. A figure is stale
  when a value it read has changed since. Nothing is shown as current
  that is not.
- Reports, the DQ dashboard and other read-only scans go to a read replica
  when there is one (Supabase read replicas). Row security works the same
  there. A replica lags by seconds, which a report run does not notice.

### 2.4 Measure the ceiling somewhere safe

The 5,000-row limit was set before the files moved to storage and before
the database was upgraded. Measure it again on a project that is not
production (the first cell of design 4, or a branch database), with
`apps/web/scripts/measure-import-scale.ts` and the `LOAD_TEST` client.
Never on hosted while it is shared.

---

## 3. Values read in sets, access decided once

### The problem

`golden_master.golden_numeric` and `golden_date` read one value per call,
as the caller (`SECURITY INVOKER`). Each call is its own statement, so the
value read policy runs its sub-queries again every time:
`current_client_ids`, `entity_open_client_ids`, `entity_grant_client_ids`,
`current_client_low`, `current_client_high` and
`golden_master.hidden_attribute_ids`. That is the 7 to 8 ms a call above,
and most of it is deciding who the caller is.

A deal IRR over 300 cash flows makes 300 calls. Five years of quarters make
the loops longer, and the 8 s limit stays where it is.

### 3.1 Read many values in one statement

```sql
golden_master.golden_numeric_many(
  p_entity_ids      uuid[],
  p_attribute_codes text[],
  p_as_of           date[],
  p_depth           integer DEFAULT 0
) RETURNS TABLE (ord integer, value numeric)
```

The three arrays are read together, one item per position. `ord` is the
position. `golden_date_many` is the same for dates.

- **The same rule as today.** For an attribute with an `ON_READ`
  calculation, the calculation wins when it works out, through
  `golden_master.eval_calc`, as in
  `20261202130000_calculation_wins_when_it_works_out.sql`. Otherwise the
  stored golden source row (`source_id = golden_source_id`) valid on the As
  Of date and current in knowledge is read. Nothing changes about which
  value wins, so there is no figure-by-figure semantic review to make.
- **One statement.** The stored reads are one query: the items joined
  `LATERAL` to the value table on the existing index
  `(entity_id, attribute_id, valid_from DESC, system_from DESC) INCLUDE
  (golden_value, golden_value_numeric, …) WHERE source_id = golden_source_id`,
  `LIMIT 1` each. The read policy runs once for the whole statement.
- **Still the caller's rights.** It stays `SECURITY INVOKER`, so row
  security decides exactly as before, and restricted values stay hidden by
  the same policy. No masking is needed and `restricted-readers.json` does
  not grow.
- **One interpreter.** `golden_numeric(e, a, d)` becomes
  `SELECT value FROM golden_numeric_many(ARRAY[e], ARRAY[a], ARRAY[d])`.
  `direct-reads.txt` moves its `golden_numeric` and `golden_date` lines to
  the new functions. The list does not grow.

Callers move in order of measured cost: `golden_master.series_value` and
`period_returns`, `performance_formula`, the IRR path,
`compliance.get_numeric_values`. `packages/graphql/src/lib/period-returns.ts`
then sends one statement per record instead of one per record and figure.

**Proof.** For the perf client, collect every (record, attribute, date)
that `period_returns`, `performance_formula` and the IRR read. In one
rolled-back transaction, signed in, read each with `golden_numeric` and
with `golden_numeric_many`. Every figure must be equal. `npm run perf --
--pending` shows the buffers of `period_returns` before and after.

### 3.2 Decide who the caller is once per transaction

Even read in sets, every statement pays for the identity functions again.
`tenancy.caller_scope()` works them out once per transaction:

```
client_ids, open_client_ids, grant_client_ids,
client_low, client_high, hidden_attribute_ids, has_mfa
```

It keeps the answer in a transaction-local setting (`tenancy.scope`),
stamped with a hash of `request.jwt.claims`, `request.jwt.claim.sub`,
`app.job_client_id` and `request.headers` (the assistant reader header
changes which attributes are hidden). As built there is no `txid_current()`
in the stamp: a local setting ends with its transaction anyway, and
`txid_current()` would give every read-only request a transaction id and
fail on a read replica. A statement trigger on each table the answer reads
(memberships, roles, permissions, grants, support sessions, attribute
restrictions and the rest) clears the setting, so a write earlier in the same
transaction is seen. The function is STABLE although it writes the setting:
a VOLATILE function in the read policies stopped Postgres postponing a view's
per-row columns past `ORDER BY … LIMIT`, and the record list page cost 28
times as much on hosted until `20261225100000_caller_scope_stable`. A call in the same transaction with the same claims
reads the setting. A change of claims (`ops.act_as` in a job) or a new
transaction works it out again. The policies on values, records and links
read `tenancy.caller_scope()` in place of the six separate functions.

Safety:

- Only `tenancy.caller_scope` writes `tenancy.scope`. A new `guard:db` rule
  fails on any other function that calls `set_config` with a `tenancy.`
  name.
- A signed-in caller cannot set it. PostgREST sets only its own request
  settings (`request.*`), and no exposed function passes caller input to `set_config`.
  The `guard:db` rule above keeps it that way.
- A stamp that does not match is ignored, so a stale or copied value is
  never trusted.

**Proof.** The seven-caller-state matrix from design 1, hashed over the
records, values and links each caller reads before and after. Then the
function totals above, measured again after a day of use.

### 3.3 No separate table of current values yet

The previous review suggested a table of current values. The indexes
already give current reads most of what it would: a partial index on
current, open-ended rows by (record, attribute, golden source), and the
covering golden source index used in 3.1. Revisit on the scale replica
(5 years, 50 clients) only if reads as of today still cost too much after
3.1 and 3.2.

### 3.4 Grants worked out in advance

Salesforce works out sharing into tables when grants change, so a read is
a join. Do the same here when the first client starts using grants:
`tenancy.entity_access_index (client_id, entity_id, user_id, level)`,
maintained by triggers on `entity_grants`, `user_roles` and the parent
links that grants with `include_children` follow. `has_entity_access` reads
it. Proof: for every record and every member of a client that uses grants,
the index and today's `has_entity_access` agree. Until a client uses
grants, design 1 already makes this path unused.

---

## 4. Client groups

### Terms

- **Cell**: one Supabase project (one database, its storage, its sign-in)
  holding one or more clients. Every cell runs the same code and the same
  migrations.
- **Directory**: a small database that knows which cell holds each client,
  and the only thing that knows about every client.
- **Isolated client**: a cell that holds one client.

Today there is one cell. Phase 0 below changes nothing a user sees. It
makes the code ready for a second cell.

### 4.1 The directory

```
directory.cells    (cell_id, name, region, project_ref, supabase_url,
                    anon_key, secret_ref, release_wave, status)
directory.clients  (client_id, client_code, cell_id, status)   -- status: ACTIVE, MOVING
directory.people   (email, cell_id, user_id)                   -- who has an account in which cell
```

Secrets are not stored here. `secret_ref` names them in the deploy
environment (Cloudflare secrets, the worker's environment). In phase 0 the
directory tables live in the current database. They move to their own
project when the second cell starts.

### 4.2 Sign-in

Supabase Auth belongs to one project, and the migrations declare 66 references to
`auth.users`. Two ways:

| | Per-cell sign-in, passed through the directory | One identity provider for every cell |
|---|---|---|
| How | A person signs in at the directory. It looks up their clients and asks the chosen client's cell for a session (an admin magic link, as `adminSessions` in `packages/worker/src/workflow/tools.ts` already does) | Every cell accepts tokens from one provider, through Supabase's third-party auth |
| `auth.users` | Unchanged. A person has an account in each cell they belong to, created by the directory when they are invited | Empty. The 66 references move to a `tenancy.people` table |
| Switching client | Moving to another cell means a new session, without signing in again | Same token everywhere |
| Work | Small | Large, and it needs checking that Supabase accepts the chosen provider |

**Recommendation:** per-cell sign-in first. Decide on the central provider
before a person regularly works in more than two cells.

Support staff get support mode per cell, as today. MFA and the 8-hour
expiry are per cell.

### 4.3 Routing

- **From a token.** A cell's token names its project in `iss`. The web
  app, the GraphQL API and the MCP server pick the cell from the token they
  were given, with no lookup. One module,
  `packages/cells/src/route.ts` (`cellForToken`, `cellForClient`), builds
  the Supabase client. `apps/web/lib/supabase.ts`,
  `packages/graphql/src/request-context.ts` and the place the MCP server
  builds its Supabase client call it in place of reading `SUPABASE_URL`. The other places that
  read the environment directly (65 files) move onto these factories, and
  `npm run guard` refuses a new direct read.
- **The worker.** One worker deployment per cell, configured with that
  cell's environment. `job_claim` needs no change.
- **The client switcher.** Choosing a client in another cell goes through
  the directory hop in 4.2.

### 4.4 Scripts that name a client

One runner for every script against a database:

```
npm run db -- --client HARBOR_LITE supabase/seed/ocio_harbor_lite.sql   # the client's cell only
npm run db -- --all supabase/seed/001_seed_data.sql                      # every cell
npm run db -- --cell cell-2 file.sql                                     # one cell by name
```

`--client` looks up the cell in the directory. `--all` runs cell by cell
and stops at the first failure. Command-line tools that already take
`--client` (`npm run documents --workspace @tapestrai/worker`) use the same
lookup.

Client seeds already find their client by code and skip with a notice when
it is absent (`ocio_harbor_lite.sql`), so a seed run with `--all` acts only
where its client lives. `npm run guard` gets a rule: a seed that names a
`client_code` must skip when that client is absent.

Shared catalog rows (`client_id IS NULL`) live in idempotent seeds run with
`--all` by every release (4.5).

### 4.5 One promote for every cell

`npm run promote` takes a release through the cells in waves, by
`directory.cells.release_wave`:

1. **Test cell.** A cell with no real client, rebuilt from the migrations.
2. **Internal cell.** The cell holding the internal clients.
3. **Canary.** One customer cell.
4. **Everyone else**, a few cells at a time.

For each cell:

1. Check that the cell's applied migrations match the repository with no
   gaps. A cell that differs stops the promote. This ends the passed-over
   migrations and hand repairs described in docs/MIGRATIONS.md.
2. `supabase db push --include-all` with the cell's project ref.
3. Run the catalog seeds (`--all` seeds) for that cell.
4. `npm run guard:db` against the cell.
5. A short perf check (`npm run perf -- --only` the five cheapest cases).

The promote stops at the first failure and says which cell and step. Cells
already done stay done. That is safe because of the next rule.

**Expand, then contract.** The web app and API deploy once to Cloudflare
and talk to every cell, so during a release some cells are one version
behind. A migration must work with the code before and after it. Adding is
always fine. Removing or renaming a column, function or argument goes in a
later release, after no code uses it. `npm run guard` refuses a `DROP
COLUMN`, `DROP FUNCTION`, `RENAME` or changed function signature unless the
migration says `-- guard: contract <the release that stopped using it>`.

The app deploys after the last wave of migrations.

### 4.6 Moving a client between cells

80 of the 187 tables have no `client_id`. Some are catalogs (shared), and
others belong to a client through a parent row. `scripts/cells/tables.json`
classifies every table:

| Class | Meaning | On a move |
|---|---|---|
| `client` | Has `client_id` | Copy where `client_id` matches |
| `child:<table>.<column>` | Belongs to a client through its parent | Copy the children of copied parents |
| `catalog` | Shared, `client_id IS NULL` or no client | Already in every cell from the seeds |
| `platform` | Directory, migrations, cell-local operations | Not copied |

`npm run guard` fails when a table is created with no class.

`npm run cells:move -- --client X --to cell-2`:

1. Set the client `MOVING` in the directory and in the source cell. A
   restrictive write policy reading that flag refuses writes, with a
   message saying the client is being moved.
2. Copy the client's rows table by table in dependency order, its storage
   objects under `<client id>/`, and its people's accounts.
3. Check row counts and a hash per table in both cells.
4. Point the directory at the new cell, then lift the flag there.
5. Keep the source rows, read-only, for 30 days. Then delete them by
   dropping the client's value partition and deleting by `client_id`.

Ids are UUIDs and are copied, never created again, so links, history and
audit trails survive the move.

### 4.7 An isolated client

A cell with one client gets its own database and backups, its own restore
point, its own region and its own encryption keys. Restoring it to an
earlier point touches no other client. It runs the same release as every
other cell, in whichever wave you put it.

Cost: each Supabase project is billed on its own compute. Keep most clients
in shared cells of 10 to 15. Offer a cell of its own to clients who need
one or pay for it.

### 4.8 Phases

| Phase | What | A user notices |
|---|---|---|
| 0. Ready in one cell | Directory tables in the current database. `packages/cells` with one cell. The factories call it. `npm run db` and `npm run promote` loop over a list of one. `tables.json` and its guard. The contract guard | Nothing |
| 1. A test cell | A second project, rebuilt from the migrations, in wave 1. Design 2.4's measurement runs here | Nothing |
| 2. Directory on its own | The directory moves to its own small project. Sign-in hops through it (4.2) | One more step when switching to a client in another cell |
| 3. The first client cell | Move a client with `cells:move`, or start a new client there | That client's users |

### 4.9 Open decisions

- Per-cell sign-in now, and when to move to one identity provider (4.2).
- Clients per shared cell (10 to 15 suggested) and which clients get a
  cell of their own.
- Whether cross-client platform figures (usage, health) are read from each
  cell or copied to a warehouse.

---

## Order and checks

| Design | Size | Depends on | Done when |
|---|---|---|---|
| 1. Grants per client | One migration | Nothing | Same rows for seven caller states, `test:db` grant case, perf case, `grant-scope` guard |
| 2. Heavy work | Two migrations, worker and screen changes, one approved `VACUUM FULL` | Nothing | `job_claim` honours the limits (test with queued runs), space reclaimed, slow figures kept by the worker |
| 3. Values in sets | Two migrations, reader changes | 1 (shares the policy change) | Every figure equal, `period_returns` buffers down, caller-state matrix identical |
| 4. Client groups | Phases 0 to 3 | 1 to 3 should land first: they cut the work every cell does | Phase 0: nothing visible changes and `npm run promote` runs against the one cell |

Every database change runs `npm run perf -- --pending`, `npm run guard`
and `npm run guard:db` before it is finished (AGENTS.md).
