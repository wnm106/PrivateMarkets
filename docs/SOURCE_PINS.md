# Pinned sources

A person can pin one source for one field on one record. The pinned source
then wins the golden-source decision for that field whatever the template,
attribute or registry sequence says, and every new value it sends is golden as
it arrives.

A pin names a source, not a value. That is the difference from a manual
override, which copies a value and hides every later correction until someone
clears it. Use a pin when you know which source is right for a record ("take
the administrator's NAV for this fund, not the vendor's"), and a manual value
when no source is right.

## The decision

`golden_master.preference_decision` is still the one interpreter. Its tiers,
in order:

| Tier | Wins when |
|---|---|
| `MANUAL_OVERRIDE` | an open manual value exists |
| `PINNED_SOURCE` | a pin is in force and the pinned source holds a current value |
| `CALCULATED` | the attribute is calculated and the calculation has a value |
| `TEMPLATE_SEQUENCE`, `ATTRIBUTE_SEQUENCE`, `DATA_SOURCE_SEQUENCE` | the first source with a value in that order |

A pinned source with no current value does not blank the field. The decision
falls through to the tiers below, `explain_golden_source` returns the pin with
`inForce: false`, and the Sources panel says the order decides until the
source sends a value. When it does, the pin wins again with nothing to run.

An on-read calculation (worked out when read, not stored) is not affected by a
pin, as it is not by a manual value.

## Storage and history

`golden_master.source_pins` keeps one row per pin over system time. Pinning
another source or unpinning closes the open row (`system_to`), and nothing is
deleted. At most one pin is open per record and attribute
(`uq_source_pins_open`). A pin belongs to its record, so it is that record's
client's alone.

Pins are written only by:

- `golden_master.pin_golden_source(entity, attribute_code, source_code, reason)`:
  needs write access to the record, a reason, a source other than Manual, and a
  current value from that source. Re-decides the winner at once.
- `golden_master.unpin_golden_source(entity, attribute_code, reason)`: closes the
  pin and re-decides.

Both return `explain_golden_source`. The new winner is stamped on the value
rows, and `golden_source_history` keeps the stamp over system time, so a read
at an earlier Knowledge date sees the winner known then.
`golden_master.record_source_pins(entity, knowledge)` lists the pins known at a
Knowledge date for the Sources panel.

## Where it shows

- GraphQL: `pinGoldenSource`, `unpinGoldenSource`, `FieldLineage.pinnedSource`,
  `EvaluateGoldenSourceResult.pin`.
- Sources panel, Data Source Sequence tab: a pin icon to the left of each
  source that can be pinned (asks for the reason), filled on the pinned source
  (choose it to unpin), and a note above the rows with who, when, why and
  Unpin.
- The guide: "Always take one source for a value" in Getting around.

## Gating

A pinned source whose value fails a gating data quality rule is held, not
taken: the pin shows not in force with the rule it fails, the sequence decides,
and the held value is listed on Data quality, Quality, Gated for review
(docs/DATA_QUALITY_RULES.md, "Gating the golden source").

## Not built yet

- Pins on many records at once (a population or a template); a template or
  attribute sequence already covers "this source first for all of them".
- An expiry or review date on a pin.
- An assistant tool to pin, unpin or explain a pin.
