# The accounting engine per client, and cash rec posting to the ledger

Two things, set per client on **Accounting > Setup > Engine**:

1. **Whether the accounting engine keeps the client's books at all.** Off, none of the client's ledger work runs and nothing can post.
2. **Whether cash waits for the bank.** From a day, a position cash flow's cash waits in *Cash awaiting bank* until an approved cash rec pair moves it to *Cash*.

Migration `20270240100000_accounting_engine_switch`; seed rows in `supabase/seed/accounting_standard.sql`.

## The setting

`accounting.engine_settings` is an append-only history per client: on or off, the day cash waits for the bank from (or none), a reason, who and when. The newest row made by an instant is in force at that instant, so every read follows **Known**: the Engine tab, the banner and an as-known run all read the setting as known at the Known date. A client nobody has set is **on**, so existing clients behave as before this change.

`accounting_set_engine(on, note, cashWaitsForBankFrom)` writes a row. It needs `accounting.manage` and a reason.

## Off

While a client's engine is off:

| Ledger work | What happens |
|---|---|
| The minute watch (`accounting.watch`) and the daily or requested run (`accounting.process`) | `accounting_engine_books` leaves the client's books out; the handler returns *skipped* with the reason. Queued runs are cancelled when it is turned off. Run now on a book is refused. |
| Recording events, live runs, manual journals, workflow bookings that post, capital events, administrator loads, owner allocations | Refused by a trigger on the table they write (`accounting.refuse_when_engine_off`, SQLSTATE 55000). |
| Locking days, submitting, closing or reopening a month, GL batches | Refused the same way. |
| Reading the books, and as-known runs | Allowed. Figures already posted stay as they were. An as-known run for an instant when the engine was off is skipped. |

Every Accounting screen shows a band saying the engine is off, since when, by whom and why, with a link to Setup > Engine. The client's accounting schedules stay on Admin > Jobs; the Engine tab shows them as *Paused*.

Turning it on writes a row, restarts the watch from now (the client's cursors are cleared) and queues one run of every book, which catches up on what changed while it was off.

## Cash that waits for the bank

The cash reconciliation (`cash-rec.ts`) pairs bank transactions with position cash flows. It is built from the position cash flows, never from the ledger, and that does not change.

From the day set, on a client whose engine is on:

1. **A cash flow dated that day or later** posts its cash to role `CASH_AWAITING_BANK` (account **1010 Cash awaiting bank confirmation**, a control account kept by position) instead of `CASH`. Its other lines are unchanged: interest received still clears the receivable on GAAP, a purchase still adds cost. The posting rules stay as they are; the ledger swaps the role for these events (`waitsForBank` in `ledger.ts`).
2. **An approved pair** becomes the event `CASH_SETTLED` (`match:<pair id>`, source kind `CASH_MATCH`) on the fund's book, dated the bank transaction's date. It carries what the bank paid and what each cash flow in the pair expected, each signed as cash into the book. Its rules post:

   | Line | Role | Account | Amount |
   |---|---|---|---|
   | Debit | `CASH` | 1000 Cash | what the bank paid |
   | Credit | `CASH_AWAITING_BANK` | 1010, split by each cash flow's position | what the cash flows expected |
   | Debit | `CASH_DIFFERENCE` | **5600 Bank and cash differences** | expected less paid (a shortfall is an expense) |

   Signs follow the cash: a purchase paid out credits 1010 when the flow books and the bank's debit clears it.
3. **Unmatching** a pair makes its status Rejected from the As Of day; the next run no longer gives the event, so it is cancelled (open days restate; a locked day gets a prior-day adjustment, as for any event).
4. **A cash flow never paired** stays in 1010 on its position. The balance of 1010 is the rec's open positional cash flows since the day, which is the tie-out.

Cash flows before the day post straight to Cash as before, and a pair of them posts nothing. A pair that mixes flows from before and after the day posts nothing and raises the flag *Cash rec pair spans the bank-wait start day*: unmatch it and pair the two groups apart.

The pair reaches the ledger through the watch: `accounting.watch_paths` has `CASH_MATCH` (pair to cash flow to position to fund), so a run of the fund's book is queued within a minute of approving or unmatching.

Each pair and bank transaction is read with the run's day and Known (`loadCashMatches` in `store.ts`), so the books as known at an earlier instant have only the pairs approved by then.

## Not built yet

- An expected-cash feed from the schedule (cash flows not yet paid stay out of the ledger, as before).
- Posting a cash rule finder's explained difference to its own account by reason (`docs/CASH_RULES.md`); today every difference goes to 5600.
- A per-book (rather than per-client) engine setting. Coverage per book and basis (`accounting.coverage`) still says which books are kept.
