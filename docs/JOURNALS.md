# Journals: posting to the ledger by hand

Accounting > **Journals** is where a person posts to the ledger. It spans every book the reader sees and has six tabs:
**Inbox**, **New journal**, **Adjust a position**, **Upload**, **Recurring** and **History** (`?journals=<tab>`).
Everything the engine works out (trades, accruals, amortization, marks, cash) still posts itself; Journals is for
what a fund accountant enters: expense accruals, reclasses, corrections, prepaid spreads, receivable write-downs
and the administrator's adjustments.

Bill asked for all five phases of the Dec 13 review (Ledger postings review). This document says how each works.

## How a journal is kept

A journal is a `MANUAL` event in `accounting.events` (`source_kind` `MANUAL_JOURNAL`, key `mj:<uuid>`), versioned like
every event: `recorded_at` is when it became known, `effective_date` its As Of day. The engine posts
`detail.lines` as written (`posting.ts`, `postManual`). So a journal read at an earlier Known shows as it stood then,
and the trial balance at an earlier Known leaves out a journal entered later. The desk reads journals as known at
the Known in the top bar (`accounting_journal_desk(p_to, p_knowledge)`).

## Phase 1: findable, and the fixes

- **Journals in the tree**, with New journal across every book. The book's own Ledger > Manual journals stays.
- **Currency**: a journal is in the book's currency (`FUND_BASE_CURRENCY` on the fund's record on the day; USD when
  none). The server fills it when the page does not say one, so the book form is fixed too.
- **Basis**: All bases, or one basis only (`options.basis`; each line carries `basis` and `postManual` keeps only the
  lines for the basis being run).
- **Memo** on each line; **documents** in the `accounting-support` bucket (`<client>/<book>/…`, policy
  `accounting_can_see_support_file`), recorded in `accounting.journal_documents` against a journal or a draft.
- **Lock waits for approval**: `accounting.lock_refusal` refuses to lock a day while a journal or a fund posting on
  the book waits for approval.

## Phase 2: journal controls

- **Reverses on** (`options.reversesOn`): books `<key>:rev` with the lines turned round on that day. It waits for its
  day (`computeRun` leaves out a MANUAL event after the run's through day). Approve, reject and void move the
  journal and its reversal together; the automatic reversal cannot be acted on alone.
- **Reverse** a booked journal on a day with a reason (`accounting_reverse_manual_journal`); a journal is reversed once.
- **Drafts** (`accounting.journal_drafts`, `accounting_save_journal_draft`, `_discard_journal_draft`), listed on the Inbox.
- **Templates** (`accounting.journal_templates`): lines with or without amounts, for a client's every book or one.
- **Upload**: a CSV (ref, date, description, account, debit, credit, memo, basis, reverses_on) checked on the page
  (`parseJournalCsv`, every problem with its row) and booked all or none (`accounting_post_manual_journals`).
- **Approval amount**: with maker-checker on, a journal whose debits are at or under the client's
  `journal_approval_over` books at once; over it, or with none set, it waits (`accounting.journal_needs_approval`).

## Phase 3: recurring journals

`accounting.journal_schedules`: FIXED (the amount each period) or AMORTIZE (an amount spread evenly from start to
end, the last period taking the rounding), MONTHLY or QUARTERLY, with an optional cap and basis. A schedule is approved
once when maker-checker is on. Each period books on its end as a manual journal keyed `sched:<id>:<period end>`
(`accounting_book_due_schedules`), so it is voided, reversed and listed like any journal, and a voided period is
never booked again. The daily run books what is due before it runs a book (`run.ts`); Book what is due does it now.
Ending a schedule sets the last day a period may end on (`stopped_on`).

## Phase 4: approval on every posting a person makes

With maker-checker on, the fund screens' postings wait for a second person too: capital events and their
cancellation, investor closes, fee and carry accruals, pickups and administrator files. Each public function is now a
gate (`accounting.gate_posting`) over the booking function moved to `accounting.book_*`. The gate runs the booking in
a savepoint to check it (so a refusal still shows at once), rolls it back, and keeps the call in
`accounting.pending_postings`. **Approve** on the Inbox makes the same call as the person who approved it; Reject and
Withdraw book nothing. The worker and a client with maker-checker off go straight through. The screens say
"Maker-checker is on: this waits for a second person…" (`waitsForApproval`).

## Phase 5: adjusting a position

**Adjust a position** posts to a control account that is marked `adjustable` in the chart (seeded: 1100 interest
receivable, 1105 interest reserve, 1120 fee receivable, 1150 PIK receivable). Every such line names its position,
so the position's subledger and the trial balance still agree; a reclass moves a balance from one position to another.
`postManual` lets a control-account line through only when it carries `subledger` and a position.

Not adjustable: cost and amortization (1200, 1210) and unrealized (1300). They are worked out from lots and marks;
a journal on them would be undone by the next run. Correct the trade, the lot or the mark instead.

## Code

- Migrations `20270270100000_accounting_journals`, `20270270110000_accounting_journal_schedules`,
  `20270270120000_accounting_posting_approval`; seed `accounting_standard.sql` (adjustable accounts).
- `packages/graphql/src/lib/accounting/journal-desk.ts` (the one tab builder), `journal-store.ts` (the read),
  `resolvers/accounting.ts` (`accountingJournals` and the mutations), `apps/web/components/accounting/JournalViews.tsx`.
- Tests: `journal-desk.test.ts`, `manual-journals.test.ts`, `scripts/db-tests/accounting-journals.sql`.

## Left out

- Approval by several people or by amount bands (one second person today).
- A journal in a currency other than the book's (the book's is filled; FX journals are not translated).
- Schedules that follow an invoice or a budget line; schedules per position.
- Adjusting cost, amortization or unrealized (see Phase 5).
