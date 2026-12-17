# Data patterns: reviewing data no rule measures

Data quality rules check what someone thought to check. Most attributes have no rule: on the hosted
client in December 2026, 1,255 attribute and record type pairs held data and 265 (21%) had an active
rule or a required flag. The data profile looks at the rest, and turns what looks wrong into
**findings** the Data quality reviewer can work like rule failures.

## How it runs

1. **Profile the data** (Data quality, Patterns tab) or a scheduled `dq.profile` job (Tools > Jobs)
   calls `public.dq_profile_request(as_of, knowledge)`. It queues one `dq.profile` job per client
   (`dedupe_key = dq-profile:<client>`); a second request while one runs answers `ALREADY_RUNNING`.
2. The job worker (`packages/worker/src/handlers.ts`, `dqProfileHandler`) runs
   `profileData` from `packages/mcp-server/src/tools/dq-profile-tools.ts` as the client's
   workflow service account:
   - every record type the client has on, and every attribute assigned to it, except attributes
     with a restricted permission (their values never reach a finding);
   - values through `golden_master.winning_attribute_values` at the As Of date **and the Known
     instant** (a day means the end of that day), up to 20,000 records per type;
   - for time-varying numeric attributes, the values three months before as well;
   - the rules in force (`dq_rules_for_client`) and what reads each attribute (`dq_attribute_usage`);
   - each active norm through `dq_rule_preview`.
3. `profileType` (`packages/graphql/src/lib/data-profile.ts`, pure, tested in
   `data-profile.test.ts`) finds the patterns. `public.dq_profile_save` stores the run and its
   findings. Only the running `dq.profile` job (or the service role) may save.

## What it looks for

| Kind | What | Candidate rule |
|---|---|---|
| `OUTLIER` | Beyond three interquartile ranges of the rest; on a log scale when amounts span orders of magnitude | `X < low OR X > high` |
| `NEGATIVE` | A few negative values (at most 2%) where the rest are not | `X < 0` |
| `OFF_SHAPE` | Off the format 90% or more of values share | `X !~ '<pattern>'` |
| `RARE_VALUE` | A list value seen once that reads like a usual one (`Ic Approved` beside `IC_APPROVED`) or is written unlike all of them | `X NOT IN (<usual>)` |
| `DATE_RANGE` | Dates before 1900, or a few after the as-of date where nearly none are | `X < '1900-01-01'`, `X > CURRENT_DATE` |
| `JUMP` | A move since three months before far larger than the attribute usually makes | none today: rules read one date |
| `GOES_WITH` | A value set on one kind of record that nearly only another kind has (a floating spread on a fixed-rate security) | `KIND IN (...) AND X IS NOT NULL` |
| `MISSING_WITH` | Missing on a few records of a kind that nearly always has it | `KIND IN (...) AND X IS NULL` |
| `NORM` | Breaks a shared or client norm (`data_quality.profile_norms`, seeded by `supabase/seed/dq_profile_norms.sql`) | the norm's expression |
| `UNMEASURED` | No rule and no finding, while a compliance test, calculation or report reads it | none |

"Kind" for combinations is a classifier: a boolean, or a list attribute with at most 12 values.
Attributes a rule already checks get only the jump check; attribute pairs a rule reads together
are skipped for combinations. Each type keeps its 60 strongest findings, each finding its first
200 records.

**Strength** (0 to 100) is how clearly the values stand apart, weighted up by what reads the
attribute. Findings are remembered by key (`KIND:TYPE:ATTRIBUTE[:OTHER]`) and fingerprint
(kind, records, rule, members), so a full pass of the reviewer sends a finding again only when it
changes.

## Norms are data

A norm is an expression in the rule language (TRUE for a record that breaks it) with a record type,
a rationale and a severity. Shared norms have no client; a row with a client id is that client's own
(added in the database or a seed for now: there is no screen yet, and a shared norm cannot yet be
switched off for one client). No code names a norm. The seed holds 18 shared norms by asset class (rates, contracts,
facilities, CLO notes, BDC holdings, real estate, ranges for prices, coupons and occupancy).

## Deciding a finding

A finding is decided three ways, always by a person:

- **A rule.** The reviewer (a `PATTERN` group in its review plan, `dq-review-plan.ts`) previews the
  candidate rule on every record and suggests it. The person approves it under Rule suggestions.
- **Fixes.** The reviewer proposes value fixes for the records, as for a failing rule.
- **Normal for this data.** On the Patterns tab, or the reviewer's `set_data_pattern_status`, with
  a reason. A normal finding comes back as open if more records show it later.

`public.dq_profile_set_status` needs `dq.manage`, a tenant admin or the service role.

## Limits

- Norms are checked through `dq_rule_preview`, which reads current values: with a Known date in the
  past, norm findings may include later corrections. The run's notes say so.
- Moves between dates are found but cannot be rules until the rule language reads an earlier
  period.
- The profile runs on demand, or on a schedule set in Tools > Jobs. Nothing runs by itself.
