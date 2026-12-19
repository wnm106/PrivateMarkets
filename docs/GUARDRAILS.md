# Guardrails

Clients customize the platform with data: entity types, attributes, templates,
compliance rules and their limits, surfaces. The code that runs those must stay
the same for every client. These rules keep it that way, and each one is
checked by a machine, so they hold no matter who or what writes the change.

## The rules

1. **No code names a client, rule or entity by its code.** A database function
   or application module does not compare `client_code`, `rule_code` or
   `entity_code` to a literal, and does not carry a list or map of them.
   Put the difference in data instead:
   - a rule setting in `compliance.rules.metadata` (for example `deal_surface`,
     `group_label`),
   - a target in `compliance.rule_thresholds`: every limit is a row there for
     one record (fund, deal, facility, statement period), optionally per group
     or rank band. `compliance.resolve_threshold` reads nothing else; a rule's
     own numbers, limit attribute and limit lines are a preview limit for the
     rule builder only, and a record with no row is not scored,
   - a client flag in `tenancy.clients` (for example `is_internal`),
   - an attribute setting in `metadata_register.attribute_register.metadata`
     (for example `proforma_amount` on a position attribute: a pro forma buy,
     and the probe capacity adds, writes its par there as well as to
     `FUNDED_PAR_AMOUNT` and `MARKET_VALUE`; `{"divide_by": "PRICE"}` writes
     the par over the security's price instead, as `SHARES_HELD` does),
   - an id passed in by the caller.
2. **One interpreter per concept.** Whether a position counts, which group it
   lands in, which limit applies and which rules a fund is scored on is decided
   in one place:
   - `compliance.evaluate_rule` interprets rules. Which limit applies is
     `compliance.resolve_threshold`, called once per record before scoring.
   - `compliance.deal_score_plans` decides which rules a deal is scored on and
     for which funds. The pro forma panel, the hypo and capacity all read it.
   - Capacity reads the evaluator (`compliance.deal_capacity_observations`)
     and is solved by `packages/graphql/src/lib/compliance-capacity.ts`, the
     same module `investmentCapacity` uses.
   - A pro forma buy is built by `compliance.materialize_proforma_legs`, for the
     pro forma panel and for capacity's probe alike. Every attribute a scored
     position rule measures must be one it fills; `npm run guard:db` checks
     this (`scripts/guard/proforma-coverage.sql`).
   - `compliance.entities_matching_condition_set` matches a rule's
     conditions, saved or not, for a set of records at once (an attribute
     compared with a fixed value is read for every record in one call).
     `compliance.entity_matches_condition_set` is the same matcher for one
     record. The evaluator reaches it through `entities_matching_conditions`;
     the editor's preview through `compliance.preview_population`. A result's contributors and their
     amounts come from `compliance.result_contributor_values`.
   - A population (which records a view or an agent's question covers) is a
     `public.population_filters` row whose conditions are matched by
     `compliance.entity_matches_condition_set`, reached through
     `reporting.grid`'s `populationConditions`. The MCP serves the certified
     ones (`list_populations`, `get_population`, `population` in `query_data`);
     an administrator certifies, and the database withdraws the certification
     when the definition changes. An agent does not rebuild a population as
     its own filter.
   - Which records a person's lists show is their view scope
     ([VIEW_SCOPES.md](VIEW_SCOPES.md)): `public.view_scope_for_caller` decides
     which scopes are in force, `packages/graphql/src/lib/view-scope.ts` joins
     their populations for an entity type, and the `entities` and `gridQuery`
     resolvers narrow by it. A screen does not filter by strategy or desk itself,
     and a scope never narrows what is computed.
   - Whether a record may exist without a parent is decided by
     `packages/graphql/src/lib/required-parents.ts`. A relationship type marked
     `is_required` means a record of its first entity type must be linked to a
     record of its second; `required_unless_attribute_code` names a boolean
     attribute that lifts it. The create API, the import framework, the feed
     loader and the assistant's create tool all call it before they write. The
     feed loader also refuses a map that has no column for a parent its record
     type requires (it loads none of that type), and a row that matches a stored
     record but leaves a required parent blank. A position needs its fund and its
     security, a security its issuer. A link that ended still counts: a sold
     position keeps its fund link with an end date. A migration or a seed writes
     rows directly, so `npm run guard:db` runs
     `scripts/guard/required-parents.sql` and fails on a record with no
     required parent.
   - A borrower's industry is the issuer's `MOODYS_INDUSTRY_CODE`, read through
     `packages/graphql/src/lib/industry.ts` (`INDUSTRY_ATTRIBUTE`,
     `industryLabel`). Reports, surfaces and the assistant group by it and show
     its list label; a value off the list reads as unclassified. A feed column
     that fills it sets `onlyListed`, so off-list wording is refused, not stored
     as typed, and `npm run guard:db` runs `scripts/guard/registered-industry.sql`,
     which fails on a stored value that is not a list code.
   - `golden_master.preference_decision` picks the golden source, a pinned
     source included ([SOURCE_PINS.md](SOURCE_PINS.md)). The value
     triggers store it; `golden_master.explain_golden_source` explains it.
   - Which data quality rule checks which record (shared, a client's own, or a
     shared rule a client switched off, and only where the rule's entity type is
     on for the client, `tenancy.client_domain_on`) is decided by
     `data_quality.rule_applies_to_client`. The dashboard, `scan_rule`,
     `evaluate_dq_rule` and `load_batch_quality` call it
     ([DATA_QUALITY_RULES.md](DATA_QUALITY_RULES.md)).
   - The deal page's capacity tones breach exactly where the evaluator does
     (`packages/ui/src/capacity/view.ts`, re-exported as
     `apps/web/lib/capacity-view.ts`): past the limit, never at it. Its rule
     list (`CapacityRuleList`) is drawn by the deal page and the OCIO deal page
     alike; a surface feeds it readings from `investmentCapacity` lines.
   A new feature that needs any of these calls them. It does not copy them.
3. **Migrations change schema and functions, not records.** Entities,
   attribute values and relationships go in `supabase/seed`. A migration that
   must move data says why with `-- guard: data-migration <reason>`.
4. **An applied migration is never edited.** Add a new one.
   A migration also only adds (expand, then contract: docs/SCALING.md 4.5).
   During a release some databases run the code from before it, so a `DROP
   COLUMN`, `DROP TABLE`, `DROP FUNCTION` or `RENAME` waits until no code uses
   the old shape, and then says so with
   `-- guard: contract <the release or PR that stopped using it>`. Dropping a
   function and creating it again with the same arguments, plus new ones that
   have defaults, is an expand and needs no line. So is dropping a view and
   creating it again.
   Every table has a class in `scripts/cells/tables.json` (client, child,
   catalog or platform), so a client can be moved between databases
   ([scripts/cells/README.md](../scripts/cells/README.md)).
5. **Surfaces reach the platform only through `@tapestrai/surface-sdk`.**
6. **No client-specific configuration in code.** What one client has, sees or
   gets differently from another (which surfaces, tools, entity types or fields
   it uses, its limits, layouts, labels, schedules, which pages are kept ready,
   any on/off switch or default) is a row in the database, never a constant,
   list, map, `if` or default in a migration, function, resolver, page,
   surface manifest or script. The pattern is a shared default row (client_id
   NULL, from `supabase/seed`) plus the client's own row that wins over it,
   read through one function, and changed on a screen by the people allowed
   to (with a guide in `app-guide.ts`). A new setting comes with that table,
   that function and that screen in the same change, not a hard-coded first
   version to move later. Examples: `tenancy.client_feature_choices` (features),
   `compliance.rule_thresholds` (limits), `kept.client_warm` (pages kept
   ready). If a value really is the same for every client forever, it is a
   shared row, not code, unless it is part of the engine itself (a function
   name, a column, a GraphQL operation wired to its resolver).

## How they are enforced

| Check | What it catches | Where it runs |
|---|---|---|
| `npm run guard` (`scripts/guard/check-static.mjs`) | Rules 1, 3 and 4 on what changed since `master`, including a removal or rename without `-- guard: contract` and a new table with no class in `scripts/cells/tables.json` | Claude Code Stop hook (`.claude/settings.json`), CI `guard` job |
| `npm run lint:surfaces` | Rule 5 | CI `guard` job |
| `npm run db:replay` (`scripts/db-replay`) | A migration that does not apply on a fresh database | CI `database` job |
| `npm run guard:db` (`scripts/guard/check-db.ts`) | Rule 1 in every function in the database, against the real rule, client and entity codes. Also that provisional rows are read only by the functions in `provisional-readers.json`, that a function taking `p_scope` defaults it to null and checks it with `entity_instances.scope_for_caller`, and that every function reading the entity attribute tables directly is listed in `direct-reads.txt` ([PROVISIONAL_RECORDS.md](PROVISIONAL_RECORDS.md)), and that every SECURITY DEFINER function reading attribute values masks restricted ones with `golden_master.mask_restricted` or is listed in `restricted-readers.json` with a reason, and that every attribute a scored position rule measures is one a pro forma buy fills, or is listed in `proforma-coverage.json` with a reason. Also that every table has a class in `scripts/cells/tables.json` and every listed table exists, and that only `tenancy.caller_scope` and `tenancy.caller_scope_reset` set a `tenancy.*` setting (docs/SCALING.md 3.2) | CI `database` job |
| `npm run guard` (same script as rules 1, 3 and 4) | A new direct read of `entity_attribute_values`, `entity_relationships` or `master_entities` in application code, a new line in `direct-reads.txt`, or a line there that no longer matches | Claude Code Stop hook, CI `guard` job |
| `npm run test:db` (`scripts/db-tests/capacity-parity.ts`) | Rule 2 for capacity. For every deal, fund and rule, buying exactly the room passes the evaluator and buying a little more breaches it. A parent fund equals the sum of its child funds. The scoring plan's enrollment holds. | CI `database` job |

The Stop hook blocks an agent from finishing while `npm run guard` reports a
problem. If the agent stops again with problems left, they are shown to the
person instead.

## Run them locally

```bash
npm run guard                      # seconds, no database
npm run lint:surfaces

# Needs a superuser on an empty Postgres 16 database with pgvector.
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
npm run db:replay
npm run guard:db
CAPACITY_AS_OF=2026-11-21 npm run test:db
```

## Exceptions

- `scripts/db-replay/legacy.txt` lists older migrations that cannot apply in
  order on a fresh database, and how the replay applies them. Production got
  them in a different order, so they are not edited. The list only shrinks: a
  new migration must apply cleanly and never goes there.
- `scripts/guard/direct-reads.txt` lists the reads of the entity attribute
  tables that do not go through the shared readers yet, so a provisional scope
  cannot see them. Like `legacy.txt`, it only shrinks: move a read onto the
  shared readers and remove its line.
- `scripts/guard/provisional-readers.json` lists the database functions that
  may read provisional rows, each with a reason.
- `scripts/guard/restricted-readers.json` lists the SECURITY DEFINER
  functions that read attribute values without masking them, each with why it
  hands none back (a trigger, a writer, a count). A definer function that
  returns values masks them instead (see
  `supabase/migrations/20261130120000_restricted_attributes.sql`).
- `scripts/guard/proforma-coverage.json` lists the scored position rules, by
  rule and attribute, that measure something a pro forma buy cannot fill, each
  with a reason. Today it holds the four CLO weighted-average rules, which sum
  a security attribute off positions and so read nothing for the book either.
  CI builds its database from the migrations and `001_seed_data.sql` only, so
  a client's own rules from a seed are checked when the SQL is run against the
  hosted database.
- `scripts/guard/allowlist.json` is for a database function that must name a
  code, each entry with a reason. It is empty. An entry that stops matching
  fails the check, so the list cannot go stale.
