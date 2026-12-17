# Agent notices

Accounting > Agent notices receives notices from loan agents, reads them, matches each to the facility it is about, checks it, and turns it into a draft in the workflow it calls for. It is the built part of the design in [INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md) section 11. Nothing here books by itself: every booking is an existing workflow's draft (Contract roll, Global paydown, Restructuring), checked, approved and rolled back on Workflows like any other.

## Best practice it follows

1. **Intake once.** A file is kept once by its SHA-256 per client; the same file again is counted as a copy. A notice for the same facility, kind, day and amount as one already received is a repeat. A notice that says it revises or replaces an earlier one (by reference, else the same event) replaces it, and the earlier one is marked Replaced.
2. **Read with evidence.** The reader is layout-agnostic: labelled values (tab, `|`, colon or a wide gap between label and value), table rows, and sentences as a fallback. Every figure keeps the words and the place it was read from, how it was read and how sure the reader is. The kind (rate set, scheduled paydown, prepayment, restructuring, interest, PIK, fee) is scored from its words, the title counting double.
3. **Match surely or ask.** Only facilities our books hold are candidates. CUSIP, ISIN or LoanX ID on file is sure. Then a person's earlier match of the same agent, borrower and facility words. Then names: 75% borrower, 15% facility words, 10% agent; sure only at 80% and 15 points ahead of the next facility. Anything else waits for a person, and a person's pick is remembered.
4. **Check globally, then our share.** The notice's own arithmetic; the facility's global outstanding on file on the effective day as known on the Knowledge date; the contract's end, margin, benchmark and period; interest = outstanding × rate × days / 360; tranche sums. Then the global amount is allocated to our holdings by face (to the cent, largest remainder) and compared with any share the notice states for us. A Stop check blocks a draft.
5. **Stage, then propose an existing workflow.** A notice waits in the queue until a person makes the draft. Rate set or rollover becomes a Contract roll (fixing, period end, a changed margin); a scheduled paydown or a prepayment becomes a Global paydown at the global outstanding stated; an amendment and exchange becomes a carry-over Restructuring into the stated tranches at our share of each. Interest, PIK and fee notices are checked and filed: the engine accrues from the contract and cash rec matches the payment.
6. **Attach.** The file is kept in Documents as an `AGENT_NOTICE` document linked to the facility (FACILITY) and its borrower (BORROWER).
7. **Never take wire instructions from a notice.** A notice carrying payment instructions is flagged and nothing about payment changes.
8. **As Of and Known.** The queue lists notices received up to the Knowledge date. A notice's facility (holdings, outstanding, contracts, locks) is read on the notice's effective day as known on the Knowledge date.

## Pieces

| Piece | Where |
|---|---|
| Table and functions | `supabase/migrations/20270390100000_agent_notices.sql`: `accounting.agent_notices`, `accounting_agent_notice_receive`, `accounting_agent_notices`, `accounting_agent_notice`, `accounting_agent_notice_review`, `accounting_agent_notice_decide`, `accounting_agent_notice_drafted`; the `LOANX_ID` security attribute |
| Document type | `supabase/seed/agent_notice_document_type.sql` (`AGENT_NOTICE`) |
| Text of a file | `packages/graphql/src/lib/accounting/notice-text.ts` (PDF with text, .eml, HTML, text, pasted words) |
| Reader | `notice-reader.ts` |
| Matching | `notice-match.ts` |
| Checks and proposal | `notice-plan.ts` |
| Tabs (the one builder) | `notice-desk.ts`: desk tabs Queue, Add notices, Closed; a notice's tabs Notice, Facility, Checks, Booking |
| Server | `notice-store.ts`; GraphQL `accountingAgentNotices`, `accountingAgentNotice`, `confirmAgentNoticeFacility`, `correctAgentNotice`, `decideAgentNotice`, `draftFromAgentNotice` |
| Upload | `POST /api/accounting/agent-notices` (files and/or pasted text) |
| Screen | `apps/web/components/accounting/AgentNoticeViews.tsx`, Agent notices in the Accounting tree (`?notices=`, `?notice=`, `?ntab=`) |
| Assistant | `ACCOUNTING_NOTICES` in `surface-reader.ts`; eval case "accounting agent notices" |
| Samples | `docs/samples/agent-notices/` (eight formats) |
| Tests | `notice-pipeline.test.ts` (read, match, check, propose and plan every sample), `scripts/db-tests/agent-notices.sql` |

## Sample notices

| File | Format | What it tests |
|---|---|---|
| 01-quillon-health-rate-set.pdf | PDF, boxed table | Rate set, name match, margin differs from contract (warn), contract roll |
| 02-bluewater-scheduled-repayment.eml | Email | Scheduled paydown, our 62.5% share stated and tied |
| 03-heron-ridge-early-paydown.txt | Text, pipe layout | Prepayment ahead of an installment, LoanX ID match |
| 04-kestrel-aerospace-restructuring.pdf | PDF | Amendment and exchange into two tranches, carry-over with accrued interest |
| 05-osprey-interest-payment.html | HTML portal page | Interest payment, CUSIP match, interest ties, filed |
| 06-bluewater-scheduled-repayment-copy.eml | Email | The same file again: one notice, two copies |
| 07-bluewater-revised-repayment.eml | Email | Revision replaces 02; carries new wire instructions (flagged) |
| 08-quillon-holdings-rate-set.txt | Text | Ambiguous borrower: waits for a person |

## Not yet

- Notices arriving by email or SFTP (step 1 of section 11): today they are uploaded or pasted.
- Scans and Word files: the outside reader is not used for notices yet.
- Pairing with engine expectations (section 12) and autonomy approval: every draft is made by a person.
- Borrowings (draws), assignments and consents are read as Other and filed.
