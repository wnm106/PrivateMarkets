# Compliance watch

Compliance runs asynchronously, so a result can be out of date the moment data it reads changes. The watch finds those changes, marks exactly the results they touch as stale, and queues a run for them, so a user sees a "stale" flag at once and a fresh number soon after, not a quietly wrong one.

Migration: `20261219130000_compliance_dirty_scopes.sql`. Schedule: `supabase/seed/compliance_watch.sql`. Job: `compliance.watch` (platform, every minute). Test: `scripts/db-tests/compliance-watch.ts`.

## How a change becomes a run

1. **What a rule reads** (`compliance.rule_read_paths`, stored in `rule_read_index`). Every attribute the rule uses (numerator, denominator, group, limit, conditions, measure-line terms, weights, prices, filters) with the relationship path from the rule's anchor to the record that holds it. Built from the rule's own definition; nothing is listed by hand. Where the engine's reading is ambiguous the attribute counts in every place it might be, so the watch over-marks rather than misses.
2. **Detect** (`compliance.detect_changes`). Per client, reads values (`entity_attribute_values`) and links (`entity_relationships`) written since a cursor, on attributes and relationships some rule reads. It stops 20 seconds short of now so a write in a slow transaction is not skipped.
3. **Reach the anchors** (`compliance.reach_anchors`). The rule's path walked backwards from the changed record, each hop both ways, recursive hops to a fixpoint. A position value reaches its fund; an issuer rating reaches the funds that hold its securities.
4. **Reach the dates.** A value holds until the same source's next value, so a change affects as-of dates from its `valid_from` up to that next value (open-ended when there is none). A rule that reads a prior period (a dimension offset) widens this by the offset (`rule_watch_state.shift_forward/back`).
5. **Mark** (`compliance.mark_dirty`). One `dirty_scopes` row per (client, rule, anchor, as-of date), only for dates that already have a result for the anchor, plus today when the change reaches it. Many writes to one scope are one row.
6. **Drain** (`compliance.drain_dirty`). Once a scope has been quiet 30 seconds (or waited 5 minutes), one `compliance.evaluate` run is queued per (client, rule, date), naming the rule, the date, and the anchor records (up to 500; more go in the next run). A rule-wide scope names the type, so every record is scored.
7. **Clear.** When the run succeeds, rows dirtied *before* it was claimed are deleted. A change that landed after stays, and is queued again. A failed run releases its rows and counts an attempt; after 5 the rows stay stale and show in `gaveUp`.

A change to the rule itself (any version, condition, measure line, scope or threshold) changes its fingerprint (`rule_fingerprint`) and marks every result of the rule stale.

## What the page reads

`compliance.dirty_results(rule_ids, client_id, as_of_dates)` returns the stale set. The compliance dashboard's `stale` flag on a result is true when its rule, record and date are in it (a rule-wide row with no record covers every record). Before the migration is applied the page falls back to the older watermark (`rule_stale_watermarks`).

## Not covered, on purpose

- A value or link that is only *ended* (closed without a replacement) writes no new row and is not seen. A new value that supersedes it is.
- A change to a threshold marks the whole rule, not just the fund it names.
- The flag appears after the next watch (within about 90 seconds of the write), not in the same instant.
- No nightly sweep yet that re-checks results against writes. A full scheduled `compliance.evaluate` is still the backstop for any gap.
