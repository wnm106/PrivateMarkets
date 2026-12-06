# Compliance rules: shared and a client's own

Status: plan, not built. The model is the one data quality rules already use
(`docs/DATA_QUALITY_RULES.md`). Read that first.

## Decisions (Bill, 2026-12-06)

- **Compliance is client-centric, and clients edit it.** Every level below is
  in scope for people with `compliance.manage` in their client: limits, opting
  out, forks, their own rules. Shared rules stay tenant-admin only.
- **Build after the scaling work.** This plan starts once these pieces of
  `docs/SCALING.md` are built, because it leans on them and none is in code
  yet: `tenancy.caller_scope()` (3.2), the expand-then-contract guard
  `-- guard: contract` (4.5), and `scripts/cells/tables.json` (4.6).

## Goal

A client changes how compliance applies to it without a platform release and
without touching what other clients see:

- set its own limits per fund,
- switch a shared rule off for itself, with a reason,
- fork a shared rule into its own and edit it,
- make rules of its own,
- ask for a change to a shared rule.

One engine still interprets every rule (`compliance.evaluate_rule`,
`docs/GUARDRAILS.md`). A client's difference is data.

## The four levels

| Level | Client does | Stored as | Who may |
|---|---|---|---|
| 1. Parameter | Change a limit for one fund, a group or a rank band | `compliance.rule_thresholds` rows (soft and hard limit, MIN or MAX, `applies`, valid dates) | A person with `compliance.manage` in the client |
| 2. Opt out | Stop scoring a shared rule for the client | New `compliance.client_rule_settings` row, with a reason | `compliance.manage` |
| 3. Fork | Copy a shared rule, edit the copy, switch the original off | A client-owned `compliance.rules` row `<CODE>_OWN`, with versions, conditions, measure lines and thresholds copied | `compliance.manage` |
| 4. Own rule | Create a rule from scratch | A client-owned `compliance.rules` row | `compliance.manage` |
| Upstream | Ask for the shared rule to change | New `compliance.rule_suggestions` row, decided by a tenant admin | Reviewer files, tenant admin decides |

The schema for levels 1 and 4 exists (`rules.client_id`, thresholds,
per-client rule codes from `20261122230000`), but clients cannot use it yet.
`compliance.rules`, `rule_versions`, `rule_conditions`, `rule_measure_lines`
and `rule_thresholds` are writable only by tenant admins
(`tenancy.is_tenant_admin()`), and `upsertComplianceThreshold` writes through
row-level security, so a client user's save is refused. Levels 1 and 4 need
save functions that check `compliance.manage`. Levels 2 and 3 and the
suggestions are new.

## How scoring already behaves

A rule is scored for a fund only when that fund has a threshold row for it
(`20261112145804_fund_threshold_enrollment`, `compliance.deal_score_plans`).
So a shared rule with no threshold on a client's funds scores nothing for
that client. Level 2 is still needed: it records the *reason*, switches off
many funds at once, and is what a fork points at.

The places that read rules and must honor level 2 are the ones
`20261122230000` already limited to "shared rules and the fund's client's
own": `evaluate_rule` (by code), the pro forma, pre-trade and security-metric
loops, `deal_score_plans`, capacity (`deal_capacity_observations`), the fund
board results and the compliance results reads.

## New schema

One migration. Names follow the data quality ones.

```sql
-- A shared rule one client has switched off (or back on) for its own funds.
CREATE TABLE compliance.client_rule_settings (
    client_id  UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    rule_id    UUID NOT NULL REFERENCES compliance.rules(id) ON DELETE CASCADE,
    is_active  BOOLEAN NOT NULL,
    reason     TEXT,              -- required when is_active is false
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, rule_id)
);

-- Where a client's rule came from.
ALTER TABLE compliance.rules
    ADD COLUMN forked_from_rule_id UUID REFERENCES compliance.rules(id),
    ADD COLUMN forked_from_version INTEGER;

-- Suggestions to change a shared rule. Same shape as data_quality.dq_rule_suggestions.
CREATE TABLE compliance.rule_suggestions (...);
```

Functions (all `SECURITY DEFINER` with a pinned `search_path`, like the DQ
ones, and with `REVOKE ... FROM PUBLIC, anon` as `20261120101000_function_lockdown`
requires):

| Function | Does |
|---|---|
| `compliance.rule_applies_to_client(rule_id, client_id)` | The one decision: a shared rule applies unless the client switched it off; a client's own rule applies to that client only. Every reader calls it. |
| `public.compliance_rule_set_for_client(rule_id, active, reason, client_id)` | Level 2. Refuses a client's own rule ("switch it off on the rule itself"); requires a reason to switch off. |
| `public.compliance_rule_fork(rule_id, reason, client_id)` | Level 3, in one transaction (below). |
| `public.compliance_rule_save(...)` | Levels 3 and 4 edits. Client rules need `compliance.manage` in the client; shared rules need a tenant admin. It saves through `compliance.create_rule_version`, so history, conditions and measure lines stay atomic. |
| `public.compliance_rules_for_client(...)` | The rules in force with scope, owner and whether a shared one is switched off. |
| `public.compliance_rule_suggest` and `..._suggestion_decide` | Upstream route. |

## Fork, step by step

`compliance_rule_fork(rule_id, reason, client_id)`:

1. Check the caller has `compliance.manage` in the client. Refuse a rule the
   client already owns.
2. Create `compliance.rules` with `client_id`, code `<CODE>_OWN` (a number
   suffix if taken), the shared rule's anchor domain, severity, `metadata`
   and category, and `forked_from_rule_id` / `forked_from_version`.
   `compliance.guard_rule_code` permits it because the code differs from the
   shared one.
3. Copy the version in force at the as-of date through
   `compliance.create_rule_version`, with its conditions and measure lines.
4. Copy the thresholds the shared rule has on **this client's funds** onto
   the fork. Thresholds attach to a fund and a fund belongs to one client, so
   other clients' thresholds are untouched.
5. Switch the shared rule off for this client in `client_rule_settings`, with
   the reason.
6. Return the new rule.

If any step fails nothing is written. The fork leaves the shared rule and
every other client unchanged.

## Capabilities

Wire the permission that is seeded but not yet checked.

| Action | Permission |
|---|---|
| Read rules and results | Member of the client |
| Change a fund's thresholds | `compliance.manage` in the client |
| Opt out, fork, create, edit a client's own rule | `compliance.manage` in the client |
| File a suggestion | A reviewer in the client |
| Edit or decide on a shared rule (`client_id` NULL) | Tenant admin only |

`00031_compliance_rules_engine.sql` seeds `compliance.manage` for
`CLIENT_ADMIN` and `DATA_STEWARD` and notes it is not paired with a check.
**First task: read the write policies on `compliance.rules`, `rule_versions`,
`rule_conditions`, `rule_measure_lines` and `rule_thresholds` and record what
each enforces today.** The plan assumes shared rows are tenant-admin-write and
client rows follow `can_write_schema_row`; verify before relying on it.

## Overrides and history

- Past results stay under the rule that produced them. A fork starts a new
  result series. The results boards join the two through
  `forked_from_rule_id` so a trend shows the break at the fork date rather than
  a gap. Decide the exact display before building the board.
- `rule_versions` are bi-temporal, so a client edit can be dated forward and a
  prior as-of read still finds the rule as it was known.
- **Divergence.** When a shared rule gets a new version, forks of it do not
  change. Show "the shared rule has changed since you forked" on the fork,
  using `forked_from_version`, with the two versions side by side. The client
  decides whether to adopt the change by editing its own rule. We do not
  merge automatically.

## Surfaces and tools

- A screen for members at `/compliance/rules`, like `/quality/rules`: shared
  and own rules in one list with an Owner column; a shared rule opens
  read-only with **Switch off for this client** and **Make my own copy**.
  `/admin/compliance` stays tenant-admin.
- Assistant tools, each with a `description` (`docs/APP_GUIDE.md`):
  `list_compliance_rules`, `fork_compliance_rule`,
  `set_compliance_rule_for_client`, `save_compliance_rule`,
  `suggest_compliance_rule_change`.
- Guide entry in `packages/graphql/src/lib/app-guide.ts` with the controls
  named as the screen labels them; `app-guide.test.ts` must pass.
- If a surface shows rule results, tabs publish through `usePublishTabs` and the
  readable-surface registration (`docs/SURFACE_TABS.md`).

## Order

| Step | Work | Notes |
|---|---|---|
| 0 | Read and record the current write policies and the `compliance.manage` wiring | Decides how much of the capability work is new |
| 1 | Migration: `client_rule_settings`, `rule_applies_to_client`, `forked_from_*`; callers of rule lookups apply it | The hot-path change; `npm run perf -- --pending` |
| 2 | `compliance_rule_set_for_client`, `compliance_rule_fork`, `compliance_rule_save`, reads | `test:db` cases |
| 3 | GraphQL resolvers and assistant tools | Tool descriptions |
| 4 | Screen, guide, `docs` update (add a pointer from `DATA_QUALITY_RULES.md`) | Acceptance script on every tab |
| 5 | Suggestions | Reuses the DQ shape |

Steps 1 to 3 can ship without the screen: the assistant tools and the admin
screen reach the same functions.

## Tests

- `test:db`: a client forks; the fork scores that client's funds and not
  another's; the shared rule no longer scores for the client; another
  client's results are identical before and after.
- `test:db`: a fork fails whole when any step fails, leaving no half rule.
- `test:db`: a user without `compliance.manage` cannot opt out, fork or edit;
  a client cannot edit a shared rule.
- `test:db`: `rule_applies_to_client` agrees with every reader. Add a case that
  scans the callers' source for inline copies of its logic (`guard`).
- `scripts/perf/cases.ts`: add the scoring path with a switched-off rule and a
  fork present. Compare buffers before and after.
- `docs/GUARDRAILS.md`: no code names a client or a rule code. The fork suffix
  is built from the source rule's code at run time, not from a list.

## Open decisions

- Whether a fork copies **all** the client's funds' thresholds or only those
  with `applies = true`.
- Whether a client may fork a shared rule that other shared rules depend on
  (parent limits consolidating children, `20261119200400`). Probably refuse
  until the dependency story is clear.
- Whether switching off should also stop `deal_surface` rules appearing on the
  pro forma panel for that client. Presumably yes, through the same function.
- Whether tenant admins can see every client's forks to learn what to fold
  back into the shared rule. Likely yes, read-only, on the admin screen.
