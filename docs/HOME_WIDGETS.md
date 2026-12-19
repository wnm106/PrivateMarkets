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

## Widgets you design

A person describes a widget in plain words to the assistant, or starts from a template on **Settings > Widgets** (`/settings/widgets`, also in the user menu under Settings). A designed widget is data, never code: a design says what it shows, how it looks and where its figures come from, and the app draws it.

| Piece | Where |
|---|---|
| The design and its checks (`checkWidgetSpec`), the say-so rules, `WIDGET_DESIGN_GUIDE` for the assistant | `packages/graphql/src/lib/home-widget-designs.ts` |
| Turning a page, feed, JSON or tool answer into rows | `packages/graphql/src/lib/home-widget-reads.ts` |
| Table and functions: `home_widget_designs()`, `home_widget_design_save`, `home_widget_design_delete`; `home_widgets_save` clears the ask to add a design | `supabase/migrations/20270730100000_home_widget_designs.sql` |
| Built-in templates | `supabase/seed/home_widget_designs.sql` |
| Assistant tools `list_home_widgets`, `preview_home_widget`, `save_home_widget` (write), `remove_home_widget` (write), category `home` | `packages/mcp-server/src/tools/home-widget-tools.ts` |
| Drawing one, with right-click on every value | `apps/web/components/home/DesignedWidget.tsx`, stories in `apps/web/lib/home-widget-designs.ts` |
| Reading a website or connector | `apps/web/app/api/home/widget-source/route.ts` |
| Settings > Widgets | `apps/web/components/settings/WidgetSettings.tsx` |

**A design.** `title`, `subtitle`, `display` (`number`, `list`, `bars`, `table`, `note`, `links`), `accent` (one of the house accents: blue, teal, green, amber, red, violet, slate), `style` (`plain`, `tinted`, `bold`), `rows`, and `data`:

- `tapestrai`: a DOMAIN data query (the engine dashboards use), read at the page's As Of and Known dates, as the person can see the records;
- `connector`: a tool on one of the client's assistant connections (`docs/ASSISTANT_CONNECTIONS.md`). Only a tool that is turned on, not marked as changing data and not marked destructive by its server is ever called;
- `website`: a public https page, RSS or Atom feed, or JSON address. Fetched without cookies, from a public address only, at most 1 MB, and shown as text;
- `note`: text the person wrote.

**Who owns a design.** A person's own (kept per client, theirs alone), a client's template (everyone in the client reads it; `role.manage` saves it), or a shared built-in template (seeded, changed by nobody; a person uses a copy). On a home list a designed widget is kind `custom` with `design` naming it.

**Allowing an outside source.** A design that reads a connector or website is read only while its `allowed_sources` cover what it names: the host, or the connection and tool. The person gives that say-so by confirming the assistant's save (the confirmation card names the source), by Allow it on the widget, or by Use this template / Allow … and add to Home on Settings > Widgets. Changing the address or tool needs a new say-so. What an outside widget shows says where and when it was read and that it is not as of the As Of date.

**Putting one on Home.** Where a home's widgets come from (own list, role template, built-in default) is worked out by the page, so a save asks for the design on the person's home (`home_size`) and Home adds it the next time it opens; saving the list clears the ask.

**Changing one later.** The person tells the assistant what to change. It reads the design with `list_home_widgets`, changes only what was asked, tries it with `preview_home_widget` and saves it under its id; the person confirms.

**Right-click.** A row that is one record's attribute opens its sources. Every other figure opens how it is worked out: what the design reads, the dates, and the records behind it (the widget's query with the row's group as a filter). A headline says where it was read.

**Not covered yet.** Designed widgets do not follow the top bar's view scope (`runDataQueries` does not narrow by it). Phone home screen widgets are not built.

## Adding a widget kind

1. Add it to `WIDGETS` with its sizes; mark `scoped` if a view scope narrows what it lists.
2. Draw it in `HomeView`'s `body`, from a pure story function the page also publishes.
3. Bind every figure to right-click (`Derived` or `Bound`).
4. Add it to the guide's Home tasks if it brings a control of its own.

No migration is needed: the database keeps any kind name and the page skips kinds it does not know.
