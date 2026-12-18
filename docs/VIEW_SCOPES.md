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

## My Follows: the scope everyone has

Besides the scopes a client defines, every person has **My Follows**, listed under Scope in the top bar after Every record. Nobody defines it and it needs no population: it narrows each entity type to the records the person follows (`ops.assistant_follows`), worked out again on every request.

- A record they follow is kept. So is a record under one they follow "with the records under it" (a fund's positions, capital accounts and cash flows), reached the way the digest reaches it (`ops.responsibility_lineage`, walking down).
- Only records they may read, in the client they work in.
- A type they follow nothing of is not narrowed, as a defined scope leaves alone a type it has no population for. Following a feed or a kind of change narrows nothing.
- Following or unfollowing a record while My Follows is in force reads the lists on screen again.
- It is picked (`X-View-Scope: MY_FOLLOWS`) and starred (`view_scope_choices.system_scope`) like any scope. Role defaults still name defined scopes only.

Pointing at Scope says how many records of each type it keeps.

## Who gets which scope

- **Role defaults.** Each role in a client can open with a scope, or with Every record (operations). A role with no default adds nothing. A person whose roles open with several scopes sees the records of any of them; one role set to Every record wins.
- **The person's favorite.** The star beside a scope (or Every record) under Scope in the top bar makes it their favorite in that client. It is saved and holds until they unstar it, and it wins over their roles' defaults.
- **This visit's pick.** Choosing a row under Scope changes their lists until the app is loaded again. Nothing is saved: the app holds the pick in memory and sends it with every request in the `X-View-Scope` header (a scope id, or `ALL`). A clean load starts on the favorite.

So the scope in force is: this visit's pick, else the favorite, else the roles' defaults, else every record. Scope in the top bar turns blue, with a filter mark, whenever a scope other than Every record is in force (amber is kept for an As Of or Known date in the past).

Defined on Tools, Views, Scope filters by whoever holds `view_scope.manage` in the client (or `role.manage` as before, and platform staff).

## A lens, not a barrier

A scope narrows **lists and pickers**. It does not change:

- **What is computed.** Compliance, capacity, NAV and fund totals read every record. A direct lending manager must see a fund's real headroom, ABF deals included.
- **A record's own page.** A fund's page lists all of its deals, and a list of the records linked to one record is not narrowed.
- **Who may read what.** Anyone can pick Every record. To keep a record from someone, use Entity Access (`tenancy.entity_grants`), which row security enforces.

## How it works

| Piece | Where |
|---|---|
| Tables, triggers, row security | `supabase/migrations/20261201200000_view_scopes.sql`: `view_scopes`, `view_scope_populations`, `view_scope_role_defaults`, `view_scope_choices` (each person's favorite, since `20261202150000_view_scope_favorites.sql`) |
| The caller's scope in force | `public.view_scope_for_caller(p_pick)`: this visit's pick, else their favorite, else their roles' defaults, in the client they work in (the one being simulated, else their one client). It also returns the favorite, for the star |
| My Follows | `supabase/migrations/20261210120000_view_scope_my_follows.sql`: `public.followed_entity_ids(client)` lists the followed records; `view_scope_for_caller` returns them as one scope with id `MY_FOLLOWS`, `system: true`, and a population per type carrying `entityIds` in place of conditions |
| This visit's pick | `apps/web/lib/view-scope-pick.ts` holds it; `graphql.ts` and the chat request send it as `X-View-Scope`. `createRequestContext` reads it into `context.viewScopePick`; the chat route attaches it to the caller's client (`setViewScopePickFor`) so `read_surface` lists what the page lists |
| The favorite | `setFavoriteViewScope(scopeId, everyRecord)`; neither unstars |
| Joining the scopes for one type | `packages/graphql/src/lib/view-scope.ts` (`scopeNarrowing`): each population's condition groups follow the previous one's, so a record in any scope is kept |
| Narrowing the record list | `entities` (and `funds`, `deals`, …) read `public.entity_master_matching` in place of `entity_master` when a scope narrows the type (`public.entity_master_among` for My Follows' records), then filter, order and page it the same way (`narrowedEntityMaster`) |
| Narrowing a grid | `gridQuery` adds the scope's conditions to `alsoPopulations` for a `DOMAIN` grid, or My Follows' records as a key filter on `entity_id` (`gridScopeNarrowing`). A key filter holds 1,000 records; past that a grid is not narrowed |
| Matching | `compliance.entity_matches_condition_set`, the one matcher (docs/GUARDRAILS.md) |
| The top bar | `apps/web/components/layout/ViewScopePicker.tsx`: a row per scope and Every record, each with a star. A pick does not reload the page: it drops the GraphQL cache (`clearGraphqlCache`) and raises `viewScopeVersion` in the date store. Surfaces get a new host and read their data again; the Records, Views and dashboard grids read their rows again. A screen that lists records outside those reads `viewScopeVersion` with its dates |
| The assistant | The chat prompt names the scope in force (`viewScopePromptBlock`), and `read_surface` reads through the same narrowed lists |

A caller that needs every record of a type, whatever the person picked, passes `ignoreViewScope: true` on `EntityFilter` or `GridQueryInput`.

## Search, pickers and counts

| Place | What the scope does | Why |
|---|---|---|
| Global search (`searchEntities`) | Not narrowed. Hits outside the scope are tagged **Outside your scope** and listed after the rest of their type (`tagHitsByViewScope`, which asks `public.entity_ids_matching` about the hits only) | A person looking for one record by name must find it, and learn whose book it is in |
| Pickers in forms (the parent picker, record references) | Not narrowed: they pass `ignoreViewScope` | A link records what is true; hiding an out-of-scope parent would make it look missing or force a wrong one |
| Sidebar counts (`domainRecordCounts.scopedCount`) | The count of a narrowed type is the scope's, so it agrees with the list it opens; the tooltip gives the full count | A count that disagrees with its list looks like a bug |

The Accounting page builds its own lists, so it narrows them itself with `idsInViewScope` (`view-scope.ts`), at the page's As Of and Known: the Books tree by the FUND conditions and the Facilities list by the SECURITY conditions (or My Follows' records). A book's own positions, its figures and every total (trial balance, roll-forward, All books) are not narrowed. The books and facilities the scope leaves out still come back (`outside` on `accountingBooks`, `outsideScope: true` on a facility), so a link to one opens it; the tree does not list them.

The Fund surface (fund index) builds its list in `fundSummaries`, so it narrows it the same way: the resolver passes `idsInViewScope` for FUND at the page's As Of and Known, and `loadFundSummaries` lists only the funds kept. Its group and firm totals and headline figures add the funds listed, so they agree with the list; each fund's own figures (NAV, positions, tests) are not narrowed. A child whose parent is outside the scope is listed at the top of its own family. The book says which scope narrowed it and how many funds it left out (`scope { name outside }`), and the page and its published tab say so.

Surfaces need nothing of their own: a surface that loads its list through `entities`, `funds` or `deals` (the deal pipeline, performance, CLO) is narrowed by the API, and its published tabs are built from the same narrowed load. `SurfaceMount` mounts a surface again when the scope changes (`key={viewScopeVersion}`), so a surface that reads again only when its dates change still reads with the new scope.

## Designing views, filters and scopes with the assistant

The assistant can read, validate, preview and save the same objects the Views page edits:
`list_entity_views`, `get_entity_view`, `validate_entity_view`, `preview_entity_view`, `save_entity_view` and `delete_entity_view`;
`list_population_filters`, `get_population_filter`, `save_population_filter`, `delete_population_filter`, `certify_population_filter` and
`withdraw_population_certification`; and `list_view_scopes`, `get_view_scope`, `save_view_scope`, `delete_view_scope`,
`list_view_scope_role_defaults`, `set_view_scope_role_default` and `get_my_view_scope`. Validation and preview use the same
normalizers and grid as the page. Saves and deletes are held for the person to confirm; view and filter writes need
`view.manage`, scope writes need `view_scope.manage` (or `role.manage`) or platform staff, and certification needs a
platform tenant admin. Client Administrator, Configuration Admin and the shared View Designer role hold the design rights.
The certified-population read tools (`list_populations`, `get_population`) are also available in the in-app chat.

## Not narrowed yet

- Lists a surface loads through its own resolver: `fundRecBoard` (fund reconciliation), `operationsBook` (operations), `investorPipeline` (investors) and the OCIO surface's queries.
- The assistant's data tools other than `read_surface` (`query_data` reads every record).
- The data health counts on the home page (`DataHealthModule`) count every record.

## Cost

My Follows does not run the matcher: it reads the follows, walks down from those followed with the records under them, and checks access once for the records found. Measured on hosted on 2026-12-03, signed in, with 211 records reached: about 50ms. Checked in the same query as the walk, the access check ran over every record of the client (about 8s), so `followed_entity_ids` gathers the records first. `npm run perf` measures it (`view_scope_my_follows`).

The matcher runs once per record of the type, under the caller's row security. Measured on hosted on 2026-12-01, signed in: about 0.5s for 17 to 30 deals or funds, but about 10s for 852 positions (about 1s without row security). Give scopes populations for the types people list in tens or low hundreds (deals, funds); a type with many hundreds of records needs a faster matcher first. `npm run perf` measures the deal list (`view_scope_deal_list`) and the per-request read (`view_scope_for_caller`).
