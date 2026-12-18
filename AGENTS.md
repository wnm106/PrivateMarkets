# Agent instructions

## Surfaces with tabs must publish every tab to the assistant

This is required for every surface, existing and new. Read `docs/SURFACE_TABS.md` before you build or change a surface, and follow it.

- A surface with tabs publishes **all** its tabs to the assistant, whether or not each is open. Never publish only the open tab.
- Only the open tab loads in the browser. A tab nobody has opened publishes its `label`, `purpose` and `howToRead` with `data: null`, and the assistant reads it on the server with `read_surface`. Never warm unopened tabs in the browser.
- Each tab publishes `label`, `purpose` and `data`, plus `howToRead` where a term, level or sign could be misread. `data` is the story the tab tells, derived the way the tab derives it, not raw records.
- Use `usePublishTabs` (one load feeds every tab), or `usePublishTab` with `useOpenedTabs` and a `data: null` placeholder per unopened tab (each tab loads its own data), from `apps/web/lib/view-context.ts`. A surface built on the SDK calls `host.usePublishTabs`.
- A tab that has not loaded publishes `data: null`; that is what makes `read_surface` the only way to its figures off screen, so every tab must be readable there. Build tab data from the same variables the tab draws, with the user's As Of and Knowledge dates applied.
- The assistant must also read the surface when its page is not open (`read_surface`). A new surface, a new tab and every change to what a tab shows go through the one tab builder the page publishes, registered as readable; never a second copy. Add or update its case in `apps/web/lib/chat-evals/surface-routing-cases.ts`.
- Do not finish a surface change until each tab is published and the checklist in `docs/SURFACE_TABS.md` is met. If you cannot meet it, say which tab is missing and why. Do not skip it silently.

## Every page carries its training guide

Read `docs/APP_GUIDE.md` before you add a page or change its controls.

- A new page gets a guide in `packages/graphql/src/lib/app-guide.ts`, or an existing guide's `paths` covers it. The Guide panel shows it and the assistant answers "how do I…" from it.
- Steps name controls exactly as the screen labels them. When you rename, move or remove a control, update the guide in the same change.
- Tab guidance comes from each tab's published `purpose` and `howToRead`; do not repeat it in the guide.
- Document every feature you build where it lives, so the assistant can explain it: a mounted surface in its manifest's `guide` (required by the SDK type), a named agent by its "What it does" and charter, an assistant tool by its `description`. The table in `docs/APP_GUIDE.md` lists each.
- `npm run guard` refuses a new page with no guide, and `app-guide.test.ts` checks every page. Do not finish with either failing.

## Navigation: pick a thing in a tree, pick a view of it in tabs

This is required for every screen, existing and new. Read `docs/NAVIGATION.md` before you add a screen or add content to one, and follow it.

- Items that nest, or more than about eight peers, are chosen from a tree beside the panel. One item's separate facets are tabs. A panel shows one subject.
- Place new content by the steps in "Where a new piece of content goes": into the tab whose question it answers, as a new tab, as a tree level for children, or on the other thing's own page. Never append it at the bottom of a page, and never nest an unrelated section under another heading.
- No more than four headed sections stacked in one panel. The selected tree item and the open tab are in the URL.
- If new content fits none of the steps, ask where it goes before you build it.

## Surfaces: every value answers right-click, and done is measured

This is required for every surface, existing and new. Read "What every value and every screen must do" in `surfaces/README.md` before you build or change a surface, and follow it.

- Every value on every tab answers right-click: a value from an attribute opens its sources, and a figure worked out from others opens how it is worked out. That includes each cell of a grid, editable inputs, rails and side lists. One link under a table is not a binding.
- Nothing is clipped, cut off or below 12px, an empty row is not a row of empty boxes, and the surface has one stylesheet with each class defined once.
- Sections stand apart: each headed section in a panel has a highlighted heading (a tinted band or boxed block with an accent edge, bolder than the text under it), never a flat line of text. In a side panel, `<section><h4>…</h4>…</section>` directly under `.da-panel` gets it from the kit.
- When you build from a Surface Builder brief, ask the questions it lists before you build, use its attribute codes, and keep a "Left out or changed" list. Do not drop a control or a binding quietly.
- Do not report a surface as done from reading your code. Open it in the browser, run the acceptance script on every tab at 1440x900 and 1920x1080, and hand back the results. If a line fails, say which and why.

## Charts: draw in pixels at the size shown

Read `docs/CHARTS.md` before you add or change a chart.

- Draw every chart in `ChartFrame` from `@tapestrai/ui`, laid out from the `width` and `height` it hands you. One SVG unit is one pixel, so labels and lines keep their size on every screen.
- Never stretch or scale a fixed drawing to fit: no `preserveAspectRatio="none"`, no `width: 100%; height: auto` on a chart's SVG. `npm run guard` refuses the first; the acceptance script fails both.
- Height follows width within limits (default 30%, 180 to 280px). Thin category labels with `labelStride` and cap bar widths rather than letting a wide panel fatten them.

## Performance: measure before you push database changes

Read `docs/PERFORMANCE_TESTS.md` before changing a migration, a database function, or a store or resolver that calls one.

- Run `npm run perf -- --pending` before you finish. It measures buffers touched (not time) on the hosted database, signed in, in a rolled-back transaction, before and after this branch's unapplied migrations.
- Do not finish a change that makes a case fail. If the rise is intended, or comes from data growth on a path the branch does not touch, re-record with `npm run perf -- --update`, commit the baseline, and say why.
- A new slow call, or a fix for one, gets a case in `scripts/perf/cases.ts`.

## Guardrails: one engine for every client

Read `docs/GUARDRAILS.md` before changing a database function, a migration, compliance or capacity code, or a surface.

- No code names a client, rule or entity by its code. Put the difference in data: rule metadata, a fund threshold, a client flag, or an id passed in.
- One interpreter per concept. Rules are interpreted by `compliance.evaluate_rule`. Which rules a deal is scored on, and for which funds, is `compliance.deal_score_plans`. Capacity reads the evaluator and is solved in `compliance-capacity.ts`. Call these; do not copy them.
- No client-specific configuration in code (GUARDRAILS rule 6). Anything one client has, sees or gets differently from another (features, limits, layouts, labels, schedules, which pages are kept ready, any switch or default) is a shared default row in `supabase/seed` plus the client's own row in a table, read through one function and set on a screen with a guide. Build that table, function and screen in the same change; never ship a hard-coded list, map, `if` or default to move later.
- Migrations change schema and functions. Records go in `supabase/seed`. Never edit an applied migration.
- Run `npm run guard` before you finish. The Stop hook runs it too. CI also rebuilds the database from migrations and runs `npm run guard:db` and `npm run test:db`. Do not finish a change that breaks any of them; if you cannot meet one, say which and why.
