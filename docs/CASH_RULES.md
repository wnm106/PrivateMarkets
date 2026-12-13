# Cash match rules and the cash rule finder

A fund's cash reconciliation pairs bank transactions with the positional cash flows they settle. Match rules propose the pairs; a person approves them on the Operations hub (Cash reconciliation tab). This document covers what a rule can say, how a rule goes from proposed to on, how a rule is tested against past periods, and the agent that proposes rules.

Code: the matcher is `packages/graphql/src/lib/cash-rec.ts` (the one interpreter), the rule records and decisions `cash-rule-store.ts`, the backtest and break grouping `cash-rule-finder.ts`, the planted test quarters `cash-rule-packs.ts`. Migration `20270230100000_cash_rule_finder`.

## What a rule can say

The six standard kinds (Exact, Date delay, Dollar variance, Date variance, several cash flows on one position, several on any) are presets and run as they always have. A client rule (`RULE_KIND` CUSTOM) adds, in `RULE_SPEC`:

| Part | Meaning |
|---|---|
| `fundIds`, `accountIds`, `flowTypes`, `positionIds` | Where it applies. A client rule applies to every fund of the client unless `fundIds` narrows it. |
| `counterparties`, `descriptionHas` | What the bank line must say (any of the listed). |
| `key` | `REFERENCE` (the bank reference equals a code of the position) or `IDENTIFIER_IN_DESCRIPTION` (the description contains the position, security, CUSIP or ISIN code). |
| `shape` | `ONE`, `MANY_FLOWS` (one bank line pays several cash flows), `SAME_POSITION`, or `SPLIT` (one cash flow settled by several bank lines). |
| `bankAfterOnly`, `amountPct` | The bank line is never before the cash flow; a percentage tolerance on top of the dollar tolerance. |
| `difference` | A known reason for a difference (withholding tax, an agent's fee), with side and a percent or dollar cap. Approving such a pair books the difference as a bank adjustment with the reason. |

A client rule picks the closest candidate and stands down when two are equally good (and will not take the leftover once another rule has claimed its twin); the count is kept as "stood down". `first` puts a rule ahead of the rules in place, for a key that must beat the exact rule's tie-break.

## From proposed to on

`RULE_STATE`: **Proposed** (pairs nothing) → **Shadow** (says what it would pair: on the Cash reconciliation tab an open line shows "Would pair in shadow") → **On** → Off or **Retired**. `decideCashRule` is the only place a state changes:

- Approving or rejecting, and turning a rule on, needs `accounting.approve`, and the approver may not be the person who proposed it (`RULE_PROPOSED_BY`, the caller's user id). For the finder, the person who started its run is the proposer.
- A change to a rule in use waits as `RULE_PENDING`; a change that loosens the rule needs two approvers.
- Approving sets `RULE_FIRST_PERIOD` (the period now closing unless given). Earlier periods keep the pairs they had; a certified period is never matched again.
- Turning on reruns the backtest on the last period and refuses a rule with a wrong pair unless a note says why.
- Rejecting and retiring need a note (`RULE_DECISION_NOTE`); the finder reads it so a rule is not proposed again.
- Matches stay proposals: no rule approves a pair.

Every rule attribute is dated (As Of) and known (Known), so the rules a period ran on can be read back at its certification.

## The backtest

`backtestCashRule` replays a candidate over each fund's last periods (default 4, at most 6). A certified period is read as it stood at certification (As Of its certification date, Known its instant). The answer key is what people did: a hand pair the rule makes again is **reproduced**, a pair that differs from an approved one or repeats one people unmatched is **wrong**, a pair nothing approved touches is **unverified** (and counts as cleared), a pair another rule would have made is **taken from others**. It **meets the bar** with no wrong pair, pairs in at least two periods and at least three cleared. The result is kept on the rule (`RULE_EVIDENCE`, under 4 KB) and is never taken from the caller.

## The cash rule finder

`get_cash_break_plan` groups what stays unmatched: hand pairs no rule makes, open lines alike, bank cash with no cash flow and cash flows with no bank line, each with a signature and a draft rule. The **Cash rule review** workflow (`CASH_RULE_REVIEW`) runs Select records → Group the breaks → the **Cash rule finder** agent (`CASH_RULE_FINDER`, tools `get_cash_break_plan`, `backtest_cash_rule`, `list_cash_rules`, `get_cash_reconciliation`) → Keep the proposed rules. Its one change, `propose_cash_rule`, is a write-up: it decides nothing, so the apply step keeps it without a review step (docs/WORKFLOWS.md, "Keeping write-ups"). Set it up and start it from the Match rules tab.

The planted quarters (`plantedPeriods()`) hold six patterns the standard rules miss (withholding tax, an agent paying four facilities, a split repayment, a six-day lag, two loans told apart only by the identifier in the description, and a fee wire that an amount-only rule would pair with another position's interest). The tests check that a good rule for each passes and that an amount-only rule is caught.

## Not built

The finder is not started by a close; no expected-cash feed from the schedule; FX pairs; the agent's own proposals are not scored against the planted quarters by a model run.
