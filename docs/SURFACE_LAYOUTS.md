# Surface layouts: client designs as configuration

Status: plan, not built. Sizes come from an audit of `surfaces/` that
classified files by skimming them. Splits are about ±15%; three files were not
read in full (listed under "What the audit did not read").

## Decisions (Bill, 2026-12-06)

- **Separate for now.** Surface layouts are their own piece of work. They do
  not depend on `docs/CODES_PER_CLIENT.md` or `docs/COMPLIANCE_CLIENT_RULES.md`,
  and they do not yet replace or merge with the screen configuration already
  in the database (`record_experiences`, `surface_definitions`,
  `surface_page_variants`, `surface_components`, `record_surfaces`,
  `display_layouts`, `surface_blueprints`). How they relate is decided before
  package 1 starts.
- **`AGENTS.md` changes with it.** Generating the guide and tab publishers
  from a layout changes the `AGENTS.md` rules on `app-guide.ts` and
  `surface-routing-cases.ts`, and `app-guide.test.ts`. Change them in the same
  phase that ships the generator.
- **Build after the scaling work.** This plan starts once the pieces of
  `docs/SCALING.md` it leans on are built; neither is in code yet: per-client
  cost limits (`max_heavy_runs`, 2) for capabilities, and the
  expand-then-contract guard `-- guard: contract` (4.5).

## Goal

A client's screens are rows in the database, not code in the repository. A
change to a client's screens ships by publishing a layout, not by a pull
request and a release. Code is checked in only when the platform gains
something new (a block, a capability, a calculation).

Right-click stays on every value, as `surfaces/README.md` requires. It gets
stronger, because the renderer, not each author, wires it.

## The three lanes

Every change a client asks for lands in exactly one lane. The test is in the
next section.

| Lane | What changes | Ships as | Who | Review |
|---|---|---|---|---|
| **Configuration** | Layout, tabs, columns, filters, labels, which values show, ordering, which capability feeds a block, a client's own measures | A published layout row (`client_id` set) | A client designer, or us for the client | Layout validator and preview. No code review |
| **Platform** | A new block type, capability, derivation pattern or interaction primitive | A normal pull request and release | Core team | Code review, `guard`, `test:db`, perf |
| **Custom block** | A screen element no block expresses (for example a solver or a bespoke chart) | A pull request to `surfaces/<client>-*/` (CODEOWNERS), registered as a block | Forward deployed engineer | Surface lint, acceptance script |

The target is that most client requests are lane 1. Measure it (see
"Measuring the aim").

## Which lane: a decision list

Ask in order. Stop at the first yes.

1. Can it be said with blocks and bindings that already exist? Lane 1.
2. Does it need data no capability returns? Platform: add the capability.
3. Does it need a calculation? If it can be an expression over attributes, it
   is a calculated attribute or measure (configuration, per client, with its
   right-click derivation). If not, platform.
4. Does it need an interaction no primitive covers? Platform if other clients
   would use it, custom block if only this client would.

## What the audit found

About 17.7k lines across seven surfaces:

| Kind | Lines | Share | Becomes |
|---|---|---|---|
| Layout, tabs, grids, forms, ribbons | ~3.5k | 20% | Stored layout |
| Calls to bespoke engines | ~1.0k | 5% | Capability registry |
| Client-side logic and state | ~6.3k | 36% | Server calculation, interaction primitives, custom blocks |
| Right-click explanations | ~2.9k | 16% | Server-supplied derivations |
| Assistant publishing | ~1.1k | 6% | Generated from the layout |
| Styles, types, boilerplate | ~3.0k | 17% | Host kit |

Per surface (rough):

| Surface | Lines | Nature | Plan |
|---|---|---|---|
| `fund-index` | 0.5k | Grid over one server query | Layout, first to port |
| `deal-pipeline` | 0.6k | Two generic reads, stage config already data | Layout, first to port |
| `performance` | 1.8k | Server computes returns; client arranges groups and explains | Layout plus derivation data |
| `clo` | 2.2k | Layout over engine JSON | Layout plus capabilities |
| `investors` | 2.6k | Layout plus undo, optimistic edit, 50 derived figures | Layout plus edit-session primitive |
| `operations` | 3.9k | 1.4k lines of calculation over one JSON blob | Move calculation to a server view, then layout |
| `ocio` | 6.6k | Interactive allocation solver, tree, pacing | Layout, server calculation, one custom block |

## Design

### Layout document

JSON, versioned, validated against a schema at save and at load. Every block
has a stable id so a client's branch can refer to it.

```
layout
  id, surface_code, client_id (NULL = shared), parent_layout_id, base_version, status
  nav: tree | tabs | single        -- one subject per panel (docs/NAVIGATION.md)
  state: [ urlParam(name, default) ]   -- selected item, open tab, grain, etc.
  tabs[]: id, label, purpose, howToRead, blocks[]
  block: id, type, bindings, options, visibleWhen
```

Navigation and URL state are in the layout, so the rules in
`docs/NAVIGATION.md` are enforced by the validator (at most four headed
sections per panel; the open tab and selection in the URL).

### Blocks

Host-rendered, in `@tapestrai/ui` and the host, not in surfaces. The first
catalog, taken from what the seven surfaces draw:

| Block | Draws | Already in the repo |
|---|---|---|
| `grid` | Sort, filter, search, group rows with totals | `host.Grid` (`SurfaceGrid`) |
| `kpi-ribbon` | Tiles with value, delta, status | Surface-local today |
| `facts` | Label and value rows | Surface-local today |
| `form` | Editable attribute fields | `RecordWorkspace` (`xp-field`) |
| `chart` | Bars, lines, stacks at the size shown | `ChartFrame` |
| `tree-panel` | Item tree beside a panel | Surface-local today |
| `card-list` / `timeline` | Cards by stage or date | `deal-pipeline` |
| `rail` | Side list of linked records | Surface-local today |
| `custom` | A registered code block | New (lane 3) |

A block takes **bindings**, never raw values. That is the rule that keeps
right-click total (see below).

### Bindings and capabilities

A binding is one of:

- **Attribute**: an entity (or a path from the subject) and an attribute code.
  The renderer sets `data-attr` and calls `host.inspectAttribute` on
  right-click.
- **Measure**: a named, defined calculation. The renderer sets `data-derived`
  and calls `host.inspectDerived` with data from the server.
- **Capability result**: a path into the result of a registered capability.

A **capability registry** names every bespoke server call with its parameter
schema, result schema (paths blocks can bind), permission, and cost limits.
First entries, from the audit: `investmentCapacity`, `performanceBook`,
`operationsBook` (to be replaced by a view), `cloBook`, `cloDrift`,
`cloOpportunities`, `investorPipeline`, `investorSurface`, `fundSummaries`,
`evaluateComplianceRule`, compliance rules and snapshot, and the generic
`entities`, `createEntity`, `createRelationship`, `submitManualOverride`.
A layout can call only registered capabilities. Parameters come from layout
state, the subject, As Of and Knowledge dates, or user input.

### Right-click, kept and strengthened

Today about 220 distinct derived figures are built by hand per surface
(`how.ts` files, `Derived` and `sumHow`). Formula text is a string written
beside the number and can drift from it.

New rule: **a value block accepts a binding or static text, nothing else.**

- Attribute bindings need no author work.
- A derived value names a **measure**. The server returns, for a measure and
  a scope, the value, the formula text, the inputs, and the records behind it
  with their own attribute bindings, from the same evaluator that computed the
  value (one interpreter per concept, `docs/GUARDRAILS.md`).
  Calculated attributes already do this through the calc breakdown
  (`calculation.ts`, `20261019143000_calc_breakdown.sql`). Capabilities such
  as `performanceBook` return their derivation with the number. For capabilities
  that do not yet, adding it is platform work, counted below.
- Lazy rows: opening the right-click loads the detail, as `performanceBook`
  already does for cash flows (`SurfaceDerivation.load`). A grid does not
  fetch a derivation per cell.
- The validator rejects a layout with a value that has neither. This replaces
  a check after the fact (the acceptance script) with a check at save.

### Interaction primitives

The audit found the same hand-written patterns in several surfaces. Build them
once, as host primitives a layout names:

| Primitive | Replaces | Seen in |
|---|---|---|
| Edit session: optimistic save, serialized save queue, undo stack, rollback on refusal | Hand-rolled in two index files | `ocio`, `investors` |
| Inline edit with right-click while not typing | `InlineEdit`, `Editable` | `ocio`, `investors` |
| Create with fields (create entity then set each field) | A `createEntity` then one `submitManualOverride` per field | `ocio`, `operations` |
| Draft form and lazy tab load with a stale-request guard | Per-surface refs | `clo`, `operations` |
| URL state | `host.useQueryParam` mirrors | all |

### Calculation moves to the server

Browser calculation that is pure goes behind a capability so a layout can
bind to it:

- `operations/src/lib/view.ts` (1.4k lines): cash totals, 13-week forecast,
  borrowing base, calendar, due today. Already `xxxView(ctx, scope)`
  functions. Becomes `operationsView(scope, tab, grain)`.
- `ocio` tree, effective percent and dollar roll-ups, pacing, sharing
  summaries (~900 lines).
- `clo`, `investors` and `fund-index` groupings. `fund-index/src/data.ts`
  `totalOf` duplicates the server's totals today (a test keeps them equal).

The assistant reads the same server results, so `publish.ts` stops
re-deriving figures a second time.

### Assistant publishing, generated

`usePublishTabs` payloads (`label`, `purpose`, `howToRead`, `data`) are built
by the renderer from the layout: `purpose` and `howToRead` are fields of a tab
in the layout; `data` is the story each block tells from its bindings. The
`read_surface` reader (`registerReadableSurface`) reads a layout through the
same builder, so a new surface or a changed tab needs no hand-written
publisher and no new case in `surface-routing-cases.ts` beyond the layout's
own.

Per `docs/SURFACE_TABS.md`, this must still publish every tab, loaded or not,
with `data: null` for a tab not yet loaded.

### Guide, generated

The manifest `guide` (summary, tasks, terms) becomes part of the layout. The
Guide panel and the assistant read it from there. Rule from `docs/APP_GUIDE.md`
holds: steps name controls as the screen labels them, and a renamed control
changes the guide in the same publish.

## Branching and publishing

### Model

- A shared layout (`client_id` NULL) is the base. A client's layout is a
  **patch over a base version**, keyed by block id: change a block's options,
  hide it, reorder, add a block, or replace one. It is not a copy.
- Stored as rows: `surface_layouts (id, surface_code, client_id,
  parent_layout_id, base_version, status, doc, patch)` and
  `surface_layout_versions` for history. Row-level security as for other
  client-owned configuration (`tenancy.schema_row_visible`,
  `can_write_schema_row`). How layout codes relate across clients is decided
  with this work, not by `docs/CODES_PER_CLIENT.md` (see Decisions).
- **Upstream release.** A new shared version tries to rebase each client patch.
  Where a patch's block id still exists and its target field is unchanged, it
  applies. Where it does not, the client's layout stays on the old base and is
  flagged "update available, N conflicts", with both versions side by side.
  Nothing changes under a client unannounced. A client can pin a base.
- **Variants.** Which layout a person sees is chosen by the existing
  applicability rules (`surface_experiences`, handoffs by
  `qualification_priority`). A client can have different layouts for different
  roles or records without code.

### Workflow

`draft → validate → preview → publish → (rollback)`:

1. **Draft.** Edited in the layout editor (extends `SurfaceEditor` and
   `ExperienceDesigner`). Autosave.
2. **Validate.** Schema, every binding resolves, every capability is registered
   and permitted for the client's users, every value is bound, no more than
   four headed sections per panel, tab and selection in the URL, guide present.
3. **Preview.** The same renderer, with real data, at 1440x900 and 1920x1080
   with the acceptance script run on the rendered output. The script's
   results are stored with the version.
4. **Publish.** Sets the version live for the client. In-flight pages move at
   their next quiet moment, as an artifact republish does.
5. **Rollback.** Re-point to a prior version. One action, no deploy.

Publishing a client layout needs a permission (`surface.manage`, new),
separate from `entity.write`. Shared layouts are tenant-admin only.

## What does not go to configuration

- `DealAllocation` (840 lines) and `lib/sharing.ts` (304): pro-rata fill with
  caps, per-tranche overrides and a live capacity quote loop. A **custom
  block** (lane 3) over the capacity capability. It still receives the host
  and right-click.
- The liquidity bars and calendar SVG in `operations/PlanningTabs.tsx`. Custom
  block, or a `chart` block option if two surfaces need it.
- Anything a client invents that no block expresses. Start as a custom block;
  promote to the catalog when a second client asks.

## Work packages

Engineer-weeks, for people who know this code. Order of magnitude, not a
commitment.

| # | Work | Weeks |
|---|---|---|
| 1 | Layout schema, validator, block renderer (blocks above), URL state | 8–12 |
| 2 | Capability registry and descriptors for the ~14 bespoke calls | 3–4 |
| 3 | Measure and derivation service, port ~220 figures (many share 20–30 patterns) | 8–12 |
| 4 | Server views for browser calculation (operations first) | 6–8 |
| 5 | Interaction primitives | 4–6 |
| 6 | Versioning, patch, rebase, conflict view, pin | 4–6 |
| 7 | Layout editor | 6–8 |
| 8 | Governance: validator rules from `surface-builder/standards.ts`, generated guide and publishers, `surface.manage`, readable reader | 2–3 |
| | **Platform** | **~40 (35–45)** |
| | Port the surfaces (after package 1) | 20–25 |

Port order: `fund-index`, `deal-pipeline` (days each); `performance` (~3);
`clo` (~3); `investors` (~4); `operations` (~5, after its server view);
`ocio` last (8+, allocation stays a custom block).

## Phases

1. **Pilot (about 3 months).** Packages 1, 2, 5 and 8, and the measure service
   for one surface. Port `fund-index`, `deal-pipeline`, `performance` as
   layouts that render identically to today's surfaces. Run both side by side
   until the acceptance results match.
2. **Authoring.** Packages 6 and 7. One client branches `performance`.
3. **Breadth.** `operations` (server view first), `clo`, `investors`.
4. **Last.** `ocio` with the allocation block.

Keep today's SDK surfaces working throughout. A surface is retired only when
its layout passes the same acceptance script and a person signs off.

## Measuring the aim

The point is fewer code check-ins. Count them.

- **Config share**: client-requested screen changes shipped as lane 1, divided
  by all. Target above 80% after phase 3.
- **Time to ship** a lane 1 change: request to published layout. Target under
  a day.
- **Platform requests per client per quarter**: lane 2 pulls. Falling means the
  catalog is catching up.
- **Custom blocks per client**: should stay in single digits.
- **Rollbacks and validator rejections**: tell us where the editor misleads.

Log the lane for every request from the first pilot client.

## Standards still apply

Every surface rule in `AGENTS.md` and `surfaces/README.md` holds for a layout
surface. What changes is where it is enforced:

| Standard | Today | Layout |
|---|---|---|
| Every value answers right-click | Per surface, found by acceptance script | Renderer wires it; validator rejects an unbound value |
| Tabs publish to the assistant | `usePublishTabs` per surface | Generated from the layout |
| A page has a guide | Manifest `guide`, `app-guide.ts` | Part of the layout; `app-guide.test.ts` reads it |
| Nothing clipped, none below 12px, one stylesheet | Per surface | Kit classes only; acceptance script on preview |
| Charts in `ChartFrame` | Per surface | `chart` block |
| Fetch only what the tab shows | Per surface | Capability call per block, loaded when its tab opens |
| Navigation: tree for things, tabs for views | Review | Validator |

`npm run guard` and the acceptance script must pass for the host and for each
published layout's preview.

## Risks

1. **Derivation parity.** Port a figure only with a test that the new number
   and explanation equal the old. This is the largest risk.
2. **Authoring turns into a programming language.** Keep `visibleWhen` and
   bindings to the existing expression library; do not add scripting.
3. **Slow client layouts.** A layout can ask for a heavy capability on every
   tab. Cost limits per capability, per client, in the registry
   (`max_heavy_runs` is the model).
4. **Test surface multiplies with client branches.** Run the acceptance script
   at publish, not as a manual step.
5. **Divergence.** Clients pinned on old bases miss fixes. The "update
   available" flag and a support view of how many are behind.
6. **Sandboxed HTML dashboards** (`dashboard_templates.html_template`) cannot
   answer right-click. Keep them working; do not extend them. Move each to
   layout blocks as it is rebuilt (`docs/REPORT_BUILDER.md`).

## What the audit did not read

- `ocio`: `PipelineView.tsx`, `pipeline.tsx` and `CommitmentsTab.tsx` were not
  opened in full.
- `operations`: `lib/view.ts` was read to about line 260 of 1,444; tab
  components and `publish.ts` were grepped.
- `clo`, `investors`, `fund-index`, `deal-pipeline`: bucket sizes were
  estimated from file sizes and greps.

Re-measure each surface when it is ported, and revise these numbers.

## Open decisions

- Whether `operationsView` and similar are one capability per tab or one per
  surface (affects caching and permissions).
- Whether a client designer may use a custom block another client wrote.
  Default no; promote to the catalog first.
- Where the layout editor lives: `/admin/surfaces` (tenant admin) or a
  client-facing page. Needs `surface.manage` either way.
- Whether to keep the Surface Builder blueprint flow
  (`surface_blueprints`) as the way a prototype becomes a layout.
