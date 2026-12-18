# Home widgets

The home page is a grid of widgets a person arranges, like a phone's home screen. The daily brief is one widget among them.

## What a widget is

| Field | Meaning |
|---|---|
| `widget` | The kind: `brief`, `needs-you`, `funds`, `compliance`, `agents`, `following`, `data-health`, `places` (Jump back in). The catalog, with each kind's sizes and title, is `WIDGETS` in `apps/web/lib/home-widgets.ts`. |
| `size` | `S` one column, `M` two columns, `L` two columns and two rows. Each kind lists the sizes it can take. Jump back in always runs across the grid. |
| `scope` | For a kind that lists records (`funds`, `compliance`): a view scope of its own (a scope id, `ALL`, `MY_FOLLOWS`). Empty follows the scope in the top bar. |
| `id` | Unique in the list, so a kind that lists records can be added twice with different scopes. |

Columns come from the width (`repeat(auto-fill, minmax(250px, 1fr))`): four at 1440 and six at 1920 with the sidebar open. The grid is packed like a masonry wall (`usePackedGrid` in `apps/web/components/home/`): each widget is as tall as what it holds, measured, and the next widget in its columns starts just under it, so a long brief never stretches the row a short widget shares with it. Nothing is cut off. Once packed, Jump back in takes two columns so it fills a gap beside a long brief (the whole width on a narrow screen). Funds and Compliance list 3, 6 or 12 funds at S, M and L (`ROWS_BY_SIZE`), and say how many more there are.

## Where a person's widgets come from

First match wins (`resolveWidgets`, and `public.home_layout_get` in `supabase/migrations/20270556100000_home_widgets.sql`):

1. **Their own list** (`ops.home_layouts.widgets`), kept per client. Any change in Edit home saves it.
2. **Their role profile's template** (`ops.home_widget_templates`), set in the client by someone with `role.manage`. A person with several profiles gets the template of the one listed first (`roles.sort_order`).
3. **The built-in default** for what they may do (`defaultWidgets`). Sections hidden on the old home stay hidden.

"Reset to my role's home" clears 1. Changing a template does not touch anyone who arranged their own home.

## Setting a template

In Edit home, someone with `role.manage` sees **Editing**: My home, or Template: one profile. With a template chosen, every change (add, move, size, scope, remove) is saved to that profile's template, and the grid draws it with the administrator's own data. Remove this template deletes it. The checks are `public.home_widget_templates()` and `public.home_widget_template_save(role, widgets)`; a role must be a profile shared with every client or owned by the administrator's client.

## Scope

A widget with no scope reads the way the rest of the app does (`X-View-Scope` from the top bar, `docs/VIEW_SCOPES.md`) and reads again when the pick changes. A pinned widget sends its own scope with its reads alone (`graphqlQuery(..., viewScope)`), always from the network, with the scope in the query text so two widgets never share an answer. Its heading names the scope.

## Data and the assistant

| Widget | Reads |
|---|---|
| Daily brief | `homeBrief` (unchanged) |
| Needs you | Reviews, tasks, failed files and runs (unchanged) |
| Funds, Compliance | `fundSummaries`, the Fund surface's own book, at the page's As Of and Known; one read per scope shared by the widgets that ask for it (`components/home/FundWidgets.tsx`) |
| Agents at work, Following, Data health | Unchanged |
| Jump back in | The person's pinned places |

Each figure on Funds and Compliance opens how it is worked out (the funds behind it) on right-click. The page publishes every widget to the assistant under `widgets`, in the order shown, with its size, the scope it reads and what it shows (`fundsStory`, `complianceStory` in `apps/web/lib/home-fund-widgets.ts`, the same functions the widgets draw from); a widget still loading publishes `data: null`.

## Adding a widget kind

1. Add it to `WIDGETS` with its sizes; mark `scoped` if a view scope narrows what it lists.
2. Draw it in `HomeView`'s `body`, from a pure story function the page also publishes.
3. Bind every figure to right-click (`Derived` or `Bound`).
4. Add it to the guide's Home tasks if it brings a control of its own.

No migration is needed: the database keeps any kind name and the page skips kinds it does not know.
