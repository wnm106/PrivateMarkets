# Excel add-in: `=TAP`

`=TAP(attribute, record, [as_of], [known])` puts one attribute of one Tapestrai record into a cell, as of a date. Each person signs in with their own Tapestrai account, and a formula shows only what that account can see. A person who belongs to more than one client picks one when they sign in, and Excel works in that client only ([One client per sign-in](#one-client-per-sign-in)).

```
=TAP("NAV", "FUND-1")
=TAP("Ending NAV", "Apex Fund II", DATE(2026, 9, 30))
=TAP("MATURITY_DATE", B4, $B$1)
```

The Tapestrai pane has a formula builder. It searches attributes first, then records, then takes an optional as-of date, previews the value, and inserts the formula into the selected cell.

The pane can also save new values as manual entries, the same as a manual override on the record screen. Formulas only read; writing is always an action someone takes in the pane.

Any Excel-designed report (a workbook template) can be run from the pane for a record, at an As of and a Known date, and its sheets land in Excel ([Report](#report)).

The pane also brings whole tables into the workbook: the records of one entity type, with the columns you choose, filtered on the way in. A filter can point at a cell, and changing that cell refreshes the table ([Synced tables](#synced-tables)).

## The pieces

| Piece | Where |
| --- | --- |
| Add-in source: custom function, pane, sign-in, manifest template | `apps/excel-addin/` |
| Built add-in, served by the web app at `/excel/addin/` | `apps/web/public/excel/addin/` (generated, not committed) |
| Excel sign-in page | `apps/web/app/excel/connect/page.tsx`, `apps/web/components/excel/ExcelConnect.tsx` |
| Separate Excel session store | `apps/web/lib/session-store.ts`, `apps/web/lib/supabase-browser.ts`, `apps/web/app/auth/callback/route.ts` |
| Sign-in form and authenticator step shared with `/login` | `apps/web/components/auth/SignInForm.tsx`, `apps/web/components/auth/MfaStep.tsx` |
| The session message between the page and the add-in | `packages/graphql/src/lib/excel-session.ts` |
| The client a sign-in works in | `supabase/migrations/20261123160000_session_client.sql` (`tenancy.session_clients`, `choose_session_client`, `session_client_choices`) |
| `tapValues` and `searchAttributes` queries | `packages/graphql/src/resolvers/excel.ts`, `packages/graphql/src/lib/tap.ts`, `packages/graphql/src/lib/attribute-search.ts` |
| Exact matching for a cell's references | `supabase/migrations/20261121150100_excel_tap_matches.sql` |
| Manual entries from Excel: preview and save | `packages/graphql/src/lib/tap-override.ts`, `tapOverridePreview` and `submitTapOverrides` in `resolvers/excel.ts` |
| The one manual-override writer (record screen, chat, workflows, Excel) | `packages/graphql/src/lib/source-write.ts` |
| Reading a value as an attribute stores it (loads and overrides) | `packages/graphql/src/lib/attribute-values.ts` |
| The Override values panel | `apps/excel-addin/src/ui/overrides.ts`, `apps/excel-addin/src/lib/overrides.ts` |
| Synced tables: filters, the query, refresh plans (pure, tested) | `apps/excel-addin/src/lib/tables.ts` |
| Synced tables: reading filter cells, writing the Excel table, the saved definitions | `apps/excel-addin/src/office/tables.ts` |
| Synced tables: refreshing and auto-refresh | `apps/excel-addin/src/office/table-sync.ts` |
| The Tables panel | `apps/excel-addin/src/ui/tables.ts` |
| Report: the stamp on Live settings (and its Known row), shared by both sides | `packages/graphql/src/lib/report-workbook-stamp.ts`, written by `stampWorkbook` in `report-engine/workbook-model.ts` |
| Report: the server build (`action: 'workbook'`) | `apps/web/app/api/reports/route.ts`, `buildReportWorkbook` in `packages/graphql/src/lib/report-service.ts` |
| Tables that follow a record: the functions and their batching (pure, tested) | `apps/excel-addin/src/lib/tap-rows.ts`, registered in `apps/excel-addin/src/taskpane.ts` and `static/functions.json` |
| Tables that follow a record: the `tapRows` query | `packages/graphql/src/lib/tap-rows.ts`, `tapRows` in `resolvers/excel.ts` |
| Tables that follow a record: how the report builder writes them | `packages/graphql/src/lib/report-engine/workbook-follow.ts`, `followRecord` in `workbook-model.ts` |
| Report: the report list, where a run goes and the sheet swap (pure, tested), adding and opening sheets, the Report panel | `apps/excel-addin/src/lib/report-run.ts`, `apps/excel-addin/src/office/report.ts`, `apps/excel-addin/src/ui/report.ts` |
| The rows a table reads (`gridQuery`, the same query as the app's grids) | `packages/graphql/src/resolvers/reporting.ts`, `public.report_grid` |

## The function

Excel custom functions always carry a namespace, so the function is `TAPESTRAI.TAP`. The add-in adds a workbook name `TAP`, a `LAMBDA` that calls it, so people can write `=TAP(...)`:

```
=LAMBDA(attribute, entity, [as_of], [known], TAPESTRAI.TAP(attribute, entity, IF(ISOMITTED(as_of), "", as_of), IF(ISOMITTED(known), "", known)))
```

`=TAP` takes the same four arguments as the function, as-of and Known both optional: left out or blank, they read today and what Tapestrai knows now. Everything the add-in writes (the builder, Edit, a report's cells) is `=TAP(...)` when the workbook has this name. Why a name and not a second function: Office gives an add-in one namespace, and every function it registers is shown under it, so the add-in cannot register a bare `TAP`, nor the same function under two names outside the namespace. A workbook name is the only way to `=TAP`.

The name is added when the person signs in, opens the pane while signed in, or inserts a formula. It is never added silently on open, so opening a workbook does not mark it changed. A `TAP` name the workbook already uses for something else is left alone, and the builder then writes `=TAPESTRAI.TAP(...)`. `LAMBDA` names need Excel for Microsoft 365. Both forms work wherever the add-in is installed. A workbook opened without the add-in shows `#NAME?`.

Excel can read a TAP cell before the add-in has loaded: a file written outside Excel (the report builder's workbooks), or one opened before the add-in started. Such a cell shows `#NAME?`, or `=@TAPESTRAI.TAP(...)` or `_xldudf_TAPESTRAI_TAP` in the formula bar, and recalculating does not fix it; typing into it again does. So opening the pane while signed in, and **Refresh TAP formulas**, write each such cell again with the same arguments, as `=TAP(...)` when the workbook has the name (`reenterTapCells` in `office/workbook.ts`). Since December 17, 2026 working cells are written again too: once the workbook has the short names, every call to `TAPESTRAI.TAP` and the table functions, alone or inside a larger formula, is written under its short name (`withShortNames` in `packages/graphql/src/lib/tap-formula.ts`), so a report and an older workbook read `=TAP...` throughout. Without the names (no `LAMBDA`, or the workbook uses one of the names for something else) the cell keeps `TAPESTRAI.X`. Files the report builder writes store the call as `_xldudf_TAPESTRAI_TAP(...)`, the name Excel itself saves an add-in function under.

### The old TAPESTRY namespace

Until December 2026 the namespace was `TAPESTRY`, so older workbooks call `=TAPESTRY.TAP(...)`, `=TAPESTRY.ROWFIELD(...)` and so on, and their `TAP` name points at `TAPESTRY.TAP`. An Office add-in has exactly one namespace and no aliases, so Excel no longer knows those calls and shows `#NAME?`. Opening the Tapestrai pane while signed in fixes such a workbook: the `TAP` name is pointed at `TAPESTRAI.TAP`, and every cell that calls `TAPESTRY.*` (typed, `@`, or stored as `_xldudf_TAPESTRY_*`, alone or inside a larger formula) is written again under `TAPESTRAI.*` (`withCurrentNamespace` in `packages/graphql/src/lib/tap-formula.ts`). Text inside quotes is left as it is. Save the workbook afterwards to keep the new names. Everything that reads a TAP formula (the pane's Edit and Override, the server) accepts both namespaces.

### Arguments

| Argument | Accepts | Matched against |
| --- | --- | --- |
| `attribute` | Text or a cell | The attribute's code, then an active alias (`attribute_aliases`), then its name. `ENTITY_NAME` and `ENTITY_CODE` are the record's own name and code. |
| `record` | Text or a cell | The record's code, then its name, then another stored name (`entity_aliases`). Only active records. |
| `as_of` | A date cell, `DATE()`, `"YYYY-MM-DD"`, `"YYYY/M/D"`, `"YYYYMMDD"`, or blank | Blank is today. `"09/30/2026"` is refused rather than guessing day and month. |

Matching ignores case and the spaces around the words. It is otherwise exact: a cell never lands on a record whose name only contains the words. Search belongs in the builder, not in a formula.

When a reference matches more than one thing:

1. A record code always means that record. Codes are unique within a client, and Excel works in one client, so a code names one record.
2. Then a pair whose entity type carries the attribute wins. Two records called "Apex", a fund and an issuer, give `NAV` from the fund.
3. Then the closer attribute match (code, alias, name), then the closer record match (code, name, alias).
4. A tie is ambiguous. The cell shows `#N/A` and lists the codes to use.

### Values

The value is the winning value the record screen shows: `golden_master.winning_attribute_values` at the as-of date and the current knowledge time, then the on-read calculation when nothing is stored and the attribute has one (`on_read_attribute_values`). The record screen and `=TAP` read through the same `loadWinningValues` (`packages/graphql/src/lib/temporal-attributes.ts`).

| Data type | In the cell |
| --- | --- |
| `NUMBER`, `INTEGER`, `CURRENCY`, `PERCENTAGE` | A number. A percentage is the stored number, so 0.075 stays 0.075. |
| `BOOLEAN` | TRUE or FALSE |
| `DATE` | Text, `YYYY-MM-DD`. Excel still uses it in date arithmetic; `DATEVALUE()` turns it into a date serial. |
| Everything else | Text |

### Errors

| Cell | Means |
| --- | --- |
| `#N/A` "Sign in to Tapestrai…" | No session in this Excel. Open the pane and sign in. |
| `#N/A` | No attribute or record matched, more than one matched, or the record has no value on that date. The tooltip says which. |
| `#VALUE!` | A missing attribute or record, or an as-of that is not a date. |

### Requests

Excel calls the function once per cell. Calls that arrive within 40 ms of the first one go to the server as one `tapValues` request of up to 200, and the same attribute, record and date in many cells is asked once. The server takes at most 500 per request.

## Sign-in by person

Every person signs in with their own account. There is no shared key.

1. The pane opens `/excel/connect` in an Office dialog.
2. The page signs the person in with the same form as `/login`: email discovery, then password or the single sign-on their organization requires. The access-token hook applies the organization's sign-in rules as it does for the app.
3. The page checks `tenancy.current_sign_in_decision`, as middleware does for the app. A refused method ends there. When the organization requires an authenticator, the page runs the step-up before going on.
4. A person who belongs to more than one client chooses the client Excel will work in ([One client per sign-in](#one-client-per-sign-in)).
5. The person confirms "Connect Excel". The page records the client against the session, then sends the session to the add-in with Office's `messageParent`, which Office delivers only to an add-in page on the same origin. The add-in also checks the origin and the message's shape.
6. The page forgets the session (removes its cookies without revoking it). From then on the add-in is its only holder.

The add-in calls `/api/graphql` with `Authorization: Bearer <token>` and never sends cookies. The route builds its Supabase client from that token, so Row Level Security decides what each person sees, exactly as in the app.

### One client per sign-in

The client is chosen at sign-in and applies to everything Excel does. A formula, a table definition and a request never name a client.

- **Choosing.** The sign-in page lists the person's clients (`tenancy.session_client_choices`: active memberships in active clients whose sign-in rule the session meets). With one client it is chosen for them; with several, the person picks one before "Connect Excel"; with none, Excel is not connected. The choice is always recorded, and the add-in refuses a session that names no client.
- **Where the choice is kept.** In the database, in `tenancy.session_clients`, against the session id that every token of that sign-in carries. A token refresh keeps the session id, so the choice lasts as long as the sign-in. The add-in holds only the client's name, to show it in the pane.
- **What applies it.** `tenancy.client_session_ok`, the one check of whether a session may act in a client. `current_client_ids` and `has_permission` both read it, so row security narrows every read and write: `=TAP`, the builder's searches, synced tables and manual entries.
- **Once per sign-in.** `tenancy.choose_session_client` refuses a second, different choice. To work in another client, sign out in the pane and sign in again.
- **All open workbooks follow it.** They share one Excel session, so they all read the same client. A workbook built in one client and opened while signed in to another reads the other client's records wherever the codes match. The pane says which client Excel is signed in to.
- **The app in a browser is a different session.** It enters its own client (`tenancy.enter_client`), so a switch in the browser never moves Excel, and choosing in Excel never moves the browser.
- **Staff are no exception.** The list holds only clients the person has their own account in. Support mode, which let staff view any client, is retired (`20270130100000_enter_client_by_membership`).

A session that chose a client reads nothing if the person later leaves that client. They sign in again to choose another.

### Why Excel gets its own session

Supabase rotates refresh tokens. When two places hold the same session, the first refresh retires the token the other one holds, and its next refresh is treated as a stolen token: the whole session is revoked, signing out both. So Excel never shares the browser's app session:

- The Excel sign-in keeps its session in its own cookie, `sb-<project>-excel-auth-token` (`lib/session-store.ts`). Middleware reads and refreshes only the app's cookie, so it never touches this one.
- A single sign-on round trip carries the choice in the `tapestr-session-store` cookie, so `/auth/callback` writes the session to the Excel cookie and returns to `/excel/connect`.
- Signing in for Excel in a browser that is already signed in to the app leaves the app session as it was.

### Keeping and ending the session

- The add-in keeps the session in its own `localStorage` and refreshes it with Supabase Auth a minute before it expires. Two open workbooks share it, and each reads storage before refreshing, so one sees the other's refresh.
- A refresh the server refuses (revoked, expired, or the organization's rules changed) signs Excel out. TAP cells then show the sign-in message.
- **Sign out** in the pane revokes the Excel session only (`/auth/v1/logout?scope=local`). Signing out of the app in a browser does not sign Excel out, and the other way round.

## Manual entries from Excel

Saving a value from Excel is the same as a manual override on the record screen. The value is stored under the Manual Entry source with a reason and the person who saved it. From its date it wins over every other source until it is cleared in Tapestrai, or until a later manual entry replaces it.

### Why a formula never writes

Excel decides when a formula runs: on open, when a cell it depends on changes, on a full recalculation, on fill-down, paste and undo. A formula that wrote would save the same value again and again, at moments nobody chose. A workbook passed around would also write under the account of whoever opened it. So `=TAP` only reads, and there is no writing function. Writes happen in the pane, when the person asks.

### In the pane

1. Select cells that hold TAP formulas and choose **Override selected cells** (up to 50 at a time). The pane reads each formula to know the attribute, record and date. Arguments can be text or plain cell references, including references to other sheets. A cell whose arguments are other expressions is listed with the reason it cannot be read.
2. Type the new values. Each row's date is the formula's as-of, or today, and can be changed. Rows left blank are skipped.
3. **Check** runs `tapOverridePreview`. Nothing is written. Each row says what would happen:

   | Status | Means |
   | --- | --- |
   | Will be saved (`READY`) | The value is new and you can change the record |
   | Unchanged (`UNCHANGED`) | It is already this value. It is skipped, so a value another source supplies is not pinned as a manual entry by accident |
   | Changed since you checked (`STALE`) | The record's value changed between Check and Save. Check again |
   | Not a valid value (`INVALID_VALUE`) | The value does not fit the attribute's type |
   | Not editable (`NOT_EDITABLE`) | The attribute is marked not editable, or it is the record's own code or name |
   | You cannot change this record (`NO_ACCESS`) | You do not have write access to it |
   | Not found, or more than one match | As for `=TAP` |

4. Give a reason, then **Save**. `submitTapOverrides` checks every row again, writes only the ready ones, and returns each outcome. The pane then recalculates, so the TAP cells show what was saved.

### Rules the save follows

- **One writer.** The record screen (`submitManualOverride`), chat and workflow steps (`submit_manual_override`), and Excel all write through `writeManualOverride` in `lib/source-write.ts`.
- **Typed like a load.** A value is read the way a file load reads it (`lib/attribute-values.ts`): `1,250,000.50` is stored as the number 1250000.5, `7.5%` as 0.075, and `9/30/2026` as the date 2026-09-30. A value that does not fit the type is refused.
- **Versioned, not replaced.** A new manual entry versions the Manual Entry source from its date. An earlier manual entry keeps its own period, and one already scheduled later stays. Nothing is edited in place; the old version is closed in knowledge time, so an earlier Knowledge date still shows what was believed then.
- **A later row is saved when an earlier one would carry over.** Say one save sets NAV from 30 September to 1,100 and from 31 December to 1,000, and 1,000 is already the 31 December value. The 31 December row is still saved, because otherwise the 30 September entry would carry over to it.
- **Calculations follow.** After a save, the record's calculations are refreshed, as they are after any source change.
- **Each person's own access.** Each write runs as the person. Row security admits a write only on a record they have write access to (`tenancy.has_entity_access(..., 'WRITE')`): a member of another client, or a viewer, is refused by the database itself. The preview checks the same thing first so it can say so.
- **Sign-in rules apply to writes.** A save checks `tenancy.current_sign_in_decision` for the caller's token, as middleware does for the app. If the organization requires an authenticator step that the session has not met, nothing is written.

### Changes this made to manual overrides everywhere

Because the record screen, chat and workflows share the writer, they changed too:

- A new manual entry used to close the record's open manual entry completely, losing the earlier entry's period. It now versions it, as described above.
- Values are now typed. Before, they were stored as text only, without the typed number and date columns loads fill, and a value of the wrong type was accepted.
- Calculations are now refreshed after a manual override. Before, only `addCompetingSource` refreshed them.

## Synced tables

A synced table is an ordinary Excel table that Tapestrai fills: the records of one entity type, one row each, with the columns you choose. Filters are applied by Tapestrai before anything is sent, so a table holds only the records you asked for, not the whole database.

### Making one

1. Select an empty cell with room below and to the right. In **Tables**, choose **New table**.
2. **Records of**: the entity type, such as Fund.
3. **Columns**: Code and Name always come first. Search for attributes to add more.
4. **Filters**: a field, a test, and a value. The value is either typed or points at cells:

   | Value | Means |
   | --- | --- |
   | `2020`, `Buyout`, `2026-09-30`, `7.5%` | Typed, read as the field's type |
   | `FUND-1, FUND-2` or `2026-01-01; 2026-12-31` | A list, for *is one of*, *is not one of* and *between*. Separate with commas, semicolons or new lines |
   | `=B2`, `=Inputs!B2`, `='Q3 inputs'!$B$2` | The value of that cell. Without a sheet it means the table's own sheet. **Cell** fills in the selected cell |
   | `=Inputs!B2:B20` | The values in a range, as a list. Blank cells are skipped |
   | blank, or a blank cell | No filter. Clearing a filter cell widens the table rather than emptying it |

   Only text that starts with `=` is a reference, so a code such as `AB12` is still a code. A filter can name a field that is not one of the columns.
5. **As of**: blank for today, a date, or a cell such as `=B1`.
6. **Sort**, and **Refresh when a filter cell changes** (on unless you turn it off).
7. **Insert at selected cell**. The table is named `Tapestrai_<TYPE>_<n>`, so formulas can use it: `=SUM(Tapestrai_FUND_1[Net asset value])`.

### What a refresh writes

- **Values with their types.** Numbers as numbers, dates as Excel dates, text as text. A new table formats text columns as text, so `00123` keeps its zeros, and dates as `yyyy-mm-dd`.
- **Your formats stay.** A refresh writes values only. Rows it adds take the format of the table's first row, column by column, so a date format you chose holds.
- **Never a formula.** Text from Tapestrai that starts with `=`, `+` or `@` is written with a leading apostrophe, so a record named `=HYPERLINK(...)` shows as that text and never runs.
- **In place.** The rows the table has are overwritten, extra rows are deleted and missing rows are added. Cells below the table move up or down with it, as with any Excel table; cells beside it stay.
- **Tapestrai's columns only.** Put your own columns and formulas beside the table, not inside it. If the table gains or loses a column in Excel, a refresh stops and says so rather than writing into it.
- **At most 50,000 rows.** Rows are read 2,000 at a time and written 1,000 at a time. When more records match, the first page says so, nothing more is read, the table is left as it is, and it says to narrow the filters. A new table checks for room once the first page says how many rows match.
- **Each person's own records.** Rows are read by `gridQuery` under the signed-in person's token, so row security applies exactly as in the app. A workbook passed to someone else refreshes to what that person can see, in the client they signed in to.

### Auto-refresh

A table with auto-refresh on refreshes when a value it is filtered on changes:

- **An edit** to a filter cell, or to the as-of cell.
- **A recalculation** that changes one: a filter cell holding `=EOMONTH(TODAY(), -1)`, a drop-down, or a cell fed from another sheet. After Excel calculates, the add-in reads the filter cells again and refreshes only the tables whose filter values differ from their last refresh. A recalculation that changes nothing sends no query.

Quick edits do not start a refresh each: the add-in waits until changes stop for about a second, refreshes a table once at a time, and refreshes again if a filter changed during the refresh, so the last value always wins. A filter value that does not fit its field, such as text in a number filter, is shown on the table, and the table keeps its rows until the value is fixed.

While any table in a workbook has auto-refresh on, the add-in asks Excel to start it with the workbook (`Office.addin.setStartupBehavior`), so it watches from the moment the file opens. On opening, a table whose filter cells changed while the add-in was closed is refreshed; the others are left alone. When no table has auto-refresh, the add-in goes back to starting only when the pane is opened. A signed-out add-in does not refresh; tables keep their last values.

### Changing and stopping

- **Edit** changes the filters, as-of, sort or columns, then refreshes. Removed columns are deleted and new ones are added at the right, in the same Excel table, so formulas on the columns that stay keep working. The entity type cannot be changed; make a new table.
- **Refresh** and **Refresh all** refresh on request. Refresh all carries on past a table that fails, and names the ones that did.
- **Stop syncing** (click twice) forgets the definition. The table and its values stay as an ordinary Excel table.

### Where a table's definition is kept

In the workbook, as an add-in setting (`tapestry.tables` in `Office.context.document.settings`): the entity type, columns, filters and their references, as-of, sort, auto-refresh, where the table is, and a signature of the filter values at the last refresh. It travels with the file. No data from Tapestrai is kept there; the values in the table are ordinary cells.

## Report

The pane's **Report** section runs any Excel-designed report, a published workbook template from Reports, for one record:

1. **Report**: every workbook template the person can read (`reportTemplates`, kept to `canvas: 'workbook'`), grouped by the entity type each is for (`domainCode`, named from `domainTypes`). Documents and decks are not offered: they have no sheets. The template's entity type is the one it was designed on, so no new setting is needed.
2. **Record**: searched by name or code within that entity type (`searchEntities` with `domainCode`).
3. **As of** and **Known**: As of starts at today (the person's day) and Known at today's UTC day, as the app's top bar starts; in a workbook that already holds a report they start at the dates on its Live settings. A Known of today or later is sent as nothing, which the server reads as what it knows now.
4. **Run for …**: the server builds the published template for that record at those dates (`POST /api/reports`, `action: 'workbook'`, with `knowledgeDate`), under the person's own access and client, as every other read the add-in makes. Nothing is kept as a run; keep a run from the template's Runs tab.

Where the sheets go (`runTarget` in `lib/report-run.ts`):

- **This workbook holds no report**: the report's sheets are added after the person's own (`insertWorksheetsFromBase64`). A workbook that is one empty sheet (File > New) loses that sheet, so the report is the whole workbook.
- **This workbook holds the same report**: its sheets are deleted and the new ones inserted where they were. Click Run twice to confirm; Excel cannot undo it.
- **This workbook holds another report**: the run opens as a new workbook (`Excel.createWorkbook`), because a workbook keeps one Live settings sheet. The pane says to open the Tapestrai pane there once, so its =TAP cells are written again and stay live.
- Adding or swapping sheets needs ExcelApi 1.13 (Excel 2021, Microsoft 365, Excel on the web); older Excel opens every run as a new workbook (ExcelApi 1.8), and Excel without that says to run it from Reports in Tapestrai.

A live report workbook records on its **Live settings** sheet which template and record it was built from: the rows under *Run for another record* (Template id, Record id, Record type, Report sheets), and the record's name beside **Record**. The pane finds them by their labels in column A.

### As of and Known in a live report

Live settings holds **As of** (B4) and **Known** (B6). Every =TAP and table function the report writes takes both: `TAPESTRAI.TAP(attribute, record, 'Live settings'!$B$4, 'Live settings'!$B$6)`. Known is the date Tapestrai's knowledge is read as at, the end of that day in UTC; blank reads what Tapestrai knows when the workbook refreshes. A run at today's Known writes Known blank, so the workbook keeps reading the latest; a run at an earlier Known writes that date, so refreshing it later still shows what was known then. The add-in sends each distinct Known in its own `tapValues` or `tapRows` call (`sendByKnown` in `lib/batcher.ts`), since the server takes one Known per call.

The `TAP` name takes the Known too, so the add-in writes these cells as `=TAP(attribute, record, 'Live settings'!$B$4, 'Live settings'!$B$6)` once they land (the file stores them as `_xldudf_TAPESTRAI_TAP`, and the pane writes them again, as above). A workbook whose `TAP` name an earlier add-in wrote, with three arguments, gets the four-argument name when the pane opens; its `=TAP` cells keep working, since as-of and Known are both optional. A workbook written before Known existed has no B6 and its formulas have no fourth argument; it reads what Tapestrai knows now until it is run again.

What a run changes and leaves:

- **Rows follow the record.** The whole report is laid out again, so the tranche table has as many rows as the new record has facilities, and every heading and sentence is the new record's.
- **Your own sheets stay.** When the same report is replaced, a formula on one of your sheets that points into a report sheet shows `#REF!`, because that sheet was deleted.
- **A sheet of yours with a name the report writes** (for example a per-row sheet named after a position) stops the run, and the pane says which to rename.

## Tables that follow a record

A report workbook whose template sets `followRecord` (the Company tear sheet does) reads the record named in **Record** on Live settings (B5). Type another company's name or code there and every figure, table, heading and chart reads that company, without running the report again. The rows, columns and formulas stay where they are.

Three functions do it. Each reads one query of the report template: the curated path the report itself reads (company to deals to facilities, company to reported quarters), named by its key.

```
=TAPROW(query, field, n, record, as_of, template, [known])          the nth row's field; "" past the last row
=TAPROWS(query, field, record, as_of, template, [across], [known])  every row's field, as an array: spills down, or across with TRUE
=TAPCOUNT(query, record, as_of, template, [known])                  how many rows the query matched
```

Like `=TAP`, these are workbook names the add-in adds, each a `LAMBDA` over the function itself, with the same arguments in the same order: `TAPESTRAI.ROWFIELD`, `TAPESTRAI.ALLROWS` and `TAPESTRAI.ROWCOUNT` (`SHORT_NAMES` in `packages/graphql/src/lib/tap-formula.ts`). The add-in adds all four names together and writes every report cell under them; the functions themselves work too, and are what a workbook without the names keeps.

The functions are not named FIELD, ROWS and COUNT: a custom function may not share a name with a built-in Excel function, and Excel refuses to register the add-in's functions when one does.

| Argument | Is |
| --- | --- |
| `query` | The template query's key, such as `"tranches"` or `"financials"` |
| `field` | A field the query selects, such as `"TRANCHE_SIZE"`, `"entity_name"` or a lookup's `"sp.entity_name"` |
| `record` | A record of the template's type, by code or name: `'Live settings'!$B$5` |
| `as_of` | As for =TAP: `'Live settings'!$B$4` |
| `template` | The template's id: `'Live settings'!$B$12` (`$B$11` in a workbook written before Known) |
| `known` | Optional. The Known date: `'Live settings'!$B$6`; blank reads what Tapestrai knows now |

- **Values.** Numbers as numbers and dates as Excel dates (unlike =TAP, which gives dates as text). A coded value the template prints as words, such as a strategy, comes as those words. Quarters are worked out in the cell: `"Q"&INT((MONTH(x)+2)/3)&" "&YEAR(x)`.
- **One read per query.** Every cell that names the same query, record and dates shares one `tapRows` request, so a table of sixty cells is one read. The server returns at most 500 rows of a query.
- **Tables keep room.** A plain table keeps `reserve` rows (the template's, else the query's `limit`, else 10). A record with fewer rows leaves the rest blank, and totals sit below the kept rows, so they never move. A record with more rows than that shows a note under the table: raise `reserve` in the template. In a table ordered oldest first (quarters), the latest row is at the bottom and the blanks are at the top, so "the last four quarters" stays the last four rows.
- **Worked-out cells.** A column worked out from others is wrapped in `IFERROR(…,"")`, so a blank row stays blank. Cards read the query directly, for example `SUM(TAPROWS("ltm","STATEMENT_REVENUE",…))`. Headings and text with fields in them become text formulas when each field can be read that way; otherwise they keep the run's words.
- **What does not follow.** A table with groups or subtotals, its own filter or limit, or an order other than its query's keeps the run's records as =TAP cells, with a note saying so. In the tear sheet that is the covenant tests and Our positions by security. Running the report again from Report rebuilds those too.
- **Files from the report builder.** The functions are stored as `_xldudf_TAPESTRAI_ROWFIELD(…)` and so on, as for =TAP, and the pane writes them again on open as `=TAPROW(…)`, `=TAPROWS(…)` and `=TAPCOUNT(…)` (`tapCellsToReenter`).
- **Each person's own access.** Reads run as the signed-in person, in the client they signed in to (`resolveTapRows` in `packages/graphql/src/lib/tap-rows.ts`).

## Deploying

1. Apply `20261121150100_excel_tap_matches.sql` and `20261123160000_session_client.sql` to the hosted project before the web app that calls them is deployed (docs/MIGRATIONS.md). The first only adds two functions. The second adds the session's client and replaces `tenancy.client_session_ok`: compare the live function with the copy in the file first. Until it is applied, the Excel sign-in page stops at "Your clients could not be read".
2. Deploy the web app as usual. `apps/web`'s `prebuild` builds the add-in into `public/excel/addin/`, so every deploy serves the matching add-in. The manifest's URLs come from:
   - `EXCEL_ADDIN_ORIGIN`, else `NEXT_PUBLIC_APP_URL`, else `https://localhost:3000`. It must be https.
   - `EXCEL_ADDIN_ID`, the add-in's GUID. Give staging its own so both can be installed. Production uses the default in `scripts/build.mjs`.
   - `EXCEL_ADDIN_NAME`, the name shown in Excel (default "Tapestrai").
3. Validate the manifest once per change to it: `npx office-addin-manifest validate <origin>/excel/addin/manifest.xml`.
4. Install it for an organization in the Microsoft 365 admin center (Settings, Integrated apps, Upload custom apps) with the manifest URL `<origin>/excel/addin/manifest.xml`. For one person, sideload it: in Excel, Home, Add-ins, More add-ins, My add-ins, Upload my add-in.

**When a function's arguments change** (functions.json), Excel keeps using the copy it cached and answers `#VALUE!` to a call with the new arguments. The manifest's functions URL carries the build id and its `<Version>` comes from `apps/excel-addin/package.json` (bump it when functions.json changes), so an installation that reads the manifest from its URL picks the new copy up when Office next reads it. A person who uploaded the manifest, or who needs it now, clears the cache: File, Options, Trust Center, Trust Center Settings, Trusted Add-in Catalogs, tick *Next time Office starts, clear all previously-started web add-ins cache*, then close every Excel window and open Excel again.

**When the namespace or the ribbon labels change** (the manifest), Excel must read the manifest again. Bump the version in `apps/excel-addin/package.json` (1.2.0 and later carry the TAPESTRY to TAPESTRAI rename). An organization install from the manifest URL updates when Office next checks it, which can take up to a day; clearing the cache as above, or removing and adding the add-in, makes it immediate.

The add-in shows on the Home tab as **Tapestrai** (the pane) and **Refresh TAP** (recalculates every formula).

It needs Excel on Windows or Mac for Microsoft 365, or Excel on the web (shared runtime, requirement set `SharedRuntime 1.1`).

## Local development

Excel loads add-ins only over https, even on your own machine.

```bash
npx office-addin-dev-certs install                      # once: trusted certificate for localhost
cd apps/web
EXCEL_ADDIN_ORIGIN=https://localhost:3000 npm run dev -- --experimental-https
# Manifest: https://localhost:3000/excel/addin/manifest.xml
```

`npm run dev` builds the add-in once first. To rebuild on change, also run `npm run dev -w @tapestrai/excel-addin`. Tests: `npm exec -w @tapestrai/excel-addin -- vitest run`. Icons are drawn by `npm run icons -w @tapestrai/excel-addin`. The logo is `apps/excel-addin/artwork/tapestry-logo.png`; replace it and run that again to change the ribbon and add-in icons.

## Not covered yet

- **Knowledge date.** `tapValues` takes one, but the function and the pane do not offer it yet. Formulas read current knowledge.
- **Clearing a manual entry from Excel.** Clear it on the record screen. A blank value in the pane is skipped rather than read as "clear".
- **More than 50 cells at once.** The pane lists the first 50 TAP cells of a selection. Larger edits are a file load, which stages and checks a batch (docs/STAGING.md).
- **A drop-down on Record.** Record on Live settings is typed (a name or code). A list of the template's records to pick from is not added yet.
- **Followed tables with groups or their own filter.** They keep the run's records ([Tables that follow a record](#tables-that-follow-a-record)).
- **Ranges.** One cell asks for one value. A spilled array of attributes across records (for example a column of funds by a row of fields) is the natural next function. Synced tables cover the case of many records by many fields.
- **Saved views as tables.** A synced table is built from an entity type, columns and filters. Starting one from a saved view needs the saved views work merged first.
- **Knowledge date on tables.** `gridQuery` takes one; the Tables panel does not offer it yet. Tables read current knowledge.
- **Writing from a synced table.** Its cells are values, not TAP formulas, so **Override selected cells** does not read them. Change records on the record screen or with TAP cells.
- **Reordering columns.** A table whose columns are edited in an order that is not "keep these, add those at the end" is rebuilt at the same corner, which breaks formulas that refer to it. The pane only makes the in-place shape.
- **Switching client without signing in again.** The client belongs to the sign-in. The pane has no switch.
- **Two clients side by side.** Every open workbook reads the one client Excel is signed in to.
- **A warning when a workbook was built in another client.** The workbook does not record which client it was last used with.
- **1904 dates.** A workbook on the 1904 date system passes date cells four years off. Use `"YYYY-MM-DD"` text there.
- **Microsoft single sign-on inside Office.** Sign-in uses the dialog. Office's own SSO (`getAccessToken`) could skip it for organizations on Microsoft Entra ID.
- **Step-up on bearer reads.** Excel saves check `current_sign_in_decision`. Reads through `/api/graphql` do not, for any bearer client. The connect page will not hand over a session that still owes an authenticator step, and refreshing keeps the session's level.
