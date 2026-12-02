# View scopes: which records each person's lists show

A direct lending manager works the direct lending book, an ABF manager the asset-based finance book, and operations sees everything. A **view scope** gives each of them that view without a separate copy of any screen.

## What a scope is

A scope is a named set of **certified population filters**, one per entity type:

| Scope | Deals | Funds |
|---|---|---|
| Direct Lending | Strategy is Direct Lending | Fund strategy is Direct Lending |
| ABF | Strategy is Asset-Based Finance | … |

- A list of an entity type the scope covers shows only the records its population selects. A type the scope leaves out is not narrowed.
- A population can hold "this or that" as two condition groups, and reach related records (positions whose deal is in the book), as any population can.
- Only a **certified** population can join a scope. Certifying is for a tenant admin, and editing a population withdraws its certification. Until it is certified again, the scope does not narrow that entity type, and the top bar shows a **!** with the reason.

## Who gets which scope

- **Role defaults.** Each role in a client can open with a scope, or with Every record (operations). A role with no default adds nothing. A person whose roles open with several scopes sees the records of any of them; one role set to Every record wins.
- **The person's own pick.** Scope in the top bar picks another scope, Every record, or My default. The pick is kept per client until it is changed.

Defined on **Filters, View Scopes** (`/filters?tab=view-scopes`, under Tools) by whoever holds `role.manage` in the client (and platform staff). The same page's **Population filters** tab lists every saved filter by entity type, edits it in the condition builder, and certifies or withdraws it (tenant admins only, enforced by `population_filters_certification_guard`). Anyone in the client may open the page; the database refuses a scope change from someone without `role.manage`, and the page shows the refusal.

## A lens, not a barrier

A scope narrows **lists and pickers**. It does not change:

- **What is computed.** Compliance, capacity, NAV and fund totals read every record. A direct lending manager must see a fund's real headroom, ABF deals included.
- **A record's own page.** A fund's page lists all of its deals, and a list of the records linked to one record is not narrowed.
- **Who may read what.** Anyone can pick Every record. To keep a record from someone, use Entity Access (`tenancy.entity_grants`), which row security enforces.

## How it works

| Piece | Where |
|---|---|
| Tables, triggers, row security | `supabase/migrations/20261201200000_view_scopes.sql`: `view_scopes`, `view_scope_populations`, `view_scope_role_defaults`, `view_scope_choices` |
| The caller's scope in force | `public.view_scope_for_caller()`: their pick, else their roles' defaults, in the client they work in (the one being simulated, else their one client) |
| Joining the scopes for one type | `packages/graphql/src/lib/view-scope.ts` (`scopeNarrowing`): each population's condition groups follow the previous one's, so a record in any scope is kept |
| Narrowing the record list | `entities` (and `funds`, `deals`, …) read `public.entity_master_matching` in place of `entity_master` when a scope narrows the type, then filter, order and page it the same way |
| Narrowing a grid | `gridQuery` adds the scope's conditions to `alsoPopulations` for a `DOMAIN` grid |
| Matching | `compliance.entity_matches_condition_set`, the one matcher (docs/GUARDRAILS.md) |
| Defining scopes and filters | `apps/web/app/filters/page.tsx`: `components/filters/ViewScopes.tsx` and `components/filters/PopulationFilters.tsx`, each publishing its tab to the assistant |
| The top bar | `apps/web/components/layout/ViewScopePicker.tsx` |
| The assistant | The chat prompt names the scope in force (`viewScopePromptBlock`), and `read_surface` reads through the same narrowed lists |

A caller that needs every record of a type, whatever the person picked, passes `ignoreViewScope: true` on `EntityFilter` or `GridQueryInput`.

Surfaces need nothing of their own: a surface that loads its list through `entities`, `funds` or `deals` (the deal pipeline, performance, CLO) is narrowed by the API, and its published tabs are built from the same narrowed load.

## Not narrowed yet

- Lists a surface loads through its own resolver: `fundSummaries` (fund index), `investorPipeline` (investors) and the OCIO surface's queries.
- The assistant's data tools other than `read_surface` (`query_data` reads every record).

## Cost

The matcher runs once per record of the type, under the caller's row security. Measured on hosted on 2026-12-01, signed in: about 0.5s for 17 to 30 deals or funds, but about 10s for 852 positions (about 1s without row security). Give scopes populations for the types people list in tens or low hundreds (deals, funds); a type with many hundreds of records needs a faster matcher first. `npm run perf` measures the deal list (`view_scope_deal_list`) and the per-request read (`view_scope_for_caller`).
