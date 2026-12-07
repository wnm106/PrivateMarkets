# Data quality rules: shared and a client's own

A data quality rule says when a record fails: an expression that is TRUE for a failing record, such as `nav <= 0`. Rules come in two kinds.

| Kind | Checks | Who changes it |
|---|---|---|
| **Shared** (`client_id` NULL) | Every client's records, unless a client switched it off for its own | Tenant admins |
| **A client's own** | That client's records only | People with `dq.manage` in that client |

A client makes its own rules for attributes of its own schema, which no shared rule knows about, and for a tolerance that differs from everyone else's. To loosen or tighten a shared rule for itself, a client makes its own copy of it (below) and changes the copy, or switches the shared rule off for its own records with no replacement.

The levels match those planned for compliance rules ([COMPLIANCE_CLIENT_RULES.md](COMPLIANCE_CLIENT_RULES.md)): opt out, fork, own rule, and a suggestion upstream.

The tables and functions are in `supabase/migrations/20261129220000_client_dq_rules.sql`; the copy is in `20261224100000_dq_rule_fork.sql`.

## A client's copy of a shared rule

**Make our own copy** (`dq_rule_fork`, needs `dq.manage`) does in one step what a client did in two:

1. It makes the client's rule `<CODE>_OWN` (then `_OWN_2`, `_OWN_3` when that code is taken), with the shared rule's expression, type, severity, entity type and attribute.
2. It switches the shared rule off for the client, with the reason given.

`dq_rules.forked_from_rule_id` and `forked_at` record where the copy came from. A client has at most one copy of each shared rule. The copy does not follow later changes to the shared rule: the rule list marks it **Shared rule changed since** when the shared rule's `updated_at` is later than `forked_at`, and the client decides whether to change its copy. Nothing merges automatically.

`data_quality.fork_rule` is the one place a copy is made. A tenant admin's **Accept for this client only** on a suggested change calls it too, with the suggested changes.

## Codes

As for compliance rules, codes are unique among shared rules and within each client, and a client's rule may not take a shared rule's code (`data_quality.guard_rule_code`). Two clients can each have a rule called `OUR_NAV_CHECK`; neither can have one called `FUND_NAV_NOT_NULL` while that is a shared rule.

## Which entity type a rule names

A client's own rule may name any entity type that is on for that client: a shared (global) type such as FUND or POSITION, or a type the client owns. A shared rule checks every client, so it may name only a shared type. `dq_rule_save` refuses another client's type as unknown, and a type that is off for the client with a pointer to Features & Entities. The check runs only when a save sets or changes the type, so a rule whose type is later turned off can still be edited or switched off.

## Which rule checks which record

One function decides it: `data_quality.rule_applies_to_client(rule, client)`.

- A shared rule applies unless the client switched it off.
- A client's rule applies to that client only.
- A record with no client (shared reference data) is checked by shared rules only.
- Either kind applies only where the rule's entity type is on for the client (`tenancy.client_domain_on`): the client uses the full catalog, the type is granted to it on **Admin → Clients, Users & Roles → Features & Entities**, or the client owns the type. A curated client does not see, or get checked by, rules of types it has off; turning the type back on brings them back (`20261201120000_dq_rules_follow_entity_types.sql`). A type hidden in the client's catalog is a display setting and does not change this.

Every evaluator calls it: `data_quality_dashboard` (and so the record checks the assistant runs with `get_data_quality_checks`, and the daily `dq.scan`), `scan_rule` (and so `entities_failing_rule` and the per-record matcher), `evaluate_dq_rule` and `load_batch_quality`. Do not copy it; call it. See [GUARDRAILS.md](GUARDRAILS.md).

A client's rule is visible to that client's members only, through the `dq_rules` read policy. The dashboard lists a rule only if it applies to at least one client the caller works in, and the rule list (`dq_rules_for_client`) leaves out rules of entity types that are off for the client.

## Where they are managed

- **Data quality → Rules tab** (`/quality?tab=rules`; `/quality/rules` redirects there) for every member, as Compliance shows its rule book beside its dashboard. It lists the shared rules and the client's own, grouped by entity type, with an Owner column (copies name their shared rule; a shared rule names the client's copy), counts the rules in force, and filters by type, severity, owner and status. A shared rule the caller cannot change opens read-only (`/quality/rules/<code>`), with **Make our own copy** and **Switch off for this client** for someone with `dq.manage`. New rules default to the client; a tenant admin can choose a shared rule. The tab is published to the assistant as `dq-rules` (`apps/web/lib/dq-rules-tab.ts`).
- **Admin → DQ Rules** (`/admin/dq-rules`) is the same list and editor for tenant admins.
- From the assistant and workflows:

| Tool | Does | Effect |
|---|---|---|
| `list_dq_rules` | The rules in force for the client, with their scope and whether a shared one is switched off | read |
| `analyze_attribute_values` | An attribute's values across every record of a type: spread, outliers, shapes, closed lists, moves between dates, differences by group | read |
| `preview_dq_rule` | Tries an expression on every record, or a random sample when that takes too long, and says which | read |
| `create_dq_rule` | Creates a rule, the client's by default | write |
| `save_dq_rule` | Creates or changes one of the client's own rules | write |
| `set_dq_rule_for_client` | Switches a shared rule off or on for the client | write |
| `list_gate_holds` | Gating rules and the source values they hold out of golden records, by rule and source, with the value that won instead | read |
| `fork_dq_rule` | Makes the client's own copy of a shared rule and switches the shared one off there | write |
| `suggest_dq_rule_change` | Asks a tenant admin to change a shared rule | stage |

| Function | Who |
|---|---|
| `dq_rule_save` | A client's rule: `dq.manage` there. A shared rule: a tenant admin |
| `dq_rule_set_for_client` | `dq.manage` in the client; switching off needs a reason |
| `dq_rule_fork` | `dq.manage` in the client; needs a reason |
| `dq_rules_for_client` | Any member |
| `dq_rule_set_gating` | Turn Gate golden values on or off: as `dq_rule_save` |
| `dq_gate_summary`, `dq_gate_holds` | Any member; holds on records the caller cannot read are left out, restricted values masked |
| `dq_gate_hold_decide` | Keep golden (needs a reason) or Raise with source: write access to the record |
| `dq_rule_write_access` | What the caller may create |

## Gating the golden source

A rule with **Gate golden values** on (`dq_rules.gates_golden`, migration `20261227100000_dq_golden_gating.sql`) is also checked inside the golden-source waterfall (`golden_master.preference_decision`), on each source value of the rule's attribute as the waterfall reaches it.

- A value that fails is **held**: it is skipped, the next source in order is tried, and the hold is logged in `data_quality.golden_gate_holds` (record, attribute, source, value, rule, message, the value that won instead, when it opened and closed).
- A manual value is never gated. A pinned source whose value fails is held and the pin shows not in force, so the sequence decides. A calculated value is not gated.
- When every source is held, the field has no golden value and the decision's tier is `HELD_AT_GATE`.
- Holds close by themselves when the source sends a value that passes, the rule changes or stops gating, or the client switches the rule off (CLEARED), or when a manual value equal to the held one is saved (ACCEPTED). Keep golden closes a hold as KEPT with a reason, and the same value is not held again; a different value is. Raise with source marks it RAISED and it stays open.
- Turning gating on, changing the rule, or switching it off or on for a client re-decides the records it checks (`data_quality.regate_rule`). A client's copy of a gating shared rule gates too.
- Held values do not lower the quality score: the rule's own check of the golden value is what counts.
- Where it shows: the Quality card on Data quality ("N values held at the gate · N sources", and the card reads Attention while any are held); the **Gated** filter beside Exceptions, Suggested and All, grouped by entity type with Held, Source, Won instead and Change, and each rule opening to its held values with **Accept held value**, **Keep golden** and **Raise with source**; a HELD badge and "Held: fails RULE" in the Sources panel; "Gates golden values" on the Rules tab and the rule's page.

## Deriving and testing a rule

A rule is derived from all of the data and tested on as much of it as finishes in time.

- `analyze_attribute_values` reads the attribute on every record of the type the caller can read (up to 50,000), through the shared reader `golden_master.winning_attribute_values`. For numbers it gives percentiles and outliers beyond three interquartile ranges; for text the distinct values, whether they look like a closed list, and the common shapes (A for a letter, 9 for a digit) with the values off them; for dates the range and those after the as-of date or before 1900. With `compareTo`, how each record moved since an earlier date. With `groupBy`, the same per group, so a bound can differ by strategy or currency.
- `preview_dq_rule` runs the expression on every record (`dq_rule_preview`). Only when that times out does it try a random sample, 200 records by default and at most 500, and the result says `population: "SAMPLE"`.

## Suggestions for shared rules

A client's reviewer cannot change a shared rule. The data quality reviewer files a suggestion (`suggest_dq_rule_change`), which a reviewer in the client approves filing. A tenant admin then decides it on the data quality screen:

- **Accept for every client** makes the change to the shared rule.
- **Accept for this client only**:
  - a new rule becomes the client's own;
  - a change becomes the client's own copy (`<CODE>_OWN`, through `data_quality.fork_rule`), with the shared rule switched off for that client;
  - retiring switches the shared rule off for that client.
- **Decline**, with a note.

A suggestion about a rule that is already the client's own is refused: that rule is changed in a review with `save_dq_rule`.
