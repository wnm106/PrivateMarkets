# Performance tests

`npm run perf` measures the calls that were slow before, and the ones the app
makes most, on the hosted database, signed in as a real member. It fails when
one of them now does noticeably more work than its baseline in
`scripts/perf/baseline.json`.

## What it measures, and why not time

The hosted database is small and shared, and the same query can take 0.3s or
30s minutes apart. So the check counts **buffers touched** (shared hit + read,
from `EXPLAIN (ANALYZE, BUFFERS)`). That count depends on the plan and the data,
not on load: repeated runs agree to within a fraction of a percent, while their
times differ by 40% or more. A slower plan, a lost index, row security decided
per row, or a function that now loops all touch more buffers. Time is shown for
reference only.

A case fails when it touches more than 25% (and more than 200 blocks) above
its baseline, or when it starts spilling to disk.

Every case runs inside one transaction that is rolled back, with
`statement_timeout` 120s and `lock_timeout` 3s. Signed-in cases set
`request.jwt.claims` and `SET LOCAL ROLE authenticated`, so row security
applies as it does for a person. This is how the bugs in 20261123190000 were
found: as the backend, they did not show.

## The cases

See `scripts/perf/cases.ts`. Each one says the screen or past slowdown it
guards: the record list page and its count, one record's relationship arrays,
`readable_entity_ids`, schema-table policies, sidebar counts, attribute
values, the fund relationship walk, deal capacity, pro forma, period returns
and the data quality dashboard.

Inputs are picked from the data, never named in code: the client with the most
records that has a member who can read them, that member, its largest domain,
its most-linked record, its allocation-eligible funds and its largest deal. The
picks are saved in the baseline so every run measures the same records. If one
is deleted, new ones are picked; run `--update` then.

The Knowledge date is not one of the saved picks: each run reads at the end of
its own day, as a screen does by default. A date saved with the baseline falls
into the past the next day, and a past Knowledge date looks up the golden source
history of every value row read, which on 2026-11-29 added 17k blocks to the
data quality dashboard with nothing changed.

## Page budgets

The goal is every page under one second. `scripts/perf/pages.ts` lists each
page with the calls its first view waits for (the open tab, the ribbon, the
sidebar; not a tab nobody has opened), each one a case above. After the cases,
the run prints each page's calls summed, against the budget: **25,000 blocks**
and **1,000 ms** of database time together. The browser sends the calls at
once, but the hosted database has two shared cores, so they share its time and
the sum is the fair measure.

- A page that goes over the block budget fails the run: over now and within
  it at the baseline, or, with `--pending` or `--apply`, over after the
  branch's change and within it before.
- A page already over at the baseline is listed by name and does not fail,
  so the list is the work left. `--budgets` fails every page over.
- Over on time alone is reported, not failed, because hosted speed swings
  between runs.

When a page's first view adds a call, add its case to `cases.ts` and its name
to the page in `pages.ts`. The browser-measured load time of each page is the
other half of the budget; the cases here are its database share.

## Kept answers

A heavy answer that many visits ask again can be kept until anything it could read
changes (`20270101140000_kept_answers_follow_sources`). The Data quality dashboard
(`data_quality_dashboard_kept`) and the CLO book and Pro forma scores
(`compliance.proforma_snapshot_kept`) use it.

- Every writing statement on a source table adds a row to `kept.source_changes` for each
  client it touched (shared data: client NULL). Statement triggers only, so writers never
  wait on each other.
- `kept.source_token()` is the count and latest id of the caller's clients' changes plus
  shared ones. An answer is kept with the token it was worked out under and reused only while
  the token is the same, and never past `kept.max_age_seconds` (600).
- The key holds the question, today's date and who asks (`kept.caller_key`). A past
  Knowledge date is answered live. `SET kept.off = 'on'` answers everything live.
- A new table in golden_master, entity_instances, metadata_register, compliance or
  data_quality must be registered with `kept.watch('<schema.table>')` (its client comes from
  `client_id`, or pass the parent table and column) or `kept.unwatched('<schema.table>', '<why>')`.
  `npm run guard:db` refuses one that is not.
- Writes that are not changes to anyone's data (pro forma's ephemeral positions) run with
  `kept.quiet = 'on'` set on the function that makes them.
- To keep another answer: read the token first, build the key with `kept.caller_key`, try
  `kept.answer(key, token)`, else work it out and `kept.keep(key, token, result)`.
- Give the keeping function the same `statement_timeout` as the function it wraps. PostgREST
  applies only the called function's own limit, so a wrapper without one stops a stale
  answer's rework at the role's 8 s (`20270400100000`: the Data quality page timed out this
  way). `npm run guard:db` refuses a signed-in wrapper that leaves it out.

## Commands

```
npm run perf                       # compare with the baseline
npm run perf -- --pending          # also apply this branch's unapplied migrations, compare before and after
npm run perf -- --apply file.sql   # before and after a candidate SQL change
npm run perf -- --only proforma_snapshot,period_returns
npm run perf -- --update           # record a new baseline (after an intended change, or data growth)
npm run perf -- --budgets          # also fail every page over its load-time budget, not only new ones
```

`--pending` and `--apply` judge the change against figures from the same run,
on the same data, so data growth since the baseline does not count against
it. The migrations are applied inside the rolled-back transaction, so nothing
is written. Applying one still takes its locks until the run ends. Replacing a
function locks nothing the app waits on. An index, view, policy, trigger or
`ALTER TABLE` blocks the app's reads or writes of that table for the rest of the
run. So when a pending file has one of those, the before and after pass is
skipped unless you pass `--allow-locks`. Then use `--only` with the cases the
file touches, at a quiet moment, to keep the lock short.

A full run takes about two minutes. `period_returns` and deal capacity take
most of it.

## When it runs

- **Before a push**, when the branch changes `supabase/migrations`,
  `packages/graphql/src/lib`, `packages/graphql/src/resolvers` or
  `scripts/perf`: `.githooks/pre-push` runs `npm run perf -- --pending`. Turn it
  on once per clone with `git config core.hooksPath .githooks`. Skip one push
  with `SKIP_PERF=1 git push`.
- **CI does not run it**: CI has no hosted credentials, and its database is
  built from migrations with only the sample book, too small to show a plan
  going wrong.

## Keeping the baseline honest

The hosted data grows, and the counts grow with it. When a case fails, look at
the data sizes the run prints next to the baseline's. If the records grew and
nothing in the branch touches that path, re-record the baseline with
`--update` and commit it. If the branch touches it, `--pending` shows whether
the branch is the cause.
