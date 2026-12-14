# CLO ratings and the Moody's test matrix

How a CLO's rating-driven tests get their inputs, and how each CLO is held to its own point on the Moody's matrix. Built 2026-12-14 (phases 1 and 2 of the CLO ratings plan).

## 1. Value lists carry properties

A value list can declare **properties** (`metadata_register.reference_list_properties`: a lower-case code, a name, a type NUMBER, BOOLEAN or STRING). Each value holds a **dated** value per property (`metadata_register.reference_list_value_properties`) with `valid_from`/`valid_to` (As Of) and `system_from`/`system_to` (Known), so a rating factor that changes in a new methodology is read as it applied, and as it was on file.

- The rating scales carry them: `MOODYS_RATING_SCALE` has `ordinal`, `rating_factor` and `ccc_bucket`; `SP_RATING_SCALE` and `FITCH_RATING_SCALE` have `ordinal` and `ccc_bucket`. Ordinals line up across agencies (Aaa = AAA = 1), which is how one agency's rating stands in for another's.
- **Read**: `metadata_register.list_property(list, value, property, as_of, knowledge)` (code first, then label, case-insensitive), `list_value_with_property` (the value with a given number, such as the rating with ordinal 16), `list_property_max`; for screens `public.list_value_properties(list, as_of, knowledge)` and `public.list_value_property_history(value_id)`. `metadata_register.rating_scale_value` now reads through `list_property`.
- **Write**: only `public.set_list_value_property(value_id, property, value, valid_from, reason)`. It closes the rows it overlaps in system time and writes back what lies outside the new dates, so a Known read still sees the old value. An empty value ends the property from that date. Writing one queues every calculation that reads the list (`golden_master.enqueue_list_dependents`).
- **Screen**: a value list's page has a **Properties** tab (`apps/web/components/lists/ListPropertiesTab.tsx`) to declare properties, change a value from a date with a reason, and see each value's history. GraphQL: `referenceListProperties`, `listValuePropertyHistory`, `setListValueProperty`, `saveListProperty`.

Indenture-specific tables (a deal's own recovery matrix, its own notching) do not go on the shared list: they are the CLO's own values (see 3).

## 2. Ratings worked out, not typed

Two calc kinds, run by the one calculation engine and stored on the DERIVED source (`supabase/migrations/20270350110000_rating_derivation.sql`):

| Kind | What it does | Expression |
|---|---|---|
| RATING | The rating an indenture uses: ordered steps, the first rating found wins, moved down by `notches_down` (flat or by band of the starting ordinal), then `adjust` rules (a negative watch: one notch). Clamped to the scale's lowest rating. | `{"scale", "steps": [{"attribute", "scale", "notches_down" or "bands"}], "adjust": [{"attribute", "when", "notches_down"}]}` |
| LIST_PROPERTY | A property of the list value one or more attributes hold. | `{"sources": [{"attribute", "list"}], "property", "combine": FIRST/ANY/ALL/MAX/MIN}` |

On SECURITY:

- `CLO_MOODYS_DERIVED_RATING` (Moody's rating used): DPR, else CFR, else the issuer rating (from the issuer), else the facility rating one notch down, else the S&P facility rating notched (one through BBB-, two below); one more notch down on negative watch.
- `CLO_SP_DERIVED_RATING` (S&P rating used): the S&P facility rating, else Moody's CFR notched.
- `CLO_MOODYS_RATING_FACTOR`, `CLO_MOODYS_RATING_ORDINAL`, `CLO_SP_RATING_ORDINAL`: properties of the ratings used.
- `CLO_IS_CCC`: `ccc_bucket` of either rating used (ANY).

The steps are data in each calc definition; no code names a rating attribute. Right-click a derived value for how it was worked out (`golden_master.explain_calc` lists each step and adjustment). A manual value still wins over the derived one.

Not yet derived: `CLO_MOODYS_RECOVERY_RATE` (it changes WARR, so it comes with the CCC and haircut phase).

## 3. The Moody's test matrix per CLO

The grid is the CLO transaction's `CLO_MOODYS_MATRIX`, a dated JSON value:

```json
{"diversity": [40, 45, 50], "spread_bps": [300, 325, 350], "warf": [[2500, 2600, 2700], [2550, 2650, 2750], [2600, 2700, 2800]]}
```

Rows are minimum diversity scores, columns minimum spreads (bps), cells the maximum WARF; both axes rise. The point in force is `CLO_MOODYS_MATRIX_ROW` / `CLO_MOODYS_MATRIX_COLUMN`.

- `public.clo_choose_matrix_point(fund, diversity, spread_bps, effective, reason)` (`20270350120000_clo_moodys_matrix.sql`), run as the caller: checks the point is a cell, writes the point and `CLO_MAX_WARF`, `CLO_MIN_WAS_BPS`, `CLO_MIN_DIVERSITY_SCORE` on the transaction as manual values from the date, and moves the fund's own targets (`compliance.rule_thresholds`) for every rule tagged `metadata.clo_matrix_axis` WARF, WAS or DIVERSITY: the old row ends the day before, a new one starts on the date (a warning level keeps its proportion). The engine reads only targets, so this is what moves the tests. A rule the fund is not enrolled in is reported, not enrolled.
- `cloBook` returns each vehicle's `matrix` (`matrixView` in `packages/graphql/src/lib/clo-book.ts`): every cell scored against the engine's WARF, WAS and diversity, the point in force, and the passing point with the most WARF room. The CLO page's **Matrix** tab draws it and calls `cloChooseMatrixPoint`.
- Sample: `supabase/seed/clo_matrix.sql` tags the three rules and gives each sample CLO a 6 by 6 grid around its current limits.

Not built: the recovery-rate modifier, interpolation between cells, per-CLO notching rules.
