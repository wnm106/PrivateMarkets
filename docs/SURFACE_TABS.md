# Surface tabs and the assistant

The assistant answers from what the user has on screen before it queries anything. A surface with tabs must therefore tell the assistant what **every** tab shows, whether or not that tab is open. This page is the required pattern. It applies to every surface, existing and new. When to use tabs at all, and when a tree is the right control instead, is in `docs/NAVIGATION.md`.

## The rule

1. **Every tab is published, open or not.** The assistant sees all of them at once under `tabs` in its page data. Never publish only the open tab, and never rely on the visible-page scan for a surface's tabs.
2. **Publish the story, not the records.** Each tab publishes the figures and labels as the tab derives them: the totals, groupings, flags and rankings the user reads. Do not hand over raw rows for the assistant to reshape.
3. **Each tab carries three things.** `label` is the tab name the user sees. `purpose` is one sentence on what the tab is for and the question it answers. `howToRead` holds the terms and rules needed to read the data, such as which level to report at, a sign convention or what a flag means. Omit `howToRead` only when nothing needs explaining.
4. **A tab that has not loaded says so.** Publish `data: null`. The assistant then tells the user the tab has not loaded and does not guess its figures.
5. **The user's dates apply.** Build every tab from data loaded with the user's As Of and Knowledge dates, the same data the tab draws.
6. **Cap the size.** Limit long lists to a sensible number of rows (the existing surfaces use 40 to 120). Put the totals and flags first so a capped list still tells the story.
7. **Strip what only the UI needs.** Remove attribute source references, element ids and styling hints. `withoutSources` in `apps/web/lib/view-context.ts` removes the source references.
8. **Use one source of truth.** Build the tab's data in the same function, or from the same variables, that renders the tab, so the assistant and the screen never disagree.

## How to publish

Both hooks are in `apps/web/lib/view-context.ts`.

**A surface that loads all its tabs' data in one request** builds a record of tabs and publishes it once with `usePublishTabs`. This is the preferred shape. See `fundTabs` in `components/funds/FundSurface.tsx` and `recTabs` in `surfaces/fund-rec/src/lib/publish.ts`.

```tsx
usePublishTabs({
  nav: {
    label: 'NAV',
    purpose: 'What the fund is worth at the reporting date.',
    howToRead: 'Amounts are dollars from the administrator.',
    data: !surface ? null : { nav: surface.nav, rollforward: surface.rollforward },
  },
  // ...one entry per tab, published before the data has loaded too
});
```

Never publish `{}` while loading: the assistant would see no tabs at all. Publish every tab with `data: null` until it loads (rule 4).

**A surface whose tabs each load their own data** has each tab component publish itself with `usePublishTab(key, payload)`, and keeps every tab mounted so all of them publish. Use `useWarmTabs(keys, activeTab)` and render each tab in `<div hidden={tab !== key}>` once `warmed.has(key)`. The open tab mounts at once and the others follow one at a time, so the page does not open with a burst of requests. See `components/allocation/AllocationBoard.tsx` and the `Deal*` tabs. A tab that has not mounted yet publishes nothing itself, so the surface also publishes a placeholder for every tab with `data: null` through `usePublishTabs`; the tab's own entry replaces it once it has data. Export each tab's `label` and `purpose` from its component so both use the same words (`DEAL_TAB_INFO` in `AllocationBoard.tsx`).

**A surface built on the surface SDK** (`surfaces/<code>/`) calls `host.usePublishTabs(...)` with the same payload. It must not import from `apps/web`.

If a section renders live content that cannot be derived without opening it, such as an embedded dashboard, publish its label, purpose and a `note` saying its figures are read when the tab is open. Say so in the tab's `data`; do not publish an empty tab.

**A tab that is costly to load waits until the user opens it.** The Data Quality tab on an entity list and on a record is the case: its figures are read only when that tab is selected. Leave such a tab out of the `useWarmTabs` keys, so it mounts when it becomes the open tab and stays mounted after that. Until then the surface still publishes it, with its label, purpose and a `note` in `data` saying the figures are read when the tab is opened. See `unopenedQualityTabs` in `components/quality/DataQualityDashboard.tsx`, used by `EntityHome` and `GoldenRecordSections`. Do this only for a tab whose load is heavy enough to slow the open tab; every other tab warms.

## Components mounted on a hidden tab

A tab kept mounted but hidden must not take over the page. Do these:

- Render it as `<div hidden={tab !== key}>` once `warmed.has(key)`. If a layout rule targets the tab's markup as a direct child, add a rule for the wrapper and a `[hidden] { display: none }` rule, because a class that sets `display` overrides `hidden`. See `.entity-home-pane` in `styles/globals.css`.
- A component that publishes its page focus (`usePublishViewContext`) takes an `active` prop and passes `null` when it is not active. See `DataQualityDashboard`.
- Give a reusable tab component (a grid, a documents list) an opt-in way to publish, such as `publishAs`, so it publishes only where it is a tab. See `EntityAttributeTable`.
- The page's visible-page scan ignores anything inside `[hidden]`, so a hidden tab is described only by what it publishes.

## What counts as a surface

The rule covers every screen that presents data under tabs: the fund surface, the deal page, fund reconciliation, working views, golden records, entity homes, the data quality dashboard, the document page and the agent usage page. Tabs that are only filters over one list (the reconciliation board's filter, the actual-returns period presets) are not tabs of a surface.

Admin screens whose tabs are forms for editing configuration are not covered yet: tenancy and security, the entity-type editor, expression functions, the attribute panel and the skill, surface and rule editors. Their tabs hold settings, not a story about the data, and the security pages hold access grants. Convert one if people will ask the assistant about what it shows.

## Checklist for a new surface, a new tab or a change to one

- [ ] Every tab is published with `label`, `purpose` and `data`.
- [ ] `howToRead` covers every term, level or sign convention a reader could get wrong.
- [ ] A tab still loading publishes `data: null`.
- [ ] Data is built from the same variables the tab draws, with the user's dates applied.
- [ ] Long lists are capped, totals first.
- [ ] No source references or ids that only the UI uses.
- [ ] `npm run test` in `apps/web` passes, including `view-context.test.ts`.
- [ ] The surface is readable off its page: its tab builder has no React and is the one the page publishes, and it is registered (see "What the assistant does with it"). A changed tab changes in `read_surface` with no second edit.
- [ ] Its case in `apps/web/lib/chat-evals/surface-routing-cases.ts` passes `npm run eval:surfaces`.
- [ ] A readable surface for a kind of record people email about declares a pane summary for its important tabs (see "Pane summary"), and a changed tab's summary still points at fields it publishes.

## What the assistant does with it

The chat route (`apps/web/app/api/chat/route.ts`) tells the assistant to answer from the screen data first and to call a tool only when the screen data lacks what it needs. It applies the user's As Of and Knowledge dates to every tool call. House terms (portfolio versus sub-portfolio) are defined there once for every page.

For a record that is not on screen, the assistant calls `read_surface` (`packages/mcp-server/src/tools/surface-tools.ts`). It resolves the record's surface with the surface rules and builds the tabs with the same builder the page publishes, so the story is the same with or without the page open. Without named tabs it returns every tab, reducing the largest to headline figures (lists as row counts) until the result fits; with named tabs it returns their rows, cut to fit. This is one more reason to put flags first (rule 6): a cut list keeps its first rows. When a fund is handed to a mounted surface (a CLO fund to the CLO surface), the tool reads that surface, as the user would see it.

For a surface to be readable this way, its tab builder must be a plain function of its data loads in a module with no React, not code inside the component. A surface in `apps/web` puts it in a shared module and registers it in `READABLE` in `packages/graphql/src/lib/surface-reader.ts` (see `packages/graphql/src/lib/fund-surface-tabs.ts`). A mounted surface keeps it in its own `lib/` (see `surfaces/clo/src/lib/publish.ts`), and is registered with `registerReadableSurface` in `packages/mcp-server/src/tools/surface-tools.ts`, which calls the same server loads the surface's GraphQL queries call. A tab whose load is heavy (the CLO's offered loans, the comparison across every CLO) is read only when it is asked for by name. The fund surface, the CLO surface, the deal page, the Mandate Target Manager (OCIO), Performance, Operations, Reports, fund reconciliation and the Data Fabric are readable. The Data Fabric (the page under Tools > Domains in the sidebar, `/data-fabric`, and the Data Fabric tab on a record; `components/data-fabric/`) is standalone and client-wide: it covers any record that has a link, and reads the record's own graph (`recordGraph`) with the client's entity types and tables (`dataFabric`, `tableSchema`), using the same builders (`packages/graphql/src/lib/data-fabric-model.ts`) the open screens publish. The record's tab is read only when first opened, so until then it publishes a note saying so. Fund reconciliation (`/s/fund-rec`) is standalone: it covers a fund with a NAV statement and reads the period now closing with the surface's own builder (`surfaces/fund-rec/src/lib/publish.ts`) from `fundRecClose`, with the close's certification and without the model's points. Operations is standalone: it covers a fund, a credit facility or a bank account, and reads with that record selected in its tree (`surfaces/operations/src/lib/publish.ts`). Reports is standalone: it covers a record whose type has a report template, and reads the first template's preview with the page's own tab builder (`packages/graphql/src/lib/report-tabs.ts`).

**A surface whose tabs each load their own data** (the deal page) moves each tab's query, load, view and story into a module with no React, one per tab (`apps/web/lib/deal-tabs/`). A loader takes a `Run`: on the page it is `graphqlQuery` (`lib/deal-tabs/page-run.ts`); on the server it runs the same query in-process as the caller (`packages/graphql/src/lib/run-as-caller.ts`), through the same schema and resolvers. The component calls the loader, builds its view with the module's view function and publishes the module's story, so a tab is drawn and told from the same code on both sides. The deal reader (`apps/web/lib/deal-surface-reader.ts`) runs the board's preview once, then each tab's loader with it, and reads each tab as it opens (the first portfolio, every tranche, quarters). It never writes: a tab whose page scores on open when nothing is stored (Borrowing base) says it has not been scored instead. It does not read a certification, so a certified allocation reads as current data. Its modules import no `@/` paths, so `packages/mcp-server/src/tools/surface-tools.ts` imports the reader and every caller of `read_surface` (the chat, the MCP server, the worker's morning brief) can read the deal page. The Allocation tab's `deal` holds the header figures (stage, our target hold, allocated), so a stage move shows in the story. Register a new deal tab there when you add one.

**A tab that is the same on many surfaces** (the Narrative tab, which any record page mounts) is built once and added to each surface with `registerSurfaceTab(surfaceCode, key, { info, read })` in `packages/graphql/src/lib/surface-reader.ts`. The added tab is listed with the surface's own tabs, read when the surface rules open it for the record and every tab or it is asked for, and listed unread otherwise. The Narrative tab is registered for every surface in `NARRATIVE_SURFACES` (`apps/web/lib/narrative-surface-reader.ts`), except the deal page, which reads it with its other tabs.

**A standalone surface** that no surface rule opens a record on (Client Management at `/s/ocio` for a client program, and Commitment Pipeline at `/s/ocio-pipeline` for a deal) registers with `covers(record)`. `read_surface` reads the record's own surface and lists the standalone surface under `alsoOn`; the assistant then reads it with `surface`. An SDK surface's own loaders run on the server through `serverHost` in `packages/mcp-server/src/tools/surface-tools.ts`, whose `query` is the in-process runner and whose `mutate` refuses. Performance, a firm-wide surface, covers a fund the same way and is measured over the fund's family; its tabs then say so in `measuredOver`, which the page, measuring the whole firm, does not publish.

**Check the routing with the eval.** `TAP_EVAL_TOKEN=<access token> npm run eval:surfaces` asks the real chat route, from the home page, the questions in `apps/web/lib/chat-evals/surface-routing-cases.ts`. It passes a case when the first data call is `read_surface` for the record asked about, on the expected surface, and most figures in the answer are in what the surface returned; a question across many records must not read one record's surface. It runs against a development server only (`app/api/evals/surface-routing`) and adds a conversation per case to that user's chat history. Add a case when you make a surface readable.

## Pane summary

The Outlook pane (`docs/CRM.md`, "Outlook add-in") shows a record's surface in a side pane: four tabs, a handful of lines each. Which lines is not left to the order fields happen to be written in. A readable surface declares a **pane summary** (`pane` on its registration; types and reader in `packages/graphql/src/lib/pane-summary.ts`, `SurfacePaneSummary` in the SDK): for each tab that matters, the fields to show, each with a plain label, a dotted `path` into the tab's published `data` (or a `value` worked out from it, or `rows` labelled by the data), and a `format` (`amount`, `percent` for a figure already in percent, `fraction` for a share such as 0.12, `multiple`, `bps`, `points`, `label` for an upper-case code, `date`, `number`, `yesNo`). The keys' order is the order the pane shows the tabs, most important first.

The values come from the tab's own data, built by the same builder the page publishes, so they carry the user's access and the As Of and Known dates like everything else read here. A summary is read only when the pane asks for it (`readEntitySurface(..., { pane: true })`); it adds nothing to what the assistant reads. Tabs the surface rules do not render for the record are skipped and the next one moves up. Tabs with no summary follow the declared ones with their first eight figures. A line with no value is left out.

Declared today: the deal page (`apps/web/lib/deal-tabs/pane.ts`: Allocation, Capital structure, IC memo, Compliance, then Performance, Servicing, Financials, Closing, Funding, Syndicate, Collateral, Borrowing base), the fund surface (`FUND_PANE`: NAV, Returns, Liquidity, Compliance, then the rest), the fund home, BDC, CLO, loan, bond, equity and fund interest surfaces (`PANE` / `PANE_BY_CLASS` in each surface's `lib/publish.ts`), and the investor surface. Every Compliance tab built by `entityComplianceTab` uses `ENTITY_COMPLIANCE_PANE`. When a record opens on no surface but a standalone one with a pane summary covers it (an investor), the pane reads that one.
