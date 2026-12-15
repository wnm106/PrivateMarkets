# Client surfaces

A surface is a custom screen built on the platform. Each lives in `surfaces/<code>/` as its own workspace package and is mounted by the host app at `/s/<code>`.

## Surface, tool or Admin

Where a feature lives follows what it reads and who works in it:

- **A surface** when it reads a client's own schema: its attribute codes, statement lines or record types (fund reconciliation, which reads the client's NAV statement lines; the CLO, OCIO and performance surfaces). It lives here, behind the SDK, and is switched on per client in the catalog.
- **A tool** (Tools in the sidebar, a page in `apps/web/app`) when it works the same over any entity type and business users work in it: Compliance, Record reviews, Entity Resolution, Load data.
- **Admin** when it is entity-generic configuration of the platform: entity types, attributes, sources, templates, security.

A tool's switch code is its href (`TOOL_FEATURES` in `apps/web/lib/client-features.ts`); moving a page means a migration that renames the code in `tenancy.module_catalog` and `tenancy.client_feature_choices` (see `20261223100000_business_tools_and_rec_surface.sql`).

## Rules

- Import only React, `@tapestrai/surface-sdk`, `@tapestrai/ui`, and your own files. `npm run lint` in `surfaces/` fails on anything else (`@/…`, `apps/…`, other surfaces).
- Talk to the platform through `useSurfaceHost()`: `query`, `mutate`, `href`, `useCrumbs`, `usePublishTabs`, `usePublishFocus`, `inspectAttribute`, `asOfDate`, `permissions`, `clientCode`. Keep GraphQL documents inside the surface.
- Use `host.navigate`, `host.basePath`, `host.useQueryParam` and `SurfaceLink` for navigation and URL state; do not import `next/navigation` or `next/link`.
- For a list of records, render `<host.Grid>`: the platform's AG Grid with sort, a filter under each header, a search box, and group rows whose totals cover only the rows the search and filters leave. Each column gives a `value` (sorted, filtered, searched) and a `cell` that draws the bound or derived value, so right-click still opens sources or how. `surfaces/fund-index` is the worked example. Do not hand-build a `<table>` for a list a person will want to search.
- Styling comes from the host's global stylesheet and `@tapestrai/ui` (for example the `pipe-*` and `da-*` classes). A surface does not ship its own global CSS yet.
- A surface with tabs must tell the assistant what every tab shows, open or not, with `host.usePublishTabs`. Follow `docs/SURFACE_TABS.md`.
- The assistant must also be able to read the surface when its page is not open: register it as readable (step 5 of "Add a surface"). This applies to every new surface, new tab and change to a tab.
- Tell the assistant which record is open with `host.usePublishFocus`, and pass null when none is.
- Do not define routes, middleware, or auth. The host owns them.
- Row-level security and tenancy enforce data isolation. Surface gating (`clients`, `requiredPermissions`) only controls who sees the screen.

## What every value and every screen must do

These are the house standards a surface is checked against (`apps/web/lib/surface-builder/standards.ts` holds them with how to meet each). `surfaces/ocio` is the worked example.

**Every value answers right-click.**

- A value that comes from an attribute opens its sources: call `host.inspectAttribute` from `onContextMenu`, through one shared component, and render `data-attr="<CODE>"` on the element.
- A figure worked out from other values (a total, a share, a ratio, a count, a status) opens how it is worked out in the platform's sources panel through `host.inspectDerived`, listing the records behind it. Selecting a record's value opens its sources over that summary, and closing them returns to it. Render `data-derived` on it, and do not draw a pop-up of your own. A figure made of parts (a multiple: in, distributed, value) passes `table`: one column per part, groups with members under them (deal, then security) and a total row that ties to the figure. Each cell carries its unrounded `amount`, so the panel's Copy table for Excel can redo the figure; a multiple also passes its dated `cashFlows` (or `load`) with `solve: 'MOIC'`.
- This holds everywhere a value is drawn: ribbons, each cell of a grid, editable inputs, rails, side lists, cards, totals and footers. A grid whose cells all come from one attribute binds each cell. One link under the table is not a binding.
- An editable input opens its sources on right-click unless it is already being typed in.
- A bound or derived value shows it on hover (a dotted underline).

**Dense, but nothing clipped, cut off or too small.** At 1440 pixels wide with the app sidebar open:

- No text below 12px, except the kit's uppercase tags.
- A chart is drawn in `ChartFrame` from `@tapestrai/ui`, in pixels at the size it is shown, never a fixed drawing stretched or scaled to fit (`docs/CHARTS.md`).
- An input is as wide as the longest value it can show, implied values included (about 64px for money, 58px for a percent, 40px for a count).
- A row with nothing in it is one quiet line with a way to add to it, not a row of empty boxes.
- Names wrap. They are not cut off with an ellipsis.
- A table that can grow taller than the window scrolls in its own frame with a sticky header.
- A side panel that repeats the main area can be hidden.

**Pick a thing in a tree, pick a view of it in tabs.** Items that nest, or more than about eight peers, are chosen from a tree beside the panel; one item's facets are tabs; a panel shows one subject, with no more than four headed sections. New content goes where `docs/NAVIGATION.md` says, never appended at the bottom or nested under an unrelated heading. Keep the open tab and the selected item in the URL with `host.useQueryParam`. Wrap the ribbon and the tab menu under it in `.da-stick` so they stay in view while the page scrolls (`docs/NAVIGATION.md`).

**Sections stand apart.** A reader finds a section by its heading without reading the text around it.

- Where a panel stacks headed sections, each heading is highlighted: on a tinted band or at the top of its own boxed block, with an accent edge, and bolder than the text under it.
- A heading in body weight and colour, or only a hairline or a gap between sections, does not pass.
- In a side panel, write each section as `<section><h4>…</h4>…</section>`, a direct child of `.da-panel` with the heading first. The kit draws the band; do not restyle it. A panel of your own does the same in its `x-` styles.

**Fetch only what the tab shows.** A tab asks the server for the records it shows and no others.

- Filter in the query, not in the browser. Link to the open record with `hasChild` or `hasParent` on `entities` (`entityId` or `entityIds`, plus the `relationshipCode`), and follow links a level at a time: a borrower's statements, then those statements' structures, then their tranches. Never fetch `pagination: { first: 800 }` of an entity type and `.filter()` it on `childRelationships`.
- Load a tab when it is first opened or warmed, and again only when something it shows changed (its record, its dates, a save it reads), not on every edit elsewhere on the page.
- Measure it: the duration and `decodedBodySize` of each `/api/graphql` call, and records returned against records shown. The acceptance script fails a response over 500 KB or a call over 3 seconds. `DealCapitalStructure.tsx` and `DealFinancials.tsx` are the worked example (13 of 156 statement periods; 1.3 MB down to a few KB).

**One stylesheet.** What the house kit lacks goes in one scoped block of `x-` classes, each defined once and meaning one thing on every tab. Never paste together style blocks that were written for separate views.

**Nothing dropped quietly.** If a brief or a view shows a control, a column or a value, it is in the build, or it is in a "Left out or changed" list handed back with the work. A question a brief lists as open is put to the person; the builder does not answer it.

**Done is measured.** Before a surface is reported as done, open it in the browser with real records and run the acceptance script on every tab at 1440x900 and 1920x1080. The Surface Builder ships it as `acceptance.js` in each handoff folder (source: `apps/web/lib/surface-builder/acceptance.ts`; `surfaces/ocio/acceptance.js` is a copy to start from). It counts figures that do not answer right-click, clipped inputs, cut-off text, small text, rows of empty boxes, tables that lose their header, classes defined twice and sideways scroll. Hand back its tables. A failing line means not done.

## Mounting a surface for a record

A surface can open for one record in place of that record's own page. Its manifest sets `listed: false`, so the sidebar and the home page leave it out. A **handoff** on the record's composed surface names it: a row in `public.surface_handoffs` with the same applicability rules as an experience and a `target_surface_code`. When the record's facts meet the rules, its page mounts that surface for it. The surface reads the record from `host.subject` (`{ entityId, domainCode }`), and `host.basePath` is the record's page. At `/s/<code>`, `host.subject` is null.

- The host mounts the target only when the caller could open it at `/s/<code>` (the manifest's clients and permissions, and the client's modules). Otherwise the record's own page is shown.
- `?view=fund` on a fund's page keeps the fund page. Link to the fund record that way from a surface the fund is handed to, or the link opens the same surface again.
- The lowest `qualification_priority` that qualifies wins. A rule with no conditions never qualifies. Handoffs are separate from experiences because the surface editor rewrites experiences on every save.
- Today the fund page (`/funds/<id>/overview`, `apps/web/components/funds/FundRoute.tsx`) reads handoffs. `surfaces/clo` is the worked example (`supabase/seed/clo_handoff.sql`).

## Layout

```
surfaces/<code>/
  package.json
  src/manifest.ts   server-safe metadata: code, title, version, sdkVersion, clients, requiredPermissions, listed, guide
  src/index.tsx     default export defineSurface({ manifest, Component })
```

Two surfaces that share their records and logic can live in one package, each with its own manifest and entry module, because a surface may not import another surface's package. `surfaces/ocio` mounts Client Management (`src/index.tsx`) and Commitment Pipeline (`src/pipeline.tsx`); the registry loads each entry on its own.

## Add a surface

1. Copy `surfaces/fund-index`, rename the package and `code`.
2. Add the manifest to `apps/web/lib/surface-manifests.ts` and one entry to `apps/web/lib/surface-registry.ts` (manifest + lazy loader).
3. Write its `guide` in the manifest: what it is for, the steps for its common tasks with controls named as the surface labels them, and its terms. The Guide panel shows it and the assistant answers from it (`docs/APP_GUIDE.md`). The SDK type requires it.
4. Restrict it with `clients: ['ACME']` in the manifest when it is client specific. The list holds for tenant admins too: they see the surface only while simulating one of those clients.
5. Open `/s/<code>` locally against the seeded Supabase stack.
6. Make it readable off its page. Keep `lib/publish.ts` and the loaders it uses free of React (loaders take the host and use `host.query`), then register it in `packages/mcp-server/src/tools/surface-tools.ts` with `registerReadableSurface`, reading through `serverHost`. If no surface rule opens a record on it, give it `covers()`. Add a case to `apps/web/lib/chat-evals/surface-routing-cases.ts` and run `npm run eval:surfaces`. See `docs/SURFACE_TABS.md`.

Every later change to what a tab shows goes through the same `lib/publish.ts`, so the page and the assistant's reader change together. Never write a second copy of a tab's story for the reader.

## Working with a forward deployed engineer

- Give the engineer write access to `surfaces/<client>-*/` only (`CODEOWNERS`) and run CI on that path.
- Surface changes ship in their own PR. Anything needing a platform change (new attribute, SDK method) is a separate PR to the core team.
- Bump `manifest.version` on each release; bump `SURFACE_SDK_VERSION` only for breaking host API changes. The host refuses a surface built for another SDK version.
- If the surface must live outside this repo (client-owned or confidential), publish `@tapestrai/surface-sdk` and keep the surface in a private repo that is added as a workspace or git submodule at build time. The contract above is unchanged.
