# Table classes for moving a client between databases

`tables.json` classes every table by who owns its rows, so that a client can be
copied from one database (cell) to another (docs/SCALING.md 4.6). Tables are
listed client tables first, then children, then catalogs, then platform tables,
each group in name order.

| Class | Meaning | On a move |
|---|---|---|
| `client` | Has `client_id` (`tenancy.clients` itself is matched on `id`) | Copy where `client_id` matches |
| `child:<parent table>.<column>` | Belongs to a client through the parent row its `<column>` names | Copy the children of copied parents |
| `catalog` | Shared, or owned by no client | Already in every cell from the migrations and catalog seeds |
| `platform` | Cell-local operations, people and the directory | Not copied by client |

A `client` table may also hold shared rows with an empty `client_id` (the
catalog parts of `attribute_register`, `domain_types`, `roles` and others).
Those come from the seeds in every cell; a move copies only the client's own.

`notes` explains the tables whose class is not obvious, and marks with "Open:"
the ones whose owner no column records yet. Settle those before the first move.

## Checks

- `npm run guard` refuses a migration that creates a table not listed here.
- `npm run guard:db` checks every table in a database built from the
  migrations: each has a class, each listed table exists, a `client` table has
  `client_id`, and a child names one of its own columns and a parent that is a
  `client` or child table.

## Adding a table

Add it to `tables`, in its group, in the same change as the migration that
creates it. A table with `client_id` is `client`. Without one, name the parent
row that decides its client: `child:ops.workflow_runs.run_id` means "the client
of the `ops.workflow_runs` row this table's `run_id` points to".
