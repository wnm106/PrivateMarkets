# Navigation: trees, tabs and where new content goes

Every screen is organised the same way: **pick a thing, then pick a view of it**. A tree picks the thing when there are many and they nest. Tabs pick the view when one thing has several. A panel shows one subject. This page is the required pattern for every screen, existing and new, and it says where a new piece of content goes so it is never added at the bottom of a page or tucked under an unrelated heading.

## The levels

| Level | Chooses | Control | Lives in |
|---|---|---|---|
| App sidebar | An area of the app (Deals, Funds, Admin) | `AppSidebar` | The host |
| Tree (left rail) | One item among many that nest: entity type → entity, portfolio → fund, rule group → rule, folder → document | A tree with `role="tree"` | The left column of the page |
| Breadcrumbs | Nothing. They show where the page sits: Home, then the path | The top bar builds them from the address; a page with a deeper or friendlier trail sets it with `useSurfaceNav`. A page never draws its own trail | The top bar, left |
| Record buttons | The record's surface or its record page, for a type with a surface set on Admin, Record surfaces | `RecordWindow` sets them and the top bar draws them (`RecordViewSwitch`); a page adds nothing | The top bar, at the end of the breadcrumbs beside the search |
| Tabs | One facet of the chosen item: Allocation, Capital structure, Compliance, Documents | `da-tabs` with `role="tablist"` | Above the panel |
| Panel | Nothing. It shows one subject: a summary first, then the table, grid or form | — | The main column |
| Side rail (optional) | Nothing. Context for the same selection, which can be hidden | — | The right column |

Each level narrows the one above it. Nothing in a lower level is about something the level above did not choose.

## When to use a tree

Use a tree when the user must choose one item from a set that has parents and children, or from more peers than fit in a row of tabs (about eight).

- A child appears under its parent in the tree. It is not a section under the parent's panel.
- Choosing a row selects it and the panel beside the tree shows that item. Opening a parent shows its children; it does not navigate away.
- A parent row shows a count of its children. A long level reads a page at a time with a "Show more" row (see `ResponsibilityTree`).
- A search box above the tree filters it to matches and opens their parents.
- The tree is sticky and scrolls in its own frame, so it stays in view while the panel scrolls.
- The selected item is in the URL (`?item=` or the path), so a link, a reload and the back button return to it. The crumbs show its path in the tree.

Do not use a tree for a flat list of fewer than about eight items (use tabs or a list), or as a table of contents for sections of one page (use tabs).

## When to use tabs

Use tabs when one chosen thing has two or more facets that each answer a different question, and the user looks at one at a time.

- Each tab answers one question, which is its `purpose` (see `docs/SURFACE_TABS.md`). If you cannot write that sentence, it is not a tab.
- Two to eight tabs. More than eight means some belong in a tree level, or two tabs are one.
- Tab names are nouns for what the tab shows (Allocation, Documents), not verbs or "Other", "More", "Details" or "Misc".
- The open tab is in the URL (`?tab=`), so a link opens it and back returns to the last one.
- Every tab is published to the assistant, open or not (`docs/SURFACE_TABS.md`).
- Tabs that are only filters over one list (All, Open, Breached) are a filter bar, not tabs.
- A page's ribbon and the tab menu under it stay in view while the page scrolls. Wrap the two, and nothing between or after them, in `<div className="da-stick">`. Put notices, errors and dialogs after the wrapper, not inside it. In a window under 720px tall or 860px wide only the tab menu stays pinned. The app keeps `--da-stick-h` on the page's scroller at the pinned height, so anything else that sticks to the top of the page (a side panel, a table frame sized to the window) uses `top: calc(var(--da-stick-h, 0px) + 8px)` and subtracts it from its height instead of sliding behind the menu.
- One scroll bar for the content. The page scrolls; the panel beside a tree and the tables in it do not get a frame of their own, so a reader never sees a page, a panel and a table each scrolling on the right. Pin instead: the ribbon, the tab menu, then each table's header row. Accounting is the worked example (`components/accounting/page-scroll.ts`): its tab menu pins under the ribbon, `--acct-tabs-h` carries the menu's height to the table headers, and a table wider than the panel scrolls sideways in its own box. The tree beside it may pin and scroll on its own when it is taller than the window.

## When to use neither

A screen that shows one list, or one form, that fits in about two screens needs neither. Do not add a tree or tabs to a screen that has only one thing to show.

## One subject per panel

A tab, or a page with no tabs, shows one subject. The subject is what its `purpose` sentence names.

- The panel reads top down: the summary figures that answer the question, then the main table, grid or form, then nothing else.
- A section inside a panel is part of that subject: the line items behind its total, the history of its value. A section about something else is a different tab, or a different item in the tree.
- No more than four headed sections stacked in one panel. More means the panel holds more than one subject; split it into tabs.
- A panel fits in about three screens of height. A table that grows taller scrolls in its own frame; it does not push the page down.
- Detail for one row opens beside the row (a drawer or the side rail) or as the row's own item in the tree, not as a block appended below the table.

## Where a new piece of content goes

Work through these in order and stop at the first that fits.

1. **It answers the question an existing tab already answers.** Put it in that tab, in the place its reading order calls for (summary, then body). Do not add a new heading for it unless it is a part of that subject.
2. **It is about the same chosen thing but answers a new question.** Add a tab. Give it a label, a purpose and its published data.
3. **It is about a child of the chosen thing** (a fund's commitments, an entity type's entities, a rule's results by portfolio). Make the children a level of the tree, or a tab that lists them with each row opening the child. Do not render each child as a section below the parent.
4. **It is about a different thing.** It belongs on that thing's own page or tree item, linked from here. Do not nest it under this page.
5. **It is a setting, an action or a filter for what is shown.** Put it in the page header or the tab's toolbar, not at the bottom.

If none fits, stop and ask the person where it goes. Do not append it to the end of the page.

## Avoid

- A section appended at the bottom of a page or a tab because that was the easiest place to add it.
- An unrelated section nested under another section's heading.
- A long scroll of stacked panels where tabs would show one at a time.
- A collapsible block ("Advanced", "More details") holding content about another subject.
- Each child record rendered as its own section below its parent.
- A second row of tabs inside a tab. Use a tree level, or a segmented control that filters one view.
- Tabs or tree selection kept only in component state, so a link or reload loses it.

## What to copy

- Tree beside a panel: `app/admin/responsibilities/page.tsx` with `components/responsibilities/ResponsibilityTree.tsx`; the portfolio tree in `components/allocation/DealCompliance.tsx` (`.dc-tree`); the saved-surfaces tree in `components/surface-builder/SurfaceBuilder.tsx` (`.sb-tree`).
- Tabs over one record: `components/allocation/AllocationBoard.tsx` (deal page), `components/funds/FundSurface.tsx`, `components/entities/EntityHome.tsx`.
- Tabs in a client surface: `surfaces/ocio/src/index.tsx`, with `host.useQueryParam('tab')`.

## Checklist

- [ ] Each level narrows the one above: area, then item (tree), then facet (tab), then one subject (panel).
- [ ] A set of items that nests, or more than about eight peers, is chosen from a tree, not a stack of sections.
- [ ] Every tab has a one-sentence purpose, and the panel holds only what answers it.
- [ ] No more than four headed sections stacked in a panel, and the page is no more than about three screens tall.
- [ ] The selected tree item and the open tab are in the URL.
- [ ] A ribbon with a tab menu under it is wrapped in `.da-stick`, and stays in view when the page is scrolled at 1440x900 and 1920x1080.
- [ ] Every piece of new content was placed by the steps in "Where a new piece of content goes", and anything that did not fit was asked about.
- [ ] The acceptance script's "One subject per panel" and "Page fits in three screens" lines pass on every tab.

## The sidebar's catalog: icons, sections and order

Every sidebar link (tool, surface and Admin link) has one entry in `apps/web/lib/nav-catalog.ts`: its icon, its section (`top`, `finance`, `tools`, `admin`) and its position. Nothing else sets them. A tool's switch on Admin, Clients, Users & Roles and a surface's link read the same entry.

- **Adding a link:** add it to its list (`TOOL_FEATURES`, `ADMIN_LINKS`, or the surface registry), then add its entry. Pick a position in a gap (steps of 10) so no other item is renumbered. A surface's key is `surface:<code>`.
- **Adding an icon:** add its name to `NAV_ICON_NAMES` and its drawing to `components/layout/NavIcon.tsx`. The drawing record is checked by the type system.
- **Rules `nav-catalog.test.ts` enforces:** every item has an entry; no two items in a section share an icon or a position; no item uses a section header's icon (`NAV_RESERVED_ICONS`). A `/s/<code>` tool and its surface are one page and share an entry's place.
- **Admin order** runs data, rules and quality, surfaces and reports, agents, then access, by position ranges (1-99, 100s, 200s, 300s, 400s).
