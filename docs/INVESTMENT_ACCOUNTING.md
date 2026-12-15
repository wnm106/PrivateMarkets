# Investment accounting: design plan

Status: design revised 2026-12-03 after the first review. Nothing is built. What the review settled is under [Decisions](#decisions); what is still open is under [Open questions](#open-questions).

Investment accounting turns what happens to an investment into books: trades, draws, paydowns, coupons, PIK, fees, rate sets, rollovers, calls, refinancings, transfers and marks. It keeps tax lots, global and positional accruals, OID and premium amortization, contract roll-forwards, daily journals and daily P&L, on each basis the client keeps, and feeds the client's own general ledger.

**Scope.** This plan is the investment side only: positions, lots, contracts and the books they produce. Fund accounting (investor capital, capital calls and distributions, management fees, carry, expense accruals, capital accounts) comes later and builds on it; see [Later: fund accounting](#later-fund-accounting).

**First:** a GAAP ledger and a Cash ledger, posted daily. Tax ledgers for US and European jurisdictions follow on the same design.

**Not every client uses it.** Accounting is switched on per client, and a client that has it says which investments it keeps books for and which it only reports on, with their figures still coming from an administrator, agent or the client's own system. See [What we account for](#what-we-account-for-and-what-we-only-report-on).

| Requirement | Where in this plan |
|---|---|
| Global and positional accruals, down to the tax lot | [Contracts and accruals](#4-contracts-global-and-positional-accruals), [Lots](#3-lots) |
| Contract management and contract roll-forwards | [Contracts and accruals](#4-contracts-global-and-positional-accruals) |
| OID amortization: scientific (constant yield) and other methods | [Amortization](#5-amortization-oid-discount-premium-and-fees) |
| GAAP and Cash ledgers now; US and European tax next | [Bases and policies](#1-bases-and-policies) |
| Daily posting and daily P&L | [Daily posting, day lock and month close](#8-daily-posting-day-lock-and-month-close), [Daily P&L](#7-valuation-fx-and-daily-pl) |
| Feed an external general ledger, mapped to the client's books | [The general ledger feed](#9-the-general-ledger-feed) |
| Cross-fund transfers, refinancings, calls | [Life-cycle workflows](#10-life-cycle-workflows) |
| The full accounting life cycle and workflow | Sections 8 to 10 |
| What we account for against what we only report on; clients that do not use it | [What we account for](#what-we-account-for-and-what-we-only-report-on) |
| Agent notice ingestion | [Agent notice ingestion](#11-agent-notice-ingestion) |
| Key activities outstanding | [Expectations and outstanding activities](#12-expectations-and-outstanding-activities) |
| A full asset and liability comparison on a position | [A position's balance sheet](#13-a-positions-balance-sheet-assets-against-liabilities) |
| The global contract roll | [Contracts](#4-contracts-global-and-positional-accruals), [The global contract roll](#the-global-contract-roll) |
| Acting as the named agent: generating notices and processing agented facilities we do not own | [Acting as agent](#14-acting-as-agent-agented-facilities) |
| How people use it | [The user experience](#17-the-user-experience-accounting) |

## What we already have, and what this reuses

Most of the inputs exist. What does not exist is any layer that keeps books: no journal, no tax lot, no accounting period. Cost, accrued interest and the position roll are imported from an administrator (`POSITION_COST`, `POSITION_ROLL`) and checked, not produced.

| Need | Existing piece | How accounting uses it |
|---|---|---|
| Contract terms | `INTEREST_CONTRACT`, `AMORTIZATION`, `FACTOR_SCHEDULE`, `CALL_SCHEDULE` under a security (`20261103153000_security_rate_schedules.sql`): day count, reset, lookback, floors, caps, PIK, fees, `CONTRACT_SEQUENCE` | The contract subledger reads them. No new terms schema |
| Accrual and projection maths | The cashflow engine (`packages/graphql/src/lib/cashflow-engine/`): `dates.ts`, `rates.ts`, `terms.ts`, `project.ts`; see [CASHFLOW_ENGINE.md](CASHFLOW_ENGINE.md) | Accruals are the engine's period loop run over the past with actual events. The effective yield is solved on its projected flows. There is no second day count |
| Capital structure and holdings | `TRANCHE_*`, `POSITION_TRANCHE`, `POSITION_SECURITY`, `POSITION_FUND`, the holding timeline (planned in the cashflow engine) | A position's share of each contract and payment |
| Positions | `POSITION` records with `FUNDED_PAR_AMOUNT`, `UNFUNDED_COMMITMENT_AMOUNT`, `POSITION_COST`, `MARKET_VALUE`, `POSITION_MARK`, `POSITION_NON_ACCRUAL_*` | Lots add up to the position. Accounting writes the position's figures back as DERIVED values |
| Actual cash | `POSITION_CASHFLOW`, cash rec (`BANK_TRANSACTION`, `CASH_MATCH`, `cash-rec.ts`) | A matched cash flow is the cash side of an event and settles a receivable |
| Deal bookings | `deal-bookings.ts` (`20261203120000_deal_position_bookings.sql`) | A booking emits a trade event, for books kept here |
| Prices, FX, curves | `SECURITY_PRICE`, `POSITION_MARK`, `PRICE_AGE_HOURS`, `FX_RATE`, `FORWARD_CURVE` | Daily marks, revaluation and FX |
| Identifiers | Record identifiers and aliases ([ALIASES.md](ALIASES.md)) | The client's own codes for a facility, position or account, used to map into their ledger |
| Connections | Call a connection and Send a message steps, connections ([WORKFLOWS.md](WORKFLOWS.md)) | Delivery of journal batches to the client's ledger |
| Close and pinning | Certification ([CERTIFICATION.md](CERTIFICATION.md)) | A month close is a certification; its knowledge instant pins every read of it |
| Approval | Workflows: an agent proposes, a person approves, a fixed step applies | Every event an agent reads from a notice goes through it |
| Simulation | Provisional scopes ([PROVISIONAL_RECORDS.md](PROVISIONAL_RECORDS.md)) | A refinancing or transfer is previewed in the books before approval |
| Condition matching | `compliance.entity_matches_condition_set` | Picks the policy for a position and the account for a posting |

**The book.** Every position belongs to a holding entity (today a `FUND` record, through `POSITION_FUND`). In this plan that entity is called the **book**: the set of positions one ledger is kept for. Nothing here reads the fund's investors, fees or NAV.

## The core idea: one event log, many ledgers

```
Contract terms, prices, FX, curves                 (attribute ledger, as today)
        |
Economic events   trade, settle, draw, paydown, coupon, PIK, rate set, rollover,
        |         call, refinance, transfer, non-accrual, write-off ...
        |         bitemporal, append-only, each with its source document
        |
        |  for each basis (GAAP, Cash; later US and European tax), by its policies
        v
Subledgers        lots and lot relief; contracts, global and positional;
        |         accrual segments; amortization schedules; daily valuation
        |  posting rules and account map, every day
        v
Journals          balanced daily entries on our chart of accounts, every dimension kept
        |
        +--> daily P&L, trial balance, roll-forwards, schedule of investments
        +--> mapped to the client's chart and segments --> their general ledger
```

1. **Events are the only input a person or a feed creates.** Lots, accruals, amortization and journals are computed from events, terms, prices and policies. A manual journal is an event too.
2. **Every basis reads the same events.** GAAP and Cash, and later each tax ledger, differ only in policies. They cannot drift apart, and every difference between them traces to an event and a policy.
3. **Computed until locked, frozen once locked.** A day's books are recomputed whenever an input changes, until the day is locked. Anything learned later about a locked day is booked in the open day as a prior-day adjustment, so reported daily P&L and journals already sent to the client's ledger never change.
4. **Every figure explains itself.** A balance opens its journal lines, a line opens its event, an event opens its notice, cash match or trade file, and a computed amount opens its drivers (balance, rate, day-count fraction, yield). Right-click works on every figure.

## What we account for, and what we only report on

A client's engine can be turned off as a whole, and its cash can be made to wait for the bank before it reaches Cash: see [CASH_POSTING.md](CASH_POSTING.md). Coverage below still says which books, bases and positions the engine keeps while it is on.

Not every client will use this engine. A client that does may keep books here for some investments and only report on others, whose figures keep coming from an administrator, an agent, a custodian or the client's own system.

**The switch.** Accounting is a tool a tenant admin switches on for a client (`tenancy.client_feature_choices`, kind `tool`). For a client without it nothing changes: no Accounting page, no accounting jobs, no accounting tools for the assistant, and positions show the figures their sources supply, as today.

**Coverage.** For a client with it, `accounting.coverage` says which investments the engine keeps books for, on which basis, from when.

| Mode | What the engine does | Where a position's figures come from |
|---|---|---|
| Reporting only (the default) | Nothing | Its sources, as today |
| Shadow | Keeps full books and compares them with the sources | Its sources. The engine's figures sit beside them in their own attributes, and every difference is a break |
| Book of record | Keeps full books | The engine. The source's figures stay as a competing source and are still compared |

- **A coverage row names a book,** and can be narrowed by conditions (instrument class, strategy, a population, one position) through the condition matcher; the narrowest row wins. So a book can be accounted here for its loans and reporting only for its equity co-investments.
- **Each row has a from date and an optional to date.** A book converts on a date, and its history before that stays as reported. A position sold or moved out of scope keeps its books up to that date.
- **Mode is set per basis.** A book can be book of record on Cash and shadow on GAAP while it converts.
- **The engine reads coverage, not client codes.** Triggers enqueue work only for covered positions, so an uncovered position costs nothing.
- **Screens do not branch on it.** They read golden values as today. In book-of-record mode the engine's figure wins as a calculation that works out (`20261202130000_calculation_wins_when_it_works_out.sql`); in shadow mode it goes to the shadow attributes. Right-click says which, for example "Accounted here, GAAP" or "Reported by the administrator", with the other side's figure and the difference.
- **Each position carries its mode.** A derived attribute, `POSITION_ACCOUNTING_MODE`, holds each position's mode and basis on each date, so grids, reports, populations and compliance can filter and group by it.
- **Mixed totals are labelled.** A book total that adds accounted and reported positions says how much is each.
- **Book of record is earned.** A book or position moves to book of record from a date only when its opening balances are in (section 9, Bringing books in) and its shadow books have tied to the source for a set number of days, or a controller overrides with a reason.

**The Coverage tab** (section 17) shows, for the client or one book, what is accounted here and on which bases, what is shadow, what is reported only, and the gaps between our books and the reporting source: a position the source holds that our books do not (a missing trade), a position in our books the source does not hold, and positions whose face, cost or accrued differ.

## 1. Bases and policies

A **basis** is a ledger kept from the same events.

| Basis | When | Valuation | Income |
|---|---|---|---|
| **GAAP** | First | Fair value or amortized cost, by policy | Accrual; discount, premium and deferred fees amortized into interest income |
| **Cash** | First | Cost | Cash received; no accruals, no amortization |
| US tax | Next | None unless marked to market by election | OID, market discount and premium by the Code's rules; wash sales; section 988 FX; significant modification |
| European tax | Next | By jurisdiction | Often follows the accounts, with adjustments (see below) |
| Stat, IFRS 9, management | Later, if needed | By policy | By policy |

**Derived bases.** A basis can start from another and list only its differences. Many European regimes tax a lender's loans largely on the amounts in its accounts, with adjustments; a basis for such a jurisdiction is the GAAP or local accounts basis plus its adjustment policies, rather than a second full set. US tax is a basis of its own. Each jurisdiction is its own basis, so a book held in Luxembourg and one in Delaware each get the tax ledger they need. Which jurisdictions, and their rules, are confirmed with the client's tax advisers; the platform holds the choices, it does not make them.

A book names its **primary basis**: the one that writes the position figures other screens read.

A **policy** is one choice a basis makes. Policies are rows of data, never code (Guardrails rule 1). A policy is set for the client and can be narrowed to a book, an instrument class or one position, by the condition matcher compliance uses. Each has a valid-from date, so a change of method takes effect from a date and earlier days keep theirs.

| Policy | Choices |
|---|---|
| Trade recognition | Trade date, settle date |
| Lot relief on sale | FIFO, LIFO, highest cost, lowest cost, specific lot, average cost |
| Lot relief on paydown and call | Pro rata across lots (the default), or the sale method |
| Interest | Accrue, cash |
| Discount (OID) amortization | Effective interest, straight line, straight line accelerated on paydown, none |
| Premium amortization | To maturity, to the call date that gives the lowest yield, none |
| Yield change on a reset or a change in expected flows | Prospective, retrospective catch-up |
| Upfront and closing fees received | Defer and amortize as yield, income at closing |
| Commitment fees on unfunded | Straight line over the commitment period, income as earned |
| Call and prepayment premium | Interest income, realized gain |
| Non-accrual | Reverse accrued and unpaid, or keep it and stop; apply cash by cost recovery or cash basis |
| Valuation | Fair value, amortized cost, none |
| FX | Split gains into price and currency; translate income at each day's rate |
| Daily posting on weekends and holidays | Post every calendar day; or accrue them on the business day before or after |
| Stale price | Carry the last mark forward and flag it after a stated age; or hold unrealized flat |
| Posting grain | Position and cause (default), or lot and cause |
| Modification test (later, with tax) | GAAP lender's ten percent test, the US significant modification test, a jurisdiction's own test |
| Market discount, de minimis, wash sales, withholding tax | Tax policies, set with the tax ledgers |
| Rounding | Minor unit, at the journal line, to a rounding account |

## 2. Events

An event is one economic thing that happened to a position or a contract.

| Event | Typical source | What it does |
|---|---|---|
| Trade (buy, sell, assignment, participation) | A deal booking at Closing, a trade file, a confirmation read by an agent | Opens or relieves lots; payable or receivable until settled |
| Settle | Settlement notice, cash match | Clears the payable or receivable; delayed compensation on a late loan settlement |
| Commitment, draw | Funding notice, delayed-draw schedule (`EXPECTED_DRAW`) | Opens a funded lot; unfunded falls |
| Scheduled repayment, prepayment, paydown | Agent paydown notice, cash match | Relieves face pro rata across lots; accelerates amortization by policy |
| PIK capitalization | Agent notice, or the contract on its date | Adds face to each lot |
| Rate set, contract rollover | Rate set and rollover notices | Starts a new contract on the facility |
| Interest, fee, dividend received | Cash match | Settles the receivable; a difference to what was accrued is a break, then a true-up |
| Fee earned | Closing, amendment, prepayment or exit fee | Deferred or income, by policy |
| Call notice, redemption | Call notice, `CALL_SCHEDULE` | Relieves lots at the call price; premium and acceleration by policy |
| Amendment, refinance, exchange | Amendment or new credit agreement | A modification or an extinguishment, by basis |
| Transfer out, transfer in | A transfer between books | Always a pair, posted together |
| Non-accrual on, off | `POSITION_NON_ACCRUAL_*` | Changes how interest accrues and how cash is applied |
| Write-down, write-off, recovery | Credit committee decision | Moves cost or carrying value |
| Restructuring, conversion, corporate action | Restructuring agreement | Relieves old lots, opens new ones, for example debt to equity |
| Manual journal | A person, with a reason and an approver | Posts as written, never to a subledger control account |

- **Facility events and position events.** Rate sets, rollovers, borrowings, paydowns, PIK, interest and fee payments, amendments and calls happen to a facility or a contract. They are **global** events, recorded once for the facility and allocated down to our positions by the engine (section 4); nobody enters them position by position. Trades, settlements, transfers, non-accrual, write-downs and manual journals happen to one position and are recorded on it.
- **Event types are data.** `accounting.event_types` holds each type's level (global or position), payload schema, how it is allocated, the posting rules it feeds and the engine stage it invalidates.
- **Bitemporal and append-only.** Each event has an effective date, a settle date and the instant it was recorded. A correction is a new version that supersedes the old one. The engine reads events as known at the Knowledge date.
- **Each keeps its source:** the document, feed row, cash match, workflow run or person.
- **Idempotent.** An event has a natural key (source and the source's own reference). Loading the same notice again refreshes its received date and creates nothing, as imports do today.
- **Proposed before posted.** An event read by an agent, or by a load that is not sure, is `PROPOSED` and sits in a provisional scope. It moves the books only when approved; a person can preview what it would do first.

## 3. Lots

A lot is one acquisition of a position: a buy, a draw on a commitment, a transfer in, or the new instrument from a refinancing.

- **One lot identity, a state per basis.** A lot's face is the same on every basis. Its cost, carrying value, unamortized discount and premium, deferred fees, holding period and tax adjustments can differ.
- **Relief per basis.** A sale relieves lots by each basis's method. A paydown, PIK or call moves every lot pro rata, on every basis.
- **Each draw is a lot**, because each can carry its own issue price for tax. A basis can show them as one.
- **Lots keep their history.** A lot that is split, transferred or carried through a refinancing points to the lot it came from, so a holding period and an original issue date carry over where policy says they do.
- **Lots add up to the position.** Lot face on any date equals the position's funded par.

A lot's state on any day is worked out from its events and accrual segments. Daily journals carry the movements; balances are stored at each locked day for the accounts and at each month end for each lot.

## 4. Contracts, global and positional accruals

A loan facility is a security with contracts under it (`INTEREST_CONTRACT`, ordered by `CONTRACT_SEQUENCE`): the SOFR or EURIBOR borrowings, a base rate borrowing, letters of credit. Contracts belong to the facility, not to each lender.

**Global and positional.** The facility is kept at two levels, as loan accounting systems keep it:

- **Global**: the whole facility, as the agent sees it. Every contract's principal, rate and accrual for all lenders; total commitments, draws, repayments and fees.
- **Positional**: each of our positions' share of the global figures, from the holding timeline (its funded face over the facility's funded face on each date), down to its lots.

Positions never carry their own copies of contracts. One rollover notice changes one place, every lender's share adds up to the global figure, and the face nobody we track holds is an unallocated line.

**Contract life cycle.** Scheduled, active, then matured or rolled. A rollover ends one contract and starts the next (`CONTRACT_ROLLED_INTO`), often with a paydown and the interest paid on the same date. A facility can run several funded contracts at once; the cashflow engine's Phase 1 lets a later contract replace an earlier one, and that limit is lifted first (a change to the term loan kernel, not a second kernel).

**The contract roll-forward**, global and positional, for any range of days:

| Line | |
|---|---|
| Opening funded principal, by contract | |
| + draws, + PIK capitalized, + rolled in | |
| - scheduled repayments, - prepayments, - rolled out | |
| = closing funded principal, by contract | equals the facility's funded face |
| Opening unfunded, - draws, + increases, - expiries | = closing unfunded |
| Interest accrued, paid, due | due ages to nothing on each payment date |
| Letters of credit issued, drawn, expired | |

**Accrual segments.** A segment is a stretch of days over which nothing changes: one contract (global) or one lot's share of it (positional), one basis, one accrual type, a balance, an all-in rate and a day count. A new segment starts at every event, reset or rollover. Accrued interest to any day is the sum over segments of balance x rate x day-count fraction. Segments come from the cashflow engine's loop run over the past with actual events and fixings, so projected and booked interest are worked out one way.

| Accrual type | On |
|---|---|
| Cash interest | Funded balance, all-in rate after floors and caps |
| PIK interest | Balance at the PIK rate, capitalized on its date |
| Commitment, ticking, utilization fees | Unfunded or used balance |
| Letter of credit and fronting fees | LC amount |
| Default interest | From the default date, by the contract |
| Dividends and preferred returns | Ex-date, or at the stated rate |
| Amortization | Section 5 |

**Purchased accrued interest** (paid to the seller at settlement) is a receivable, not income, and the first coupon after a purchase is split. **Delayed compensation** on a late loan settlement accrues between the expected and actual settle dates.

### From global to positional: allocation

An agent notice, and every facility event, is global: it states what happened to the whole facility or contract, for all lenders. The engine allocates it down a chain, and each level adds up exactly to the one above it:

```
Global              the facility or contract, all lenders               (the notice)
  -> Lender of record    each entity on the agent's register: ours, and the rest as "other lenders"
    -> Book              each book holding through that lender of record
      -> Position        each of our positions in the facility
        -> Lot           each lot, pro rata by face
```

- **Lender of record.** The agent knows lenders, not books. Each position names the entity the agent pays (`POSITION_LENDER_OF_RECORD`, a relationship; the book itself when blank). Several books can hold through one lender of record. A notice addressed to a lender of record states that lender's share; we check it against our allocation, we do not book it in place of the allocation.
- **How each kind of event is allocated** is set on the event type, as data:

  | Global event | Allocated by |
  |---|---|
  | Interest, commitment, ticking and LC fees for a period | Each position's share on each day of the period (days held), so a trade inside the period splits it between seller and buyer. Delayed compensation is separate |
  | Principal repayment, prepayment, PIK capitalization | Each position's share on the effective date |
  | Draw on a commitment | Each position's share of the unfunded commitment on the draw date |
  | Rate set, rollover | Each position's share of the new contract from its start |
  | One-off fees (amendment, consent, upfront) | Each position's share on the record date, or the agent's own list where the notice gives one |

- **Shares come from settled holdings,** as the agent's register has them: a trade not yet settled still belongs to the seller as far as the agent is concerned. Where a basis recognizes trades on trade date, what our books earned and what the agent paid differ by a receivable or payable between buyer and seller, not a break.
- **Exact to the cent.** Each level is rounded by largest remainder so it adds up exactly to the level above. Any residue goes to a position chosen by policy, and is shown.
- **Only the global event is processed.** Positional amounts are allocations the engine derives, never entered. A late trade, a corrected settlement date or a transfer re-allocates every global event it touches without anyone processing the notice again; on a locked day the change is a prior-day adjustment.
- **One interpreter.** Allocation is the cashflow engine's holding timeline (`cashflow-engine/positions.ts`), which already gives each position its share of claim flows. It gains the days-held method for period amounts, so projections and books allocate the same way.
- **Cash.** The agent pays one amount to each lender of record. Cash rec expects that one payment and matches it, and the engine splits it to books and positions by the same allocation. Where books under one lender of record keep separate bank accounts, the split posts due-to and due-from between them.

**Notices are reconciled, not trusted.** An agent's rate set, rollover, paydown or interest notice is read into one global event, compared with what the contract terms give, and then allocated. A difference larger than the materiality set for the book is a break with its cause, owner and next step. The process is in [section 11](#11-agent-notice-ingestion), and the screen a facility's contracts are worked on is [the global contract roll](#the-global-contract-roll).

## 5. Amortization: OID, discount, premium and fees

Every lot carries what is left to amortize on each basis: original issue and purchase discount, premium, deferred fees received and capitalized costs. Daily posting books each day's amortization.

| Method | How |
|---|---|
| **Effective interest (scientific, constant yield)** | Solve the yield at which the lot's expected cash flows are worth its carrying value at acquisition. Each accrual period, income = opening carrying value x the period's yield; amortization = income less stated interest; carrying value reaches face at maturity. Within a period, each day takes its day-count share |
| Straight line | What is left, spread evenly over the days to maturity |
| Straight line, accelerated on paydown | Straight line, plus the paid-down share of what is left at each paydown |
| To call | Premium amortized to the call date that gives the lowest yield, revisited as each call date passes |
| Tax constant yield (with the tax ledgers) | The jurisdiction's accrual periods and compounding, acquisition premium, bond premium and market discount elections, de minimis rules |
| None | Cash basis |

**The yield solve.**

- **Inputs.** The lot's carrying value at acquisition (price paid, plus capitalized costs, less fees received that policy treats as discount) and its expected cash flows: its share of the position's flows from the cashflow engine on the base scenario. The engine run it used is kept, so the solve can be repeated exactly.
- **Solver.** Newton's method with a bisection fallback, on the engine's own dates and day counts. The yield, the flows and the iterations are stored with the schedule and shown by right-click.
- **Floating rate.** Expected flows assume the current index holds, and the yield is solved again on each reset, going forward.
- **When expected flows change** (a paydown, a PIK election, an amendment that is not an extinguishment) the yield is solved again, prospectively or with a catch-up, by policy.
- **Delayed draws and revolvers.** Each draw lot has its own schedule; fees on the undrawn commitment amortize straight line over the commitment period by default.

A schedule that does not end at face on its maturity or call date fails its run.

## 6. Posting: accounts, rules and journals

**Our chart of accounts** is data: code, name, type (asset, liability, equity, income, expense), normal balance, parent for roll-up, and whether it is a **control account** that only a subledger may post to. This is the chart the platform's own books are kept on. The client's chart is mapped to it in section 9.

**Account roles.** Posting rules never name an account. They name a role: investment at cost, unrealized appreciation, interest receivable, interest income, PIK income, accretion income, deferred fee income, payable for investments purchased, receivable for investments sold, realized gain, FX gain, due to and from another book, cash, rounding, suspense. An **account map** says which account a role posts to for a basis, matched on book, instrument class, currency or strategy by `compliance.entity_matches_condition_set`.

**Posting rules** turn an engine amount (a lot relieved, a day's accrual, a day's amortization, a revaluation) into balanced lines: for an event type or cause and a basis, which roles are debited and credited by which amount. Rules are data, read by one interpreter, `accounting/posting.ts`.

**Journals.**

- An entry has a book, a basis, an accounting date (a day), its kind (engine, manual, prior-day adjustment, close), the events and run it came from, and a status: `COMPUTED`, `POSTED` or `REVERSED`. A prior-day adjustment also names the day it adjusts.
- A line has an account, a signed amount in local, book and reporting currency with the rate used, and dimensions: position, lot, security, issuer, contract, deal, counterparty, strategy, event and cause.
- **Every entry balances** in book currency, per basis, checked by the database at commit. Local currency balances per currency or carries an FX rounding line.
- **Each day posts the change** in each subledger balance by cause, so there are no reversing entries to chase.

**Trial balance and reports.** The trial balance is journal lines added up by account to a day. Account balances are stored at each locked day, so a trial balance reads a day's balances plus the open day's lines. The schedule of investments, roll-forwards and income reports are drawn by the report builder ([REPORT_BUILDER.md](REPORT_BUILDER.md)).

## 7. Valuation, FX and daily P&L

- **Daily marks.** Each day reads the latest `POSITION_MARK` or `SECURITY_PRICE` known for that day. Private loans are often marked less often than daily; the stale price policy carries the last mark forward and flags it once it is older than the stated age, so a day's P&L says which marks were stale.
- **Valuation by basis.** GAAP at fair value: unrealized = fair value - carrying value, per lot. GAAP at amortized cost: impairment by policy. Cash: none.
- **FX.** A lot keeps local and book amounts, at the rate on its trade date. Gains split into a price part and a currency part, realized and unrealized. Each day's income is translated at that day's rate, and receivables in another currency are revalued daily.
- **P&L by cause.** Every amount carries a cause: coupon income, PIK income, accretion, fee income, realized price, realized FX, unrealized price, unrealized FX, catch-up, prior-day adjustment.

**Daily P&L** for a book, a position or a lot, on a basis, is that day's journals by cause:

| Line | |
|---|---|
| Interest and fee income | from the day's accrual segments |
| Accretion and amortization | from the schedules |
| Realized gain, price and FX | from the day's reliefs |
| Unrealized change, price and FX | from the day's marks and rates |
| **Today's P&L** | |
| Prior-day adjustments | late events and corrections, each naming the day it belongs to |
| **Reported P&L for the day** | |

Two checks hold every day: the sum of daily P&L equals month-to-date and year-to-date; and daily P&L equals the change in market value plus accrued interest, less net cash invested, for every position.

## 8. Daily posting, day lock and month close

- **The open day.** Inside the open day the engine recomputes whenever an input changes, and the day's computed journals are replaced as a set. Nobody edits them.
- **Day lock.** Each book locks a day at a set time (after prices and notices are in, by a schedule) or when a person signs it off. Locking freezes the day's journals as posted, stores its balances, and makes it available to send to the client's ledger. Daily P&L reported for that day never changes after.
- **Late knowledge.** An event learned after its day is locked (a backdated trade, a late rate notice, a corrected mark) is computed as of its own date; the difference it makes to each locked day is booked in the open day as a prior-day adjustment naming the day it belongs to. The books as known now for any past day can always be shown beside the books as reported, from the bitemporal record.
- **Month close.** At month end, positions, contracts and cash are reconciled, and a person closes the month. It is certified (an `ACCOUNTING_CLOSE` row in `golden_master.certification_processes`, which is data), pinning every later read of it. A late item for a closed month is a prior-day adjustment in the open day, or the month is reopened above a materiality threshold, by policy.
- **Month close as built (2026-12-09).** A book's Close tab lists each ended month under **Month-end close** with its status: Open, In review, Closed or Reopened. `accounting_close_period` (migration `20270110100000_accounting_period_close.sql`) takes one step: SUBMIT for review, RETURN to the preparer with a reason, CLOSE, or REOPEN with a reason. Months close in order. CLOSE locks the month's days if they are not locked yet, then certifies the book for the month end under `ACCOUNTING_CLOSE_<BASIS>` (one process per basis, registered by a trigger on `accounting.bases`), with the figures read by the server from the month's own books (`closeFigures`). With maker-checker on for the client (`accounting.workflow_settings`, the switch the workflows use) a month is submitted first and the person who submitted it cannot close it. REOPEN withdraws the certification and leaves the days locked: the correction is a prior-day adjustment, and closing again certifies a new version at the new knowledge instant. The latest closed month reopens first. Every step is a row of `accounting.period_closes`, which is append-only. The day lock and the close refuse for the same reasons (`accounting.lock_refusal`). The months and the step open to the reader are `accounting/period-close.ts` (pure, tested), published in the Close tab as `monthEnd`; the database test is `scripts/db-tests/accounting-period-close.sql`. **All funds**, the heading over the funds in the Accounting tree, is the close board: each fund with its close status, the month it is closed through and the month to work on (`closeStanding` in `period-close.ts`, read from `accounting_books`, migration `20270110110000_accounting_close_board.sql`). Not built yet: a materiality threshold for reopening, a close checklist with an owner per task, and the NAV close status beside each fund (NAV close is certified on the Reconciliation surface).
- **As closed against as known now (2026-12-09).** Ledger > **Prior-period adjustments** lists each month corrected after the fact with its P&L as closed (the figure certified at the close), what was recorded against it after the close, and its P&L as known now; then the schedule by month corrected and month booked, and the entries. `accounting_prior_period_adjustments` (migration `20270110120000`) reads the live books' whole history; `accounting/prior-period.ts` (pure, tested) builds the story, published in the Ledger tab as `priorPeriod`. The full books as they were closed are read by setting Known to the close's knowledge instant.
- **Manual journals (2026-12-09).** Ledger > **Manual journals** books a journal by hand: a date, a description and lines of debits and credits on accounts that take postings (never a heading or a control account). It is a `MANUAL` event (`source_kind` `MANUAL_JOURNAL`, key `mj:<uuid>`) whose `detail.lines` carry account codes, so the engine posts it as written (`postManual`). With maker-checker on (`accounting.workflow_settings`) it is `PROPOSED` until a second person approves it (`accounting_decide_manual_journal`; the enterer cannot approve); a void is a new `CANCELLED` version with the reason (`accounting_void_manual_journal`). `accounting_manual_journals` lists them with who entered, approved, rejected or voided each. Migration `20270110130000_accounting_manual_journals`; story `manual-journals.ts`; DB test `scripts/db-tests/accounting-manual-journals.sql`.
- **Journals (2026-12-14).** Accounting > Journals posts by hand across every book: basis, currency, memo, documents, reversal days, drafts, templates, CSV files, recurring and spread journals, position adjustments to adjustable receivable control accounts, and maker-checker on every fund posting a person makes. See docs/JOURNALS.md.
- **Fund book, administrator-fed (2026-12-09).** Phases F0 and F1 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md), general ledger detail only. `accounting.accounts.fund_part` puts each account in a part of the fund's books; `accounting.fund_parts` says who keeps each part of a book (us, the administrator, off; investments always ours), set by `accounting_set_fund_book` and shown on Ledger > **Fund book**. `accounting_load_admin_entries` loads the administrator's journals by its own reference (the same journal again writes nothing; a changed one is a new version in `accounting.admin_entries`), refused whole while an account is unmapped (`accounting.admin_account_map`) or a journal does not balance. Lines on parts the administrator keeps post as a `MANUAL` event (`source_kind` `ADMIN_ENTRY`); lines on parts we keep do not post, and the entry's other side goes to the `ADMIN_CLEARING` role's account. When the administrator keeps cash, the book's `CASH` role maps to that clearing account, so our own events' cash clears against the administrator's and cash is counted once (no engine change: `fund-book.test.ts` runs it through `computeRun`). The NAV proof (`fundBookStory`) is our trial balance against the administrator's balances from `accounting_admin_book`: the difference sits only on accounts kept here and in clearing. Not built yet: trial-balance-only and capital activity files, position-level breaks into the Reconciliation break desk, the proof as known at an earlier time, and the part setting by date (the newest setting applies to every open day).
- **Structure and pickups (2026-12-10).** Section 3 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md), without consolidation. `accounting.holdings` records one entity's share of another and the holder's method (fair value, equity pickup, pass-through, cost), set by `accounting_set_holding`, which refuses a loop. `accounting_structure` reads what a book holds and who holds it, with each investee's net assets, owners' capital movement and result by account for the period from its own ledger. One interpreter, `fund-accounting/holdings.ts` (`pickup`), works out the lines; `postEntityPickup` works them out on the server and `accounting_post_pickup` books them as one `MANUAL` event (`source_kind` `PICKUP`, key `pickup:<investee>:<period end>`), only once the investee is locked through the period's end. Roles `AFFILIATE_INVESTMENT`, `EQUITY_IN_EARNINGS`, `AFFILIATE_UNREALIZED`, `AFFILIATE_CAPITAL` and their accounts are in the seed. Shown on Ledger > **Structure**. Not built yet: the holding as a `FUND_INTEREST` record with a class, pickups made by the investee's lock rather than a button, close order on the close board, outside investees from a statement, consolidation and eliminations, and the holder's own capital from cash events (it is taken as its share of the investee's capital movement). Fund > Structure opens with an ownership diagram (`fund-accounting/structure-diagram.ts`, read from the close order's walk of the family): every entity joined by holdings in rows, each holder above what it holds, the share on each line and the fund's own share of each entity below it through every level; it replaced the list of entities that hold the fund.
- **Owners' capital (2026-12-10).** Section 4 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md), capital classes only. `accounting.fund_classes` (fee rate or none, fee base, carry, tracked investments), `accounting.interests` (an owner in a class, with a side letter rate and excused investments) and `accounting.capital_events` (COMMITMENT, CALL, RECEIPT, DISTRIBUTION, PAYMENT, TRANSFER; versioned, cancelled with a reason) are the records; `fund-accounting/capital.ts` is the one interpreter of the owners' subledger (`ownersLedger`, `capitalStory`, `shareCapitalEvent`, `capitalEventRefusal`). Where the CAPITAL part is kept here an event also writes a `MANUAL` ledger event with `source_kind` `CAPITAL` (call: receivable and contributed capital; receipt: cash; distribution: payable; payment: cash); where the administrator keeps it, or it is off, the event is the owners' record only. The period's result and fee are shared with `allocate.ts` and shown, not yet stored. Classes and interests are accounting tables, not yet `FUND_CLASS` / `FUND_INTEREST` records. Screen: Ledger > Capital. Migration `20270110160000_accounting_capital`, seed block at the end of `accounting_standard.sql`. Not built: unit classes (subscriptions, redemptions, NAV per unit), investor closes and equalisation, stored allocations at close, capital account statements and call or distribution notices.
- **Investor closes (2026-12-10).** Section 6 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md). `fund-accounting/closes.ts` (`investorClose`) is the one interpreter: it resets every owner's called capital to its new share of commitments (later owners are called with purpose Rebalancing, earlier owners get a recallable return of capital), works out equalisation interest on the later owner's share of each earlier call for the days since, paid to earlier owners by what each is paid back or to the fund, and the management fee catch-up from the first close at the owner's own rate. It returns capital events; `accounting_post_investor_close` books them all or none, each carrying `detail.closeKey`. `EQUALISATION` is a new event kind (payers positive, receivers negative, adding to zero): a receivable and a payable through the fund, not income and not capital. The server works the close out again from the owners' records (`postInvestorClose`). Screen: Ledger > Capital, Record: Investor close. Migration `20270110170000_accounting_investor_close`. Not built: reallocating results from inception, buying in at NAV with a premium, re-sharing organisational costs, cancelling a whole close in one step.
- **Waterfall interpreter (2026-12-10).** Section 8 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md). `fund-accounting/waterfall.ts`: `runWaterfall` runs an amount through tiers that are data (CAPITAL, PREFERRED, CATCH_UP, SPLIT with an optional `upTo` for further hurdles), `preferredPosition` works out unreturned capital and the preferred return outstanding from dated flows (simple or compound; a distribution pays the preferred return first), and `carryAccrual` is a hypothetical liquidation at net assets less carry paid, with the clawback when paid exceeds earned. `nav-pack.ts` `waterfallTiers` now calls it, so there is one waterfall. Pure; no screen and no booking yet. Not built: deal by deal, loss carry-forward, per-class waterfalls, escrow, open-end performance fees.
- **The Fund tab (2026-12-10, Bill's decision).** A book has a ninth tab, Fund, with parts Capital, Structure and Fund book (`BOOK_FUND_PARTS`; URL `tab=fund&part=capital|structure|fundBook`), published as `fund` with `inUse`. They were parts of Ledger, which is back to five; a link to `tab=ledger&part=fundBook|structure|capital` opens Fund. The tab is shown only when the fund uses it (a part beyond the investment book and its cash is set, a holding exists either way, or a class or owner exists) or while it is open, so an investment-only book keeps eight tabs; Close has Set up the fund's books to open it the first time. Fees and carry will be its fourth part. Entries above that say Ledger > Fund book, Structure or Capital mean this tab.
- **Fees and carry (2026-12-10).** Sections 7 and 8 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md). `accounting.carry_terms` holds a fund's carry rate, preferred return (simple or compound) and catch-up share. `fund-accounting/fees.ts` (`feesAndCarryStory`) tells the period: the management fee by owner from `allocate.ts`, and the carry accrued from `waterfall.ts` as a liquidation of the paying owners' share of net assets before carry (taken by capital put in less taken out until allocations are stored). `accounting_post_fund_accrual` books a period's MANAGEMENT_FEE (the charge) or CARRY (the change in what is accrued, negative when it falls) as a `MANUAL` event with `source_kind` `FUND_ACCRUAL`, key `accrual:<kind>:<period end>`: expense and payable (5200/2300, 5400/2350), only where the FEES or CARRY part is kept here; the server works the amount out (`postFundAccrual`). Screen: Fund > Fees and carry. Migration `20270110180000_accounting_fees_and_carry` and a seed block. Not built: carry as a reallocation within net assets instead of an expense, fee step-downs and offsets, other fund expenses and their accruals, carry paid and escrow, per-class waterfalls, moving the NAV pack's fee recalculation onto these terms.
- **Capital accounts (2026-12-10).** Section 6 of [FUND_ACCOUNTING.md](FUND_ACCOUNTING.md). `accounting.owner_allocations` keeps a period's result on a basis as shared among the owners: lines by interest and class of income, append-only, in order with no gap, only once the book is locked through the period's end, and only when the lines add to the ledger's result (`accounting_keep_owner_allocation`; `accounting_cancel_owner_allocation` takes the newest back). Keeping books nothing. `fund-accounting/capital-accounts.ts` works the shares out (`allocateStretch`: the fee in the ledger to those who bear one in proportion to their terms, carry to the owners whose class pays it, every other account by capital weighted for days, where capital includes results kept so far) and tells each owner's account for the period and since inception (`capitalAccountsStory`), with the tie to net assets and a CSV statement. The server recomputes the lines (`keepOwnerAllocation`). Screen: Fund > Capital accounts (`part=capitalAccounts`, `owner=<interest>`). Migration `20270110190000_accounting_owner_allocations`. Not built: keeping the allocation as a step of the month-end close, the paying owners' share of net assets for carry read from these accounts (Fees and carry still takes it by net contributed capital), statements as PDF and sent to owners, unrealised and realised split and tax allocations.
- **Call and distribution notices (2026-12-10).** `capitalStory` gives each live call or distribution a `notice`: per owner, its amount, commitment, unfunded commitment before and after, and called or distributed to date. `fund-accounting/notices.ts` prints them a page per owner (`capitalNoticeHtml`) or as CSV (`capitalNoticeCsv`); Fund > Capital, Capital events, Notices. No migration. Not built: wire instructions and letterhead, sending notices to owners, a stored record that a notice went out.
- **Unit classes (2026-12-10).** A class with `measure` UNITS has owners who hold units. A CALL or DISTRIBUTION may carry `detail.unitPrice` and `detail.units` (`{ interest: units }`, six decimals): the server works the units out as amount / price (`unitsDealt`), `ownersLedger` issues them on a call, cancels them on a distribution and moves them on a transfer, and `capitalEventRefusal` refuses a subscription with no price, units for a capital class and a redemption past the holding. `capitalAccountsStory.unitClasses` gives units outstanding, net assets and the value of a unit. Screen: Fund > Capital, Record: Subscription for units, Redemption of units, and Class has Ownership measured by. No migration: units ride in the event's detail, so the database does not check them itself. Not built: series and equalisation by series, performance fees with a high-water mark per unit holder, dealing-day calendars and cut-offs, units stored as a column and checked in SQL, an allocation key by units within a class.
- **Close order (2026-12-10).** `accounting_close_order(book, basis, to)` reads every entity joined to a book by holdings in force, any number of levels up or down, with each one's lock and each holding's pickup for that period end (read-only; names come through the shared record readers). `fund-accounting/close-order.ts` (`closeOrderStory`) puts the entities held before their holders and says what each waits on: lock an investee, or book its pickup (none for a holding at cost or an entity not kept here). Screen: Fund > Close order (`part=closeOrder`), each entity linking to its Close tab. Migration `20270110200000_accounting_close_order`. Book the pickups that are ready (`postReadyPickups`) books every pickup in the family whose investee is locked and whose holder has not picked it up, each worked out as `postEntityPickup` does, and reports the ones refused. Not built: locking from this list, pickups booked with no step from a person when an investee locks, the month-end close refusing a holder whose investees are open, consolidation.
- **Fund book from a trial balance (2026-12-10).** An administrator that sends no ledger detail is loaded from its trial balance. `parseAdminTrialBalanceCsv` reads balances by account (it must add to zero) and `trialBalanceJournal` turns them into one journal, reference `TB <day>`: each account's balance less what is loaded for it to that day, with accounts loaded before and absent from the file reversed. `accounting_admin_balances(book, to, excluding_ref)` reads what is loaded by administrator account, leaving the day's own journal out so the same day can be loaded again. The journal then goes through the ordinary load (`accounting_load_admin_entries`): mapping, posting and the NAV proof are unchanged. Refused when journals are already loaded after the day. Screen: Fund > Fund book, The file is: A trial balance. Migration `20270110210000_accounting_admin_balances` (one read-only function). Not built: capital activity files into capital events, mixing ledger detail and trial balances on one fund out of date order, Excel files.
- **A holder's month waits for what it holds (2026-12-10).** `closeAccountingPeriod` refuses SUBMIT and CLOSE while `holderCloseRefusal` (in `fund-accounting/close-order.ts`, over the same `closeOrderStory` the Close order part draws) finds an entity the book holds that is kept here and not locked through the month end, or a pickup not booked. A note on the step lets the month go ahead and is kept with the step as the reason. Entities kept elsewhere and holdings at cost never hold a month back. No migration.
- **Report readers over the ledger (2026-12-10).** A report query can name a reader (`reader: "accounting.trialBalance"` and the others in `accounting/report-readers.ts`): the bind step loads the subject's book once for each basis and period and hands the report the rows the Accounting tabs draw, from the same tab builder, so a report or an Excel pack is never a second calculation. Formulas, the designer's field list and the report's published story know a reader's fields. Not done: a picker for readers in the visual designer (a reader query is added in the definition or by the assistant), a shipped template that uses them, and reading as known at a past Known (a reader reads the live books).
- **Tree by strategy and family (2026-12-10).** The Accounting tree lists funds under their strategy (the fund record's FUND_STRATEGY on the day read, through the shared value reader), and keeps a master with its feeders and blockers together: `accounting_book_holdings()` returns the holdings in force between books the reader can see, and `accounting/book-tree.ts` (`bookTree`) groups funds joined by holdings into a family headed by the fund most of the others are joined to, placed under the head's strategy, each other member indented under the fund it is joined to. With no strategy set on any fund the tree is one list as before. The Funds tab publishes each fund's strategy, family and place in it from the same grouping. Each fund is one line in the tree: its name, and a lock icon when its books are locked through the As Of date (Bill, Dec 10); how it is joined, its lock day and flags are in the name's hover text, and coverage is on its Overview.
- **Consolidated view (2026-12-10).** Fund > Consolidated shows a fund and the entities it controls as one set of figures, and books nothing (Bill's choice over a consolidation book with journals). `accounting_consolidation(book, basis, from, to)` reads the book and every entity under it through holdings in force with each one's balances by account and what each holder's pickups booked by account; names come through the shared record reader. `fund-accounting/consolidation.ts` (`consolidationStory`) is the one interpreter: an entity is added in when a member holds more than half of it and its books are kept here; the holder's booked pickup lines are the eliminations (the carrying amount and the pickup income); the part of each entity the fund does not own through every level is shown as belonging to outside owners; and the fund's owners' part is tied to the fund's own net assets. Not done: capital paid between entities is not matched and eliminated line by line (it leaves through the carrying amount), and a pickup booked but not yet posted by a run is flagged rather than eliminated.
- **Capital activity files (2026-12-10).** An administrator's capital activity is loaded under Fund > Capital, Record: Capital activity file. `fund-accounting/capital-activity.ts` is pure: `parseCapitalActivityCsv` reads rows of date, owner, type and amount, and `capitalActivityEvents` makes one capital event for each kind on each day with a line per owner (owner matched by interest code, or by name where one interest has it). A contribution is a CALL and its RECEIPT; a distribution with no word of being declared is a DISTRIBUTION and its PAYMENT. Events are recorded oldest first through `postCapitalEvent`, so the server checks each like a typed one, and stop at the first refusal. The key is `file:<kind>:<day>`, so the same file again replaces its events; a second file with the same kind on the same day replaces the first file's event for that day. No migration.
- **Statements (2026-12-09).** A book's **Statements** tab lays out the statement of assets and liabilities, the statement of operations, the statement of changes in net assets and the schedule of investments for the period, from the trial balance and the portfolio the other tabs draw (`accounting/statements.ts`, pure, tested), and says whether the period is closed, locked or open. Each downloads as CSV (`statementCsv`). They are the investment book's statements until the fund book carries fees, expenses and capital. Not built: Excel and PDF packs, financial highlights, a cash flow statement, SOI columns for industry, rate and maturity, and report builder readers over the ledger.
- **NAV statement (2026-12-11).** The Statements tab's fifth sub-tab (`part=navStatement`) is the fund's full NAV statement, the same one the Reconciliation page's NAV statement tab draws: `loadFundRec` for the close period the As Of falls in, cut to its statements by `accounting/nav-statement.ts` (pure, tested). Each line shows the administrator's figure, ours, the variance, the prior period's figure and the change, and right-click opens each figure's sources. The page reads it apart from the book (`accountingNavStatement`) so the book shows first; `read_surface` reads both together. It is published inside the Statements tab as `navStatement`.
- **Superseded runs.** Each recompute of an open day produces a new set of computed journals, which replaces the previous set; the replaced sets are superseded runs. Once the day locks, only the locked set matters. We keep the locked set and, for each earlier recompute that day, a log line (when, what triggered it, the input hash, the change in totals), and drop the superseded lines themselves. That is enough to explain how the day's figures moved before the lock without storing every draft.
- **The close as a workflow.** A "Daily accounting" template locks each day: cutoff, notices and cash in, recompute, check, lock, send to the ledger. A "Month-end accounting close" template adds the reconciliations, a review in which an agent explains each break and large movement by cause, the trial balance against the client's ledger, and sign-off.

## 9. The general ledger feed

A client may keep its own general ledger. The platform keeps the subledger in full detail, maps it onto the client's books, and sends them journal batches.

**What is mapped.**

| Ours | Theirs | How |
|---|---|---|
| Account (or account role) | Their account | Mapping rows matched on account, basis, book, instrument class, currency or any other dimension |
| Book | Their legal entity or company segment | From the book's identifier in their system |
| Dimensions (strategy, issuer, deal, position, contract) | Their segments: cost centre, product, project, intercompany | Mapping rows per segment; a segment can also take a record's identifier in their system |
| Event type and cause | Their transaction code, journal source and category | Mapping rows; a description template builds each line's text |
| Currency | Their currency code | Mapping rows where codes differ |

- Their chart of accounts and segment values are loaded into the platform for each external ledger, so a mapping can only point at an account that exists there.
- Mappings are data with a valid-from date, so a change of mapping applies from a date and never alters a batch already sent.
- A line that maps to nothing goes to a mapping queue and holds back the batch. An agent can propose a mapping from names and past mappings; a person approves.

**Summarizing.** Each external ledger sets its grain: every line, or summed by account, segments and day, optionally by cause. Our detail stays here; right-click on a figure in their trial balance, loaded back, opens our lines behind it.

**Batches.**

1. When a day locks, a batch is built from its posted journals through the mappings.
2. It is checked: every line mapped, the batch balanced for each of their entities and currencies after mapping, nothing in it already sent.
3. A person approves it, or a client lets a clean batch go without approval.
4. It is delivered as a file in the layout their ledger imports (a saved template of columns and formats) or through their API, by a Call a connection step.
5. Their acknowledgement or rejection is recorded against the batch. A rejected batch is fixed and sent again as a new batch.

A batch is never changed once sent. A correction goes in a later batch: the prior-day adjustments, or a reversal and repost. Each batch has a key their ledger can use to refuse a duplicate.

**Reconciled back.** Their trial balance, for the accounts we feed, is loaded on a schedule and compared with our mapped trial balance, account by account. A difference is a break, with the batches behind it.

**As built (2026-12-10): files only.** Ledger > **GL feed** (`part=glFeed`). Migration `20270110240000_accounting_gl_feed`: `accounting.external_ledgers` (a code, a name and a grain: every line, or summed by account and day), `accounting.external_accounts` (their chart, loaded from a file), `accounting.gl_book_entities` (a book's entity code in a ledger), `accounting.gl_mappings` (append-only, our account to theirs from a day on, for one book or every book of the client) and `accounting.gl_batches`. `accounting_gl_feed(book, basis)` reads each ledger with the locked journal lines not yet in a batch by account and whether each maps; `accounting_build_gl_batch` builds a batch from the day after the last one through a locked day, refusing a line with no mapping, an account not in their chart where one is loaded, or a batch that does not add to zero; `accounting_mark_gl_batch` records sent, acknowledged or rejected, and only the latest batch that stands can be rejected, after which its days wait again. One interpreter, `accounting/gl-feed.ts` (`glFeedStory`, `glBatchCsv`), tells the tab and writes the file: one row a line, debit and credit columns, the batch key on every row. Not built: a batch built by the lock itself (a person chooses Build), delivery through their API, their trial balance loaded back and reconciled, mappings on segments, dimensions, event types or currencies (account only), balancing by each of their entities and currencies (one entity and the book's currency a batch), an approval step before sending, saved file layouts, mappings proposed by an agent, and bringing books in.

**Bringing books in.** The same mappings work in reverse for the move onto the platform: opening lots, contracts, unamortized balances and accrued interest loaded from the client's current system as of a conversion date, mapped from their codes to ours, then reconciled against that system's own figures before the books here take over.

## 10. Life-cycle workflows

Each follows the workflow rule: **an agent proposes, a person approves, a fixed step applies** ([WORKFLOWS.md](WORKFLOWS.md)). The agent reads notices and agreements and proposes events; it never posts. Before approval the proposed events run in a provisional scope, so the reviewer sees the journals, P&L and balances they would produce on each basis.

### Trades and settlement

- A deal reaching Closing or Funded emits trade events from its booked allocation, for books kept here.
- Trade files and confirmations load as trade events; assignment agreements are read by an agent.
- Between trade and settle date: payable or receivable for the trade, and trade-date or settle-date recognition by policy. A late loan settlement accrues delayed compensation.

### Contract rollovers and rate sets

- A rollover or rate set notice is read into a proposed global event (section 11).
- The engine compares it with the contract terms (index fixing, spread, floor, period dates, global interest due) and raises a break where they differ, then previews its allocation to our positions.
- On approval the old contract ends and the new one starts for the facility, each position's share of it follows by allocation, and accrual segments change from the effective date.

### Calls and redemptions

1. A call notice is read into a proposed call event: date, price, full or partial. It is checked against the security's `CALL_SCHEDULE`, including the make-whole amount (`CALL_MAKE_WHOLE_BENCHMARK`, `CALL_MAKE_WHOLE_SPREAD_BPS`) and notice period.
2. On the redemption date the call relieves lots pro rata at the call price.
3. What is left to amortize accelerates; the premium is income or a realized gain by policy.
4. The cash is expected in cash rec, and a shortfall is a break.

A premium amortized to a call date that is not exercised is re-amortized to the next call or to maturity.

### Refinancings and modifications

A refinancing, repricing, amend and extend, or exchange is either a continuation of the old loan or a new one, and the answer can differ by basis.

1. **Detect.** A new credit agreement or amendment arrives, a deal is marked as a refinancing, or the old loan is paid off and a new one funded on the same day for the same borrower.
2. **Draft.** An agent sets out the old and new terms, the fees, and whether cash moved or the position rolled without cash (a cashless roll).
3. **Test, by basis.** GAAP for a lender: a new loan if its terms are at least as favourable to the lender as for comparable borrowers and the change is more than minor, judged by whether the present value of the cash flows changes by at least ten percent. Tax ledgers apply their jurisdiction's test when they arrive. The tests run on the cashflow engine's flows for both sets of terms, and their working is shown.
4. **Approve.** A person accepts the classification for each basis, or changes it with a reason.
5. **Post.** Extinguishment: old lots relieved at the proceeds (or at fair value in a cashless roll), gain or loss realized, what was left to amortize recognized, new lots opened at the new issue price. Modification: the lots continue, new fees net into carrying value, and the yield is solved again from now on. A cashless roll posts both legs with no bank movement, and cash rec expects none.

### Cross-fund transfers

A position can move from one book to another: a cross trade, a warehouse book passing a loan to the book it was bought for, or an in-kind move between affiliated entities.

- **One transfer, two sides, posted together.** A transfer out and a transfer in share one transfer id and post in one transaction, with due-to and due-from roles between the books.
- **Price by basis.** On GAAP a transfer is normally at fair value: the sender realizes, the receiver opens new lots. On Cash, at the price paid. When the tax ledgers arrive, a jurisdiction can carry lots over with their basis and holding period.
- **Accrued interest and carrying cost** move with the position, and a warehouse transfer can carry an agreed financing charge.
- **Checked first.** The receiving book's compliance is scored on the transfer as a pro forma buy (`compliance.materialize_proforma_legs`, then `compliance.evaluate_rule`), and a rule can require an independent current market price where the book's regulation says so. Approval goes through the workflow's review routing, which keeps the person who started it apart from the approvers.

### Non-accrual, credit events and restructurings

- **Non-accrual on.** Accrued and unpaid interest is reversed or kept by policy, accrual and amortization stop, and cash received is applied to cost or to income by policy. **Off:** accrual resumes, with any catch-up by policy.
- **Write-down, write-off and recovery** move cost or carrying value, with their cause.
- **Debt for equity and other restructurings** relieve the debt lots and open equity lots at fair value. A warrant received with a loan (`TRANCHE_WARRANT_COVERAGE_PCT`) splits the price paid between loan and warrant by relative fair value, which creates discount on the loan.

## 11. Agent notice ingestion

Agent notices drive most of a loan book's activity: rate sets, rollovers, borrowings, paydowns, interest and fee payments, PIK, amendments, consents and assignments. They come from many agents, each in its own layout, and each states what happened at the global level: to the whole facility or contract, for all lenders. The process reads a notice, ties it to its facility and contract, checks it against the terms, records it as one global event, and allocates that event down to lenders of record, books, positions and lots (section 4, From global to positional).

What is built so far, and how it follows this design, is in [AGENT_NOTICES.md](AGENT_NOTICES.md): Accounting > Agent notices reads, matches, checks and stages notices and drafts them into the existing workflows.

| Step | What happens | Built on |
|---|---|---|
| 1. Arrive | By an email connection kept for notices, an SFTP or portal connection, or uploaded by a person | Inbound email and feeds ([FEEDS.md](FEEDS.md)): sender checks, DKIM, file checks, scanning. Only attachments are taken; an email's body is never read for data |
| 2. Store | Each file is held once by its content, as an `AGENT_NOTICE` document linked to its facility | The document pipeline ([DOCUMENTS.md](DOCUMENTS.md)), with the outside reader for scans |
| 3. Read | The notice's kind and its global fields: agent, borrower, facility and its identifiers, contract reference, effective date, interest period, index and fixing, spread, all-in rate, global balances and amounts, payment date. Where the notice is addressed to a lender, also the lender's name and its stated share. Every field keeps its box on the page | A layout-agnostic notice reader beside the financial package reader, which already reads any layout and keeps each figure's box ([FINANCIAL_PACKAGES.md](FINANCIAL_PACKAGES.md)) |
| 4. Resolve | The facility by identifier, alias or name; the contract by reference or period dates; the addressee, where there is one, to our lender of record. A match the reader is not sure of is provisional and asked once | Entity matching and provisional scopes ([MATCHING.md](MATCHING.md), [PROVISIONAL_RECORDS.md](PROVISIONAL_RECORDS.md)) |
| 5. Pair | The engine already expects this notice for the facility (a roll date, a rate set, a payment due; section 12), and the notice is paired with that global expectation | `accounting.expectations` |
| 6. Compare, globally | The rate against the fixing and the contract (floor, spread, rounding); the period dates; global interest against global balance x rate x days; global balances against the facility's global roll-forward | The cashflow engine's accrual maths |
| 7. Propose | One global event (or a set, for a notice that rolls, pays down and pays interest at once), with each difference and its cause | Workflow "Agent notice processing", one run per notice, started by the feed event |
| 8. Preview the allocation | The engine allocates the proposed global event to lenders of record, books, positions and lots, in a provisional scope, and compares each of our lenders' totals with the share the notice states | The holding timeline, provisional scopes |
| 9. Approve | Within tolerance at both levels, a person approves, or the agent's earned autonomy approves a kind of notice it has a record on. Otherwise a person reviews the notice beside the global proposal and its allocation | Workflow review and autonomy |
| 10. Apply | The global event posts and the engine allocates it for real. Each lender of record's payment becomes one expected receipt in cash rec on its date | Fixed step |

- **Repeated and revised notices.** The same notice again changes nothing. A revised notice supersedes the events it changed, as new versions; a cancellation withdraws them.
- **Missing notices.** An expectation with no notice a set number of business days before it falls due is an outstanding activity.
- **Payment instructions are never taken from a notice.** A notice whose wire details differ from those on file is flagged, and nothing changes. Changing payment instructions is its own approved change, outside this process.
- **A difference at the lender level.** When the global figures tie but a lender's stated share does not match our allocation, the cause is nearly always holdings: a trade the agent has settled and we have not, or the reverse, or a lender-of-record link that is wrong. The break names the positions and trades whose shares differ, not just the amount.
- **The review screen.** The notice page on the left with every field it read outlined; on the right the global proposal, the expectation and each difference, and under it the allocation: each lender of record against its stated share, then books, positions and lots. Selecting a figure on one side highlights its pair on the other. The keyboard moves between notices, and notices within tolerance can be approved together.
- **Measured.** Notices received, read without correction, approved by autonomy, time from arrival to posting, and differences by agent, on the Notices tab and in the agent's track record.

## 12. Expectations and outstanding activities

**Expectations.** From contract terms, schedules and events the engine writes what it expects to happen, and by when: a rate set and rollover at each contract end, interest and fees on each payment date, scheduled principal, a draw on its date, a trade's settlement, a call on its redemption date, a mark for each position at each period end. A notice, an event or a cash match meets an expectation. Expectations are recomputed with the books, so a rollover that moves a date moves what is expected.

**Outstanding activities** are what is unmet, unapproved or unreconciled. Each kind is data (`accounting.activity_kinds`): what finds it, who owns it, how soon it is due, how serious it is, and whether it blocks the day lock.

| Area | Activities |
|---|---|
| Trades | Unsettled past expected settlement (delayed compensation accruing); unconfirmed; not allocated to a book |
| Fundings | Draws due; draws with no notice; commitments about to expire |
| Contracts | Rolls and rate sets due with no notice; notices received and not processed; notices in review |
| Payments | Interest, fees and principal due and not received, aged; cash received and not matched; cash matched with a difference |
| Life cycle | Calls pending; amendments and refinancings in progress; consents with a deadline |
| Valuation | Positions with no mark, or a mark older than policy allows |
| Credit | Positions past due beyond the non-accrual threshold and still accruing |
| Reconciliation | Breaks against the agent, the administrator, the custodian or the client's ledger |
| Ledger feed | Lines with no mapping; batches not acknowledged, or rejected |
| Close | Days that cannot lock, and why; month-end checklist items |

- Each activity names its record, amount, due date and age, owner, status and next step, and links to the screen that clears it.
- Activities are counted in the one place tasks are counted (`workflow-tasks.ts` gains an activity kind), so they appear in the top bar, the inbox and the sidebar beside workflow decisions, each once.
- An activity that blocks the day lock is cleared, or accepted with a reason, before the day locks.
- Each tree item on the Accounting page shows its count of open activities.

## 13. A position's balance sheet: assets against liabilities

A position's Balance sheet tab shows everything it holds and owes, on every basis, against every outside source, on one screen.

**Rows: what the position holds and what it owes.**

| Group | Rows |
|---|---|
| Assets | Funded par; cost; unamortized discount and premium; deferred fees; carrying value; unrealized gain; fair value; interest and fees receivable; PIK; receivable for a sale not settled |
| Liabilities and obligations | Unfunded commitment; payable for a purchase not settled; deferred fee income; delayed compensation payable; amounts due to a participant |
| Financing against it | A participation or senior note sold out of it; back-leverage; an advance from a credit facility it is pledged to (`POSITION_PLEDGED_FACILITY`, `POSITION_ADVANCE_RATE`) |
| Net | Net carrying value; net exposure after financing; net cash still to come |

The financing rows come from the cashflow engine's claims: a claim the holder owes is a negative holding, so the net is the residual with no special case ([CASHFLOW_ENGINE.md](CASHFLOW_ENGINE.md), Distribution rules).

**Columns: each view of the same position.**

| Column | Source |
|---|---|
| GAAP, Cash (later each tax ledger) | Our books |
| Agent | Our share of the global contract roll-forward, from notices |
| Administrator or custodian | Their figures for this position, where they report it |
| Client's ledger | Their balances on this position's mapped accounts and segments |
| Difference | Against the primary basis, coloured by tolerance |

Choosing two dates turns it into a roll: opening, movements by cause, closing. Every cell answers right-click: one of our figures opens its journal lines, a source's figure opens that value and its file, a difference opens both. For a reporting-only position the tab shows the sources' columns alone, side by side.

## 14. Acting as agent: agented facilities

Some clients are the named administrative agent on facilities, and administer them for lenders whose positions they do not own. The same design runs in the other direction: as a lender, global events arrive in a notice and are allocated to our positions; as the agent, we create the global events, allocate them to every lender on the register, and generate the notices.

```
Borrower request, market fixing, schedule            (what the agent acts on)
        |
Global event          created by the agency desk; this platform is the facility's record
        |  the same allocation interpreter
        v
Lender register       every lender, ours and third parties, by settled holdings
        |
        +--> a notice to each lender, and to the borrower
        +--> a bill to the borrower, collections, distributions to lenders
        +--> our own lender positions, if we also lend: allocated straight from the
             global event, with no notice to read
```

### What changes when we are the agent

- **The facility's role is data.** Each facility records our roles on it, with dates: lender, administrative agent, or both (and later collateral or paying agent). A facility we only lend on works as sections 4 and 11 describe. A facility we agent is kept here as the facility's own record.
- **Agency is its own switch.** It is a tool a tenant admin switches on for a client, apart from Accounting, so a client can use either, both or neither. A client without it sees nothing of it.
- **Agented positions are not our investments.** Third-party lenders' holdings are kept on the **lender register** (`accounting.register_entries`: lender, facility, settled face, from and to, from the assignment that made it), not as `POSITION` records, so they never reach our books, compliance, capacity or exposure. Lenders are records of their own (`LENDER`), with their contacts, notice preferences, tax forms and payment instructions.
- **When we are agent and lender,** our own lender entity sits on the register like any other lender, and the register entry must equal the sum of our positions through that lender of record. Our positions take their share straight from the global event the agency desk created; the notice we send to ourselves is not read back in.

### The agency ledger

The agent does not own the loan; it holds cash in trust and passes it through. The agency ledger for a facility is a book of its own kind (an agency book) on the same engine:

| Balance | |
|---|---|
| Due from the borrower | Interest, fees and principal billed and not received |
| Agency clearing cash | Received from the borrower or lenders and not yet paid on |
| Due to lenders | Collected and not yet distributed, by lender |
| Due from lenders | Fundings called and not yet received, by lender |
| Unclaimed and returned | Payments a lender's bank returned |
| Our agency fees | Earned by us: posted to the client's own book as fee income, not to the facility |

Collected and distributed must net to nothing. Clearing cash still held at the end of a day is an outstanding activity naming what it waits on.

### Agency workflows

Each follows the workflow rule: an agent proposes, a person approves, a fixed step applies. Every one ends in notices built from the same global event and allocation.

| Workflow | Steps |
|---|---|
| Borrowing | Borrowing request from the borrower read or entered; checked against availability, conditions, minimum amounts and notice period; funding notices to lenders with each one's share; lender fundings expected and matched in cash rec; the borrower funded; posted |
| Interest election and rate set | Election (continuation or conversion) from the borrower; the fixing taken from market data on the fixing date; the rate set by the contract (floor, spread, rounding); rate set notices to borrower and lenders |
| Billing and distribution | A bill to the borrower a set number of days before each payment date; payment matched in cash rec; distributed to lenders by days held over the period, so assignments inside it split the payment; remittance advice to each lender |
| Principal | Scheduled amortization, voluntary and mandatory prepayments: notice in, applied pro rata, notices and distributions out |
| Fees | Commitment, LC, ticking and our agency fee billed and distributed; our agency fee kept |
| Assignments | An assignment agreement and the agent's consent; the register updated from the settlement date; the assignment fee charged; both lenders notified |
| Amendments and consents | A request sent to lenders; votes recorded; required lenders and other thresholds counted from the register on the record date; the outcome notified |
| Default and enforcement | Payments applied by the credit agreement's waterfall (the cashflow engine's distribution rules); defaulting lenders' shares held back |

The same allocation and rounding rules apply as for a lender (section 4), with one addition: an agent's rounding residue goes to a party the agency policy names (usually the agent), so each lender's figure is the one on its notice.

### Generating notices

- **Templates.** Each notice kind (funding, rate set, interest, billing, remittance, prepayment, assignment, consent) is a report template on the global event ([REPORT_BUILDER.md](REPORT_BUILDER.md)). It binds the event's global figures and the recipient's allocation, renders a PDF, and keeps every figure's source, so right-click on a figure in a sent notice opens the event and allocation behind it. A client designs its own templates and wording; nothing is hard-coded per agent desk.
- **One run per event, one notice per recipient.** A rollover on a facility with 120 lenders makes one global notice and 120 lender notices in one batch, each run kept exactly as produced.
- **Preview and approve.** The batch is previewed (any notice opened, figures checked against the register and the bill), approved by someone other than its preparer, and only then sent.
- **Delivery.** By each lender's preferences: email to its servicing contacts (the Send a message step, which gains attachments), a lender portal (the existing outside portal, `apps/web/app/portal`), or a file to a connection. Every send is logged per recipient, with delivery status, and a failure is an outstanding activity.
- **Corrections.** A wrong notice is never edited. A corrected notice is a new version that names the one it replaces, sent to the same recipients.
- **Payments are not sent by the platform.** Distributions and borrower fundings produce a payment instruction batch for the client's bank or treasury system, tracked as `PAYMENT` records as the Operations hub tracks them. Lender payment instructions are restricted values, changed only by their own approved process with a call-back check, never from a notice or an email.

### Agency outstanding activities

Added to section 12's list: borrower requests not processed; rates to set; bills not sent or not paid; lender fundings not received; distributions not instructed; notices not delivered; assignments awaiting consent or settlement; consents awaiting votes; agency clearing cash not distributed.

### Later

Withholding tax on payments to lenders (the agent as withholding agent, lenders' tax forms and year-end reporting) arrives with the tax ledgers. Collateral agency and escrow are not in this plan.

## 15. Storage

Events, lots, segments, schedules and journals are not kept in the attribute ledger. Summary figures are.

**Why not the ledger.** The same reasons as projected cashflows ([CASHFLOW_ENGINE.md](CASHFLOW_ENGINE.md), Storage), and one more: books need guarantees the ledger cannot enforce (an entry balances, a locked day does not change, both legs of a transfer post together). Every ledger write also runs golden-record resolution, data quality and recalculation, none of which mean anything for a journal line.

New schema `accounting`, partitioned by client the way golden values are (`20261128110000_partition_values_by_client.sql`), with journal lines also by month:

| Table | One row per | Holds |
|---|---|---|
| `bases` | Basis | Code, label, kind, the basis it derives from |
| `policies` | Policy setting | Basis, key, value, conditions, valid from |
| `event_types` | Event type | Payload schema, posting rules, invalidated stages |
| `events` | Event version | Type, level (global or position), facility, contract, or book and position, effective and settle dates, payload, natural key, status, source, supersedes, recorded and superseded instants |
| `allocations` | Global event's amount at one level for one holder | Run, global event, level (lender of record, book, position, lot), holder, share or days held, amount, rounding residue |
| `lots` | Lot | Position, opening event, trade and settle dates, original face and cost, currency, parent lot |
| `lot_reliefs` | Relief of a lot on a basis | Closing event, face, cost, proceeds, gain by cause, holding term |
| `lot_balances` | Lot, basis, month end or event | Face, cost, carrying, unamortized amounts, accrued, PIK, unrealized |
| `contract_balances` | Contract, global or position share, locked day | The roll-forward lines in section 4 |
| `accrual_segments` | Segment | Contract or lot share, basis, type, start, end, balance, rate, day count, drivers |
| `amortization_runs`, `amortization_rows` | Schedule; each period in it | Method, yield, solver result, engine run used, input hash |
| `accounts`, `account_roles`, `account_map` | Account; role; mapping row | Our chart and how roles reach it |
| `posting_rules` | Rule line | Event type or cause, basis, role, side, amount |
| `days`, `periods` | Book, basis, day; month | Open or locked, lock time and who; month close certification |
| `journal_entries`, `journal_lines` | Entry; line | As in section 6 |
| `account_balances` | Account, book, basis, locked day | Closing balance |
| `recompute_log` | Recompute of an open day | When, trigger, input hash, change in totals |
| `coverage` | Coverage row | Book, conditions, basis, mode, from and to dates |
| `notices` | Notice read | Document, kind, fields with their page boxes, resolved facility, contract and book, status, events proposed |
| `expectations` | Thing expected | Kind, facility, contract or position, due date, amount, what met it |
| `facility_roles` | Our role on a facility | Facility, role (lender, administrative agent), from and to |
| `register_entries` | A lender's holding on an agented facility | Lender, facility, settled face and commitment, from and to, the assignment behind it |
| `outgoing_notices` | Notice generated, per recipient and version | Global event, notice kind, recipient, report run, version and the one it replaces, approval, delivery route and status |
| `activity_kinds` | Kind of outstanding activity | What finds it, owner role, due rule, severity, whether it blocks the day lock |
| `external_ledgers`, `external_accounts`, `external_segments` | Client ledger; their account; their segment value | What can be mapped to |
| `gl_mappings` | Mapping row | Our account, role, dimension or cause, conditions, their account or segment value or transaction code, valid from |
| `gl_batches`, `gl_batch_lines` | Batch sent; line | Ledger, day range, grain, key, status, acknowledgement |
| `runs`, `dependencies`, `invalidations` | Engine run; input it read; pending work | As in the cashflow engine |

All tables are reached through functions. Events, posted journals, locked days and sent batches are append-only: a trigger refuses changes and deletes, as for certifications, and a correction is a reversal or a new version.

**Summary figures in the ledger.** The primary basis writes each position's cost, amortized cost, accrued interest, unamortized discount, realized and unrealized gain and funded par back as DERIVED attributes through `write_derived_slices` at each day lock, so compliance, capacity, the position page and the assistant read them as any other value. Which attribute a figure goes to is an attribute setting (`metadata.accounting_measure`, naming the measure and the basis), not code.

**Volume.** A client with 3,000 positions and 6,000 lots, posting GAAP daily at the position and cause grain, writes about 6 to 7 million journal lines a year (about six lines per position per day: accrual, amortization and unrealized change, plus FX for positions in another currency, plus event entries). Lot grain roughly doubles that. Cash posts only on cash events and adds little. Monthly partitions keep a day's P&L to one partition, and stored daily balances keep a trial balance from reading every line ever posted.

## 16. Recompute

- **Stages**, each with its own invalidation, as the cashflow engine has, and only for covered positions:
  1. Lots and reliefs: on an event.
  2. Contracts, accrual segments and expectations: on an event, a contract term or a fixing.
  3. Amortization: on a lot opening, a change in expected flows, a reset, a policy change.
  4. Valuation: on a price, a mark or an FX rate.
  5. Posting: on any of the above for the open day, or a change to the account map or posting rules.
  6. Activities: on any of the above, a notice, a cash match or a break.
- **Dependencies are recorded while computing,** so a SOFR fixing reruns only the lots whose segments read it.
- **Writes only enqueue; the worker computes.** Job `accounting.process` drains `accounting.invalidations`; `accounting.day_lock` locks days on each book's schedule and builds the ledger batches; `accounting.month_close` runs the month-end steps. Lots, accruals, amortization and posting are TypeScript in the worker beside the cashflow engine. Postgres holds events, results and the queue, enforces the invariants and adds up balances.
- **Deterministic.** The same inputs give the same journals and the same hash; a rerun with an unchanged hash writes nothing.
- **Any other date.** A day in the past reads its locked journals. The books as known at another Knowledge date are computed on request in the worker and cached as a run.

## 17. The user experience: Accounting

**Accounting** is a page in the app, `/accounting`, not a surface, shown only to clients with Accounting switched on. It follows the house rules: a tree to pick a thing and tabs for its facets ([NAVIGATION.md](NAVIGATION.md)), every tab published to the assistant with `usePublishTabs` and readable when closed through the one tab builder registered for `read_surface` with a case in `apps/web/lib/chat-evals/surface-routing-cases.ts` ([SURFACE_TABS.md](SURFACE_TABS.md)), a guide in `packages/graphql/src/lib/app-guide.ts` ([APP_GUIDE.md](APP_GUIDE.md)), every value answering right-click, charts in `ChartFrame`, and a perf case for each new slow call.

### Who uses it, and where they start

| Person | Their day | Where they start |
|---|---|---|
| Loan operations | Notices in; rolls and rate sets due; fundings and paydowns; cash to match | Today, then Notices and Rolls and rate sets |
| Agency desk | Borrower requests; rates to set; bills out and collections in; distributions; notice batches to lenders; assignments and consents | Today, then the agented facility's tabs |
| Investment accountant | Review and lock each day's P&L; clear breaks; release the ledger feed | A book's Daily P&L, then Close |
| Controller | Month close; the client's ledger reconciled; policies and mappings approved | Close, then Accounting setup |
| Portfolio and reporting users | Read figures, with no need to know whether a position is accounted here | Their usual pages. Right-click says where a figure came from |
| The client's administrator | Switching Accounting on, coverage, conversion, external ledgers | Accounting setup |

How it should feel:

- **Work comes to the person.** The day opens on what is outstanding, ranked by due date and size, not on a menu to hunt through. The same items are in the Tasks list across the app.
- **One screen per job.** A notice is reviewed on one split screen; a day is reviewed and locked on one screen; a roll is worked on one screen.
- **See it before it happens.** Every approval shows the journals, P&L and balances it will produce on each basis.
- **Everything explains itself.** Right-click on any figure walks back to its events and documents.
- **Fast for repeated work.** Keyboard to move through a queue; approve many at once where all are within tolerance.

### The page

A basis picker sits beside As Of and Knowledge, and the basis, the selected item and the open tab are in the URL. The tree has the whole client at the top and then two branches, the two levels loan accounting is kept at. Each item shows its count of open activities.

| Selected | Tabs |
|---|---|
| **All books** | Today (outstanding activities); Notices (the queue and its measures); Rolls and rate sets (every facility, by date); Daily P&L (every book); Coverage |
| **Books** > a book | Daily P&L; Trial balance; Journal; Holdings and lots; Income and accruals; Gains and losses; Ledger feed; Coverage; Close |
| Books > a book > a position | Balance sheet; P&L; Lots; Accruals; Amortization (with the yield solve); Contracts (our share); Activity; Journal |
| **Agency** > a borrower > an agented facility (clients with Agency on) | Register (every lender, its share, assignments); Contract roll; Billing and collections; Distributions; Notices out (batches, recipients, delivery); Consents; Agency ledger |
| **Facilities** > an issuer > a facility | Contract roll; Global accruals; Notices; Allocation (each global event split to lenders of record, books, positions and lots, with each lender's stated share against ours, and the other lenders' line) |

### The landing view

Asked for 2026-12-06: the page must take an accrual and P&L focus from the first screen. A book, a position and a facility each open on an **Overview** tab (`packages/graphql/src/lib/accounting/overview.ts`, drawn by `apps/web/components/accounting/OverviewViews.tsx`), built from the same roll-forward and tab data as the deeper tabs, so every figure on it is one those tabs show in full.

- **A book (the fund).** The GAV story: GAV is fair value plus interest, PIK and fee receivable. Opening GAV, the bridge (brought in, invested, sold and repaid at carrying value, income earned, income collected, revalued, other) and closing GAV, drawn as a waterfall; the P&L by cause, return on opening GAV and its simple annualized rate; what accrued, was collected and is receivable; and each position's contribution: its GAV and share, income, gains, P&L and contribution in basis points of opening GAV (the contributions add up to the book's return). Choosing a position opens it. The ledger status and next step sit in one line above.
- **A position.** Value and P&L (the same bridge), Accruing at (the rate in force, all-in and PIK, day count, the terms and where they came from, per day, the interest payments due and the next one), Key activity (every entry but the daily accrual, newest first) and its trial balance; each links to the full tab.
- **A facility.** Its economics across every book that holds it: the global facility (its funded outstanding on file, else the Amount on the contract in force) and our share, our par and commitment, GAV, the rate in force, the next roll and the P&L, with each holder; its key activity in the period (each contract roll and the rate it set, and each kind of entry on each day added up across holders: draws, paydowns, interest and PIK); and its P&L by cause and accrual. Since 2026-12-07 the facility's Overview is the first of its six tabs ("A facility's tabs").

PIK capitalized moves the PIK receivable into cost and leaves GAV unchanged, so it is taken out of both Invested and Income collected.

### The global contract roll

The facility's Contract roll tab is where a facility's contracts are worked, at the global level.

- **Timeline.** Each contract is a bar from start to end, sized by amount, with each rollover joining the contracts it ended to the ones it started, and markers for draws, paydowns, PIK and payments. A line marks today, and future rolls come from the expectations.
- **The roll at a date.** Choosing a roll (the next one by default) shows the contracts ending and starting, amounts rolled, the paydown, interest paid, the notice behind it and where it stands: expected, notice received, in review, posted, cash matched.
- **The global roll-forward** for the chosen range, with the holders' total and the unallocated line beneath it, so global and positional are seen to tie at every roll.

Across facilities, All books > Rolls and rate sets lists every roll and rate set due today, this week and late, with the notice and cash status of each: the loan operations team's daily list.

### Built from the position up: the fund accountant's views

Asked for 2026-12-03: "Accounting has to be built from the bottom up." The books are built position by position, and every figure on a higher level is the sum of the level below it, shown so:

```
Lot          accrual segments (face x rate x day count) and lot reliefs
  -> Position     opening + movements by cause = closing, for each balance; P&L by cause
    -> Book          the positions' columns add up to the trial balance's investment accounts
  -> Facility     each holder's position, in every book we keep, adds up to our share of the facility
```

Every figure is one of two kinds. A ledger figure is journal lines added up by position, account and cause, and right-click lists the lines or segments behind it. A figure from the records (a mark, a coupon, the administrator's accrued interest) right-clicks to its sources.

**The tree.** Funds by name under one Funds branch, each with its coverage as a tag (since 2026-12-09; before, a branch per coverage); the tree stops at funds (2026-12-14), and a position opens from its fund's Positions tab and other position tables; and **Facilities**, every loan held by a book the client keeps, by name. A facility is the security its positions point at (`POSITION_SECURITY`), and its contracts are its `INTEREST_CONTRACT` records (`SECURITY_CONTRACT`).

**A book: Positions tab (the P&L distribution).** One row per position, for the chosen days:

| Column group | Columns |
|---|---|
| Holding | Par, amortized cost, accrued interest, fair value at the end |
| P&L by cause | Interest income, PIK income, fee income, realized gain, change in unrealized, total |
| Share | The position's share of the book's P&L |

The total row is checked against the trial balance's investment, receivable and income accounts, and a difference is shown, not hidden. Choosing a row opens the position.

**A position.** Four tabs:

- **P&L build.** The roll-forward, opening to closing, for each balance:

  | Balance | Opening | + Purchases and PIK | - Sales and paydowns | + Accrued | - Received | +/- Revalued | Closing |
  |---|---|---|---|---|---|---|---|
  | Par | | buys, PIK capitalized | face relieved | | | | |
  | Amortized cost | | cost paid, PIK | cost relieved | | | | |
  | Interest receivable | | | | interest accrued | interest received | | |
  | PIK receivable | | | | PIK accrued | PIK capitalized | | |
  | Unrealized | | | reversed on relief | | | marks | |
  | Fair value | | | | | | | cost + unrealized |

  Below it is the P&L by cause, and the check that it equals the change in fair value plus accrued interest, less net cash invested, plus cash income received.

- **Accrual terms.** What the position accrues at today and over the days chosen: each rate term's kind (fixed or floating), index and fixing, spread, floor, all-in rate, PIK rate and day count. Each term shows where it came from: the facility's contract, the security, or the position's own coupon. A floating term with no index fixing or curve is shown as accruing nothing, and it links to the facility to set the fixing.
- **Activity.** The accrual and cash activity that builds the P&L, in date order. Each accrual segment shows its dates, days, face, rate and amount. Between the segments are the events (trades, paydowns, interest and PIK received), and a running interest receivable runs beside them. The receivable goes to zero on a payment date when the terms are right, so a payment that leaves it off zero is visible.
- **Lots.** Each lot's face and cost, with its accrual segments.

**A facility.** Its tabs were first Accruals, Accrual terms and Assets and liabilities; they are now the six stories below ("A facility's tabs"). The contracts are still `INTEREST_CONTRACT` records under the security, added and changed through the record writer with their effective dates, so each keeps its history and sources; a change marks the holders' books as changed since their last run. Assets are par, amortized cost, interest and PIK receivable, unrealized and fair value against what is on file; liabilities and open items are unfunded commitment, interest received ahead of accrual and holders accruing nothing.

#### A facility's tabs (2026-12-07, Global added 2026-12-11)

Asked for on 2026-12-07 from six mock pages (a Bluewater Marine loan): every facility tells the same six stories, and since 2026-12-11 a seventh, Global, second in the row. They are built in one pure builder, `packages/graphql/src/lib/accounting/facility-stories.ts` (`facilityStories`), called from `facilityTabs` in `position-tabs.ts`, and drawn by `apps/web/components/accounting/FacilityViews.tsx`. Old links keep working: `tab=terms` opens Accruals, `balances` and `rollforward` open Positions, `transactions` opens Activity, and `trialBalance`, `journal` and `lots` open Ledger on that part (`part=` in the URL). The period has presets MTD, QTD, YTD and Since opening (the first lot's trade date).

- **Overview.** Things to resolve first: entries computed but not posted (and the P&L the ledger lags by), par against the par on file with its likely cause (a transaction's face, or lot face growth such as PIK capitalized), no payment frequency (the engine then pays on calendar quarter ends), no currency, an open-ended contract that a later one cuts short, a coupon on file that differs from the contract in force, a negative receivable, a holder not accruing. Then the lifecycle (par held and every contract from the first lot to maturity), the value bridge (cost of the opening lots, purchases, PIK and add-ons, sold and repaid, accreted, amortized cost, unrealized, fair value, receivables, GAV) beside income and cash, returns (yield at cost, current yield, period return on opening GAV or GAV brought in and its annualized rate, coupon days to recover the mark, IRR when the period starts at opening), contract terms, what lies ahead to maturity (interest at the rate in force, principal, pull to par, coupons left), and the holders with key activity.
- **Global** (added 2026-12-11). The facility as a whole, for every lender, and what we hold of it, built in `facility-global.ts` (`facilityGlobal`). The global figures are dated values on the facility: Current Outstanding Amount (funded, across every lender), Global Commitment Amount (funded plus undrawn) and Facility Role (Lender, Administrative agent, or both), read at the end day as known on the Knowledge date (migration `20270150100000_facility_global`). Global to held draws commitment, undrawn and funded outstanding, then our par by book and the rest held outside by other lenders; Who holds it lists the same with each holder's commitment, share of global and share of ours, and checks that ours fits inside the whole; Our share over time reads the outstanding on the period's ends, each month end and each day our face moved, against our par worked back from the end day. Our share is never stored. With no outstanding on file the Amount on the contract in force stands in and is flagged. Overview opens with one line telling the same story, and its Holders and books table adds a Held outside row, so Global means the funded outstanding everywhere (the Global activity workflow, then Global paydown, already read Current Outstanding Amount). Named outside lenders (the lender register), global events allocated to our books with a check per event, and agented facilities are the next steps in section 4 and section 14.
- **Accruals.** The contracts as a timeline and as cards with each one's terms; what is accruing by component (cash coupon, PIK, accretion, fees) with the coupon worked out (face × rate × day-count fraction); the interest receivable roll-forward (opening, interest and PIK accrued, cash received, PIK capitalized, other, closing, posted only, implied days, next coupon, marked "assumed quarterly" when no frequency is on file); each holder; every day's accrual from the journal lines (up to 120 days); principal and discount policy.
- **Positions.** One roll-forward matrix: each movement a row (opening, brought in, purchases, PIK capitalized, paydowns, accretion, interest and PIK accrued, fees, cash received, realized, change in unrealized, FX, other, closing, check) and each balance a column (par, amortized cost, unrealized, fair value, the receivables, GAV, P&L). Then the tie-out to what is on file with the par break's likely cause, how par got here, and liabilities and items to clear.
- **Activity.** Every event in the period by type (Cash, Accruals, PIK, Terms, Marks, Lots, Other) with cash, face, receivable and P&L; accrual by month; the lots.
- **P&L.** Total and return, composition by cause, daily P&L with prior-day adjustments and the running total, by month, and carry (interest, PIK, fees) against the mark.
- **Ledger.** Journal, Trial balance (with each balance account tied to the figure another tab shows), Tax lots and Policies. Posting is locking: entries stay computed until their day is locked on the holder book's Close tab, which "Review and lock" opens. Policies lists each relief, amortization and recognition policy in force with where it is set; "Confirm for this facility" saves each default at the facility's scope (`setAccountingPolicy` with the security id) and queues the holders' books.

**GAAP is kept by the engine from this change.** The Cash basis is unchanged. On GAAP:

- interest and PIK accrue daily from the accrual segments (receivable against income);
- cash interest relieves the receivable;
- PIK capitalized moves the PIK receivable into cost;
- each mark posts the change in unrealized;
- a sale or paydown reverses the unrealized on what it relieves;
- the opening balance brings in accrued interest and unrealized as of the day before accounting starts.

One accrual entry is posted for each day, with a line for each position. The book's journal shows each day's accrual as one entry, and the position shows its own lines. OID and fee amortization (section 5) and agent notices (section 11) come next, on these segments.


#### A book's eight tabs and a position's six (2026-12-07; Statements added 2026-12-09)

Asked for on 2026-12-07 from a fund mock (Halyard): a book tells the facility's arc for a fund, and a position follows it on the tabs that apply. The book's stories are built in one pure builder, `packages/graphql/src/lib/accounting/book-stories.ts` (`bookStories`), called from `accountingTabs` in `tabs.ts`; the earlier per-tab builders are now its parts (`ACCOUNTING_PART_INFO`), and `bookParts(tabs)` hands each part view its figures. The views are `apps/web/components/accounting/BookViews.tsx`. Old links keep working through `ACCOUNTING_TAB_MOVED`: `today` and `coverage` open Close, `rollforward` opens Positions on Roll-forward, `transactions` opens Activity, `borrowings` opens Financing, and `trialBalance`, `journal` and `lots` open Ledger on that part (`part=` in the URL).

- **Overview.** What changes the numbers (borrowings with no rate and what each 1% of rate is worth, the biggest kind of flag, entries not posted, a chart with no expense accounts, no income on the Cash basis); NAV, GAV, cash, borrowings, income and P&L; the NAV bridge (opening NAV, interest, fees, gains, borrowing cost, expenses, capital, closing NAV, from the trial balance) beside the balance sheet; the GAV story; the portfolio with each position's par, amortized cost, fair value, share of GAV, par less cost, lots, what moved it and its flags.
- **Close.** Locked through, days open, days with new entries, the last run, events changed since it, flags; the year as a timeline with the locked days and a suggested lock (the last month end before the end day, offered when nothing blocks and the run is current); Run the books and Lock through beside the checklist (no blocking flags, run current, trial balance in balance, positions and borrowings tie, warnings, borrowing terms); the flags grouped by kind with what each means; Coverage.
- **Positions.** Opening and closing fair value, purchases and PIK, proceeds, realized, amortized and unrealized, open lots and those turning long-term; parts Balances, Roll-forward, Lots and Income (each position's income by cause).
- **Activity.** Cash in and out; a cash bridge (opening, interest, fees, returned, invested, borrowed, borrowing cost, expenses, other, closing, tied to the cash account) beside loans at cost; then the transactions.
- **P&L.** Income, expenses, gains, return on opening NAV, income yield on loans, P&L; income by type and by month; by position with contribution; day by day.
- **Financing.** Drawn, commitment, rate, interest expense, debt to NAV, net debt; what the missing terms are worth at 5, 6 and 7% (an illustration on the end-day balance); leverage; each facility with the tie to the trial balance; interest, fees and the sweep; stretches.
- **Ledger.** In balance, assets, liabilities, net assets, entries, open lots; parts Trial balance (with Ties to the other tabs: cash, cost, amortization, receivables, unrealized, borrowings and payable against the tab that shows each), Journal and Tax lots.

A position (`positionTabs` in `position-tabs.ts`, parts `POSITION_PART_INFO`, `positionParts(tabs)`): **Overview** (what changes the numbers: ours against on file, accruing nothing, entries not posted; then value and P&L, accruing at, key activity and trial balance), **Accruals** (the terms, and the commitment), **Balances** (the roll-forward build), **Activity**, **P&L**, **Ledger** (Trial balance, Journal, Tax lots). `POSITION_TAB_MOVED` maps `build` to Balances, `terms` and `commitment` to Accruals, and `trialBalance`, `journal` and `lots` to Ledger.
### Setup

A second page, **Accounting setup** (`/accounting/setup`), holds coverage, the bases, policies, our chart of accounts, account roles and map, posting rules, event types, activity kinds, and for each external ledger its accounts, segments, mappings, file layout and the mapping queue.

### Elsewhere

- A position's own page links to its Accounting view; the deal's Servicing tab shows the contract roll-forward beside the projection.
- A client's own record screens ([record experiences](../packages/graphql/src/lib/experience-spec.ts)) can include a position's balance sheet or a facility's contract roll, as two new section kinds checked by `checkExperience`.
- **The assistant** (MCP): `get_daily_pnl`, `get_trial_balance`, `get_journal`, `get_lot_ledger`, `get_contract_rollforward`, `get_position_balance_sheet`, `get_outstanding`, `get_coverage`, `explain_balance` (walks a figure back to its events and documents), and `propose_events` for agents, which proposes only.
- **Report builder and Excel add-in:** the schedule of investments, roll-forwards, income and P&L as grids over the accounting readers.

## 18. Controls

- Accounting runs only for clients that have it switched on, and only for covered positions.
- Append-only events, posted journals, locked days and sent batches, enforced in the database.
- Payment instructions are never changed by a notice.
- Day locks and month closes enforced in the database, not the page.
- A manual journal needs a reason and an approver other than its preparer (the workflow's review routing), and never posts to a control account. Large ones need more approvals by materiality.
- An agent proposes and never posts; the autonomy an agent earns for a proven kind of change applies as in every workflow.
- Access follows the book (`tenancy.has_entity_access`).
- No code names a client, book, account, jurisdiction or rule. Bases, policies, charts, maps, posting rules, event types and ledger mappings are data (Guardrails rule 1). One interpreter each: `accounting/lots.ts` for relief, `accounting/amortize.ts` for amortization, `accounting/posting.ts` for posting, `accounting/gl-map.ts` for mapping to an external ledger, and the cashflow engine for accrual maths (Guardrails rule 2).

## 19. Checks

Every run checks these, and a failure marks the run failed rather than writing it:

- Every journal entry balances, per basis; every ledger batch balances per external entity and currency after mapping.
- Lot face adds up to the position's funded par on every day.
- Every global event's allocation adds up exactly at each level: our lenders of record plus other lenders to the global amount, books to their lender of record, positions to their book, lots to their position.
- Each of our lenders' allocated totals matches the share its notice states, within tolerance, or there is a break naming the positions and trades whose shares differ.
- On an agented facility: the register adds up to the facility; every lender's notice figure equals its allocation; collected less distributed less held equals nothing for each payment; where we also lend, our register entry equals our positions through that lender of record.
- Every roll-forward ties: opening plus movements by cause equals closing, per lot, contract, account and basis.
- Each control account equals its subledger.
- Daily P&L adds up to month-to-date and year-to-date, and equals the change in market value plus accrued, less net cash invested.
- Each amortization schedule ends at face on its maturity or call date.
- A locked day's journals and a sent batch are unchanged.
- A rerun with the same inputs gives the same hash.

Tests:

- Effective yields and schedules against a known bond calculator.
- Agent notices from real facilities, for global and positional contract roll-forwards.
- The seeded HSCF2 quarter (`20261104153000_position_roll_cashflows.sql`) against its administrator's position roll.
- A conversion test: opening balances loaded from a client file reproduce that system's figures to the cent.
- Database tests for append-only rows, day locks, balance and batch immutability (`npm run test:db`); perf cases for daily P&L, the trial balance and the lot ledger (`scripts/perf/cases.ts`).

## Code layout

| Path | Contents |
|---|---|
| `packages/graphql/src/lib/accounting/events.ts` | Event types, validation, natural keys |
| `packages/graphql/src/lib/accounting/policies.ts` | Policy resolution by basis and conditions; derived bases |
| `packages/graphql/src/lib/accounting/lots.ts` | Lots and relief |
| `packages/graphql/src/lib/accounting/contracts.ts` | Contract life cycle; global and positional; roll-forward |
| `packages/graphql/src/lib/accounting/accruals.ts` | Segments, on the cashflow engine |
| `packages/graphql/src/lib/accounting/amortize.ts` | Methods and the yield solver |
| `packages/graphql/src/lib/accounting/valuation.ts` | Daily marks, FX, gains by cause, daily P&L |
| `packages/graphql/src/lib/accounting/posting.ts` | Posting rules and account map |
| `packages/graphql/src/lib/accounting/days.ts` | Open day, day lock, prior-day adjustments, month close |
| `packages/graphql/src/lib/accounting/gl-map.ts` | Mapping to an external ledger, batches, file layouts |
| `packages/graphql/src/lib/accounting/lifecycle/` | Calls, rollovers, refinancing tests, transfers, restructurings |
| `packages/graphql/src/lib/accounting/coverage.ts` | Which positions are accounted here, on which basis, in which mode |
| `packages/graphql/src/lib/accounting/notices/` | The notice reader, resolution, pairing and comparison |
| `packages/graphql/src/lib/accounting/expectations.ts` | What the engine expects, and what met it |
| `packages/graphql/src/lib/accounting/activities.ts` | Outstanding activities, counted through `workflow-tasks.ts` |
| `packages/graphql/src/lib/accounting/agency/` | Register, borrower requests, billing, distribution, outgoing notices, consents, the agency ledger |
| `packages/graphql/src/lib/accounting/balance-sheet.ts` | A position's balance sheet across bases and sources |
| `packages/graphql/src/lib/accounting-store.ts` | Reads and writes the `accounting` schema |
| Worker jobs `accounting.process`, `accounting.day_lock`, `accounting.month_close` | Drain the queue; lock days and build batches; month end |
| `packages/mcp-server/src/tools/accounting-tools.ts` | The assistant's tools |
| `apps/web/app/accounting/`, `apps/web/app/accounting/setup/` | The pages |
| `supabase/migrations/<ts>_accounting_core.sql` | Schema, functions, invariants |
| `supabase/seed/accounting_*.sql` | GAAP and Cash basis templates, a sample chart, posting rules |

## Phases

Each phase ends with something a controller can use.

1. **Ledger core and the Cash ledger.** The client switch and coverage; the schema, bases, policies, our chart of accounts, roles, account map, posting interpreter, open day and day lock, manual journals, the trial balance. Trades, settlement, paydowns and cash events; lots and relief; realized gains. The Cash ledger, posted daily, from these and cash rec. Deal bookings emit trade events. The Accounting page with Today, Coverage and a book's tabs; expectations and outstanding activities for trades and cash.
2. **The ledger feed.** External ledgers, their accounts and segments, mappings and the mapping queue, batches, file layouts and delivery, acknowledgements, and their trial balance reconciled back. Opening balances brought in from the client's current system.
3. **GAAP income and notices.** Contracts global and positional, the Contract roll tab, rollovers and rate sets, accrual segments on the cashflow engine (after its concurrent-contract fix and its stored runs), PIK, fees, effective interest and the other amortization methods, non-accrual. Agent notice ingestion end to end, with expectations and activities for rolls, rate sets and payments.
4. **GAAP daily valuation and P&L.** Daily marks with the stale price policy, FX, gains by cause, daily P&L with prior-day adjustments, a position's balance sheet, month close and its certification.
5. **Life-cycle workflows.** Calls and redemptions, refinancing tests, cross-fund transfers, restructurings and corporate actions.
6. **Agency.** The Agency switch, facility roles, lenders and the lender register, the agency ledger, borrowing, rate set, billing and distribution workflows, notice templates and batches with delivery and corrections, payment instruction batches, assignments and consents. It reuses the global events, allocation, contract roll and expectations of phases 3 and 4, and comes after the life-cycle workflows (agreed 2026-12-03).
7. **Tax ledgers.** US tax (OID, market discount, premium, de minimis, wash sales, section 988, significant modification) and European jurisdictions as derived bases with their adjustments; withholding tax on cross-border income and reclaims; the book and tax difference report.

### Phase 1 as built (2026-12-03)

What is in place, and what of phase 1 is still to do.

**Built**
- **Engine** (`packages/graphql/src/lib/accounting/`, pure, tested in `engine.test.ts` and `run-tabs.test.ts`):
  - `ledger.ts` turns one book's events into journals, lots and reliefs for one basis.
  - `lots.ts` relieves lots by FIFO, LIFO, highest or lowest cost, average, pro rata or specific lots.
  - `posting.ts` is the one posting interpreter.
  - `policies.ts` picks the narrowest policy in force.
  - `days.ts` splits a run at the day lock and books prior-day adjustments.
  - `reports.ts` works out the trial balance, daily P&L and holdings.
  - `cash-events.ts` makes events from position cash flows and opening balances.
  - `standard-setup.ts` holds the starting chart and rules. `accounting-setup.test.ts` checks them against the seed.
- **Store and run.**
  - `store.ts` reads a book's positions over the covered window (both link directions) through the shared readers, with their cash flows and their par and cost the day before accounting starts.
  - `run.ts` records events, reads them back, computes and writes. It retries once when a day was locked while it worked.
- **Database** (`20261204100000_accounting_core.sql`, applied to hosted 2026-12-03):
  - The `accounting` schema, not exposed, reached through `accounting_*` functions.
  - Coverage, events (versioned, idempotent by key, cancelled when their cash flow goes), runs (the recompute log), day locks, journals, lots and reliefs.
  - Controls the database enforces:
    - every entry balances;
    - posted entries and lines never change;
    - events, locks and coverage are append-only;
    - a run computed against an old lock is refused;
    - a lock is refused while events changed since the last run or the last run left blocking flags;
    - the start day is fixed once a day is locked.
  - The `accounting.manage` permission (Client Administrator) and the `ACCOUNTING_CLOSE` certification process.
  - The shared Cash and GAAP bases, event types, chart, map and posting rules are in `supabase/seed/accounting_standard.sql`.
  - `scripts/db-tests/accounting-core.ts` checks it all. It runs the migration inside its rolled-back transaction when the database lacks it.
- **Job.** `accounting.process` (client scope, schedulable) runs every covered book, or one book and basis.
- **Page.** `/accounting` (Fund accounting > Accounting since 2026-12-09, before that Tools > Accounting; `TOOL_FEATURES`):
  - A tree of books by coverage.
  - Tabs: Today (run, lock, flags, cash flows not taken), Daily P&L, Trial balance, Journal, Holdings and lots, and Coverage.
  - Set up a book.
  - Each tab is built once in `tabs.ts`, published to the assistant, and readable with `read_surface` (surface "Accounting", standalone for a covered fund).
  - The guide is in `app-guide.ts`.

**Built from the position up (2026-12-03, GAAP accruals ahead of phase 3)**
- **Accruals** (`accruals.ts`, tested in `accruals.test.ts`): each lot's face over time, read against its position's terms from the cashflow engine's resolver (facility contracts, then the security, then the position's coupon), gives accrual segments split at month ends, face moves and term changes. Each day's interest and PIK is the change in the segment's cumulative accrual to the cent. A floating term with no fixing or curve accrues nothing and is flagged NO_RATE.
- **GAAP is engine ready.** One ACCRUAL entry a day (Dr interest or PIK receivable, Cr income, a line pair per position); interest received settles the receivable; PIK capitalized moves the PIK receivable into cost; marks post unrealized (MARK, OPENING_MARK) and a sale or paydown reverses it pro rata; the opening takes accrued interest and the mark on file (OPENING_ACCRUED, OPENING_MARK). Accounts 1100, 1150, 1300 and 4600.
- **Roll-forward** (`rollforward.ts`): journal lines summed by position, account and cause become each position's balances (par, amortized cost, interest and PIK receivable, unrealized, fair value) from opening to closing by movement, its P&L by cause, and the check that ties them.
- **Views** (`position-tabs.ts`, tested in `position-tabs.test.ts`; `tabs.ts` for a book's Positions tab): the book's Positions tab with the tie to the trial balance; a position's P&L build, Accrual terms, Activity and Lots; a facility's Accruals, Accrual terms (its interest contracts, edited on the page) and Assets and liabilities. Readable with `read_surface` as "Accounting: position" and "Accounting: facility".
- **Database** (`20261205100000_accounting_accruals.sql`, applied to hosted on 2026-12-03 with the seed re-run): face moves and accrual segments written with each run; the book read sums a day's accrual lines; `accounting_rollforward`, `accounting_activity` and `accounting_kept_positions`. `scripts/db-tests/accounting-accruals.ts` checks it.
- **PIK in lot cost.** Capitalized PIK adds to each lot's cost as well as its face, by what the basis's PIK rules posted to investment cost, so a later sale or paydown relieves it and the cost account clears. A basis that posts no PIK (Cash) adds face only.
- **On hosted.** Halyard Senior Credit Fund II is on GAAP (Shadow) from 2026-01-01 as well as Cash, and both have been run. Every position ties, and the positions tie to the trial balance on every line. Data the run shows, left as loaded: ten floating positions have no fixing or curve and accrue nothing (NO_RATE), so interest received runs ahead of accrual; Harbor Foods and Bluewater Marine capitalized PIK with no PIK rate on file; Kestrel Aerospace's 2025-12-31 mark is far below cost; Fenwick Packaging is marked at zero.

**The ledger views (2026-12-03)**

Asked for the same day: "a full trial balance view, a structure of chart of accounts for investments, a P&L roll forward for any position, a transactional view including all amortized and cash activity, a tax lot view that shows all activity applied to that tax lot, a tax lot relief methodology (FIFO, LIFO, etc.)".

- **Amortization** (`amortization.ts`, tested in `amortization.test.ts`): each lot's discount or premium moves to face by maturity, a month at a time and cut at face moves, by the `AMORTIZATION_METHOD` policy: effective interest (the default on accrual bases, at one yield on amortized cost less the cash coupon), straight line, or none. The Cash basis does not amortize. It posts Dr 1210 accumulated amortization, Cr 4050 accretion; a premium posts the other way. A relief takes the lot's amortization out in proportion with the face it relieves, so the gain is proceeds less amortized cost.
- **Relief methods** (`lots.ts`): FIFO, LIFO, highest cost, lowest cost, average, pro rata, specific lots and lowest tax. Lowest tax takes lots at a loss first, then long-term gains before short-term. Highest and lowest cost read amortized cost per unit of face. A sale uses `LOT_RELIEF` (default FIFO) and a paydown uses `PAYDOWN_RELIEF` (default pro rata). `reliefOrder` gives the order a sale would take lots in. A lot is long-term after 365 days. Specific lots have no designation form yet.
- **Chart of accounts.** The chart has headings (`is_header`), and `chartRows` (in `setup-tabs.ts`) puts each account under its heading:
  - 1 Assets: 10 Cash, 11 Receivables, 12 Investments with 1200 cost, 1210 accumulated amortization and 1300 unrealized.
  - 2 Liabilities.
  - 3 Net assets.
  - 4 Investment income: 40 Interest with 4000 and 4050, 41 Fees and dividends, 45 Net realized and unrealized gain.
  - 5 Expenses.

  An account a book posts to that the chart lacks is listed under "Not in the chart".
- **A book's tabs** (`tabs.ts`, tested in `run-tabs.test.ts`):
  - **Roll-forward** is every position's fair value roll: opening + brought in + purchases and PIK - proceeds + realized + amortized + change in unrealized + other = closing, with par and income beside it and a check that each row rolls.
  - **Transactions** is every entry in the period with its cash and accrual lines, from `accounting_transactions`. Accruals and amortization are summed by month and position. Reliefs show their method, and a Type filter narrows the list.
  - **Trial balance** is the chart's tree with Opening (brought forward), Debits, Credits and Closing. Headings add up the accounts under them. Totals prove the debits equal the credits and the statement of assets and liabilities equals the statement of operations. Choosing an account (`account=` in the URL) opens its ledger in a row directly under the account, with Close the ledger to fold it away: each line with a running balance from the balance brought forward. A day's accrual shows as one line for the whole book.
  - **Tax lots** is every lot of every position: face, cost, amortized, amortized cost, price, yield, maturity, holding days and term, relieved face, proceeds and gain, with the methods in force and the reliefs in the period.
- **A position** gains amortization rows and an Amortized column on Activity. Tax lots shows each lot, the methods in force for the position, and its accrual and amortization stretches.
- **A lot** (`lot-tabs.ts`, tested in `lot-tabs.test.ts`) is chosen from the position's Tax lots table (`lot=`); the tree stops at funds and lists neither positions nor lots (lots 2026-12-11, positions 2026-12-14). It has three tabs:
  - **Activity:** everything applied to the lot in date order (opening or purchase, PIK, each month's accretion, each sale or paydown with proceeds, gain and method), with face, cost, amortization and amortized cost after each row, checked against the lot as held.
  - **Income:** its accrual and amortization stretches in the period.
  - **Relief:** holding period and term, the sale and paydown methods in force and where the lot falls in a sale's order, and every relief taken from it.

  A lot is not an entity, so `read_surface` reads lots through the position's Tax lots tab, which publishes every lot.
- **Setup** (`setup-tabs.ts`, the tree's Setup item, `setup=1`) has three tabs:
  - **Chart of accounts:** each account's type, statement, whether it is a control account and the roles mapped to it.
  - **Posting rules:** every event type's lines on each basis, with the role, account and amount.
  - **Policies:** what is in force on each basis and from where (default, client, book or position), every setting, and every method's meaning.

  A person with `accounting.manage` sets a policy for every book or one book, from a day, through `setAccountingPolicy`. Setup is readable as "Accounting: setup".
- **Database** (`20261206100000_accounting_ledger.sql`, applied to hosted 2026-12-03 with the seed re-run):
  - amortization segments, written with each run;
  - account headings;
  - `accounting_transactions` and `accounting_setup`;
  - `accounting_set_policy`, which stamps each setting with `clock_timestamp()` so settings made in one transaction keep their order.

  `scripts/db-tests/accounting-ledger.ts` checks it, and the perf cases are `accounting_book` and `accounting_transactions`.
- **On hosted.** Both of Halyard's books were re-run after the migration. Its GAAP lots were opened at par (FACE_ASSUMED_PAR), so nothing amortizes yet. A purchase at a price, or an opening cost on file below face, will show accretion.
  - Bluewater Marine accrues nothing since a load at 20:30 that day. It wrote the coupon "Fixed (3.00% PIK), 13.00%" and a security COUPON_RATE of 13, both valid from 2026-09-30.
  - With a rate now on the security, the terms come from the security. With no IS_FIXED_RATE on file, they resolve as floating on TERM_SOFR_3M with no fixing.
  - The store reads terms as of today for the whole window, so the earlier "13.0% fixed" is not used for January to September either. Left for the user to decide.

**PIK elections (2026-12-03)**

The user's direction for Bluewater Marine: 13% when paid in cash, 16% when paid in kind, "operating on separate contracts depending on what's active". Best practice is one interest contract per interest period, at the rate the agreement sets for the borrower's election, citing the election notice as its source. Entering "0% fixed, 16% PIK" is not best practice: it matches neither document and cannot express a partial election.

- **`CONTRACT_PIK_ELECTION` drives the split.** It is applied once, in `buildRate` (`cashflow-engine/rates.ts`, `electedRates`), so the accruals, the projection, the monthly roll and the income check all read it:
  - **Cash:** the rate is paid in cash.
  - **Full PIK:** the rate, plus any PIK rate, is paid in kind.
  - **Partial:** the contract's PIK rate is paid in kind out of the rate, and the rest is paid in cash.
  - **Mandatory, or none:** the PIK rate is paid in kind on top of cash, as before.
- **A rate type of PIK or Mixed** with no election is read as Full or Partial. A PIK or Mixed contract that states a fixed rate and no index is fixed.
- **Full and Partial take their PIK rate from the contract alone.** A coupon's PIK (Bluewater's "3.00% PIK") is not added on top of the period's own election.
- **Effective interest subtracts the coupon accrued, cash and PIK** (`couponOn`). PIK is booked as income on its own, so it must not be accreted again.
- **Dated contracts roll to maturity.** `positionAccrualTerms` gives the resolver the position's maturity when the security has none, so a dated last contract rolls on instead of stopping at its end.
- **The page.** The facility's Accrual terms tab has a PIK election column and field, and the guide says how to set up a toggle.

**Interest periods (2026-12-03)**

Before this, the ledger rebuilt the rate for every month and every change of face, so a quarterly Term SOFR loan re-fixed monthly, compounding in arrears restarted each month, and PIK compounded only when a capitalization was booked. Now the accrual walks each position's interest periods (`accounting/accruals.ts`):

- **The periods.** `interestPeriods` lays them out from the resolver's frequency, roll day, business-day convention and stub, cut at each rate term's start and end, so a contract is its own period.
  - With a roll day on file, the dates step from the terms' start on that day.
  - With none, they fall on calendar period ends: the last day of each quarter for quarterly. Direct lending pays on those, and `periodBasis` says which was used.
- **One rate a period.** `buildRate` is called once for the whole period:
  - a term rate set in advance is read at the period's start, less the lookback;
  - an overnight rate in arrears is compounded or averaged over all of it.
  The effective interest coupon (`couponOn`) uses the same period rate.
- **Day count from the period's start.** Each day is the change in the period's cumulative fraction. The running total is rounded once per lot per period, so a period adds up to its own amount: on 30/360 a quarter from the 30th is 90 days, where its months measured apart gave 91.
- **PIK capitalizes at the period's end.**
  - A PIK cash flow booked after the period's start and before the next period's end closes the period. If its amount differs from the PIK accrued, the difference is flagged `PIK_DIFFERS`, and it stays in PIK receivable.
  - With none booked, the accrual asks for a capitalization. `computeLedger` books it as a PIK event of its own (`pik-capitalized:<position>:<date>`, described "by the engine (none on file)"), flags it `PIK_BY_ENGINE`, and runs again: the added face changes what later periods accrue.
  - It stops when what the accrual needs is what was booked, after at most 12 passes (`PIK_NOT_SETTLED` otherwise). Within a pass the accrual already compounds on its own capitalizations, so two passes are usual.
  - A book with no PIK runs once.
- **Not yet.** Periods are not stored on the segments: a segment's dates show its period boundaries, and there is no column for the period yet.

**Contract terms and lookback conventions (2026-12-03)**

- **One period layout.** `cashflow-engine/periods.ts` (`interestPeriods`) lays out the periods for the ledger and the projection alike.
  - Each rate term uses the contract's own Frequency and Roll day, else the facility's, and every term's start and end is a boundary.
  - The ledger anchors on calendar period ends, because its start is only the day its books begin. The projection steps from the loan's close.
  - Each period carries its term's Day count: the contract's own `CONTRACT_DAY_COUNT`, else the facility's. Before, only the first contract's day count and frequency were used.
- **Index conventions** (`cashflow-engine/indexes.ts`). Each index family's calendar, day basis and whether it is overnight or a term rate of a tenor. These are facts of the published index, not choices of a client:
  - SOFR: U.S. Government Securities days, 360.
  - SONIA: London, 365.
  - ESTR and EURIBOR: TARGET2, 360.
  - TONA, CORRA and AONIA: 365, on weekdays until their calendars are built.
- **Holiday calendars** (`cashflow-engine/calendars.ts`). Built from rules, so no year needs loading:
  - SIFMA's full closes, with Good Friday and Juneteenth.
  - England's bank holidays, with their substitutes.
  - TARGET2.
  One-off closures are not in the rules.
- **Observation by method** (`rates.ts`, `observeDaily`). For an overnight rate in arrears, day by day on the index's calendar:
  - **Lookback:** each day takes the rate published the lookback's open days earlier, weighted by the period's days.
  - **Observation shift:** the window moves back, and the weights are the shifted window's days.
  - **Lockout:** the rate is frozen from the cut-off the lookback before the end.
  - **Payment delay:** each day takes its own rate, and the pay date moves the lookback's open days after the period's end.
  - **Every method:** a day the index does not publish takes the rate of the open day before it. Compounding uses the index's day basis. A term rate set in advance is read the lookback's open days before the period. `CONTRACT_LOOKBACK_DAY_TYPE` Calendar counts calendar days instead.
- **Curves by tenor.** `findCurve` prefers the leg's currency, then a curve with points of the index's tenor, and narrows a curve with several tenors to that tenor's points: 3M for TERM_SOFR_3M, ON for daily SOFR. No forward curves are loaded on the hosted project yet.
- **The form.** The facility's Accrual terms tab adds Frequency, Roll day, Rate set, Lookback (days) and Lookback counts to each contract.
- **Not yet.** A daily floor on a compounded rate (the floor applies to the period's rate). Contracts in different currencies now run side by side (below).

**Commitments, unfunded fees and loan-funded interest (2026-12-03)**

Built in `accounting/commitments.ts`, run by the ledger beside the lots. Migration `20261207100000_accounting_commitments` and the rows in `supabase/seed/accounting_standard.sql`.

- **The commitment is a memo balance.** It is the face drawn plus the undrawn, and it posts nothing: an unfunded commitment is disclosed, not booked. Each run keeps it in `accounting.commitment_segments`: per position, stretches at one commitment, face drawn, undrawn and unfunded fee rate. A stretch never crosses a month end, a draw or repayment, or a change of fee terms.
- **Where it starts.** The undrawn is the position's `UNFUNDED_COMMITMENT_AMOUNT` on file the day before the books begin, and the commitment is that plus the face held. A position with nothing undrawn keeps no commitment rows.
- **What moves it**, in event order:
  - A draw takes face out of the undrawn first. This covers a purchase, a funding and loan-funded interest. Anything past the undrawn raises the commitment, so buying a fully funded loan works as before, and is flagged (`DRAW_OVER_COMMITMENT`) when there was some undrawn.
  - PIK adds face and commitment together: it never uses the undrawn.
  - A paydown of a revolver (the security's `IS_REVOLVER`) leaves the commitment, so the undrawn goes back up. A paydown of a term or delayed draw loan takes the commitment down with the face.
  - A sale sells its share of the undrawn with the face.
  - Event types `COMMITMENT_INCREASE` and `COMMITMENT_DECREASE` (new effects of the same names) change the commitment alone. A decrease never goes below the face drawn (`COMMITMENT_BELOW_FUNDED`).
  - At the last day, an undrawn that differs from the one on file is flagged (`UNDRAWN_DIFFERS`).
- **The unfunded fee.**
  - **Where the rate comes from.** The facility's contracts with Kind Unfunded or Delayed draw, each from its effective date to its end or the next one's start. When none is kept apart, any contract that states `CONTRACT_UNFUNDED_RATE`. The rate is a percent a year on file. An unfunded contract accrues no interest of its own (the resolver already left it out of the rate terms).
  - **How it accrues.** Every day on the undrawn at the rate in force, on the contract's day count (else the facility's), with one running total per stretch rounded to the cent.
  - **How it posts.** On a basis that accrues, through the day's accrual entry as `COMMITMENT_FEE_ACCRUAL`: debit Fee receivable (1120, role `FEE_RECEIVABLE`), credit Commitment fee income (4110, role `COMMITMENT_FEE_INCOME`).
  - **When it is received.** A commitment fee received (cash flow type `COMMITMENT_FEE`, event type `COMMITMENT_FEE`) settles the receivable on GAAP and is income on Cash. A plain `FEE` stays fee income.
  - **No rate, or non-accrual.** An undrawn with no rate on file is flagged (`NO_FEE_RATE`) and accrues nothing. A position on non-accrual earns no fee either.
- **Loan-funded interest** (cash flow type `LOAN_FUNDED_INTEREST`, event type of the same name, effect `BUY`) is interest the borrower pays by drawing on the commitment.
  - It opens a lot at par and uses the undrawn.
  - On GAAP it settles the interest receivable: debit cost, credit interest receivable, as PIK settles the PIK receivable.
  - On Cash it is interest income when the draw pays it.
  - Unlike PIK, it does not raise the commitment.
- **Cash flow types.** `COMMITMENT_FEE`, `LOAN_FUNDED_INTEREST`, `COMMITMENT_INCREASE` and `COMMITMENT_DECREASE` join the `CASHFLOW_TYPE` list. The non-cash ones are left off the bank rec.
- **The roll-forward.** It gains a Fee receivable balance, which counts in the tie and in the trial balance check. The P&L build shows it only for a position that accrues a fee.
- **On screen.**
  - A position's new Commitment tab: the commitment, drawn and undrawn at the end day against the unfunded commitment on file, the rate, the fee accrued and receivable, and the stretches.
  - The facility's contract form adds Kind and Unfunded rate (%).
- **Not yet.**
  - A draw read apart from a secondary purchase. A purchase of more of a partly undrawn revolver draws from the undrawn: book a commitment increase with it.
  - A fee charged on the commitment rather than the undrawn (a ticking fee), and a utilization grid that steps the rate with use.
  - Letter of credit fees.

**Currencies and fees (2026-12-03)**

Built in `accounting/fx.ts` (pure), the ledger and the accrual and amortization code. Migration `20261208100000_accounting_currency_fees` and the rows in `supabase/seed/accounting_standard.sql`. FX quotes are read by `fx-quotes.ts`, shared with the NAV pack's market rate check.

- **The book currency** is the book's `FUND_BASE_CURRENCY`, else USD. A position's currency is its `POSITION_CURRENCY`, else its security's `CURRENCY`, else the book's.
- **Multi-currency facilities.** Each interest contract states its `CONTRACT_CURRENCY` (else the facility's). Contracts are grouped by currency and run side by side: a lot accrues on the contracts in its own currency, and a draw in another currency opens a lot in that currency. Within one currency a later contract still replaces an earlier one; notional split between contracts in one currency is not built. Projections use the facility currency's terms.
- **Translation.** Every line is worked out in the position's currency, then translated into the book currency. Each journal line keeps its `currency` and `local_amount` beside the book `amount`.
  - Cash is converted at the day's spot rate; no foreign cash balance is kept, because FX trades are not booked yet.
  - Investment cost and amortization are carried per lot at the rates they were booked at (historical cost). A relief takes out the book cost in proportion, and its `fx_gain` is the relieved carrying value at the day's rate less the same at historical rates.
  - Receivables and other balances are carried at their average booked rate; a settlement at another rate realizes the difference.
  - Unrealized appreciation is at spot.
  - The difference on each entry after translation posts to Realized FX gain (4510, role `FX_REALIZED_GAIN`, cause `FX_REALIZED`).
- **Revaluation.** On a basis that accrues, at each month end and the last day: investments are revalued through unrealized appreciation, other balances in their own account, both against Net change in unrealized FX (4610, role `FX_UNREALIZED_GAIN`, cause `FX_REVALUATION`). A relief reverses the unrealized FX on what it took out (`FX_UNREALIZED_REVERSED`).
- **Rates.** FX_RATE records, spot tenor only: the latest quote on or before the day, inverted when quoted the other way, crossed through USD. No rate for a day a foreign position moved leaves that position out of the run and raises `NO_FX_RATE`, which blocks the day lock. A rate more than 7 days old is used and flagged (`FX_RATE_STALE`). A book with nothing foreign is untouched.
- **Up-front fees** (event type `UPFRONT_FEE`, effect `UPFRONT_FEE`; cash flow types UPFRONT_FEE, CLOSING_FEE, ARRANGEMENT_FEE and UNDERWRITING_FEE), and **OID** (event type `OID`, same effect; cash flow types OID and ORIGINATION_FEE).
  - On GAAP the cash goes to Deferred fee income (2150, role `DEFERRED_FEE_INCOME`), and the same day it is taken into the lot's cost (`FEE_TO_COST`: debit 2150, credit cost). Cost drops by the fee and face stays, so the discount accretes to face over the life through amortization, at the effective yield.
  - A fee received before the loan funds waits in 2150 and goes into the first lot bought. One still waiting at the end of the run is flagged (`FEE_DEFERRED`).
  - On Cash an up-front fee is fee income when received. OID and an origination fee are a discount to the price on every basis: the standard rules defer them on Cash too (cause `OID`), so they go into cost and nothing accretes; the difference is realized gain when principal is repaid or the loan is sold, the same way a purchase below par is. Over the life Cash and GAAP book the same total; only the timing differs (Performance > Income compares them).
  - A foreign fee received before funding is taken into cost at the purchase day's rate.
- **Exit fees** (event type `EXIT_FEE`; cash flow types EXIT_FEE, BACK_END_FEE, BACKEND_FEE and END_OF_TERM_FEE).
  - The rate is the contract's `CONTRACT_EXIT_FEE_RATE` (a percent of principal repaid; the latest contract that states one wins).
  - On a basis that amortizes, each lot accretes to face x (1 + rate) by maturity: `lots.redemption` and `amortization_segments.redemption` keep the target.
  - A repayment on the same day as the fee takes the fee into its proceeds, so a repayment at maturity has no gain or loss. Before maturity, the part not yet accreted is a gain.
  - With no rate on file, or on Cash, the fee is fee income when received.
- **The roll-forward and tabs.**
  - A Deferred fee income balance counts in the tie; the P&L build shows it only while a fee waits.
  - The P&L groups gain FX gain (loss). Up-front and exit fees received as income count as fees.
  - Activity shows each entry's Local cash and FX; Transactions the same, and the month-end FX revalued.
  - Tax lots show each lot's currency, what it redeems at, and the FX realized on each relief. Lots in more than one currency are not totalled.
  - The facility's contract form adds Currency and Exit fee (%).
- **Not yet.** FX trades and foreign cash balances; forward and hedge accounting; a fee amortized on its own schedule rather than through the yield.

**Borrowings, reset periods and first-out / last-out (2026-12-03).** Migration `20261209100000_accounting_borrowings`, seed rows in `supabase/seed/accounting_standard.sql`.

- **Interest periods follow the reset frequency.** A contract's interest period (one rate each) is as long as its `CONTRACT_RESET_FREQUENCY`, else its payment frequency, else the security's. Where payment is less frequent than reset, several periods are paid together: each period carries the end of its payment group (`paymentEnd`). The pay date is, in order: the contract's own `CONTRACT_PAYMENT_DATE` (its last period only); the first `CONTRACT_INTEREST_PAYMENT_DAY` on or after the payment period's end, moved to a business day; else the period end plus any payment delay. A floating contract's period ends move to business days.
- **PIK capitalizes at the end of the payment period**, not each reset period: the ledger's accrual holds the PIK of each period in the group and adds it to face on the group's last day.
- **Principal on its own days.** `CONTRACT_PRINCIPAL_FREQUENCY` and `CONTRACT_PRINCIPAL_PAYMENT_DAY` make scheduled amortization due apart from interest (the projection takes it off the balance on the due date and pays it on the pay date).
- **First-out and last-out.** A security split under an agreement among lenders carries `AAL_FIRST_OUT_SHARE`, `AAL_FIRST_OUT_SPREAD_BPS` or `AAL_FIRST_OUT_FIXED_RATE`, and `AAL_TRIGGER_DATE`. A position holding a piece says which in `POSITION_AAL_PIECE` (a deal tranche in `TRANCHE_AAL_PIECE`). The piece's rate comes from the loan's (`pieceLeg` in `cashflow-engine/distribute.ts`): the first-out earns its own spread or fixed rate with no PIK; the last-out earns (loan spread - share x first-out spread) / (1 - share) and all the PIK, over its own share. Principal is pro rata before the trigger and first-out first after it. A fixed first-out under a floating loan is noted, not modelled. The facility's Accrual terms tab shows the split and each holder's piece.
- **Borrowings.** A credit facility linked to the book (`FACILITY_FUND`, read both ways) is kept as a liability.
  - Event effect `BORROWING`; event types `BORROWING_OPENING`, `BORROWING_DRAW`, `BORROWING_REPAYMENT`, `BORROWING_INTEREST_PAID`, `BORROWING_FEE_PAID` (cash flow types `FACILITY_<kind>`, from the facility's Settled `FACILITY_DRAW` movements), `BORROWING_INTEREST_ACCRUAL` and `BORROWING_FEE_ACCRUAL`. The rules post amount key `AMOUNT`; what they post to role `BORROWINGS` moves the balance the engine charges interest on.
  - Accounts 2200 Borrowings under credit facilities and 2210 Interest and fees payable on borrowings (control accounts), 5100 Interest expense on borrowings and 5110 Unused fees on credit facilities. On GAAP interest and fees accrue daily into 2210 and payments settle it; on Cash they are expense when paid.
  - Opening borrowings: `FACILITY_DRAWN` on file today less the settled movements since the books start (else the movements before it).
  - Terms (`accounting/borrowings.ts`): the facility's own interest contracts (`FACILITY_CONTRACT`) through the same resolver as a loan, else its pricing on file (benchmark, spread, maturity). Interest is charged on drawn, or on `FACILITY_MIN_UTILIZATION_PCT` of the commitment from `FACILITY_RAMP_END` when that is more. The unused fee (`FACILITY_UNUSED_FEE_BPS`) steps to `FACILITY_UNUSED_FEE_STEP_BPS` when use is above `FACILITY_UNUSED_FEE_STEP_PCT`. Flags: no rate, no terms, over commitment, below zero, past maturity.
  - Sweep: after `FACILITY_REINVESTMENT_END`, principal collected on the loans pledged to the facility (`POSITION_PLEDGED_FACILITY`; the whole book when none are linked) against what was repaid on it. Kept on `accounting.runs.sweeps`.
  - Each stretch at one balance and rate is `accounting.borrowing_segments`, read with the sweep and the facility events by `accounting_borrowings`. The book's Borrowings tab rolls each facility from opening to closing, shows the rate, interest and fees accrued and paid, the payable, the expense and the sweep, and ties 2200 and 2210 to the trial balance. The Positions and Roll-forward tabs leave the facilities out; the Positions P&L tie adds the cost of borrowing.

**Rate adjustments, true-ups and principal methods (2026-12-03).** Migration `20261210110000_accounting_adjustments_methods`; no seed rows.

- **Rate adjustments.** An interest contract with `CONTRACT_KIND` = ADJUSTMENT adds `CONTRACT_SPREAD_BPS` to the rate for its days (default interest, a covenant step-up, a pricing grid step: `CONTRACT_ADJUSTMENT_REASON`) without starting a new interest period, so the fixing, pay date and PIK date stay. It applies to all principal or, for default interest, only to interest overdue (`CONTRACT_ADJUSTMENT_APPLIES_TO`), and is paid with the period or on demand (`CONTRACT_ADJUSTMENT_PAYS`); a PIK election of Full (or rate type PIK) pays it in kind, except on overdue amounts, which are always cash. `cashflow-engine/adjustments.ts` holds the reading; `resolveTerms` keeps adjustment contracts out of the period-setting contracts and returns them as `InstrumentTerms.adjustments`.
- **Overdue amounts.** For default interest on overdue amounts the accrual works out what was due by each pay date from its own segments, less the interest received by each day (an INCOME event's lines on the role the interest accrual debits), and accrues the adjustment on what is overdue in a segment of its own (`adjustment.appliesTo` = OVERDUE, face = the amount overdue). The projection does not project default interest.
- **Interest true-up.** `accounting/true-up.ts` groups each position's segments by payment period and sets the cash interest accrued (on the principal as the books now have it) against the interest received for it: Settled, Owed back (a backdated paydown: more was received than the principal now earns), Short, Unpaid, Not yet due, Began before the books, or No rate on file (nothing accrued, so the receipt is not set against it). An excess first pays earlier due payments still short, oldest first, and says so in the payment's note. Kept on `accounting.runs.true_ups`; `accounting_activity` returns the latest run's as `trueUps`; the position's Activity tab shows Interest due and received.
- **Restated by.** `accounting_write_run` keeps each day's P&L before it replaces the computed entries, and after. The days that moved, of those the run before had booked or dated before it, and the events recorded since that run and dated before it, are `accounting.runs.restated`, read by `accounting_restated`. The book's Close tab notes what the last run restated under Where the year stands.
- **Principal methods.** On the facility's contract: `CONTRACT_AMORTIZATION_METHOD` (Fixed schedule, Percent of original, Percent of outstanding, Level payment, Bullet), `CONTRACT_AMORTIZATION_RATE` (% a year, for the percent methods) and `CONTRACT_PREPAYMENT_APPLICATION` (inverse order, the default; direct order; pro rata, which recasts every installment). The latest contract stating a method outranks the security's schedule and the deal's. Level payment solves the annuity over the due dates left and re-solves it when the rate changes or a pro-rata prepayment comes in.
- **Discount and premium by facility.** `accounting.policies.security_id` sets a policy for every position holding a security; a position's own row outranks it and it outranks a book's. New policy `AMORTIZATION_RECAST`: Prospective (the default: a new level yield over the life left) or Retrospective (re-solve the yield from the lot's start and catch up the carrying value at once). The facility's Accrual terms tab sets both under Adjustments, principal and discount.

**Book tabs on a position and a facility (2026-12-03).** Migration `20261211100000_accounting_position_ledger`; no seed rows.

- A position (in its book) has the book's **Daily P&L**, **Trial balance** and **Journal**, kept to the position's own lines. The trial balance lists only the accounts the position posts to, opening from the position's balance brought forward. Today, Coverage, Borrowings and Positions are book-level only; the position's Activity already lists its transactions and its P&L build is its roll-forward.
- A facility (across its holders) had **Roll-forward**, **Transactions**, **Daily P&L**, **Trial balance**, **Journal** and **Tax lots**, added up over the holders' positions in their books; since 2026-12-07 they sit inside its Positions, Activity, P&L and Ledger tabs. Transactions reads each holder book's `accounting_transactions` and keeps the holders' positions.
- `accounting_activity` returns `broughtForward` (each position's account balances before the period) and, when more than five positions are read, `accrualDays`: each day's accrual entry per account and cause added up across them, with how many positions. The facility shows those as one line per account a day ("Daily accrual, all holders").
- One builder: `LedgerSlice` and `sliceFigures`, `pnlTabData`, `trialBalanceTabData`, `journalTabData` and `lotsTabData` in `accounting/tabs.ts` build the book's tabs and the position's and facility's (`positionTabs`, `facilityTabs`), so `read_surface` reads them the same way.

**Bond coupon schedules and accrued interest (2026-12-04).** Migration `20261212100000_accounting_bond_coupons`; seed rows in `supabase/seed/accounting_standard.sql`.

- A security states its coupon schedule with `INTEREST_ACCRUAL_DATE` (Dated Date), `FIRST_COUPON_DATE`, `PENULTIMATE_COUPON_DATE` and `COUPON_END_OF_MONTH`, beside its frequency, day count and maturity. With any of the three dates on file, its interest periods are its coupon periods (docs/CASHFLOW_ENGINE.md, "Coupon schedules"), not calendar period ends: interest accrues to each coupon date unadjusted and is paid on it moved onto a business day. Actual/Actual ICMA measures an odd first or last period against its quasi-coupon periods. A security without them accrues as before, so loans are unchanged.
- A trade's accrued interest is a receivable bought or sold, not cost and not income. A purchase between coupons pays the seller the interest from the last coupon to the settle date; the buyer's lots accrue from the settle date (`FaceMove.accrualDate`), so the coupon clears what was paid plus what was accrued. A sale receives the interest on the face sold, and the seller stops accruing at the settle date.
- Where the amount comes from, in order: a cash flow of its own (types Accrued interest bought or sold, effects `INTEREST_BOUGHT` and `INTEREST_SOLD`, which post themselves); the trade's `CASHFLOW_ACCRUED_INTEREST`; else, for a security with a coupon schedule, the engine (`accounting/bond-trades.ts`, `accruedInterestAt`): face x the period's cash rate x the day count from the period start to the settle date, flagged `ACCRUED_INTEREST_BY_ENGINE`. A given amount that differs from the schedule by a cent or more is flagged `ACCRUED_INTEREST_DIFFERS`; the difference stays in interest receivable.
- The settle date is the trade's `CASHFLOW_SETTLE_DATE`; else, for an event type with `accrued_interest` (Purchase and Sale in the standard setup) on a security with a coupon schedule, `SETTLEMENT_CYCLE_DAYS` business days (weekends only) after the trade date; else the trade date. The event keeps `settleGiven` and `accruedInterest` in its detail, and `accounting_run_inputs` returns them. `CASHFLOW_FACE_AMOUNT` gives the face traded when it is not the amount paid.
- Posting: GAAP debits interest receivable and credits cash for interest bought, the other way for interest sold; Cash debits or credits interest income, so a cash basis takes only the net interest earned. Causes `INTEREST_PURCHASED` and `INTEREST_SOLD`: the roll-forward shows them as added and relieved, and the P&L in interest.
- The interest true-up counts interest bought (negative) and sold as received within the coupon period the settle date falls in, so a coupon after a purchase is settled, not owed back.
- The facility's Accrual terms tab shows **Coupon schedule** (`bondCouponsOf`, read through the same terms resolver): the dates on file, frequency, maturity, end-of-month rule, settlement cycle, the coupon period at the end day and the coming coupons.

**The books and the entity model: As Of, Known, figures on the position, the watch, elections and lineage (2026-12-04).** Migrations `20261213100000` (the book's client through the shared reader), `20261213110000_accounting_as_known_runs`, `20261213120000_accounting_position_figures`, `20261213130000_accounting_watch` and `20261213140000_accounting_elections`; seed rows in `supabase/seed/accounting_standard.sql`.

- **As Of picks the day, Known picks what was known.** The page and `read_surface` read the top bar's As Of, Known and view scope (no To control: the period runs from From through As Of). An entry counts on the day it belongs to, `accounting.entry_day(accounting_date, adjusts_date)`: a prior-day adjustment for a locked day counts on the day it corrects, and the journal shows its booking date beside it. So a paydown dated 20 November and booked on 4 December, after November is locked, is in the November balances at As Of 30 November with Known now, and absent with Known at the month end.
- **The books as known at an earlier time.** A Known before now reads an as-known run (`accounting.runs.kind` = AS_KNOWN, `knowledge_at` to the minute): `runBook(..., { knowledge })` asks `accounting_run_inputs` for the values, links, coverage, locks, posted entries and manual events as recorded then, and `accounting_write_known_run` writes its rows tagged `as_known_run`, which no live reader, lock or post sees (`accounting.in_books`). The query returns the cached run for that minute or queues `accounting.as_known` (one per book, basis and minute) and answers pending; the page says "Working out the books as known at ..." and asks again. When there is nothing to show (no coverage set by then, or the job finished without a run) it answers none with the reason, and a job that failed in the last ten minutes is answered failed, so the page stops asking (`20261213150000`). Runs older than 7 days are pruned by the same job (`accounting.drop_known_runs`). Chart, posting rules and client-wide policies are today's: they keep no history. A facility read at an earlier Known reads each holder's book from its as-known run and the contracts as on record then (`readAccountingFacility`, 2026-12-11); the engine's as-known run reads security terms and interest contracts as known then too (`loadSecurityTermRecords` with `knowledge`).
- **The fund's own records as known then (2026-12-11, `20270110250000_accounting_fund_as_known`).** A book read at an earlier Known passes its as-known run to the fund-level reads too: `accounting_capital`, `accounting_fees_and_carry`, `accounting_owner_allocations`, `accounting_structure`, `accounting_consolidation` and `accounting_admin_book` take `p_run_id` and read classes, interests, capital events, carry terms, fee and carry accruals, kept allocations, holdings, part keepers and the administrator's journals as on record at the run's instant (`set_at` / `recorded_at` by then and not superseded by then, `accounting.alive_at`), and their ledger balances from that run, each entry on its own day (`accounting.entry_day`). Another entity reached through holdings is read from its own as-known run for the same instant (`accounting.run_at`); with none yet the read marks it `knownRunMissing`, and the page asks for those runs and answers pending until they are worked out (`knownFamilyFor`). The month-end close status, the prior-period schedule and the manual journal queue stay as they stand now: they are where the work is, not figures. Bill (Dec 11): the ledger always respects both As Of and Known.
- **Figures on the position.** `accounting.measures` (seeded) says what each figure adds up: account roles with a sign, face from the face moves, or both. `accounting.register_basis_attributes` makes `ACCT_<BASIS>_<MEASURE>` on POSITION for each basis (cost, amortized cost, unamortized discount, accrued interest, realized and unrealized gain, funded par, and mode from coverage), section Accounting, not editable, assigned to the position template; a trigger registers a new basis. Every live run writes them after its books: the worker calls `accounting_write_position_figures` for four positions at a time (`FIGURE_BATCH` in `accounting/run.ts`), so no one call outlasts the 8 second limit the worker's calls run under; `accounting_write_run` still writes them in its own call when `p_write_figures` is left true. Each call works out each day's end balance per position and figure, the days it changes, compared with the open values from source ACCOUNTING, written through `golden_master.write_derived_slices(..., 'ACCOUNTING')` from the first slice that differs. The writer ends and writes values in bulk, with the source preference worked out once per figure (20261226100000): a run that moves a year of accrued interest on a 13-position book writes about 4,500 values in 5 to 9 seconds on hosted, where row by row took 20 to 40. A failed figures call leaves the books written; the next run writes the figures again. Values are bitemporal, so a backdated booking adds a new version from its own day and a read at an earlier Known still sees the old one; a month close pins its knowledge instant, so the figures current at the close stay readable at that Known. As-known runs never write. A position that leaves a book keeps its last figures. The engine's figures do not outrank the standard attributes (`POSITION_COST`, `FUNDED_PAR_AMOUNT`): that needs its own precedence decision once a book is a book of record.
- **The watch.** `public.job_run_accounting_watch()`, job `accounting.watch` every minute (seeded schedule), scans values written since a cursor per client and kind of record (`accounting.watch_cursors`) with `ops.workflow_trigger_value_changes`, walks the records to the books they feed along `accounting.watch_paths` (position, cash flow, security, facility and facility draw, seeded) with `compliance.walk_each`, and queues one `accounting.process` run per book (dedupe `accounting-watch:<book>`). Calculated attributes and the engine's own figures are not watched, so a run never wakes another. While a book's run is working the cursor waits, so a value it may not have read is picked up again. A client's first watch starts from now. Not watched: a link with no value change, interest contracts and FX quotes; the daily run covers them. An idle scan takes about 40ms on hosted. Measured on hosted on 2026-12-04: a 100,000 paydown dated 20 November, booked on the Bond Test Fund's test bond at 18:48:10 UTC, was queued by the watch at 18:49:04 and its run finished at 18:49:08, so `ACCT_GAAP_FUNDED_PAR` read 900,000 58 seconds after the booking. At As Of 30 November it reads 900,000 with Known now and 1,000,000 with Known 18:47, and the page shows the paydown in November only with Known now.
- **Elections on the record.** `accounting.policy_keys` (seeded) lists the five elections; `accounting.register_basis_elections` makes `ACCT_<BASIS>_<POLICY>` STRING attributes on the fund, position and security templates. `accounting_set_policy` with a book, position or security writes the attribute (source MANUAL, dated from its From); without one it keeps the client-wide row in `accounting.policies`. `accounting/elections.ts` reads them through the shared value reader as known at the run's knowledge, each version back through its valid-from, and puts them in front of the client rows, so `policies.ts` resolves both the same way.
- **Lineage.** An event from a cash flow carries `source.kind` POSITION_CASHFLOW and its id. The book's Transactions and Journal and the position's Activity show its date, cash and face bound to the cash flow's `CASHFLOW_DATE`, `AMOUNT` and `CASHFLOW_FACE_AMOUNT` (`accounting/lineage.ts`, `FlowDate` and `flowRows` in `PositionViews.tsx`), so right-click opens its sources. Mark and facility movement rows, and accrued interest on a trade, are not bound yet.

**Still to do in phase 1**
- Deal bookings emitting trade events with face and price. Today a buy comes from a PURCHASE cash flow and is taken at par (or at its Face Amount when one is on the cash flow), which is flagged.
- Manual journals from the page: done, Ledger > Manual journals and Accounting > Journals (docs/JOURNALS.md).
- Specific-lot designation from the page (the engine relieves specific lots when a sale names them).
- Terms over time: the store reads a position's terms as of today, so a coupon that changed mid-window is applied to the whole window.
- Settlement dates from cash rec. A trade's own Settle Date, or a bond's settlement cycle, is used today.
- Expectations and outstanding activities.
- Per-position coverage from the page (the database and engine support it).
- One start day per book across bases: opening events are keyed by book and position, so a second basis must start on the same day until openings are keyed by basis.

### Workflows (built 2026-12-04)

**Workflows** is one item in the Accounting tree (redesigned 2026-12-07). Its tabs are **Inbox**, **New loan**, **Global activity** (Global paydown until 2026-12-15), **Contract roll**, **Cross transfer**, **Restructuring**, **Write off interest**, **Non-accrual** and **History**. Each workflow goes **Set up**, **Check**, **Approve** and **Booked**. Beside Check, **What this will book** and **Checks** stop or warn before anything is written. The Inbox (`accounting/workflow-inbox.ts`, pure) lists rolls due within 30 days, negative accruals, overlapping contracts and run flags, each with the next step. History lists every booking with its rollback, and the rollback rules. A booking can be rolled back until its effective day is locked in a book it touches (`lockedOver` in `workflow-store.ts`). A workflow can be saved as a **draft** with its inputs (only its maker sees it), and sent to a second person for **approval** (maker-checker). With maker-checker on for the client (`accounting.workflow_settings`), `accounting_workflow_begin` refuses a workflow booking: the maker asks for approval, and an approver who manages every book touched books it from the Approve step or Check (`approveWorkflow` plans it again from the kept inputs; the database refuses the maker). An approver can send it back with a reason; a rolled back booking can be reopened as a draft (migration `20261231100000_accounting_workflow_drafts_approval.sql`, tested in `scripts/db-tests/accounting-workflow-approval.sql`). Not built: a second approver to roll back an approved booking. Planning is `accounting/workflows.ts` (pure, tested in `workflows.test.ts`); reading, booking and rollback are `accounting/workflow-store.ts`; the tabs, checks and history are `accounting/workflow-tabs.ts`, published by the page and read by read_surface as "Accounting: workflows"; the screen is `WorkflowViews.tsx`.

A workflow writes only what the ledger already reads: cash flows on positions (POSITION_CASHFLOW) and interest contracts. Nothing posts directly.

- **New loan** (added 2026-12-07, `accounting/new-loan.ts`, pure, tested in `new-loan.test.ts`; migration `20261231110000_accounting_new_loan_workflow.sql` adds the kind). A loan funded by one fund, booked in one go: the security and its borrower (an issuer on file of the name given, else a new one), one `INTEREST_CONTRACT` per pricing period (each ends where the next starts; a period paid in kind is `CONTRACT_PIK_ELECTION` FULL, so a PIK toggle is a PIK period between cash ones), the position, a PURCHASE at face times price (the discount is OID) and each up-front fee. Dated back, it also books the paydowns given (PREPAYMENT at par) and, with Book past interest and PIK, each interest period paid by today: INTEREST on the pay date and PIK at the period end, at what `accrue` and `interestTrueUps` work out on the contracts it writes, with PIK raising the face later periods accrue on. Before it, booking a loan took a record at a time: issuer, security, position and each cash flow from + New Record and their links by hand, then each contract on the facility's Accrual terms.
- **Global activity** (widened from Global paydown 2026-12-15; the kind's code is still `GLOBAL_PAYDOWN`, so no migration). An activity on a facility, split over every holder by its face over the facility's global outstanding (entered, else `CURRENT_OUTSTANDING_AMOUNT`, else what the platform holds), cents to the largest. The input's `activity` says which: `PAYDOWN` (a PAYDOWN cash flow at par; each basis relieves lots by its paydown relief policy), `INTEREST` (an INTEREST cash flow; with no amount each holder takes its accrued receivable, and an amount over or short of the accrual is a warning), `DRAW` (a DRAW cash flow: face is the holder's share and cash is face times the price given, par when blank; a draw is not capped by the outstanding) or `FEE` (a FEE or COMMITMENT_FEE cash flow). `amounts` sets a holder's amount by hand in place of its share; `positionId` books one holder only, the amount its own. Planned by `planGlobalActivity` in `workflows.ts`.
- **Contract roll.** Lists live floating contracts ending in a window (45 days either side of As Of by default) with no later contract in their currency, before maturity. The new version starts on the old end (ends are exclusive), runs one reset period (reset frequency, else payment frequency, else a quarter), copies every term, and takes the fixing given or none (the accrual reads the curve; no fixing is made up). Changed terms go into the new version. The old contract is written ROLLED from the new start.
- **Cross transfer** (carryover). A TRANSFER_OUT on each position sent and a TRANSFER_IN on the receiving fund's position (created when it holds none), linked by CASHFLOW_CARRY. Engine effects CARRY_OUT and CARRY_IN: each basis relieves the lots by its lot relief policy at carrying value (no gain), and the receiver opens the same lots, with their trade dates, cost, amortization (unamortized discount, premium and fees are in cost and amortization) and unrealized, amortizing from the day they arrive. Accrued interest goes as stated on the cash flows (`CASHFLOW_ACCRUED_INTEREST`, prefilled from the receivable). Both sides go through 1190 Transfers and exchanges clearing, which nets to nil; the roll-forward shows carries in "Brought in or carried". A receiving book works out the sender's carry out from the sender's own events in the same run (`externalCarries` in `run.ts`), and a sender's run asks the receivers to run again.
- **Restructuring**, chosen per booking. Carry over: RESTRUCTURE_OUT and a RESTRUCTURE_IN per tranche with `CASHFLOW_CARRY_SHARE` = the tranche's share of new face; no gain. Fair value: EXCHANGE_SALE at the tranches' fair value (face times price) and EXCHANGE_PURCHASE per tranche, settled through clearing; the difference from carrying value is realized. A tranche not on file is created from the old note's terms, issuer and contract in force, with its own spread, fixed rate and maturity.
- **Carrying value at the event.** The engine takes an event on a day before that day's accrual and amortization, which go to whoever holds the position at the day's end. So the workflows read each position's face, cost and unrealized at the day's close, and its amortization and accrued interest less what accrued and amortized that day. Read at the close, a restructuring carried the day's interest into the tranches and the tranches accrued it again (found on Bond Test Fund, 2026-12-04).
- **Booking** works the plan out again from what is on file (a stale preview cannot be booked) and refuses while anything blocks. `accounting_workflow_begin` checks accounting.manage on every book; records go in with the caller's client; values go in one `golden_master.write_values`; `accounting_workflow_finish` logs what was written in `accounting.workflow_batches`; every book touched is asked to run. A booking that stops part way is FAILED and lists what it wrote.
- **Rollback** needs a reason. Nothing is deleted: the batch's cash flows are written PAYMENT_STATUS REVERSED ("Rolled back", which the store skips), its contracts CANCELLED, and each value it changed put back, from the same days, as current knowledge. The books as known before still show the booking; a locked day takes it as a prior-day adjustment. A single cash flow is rolled back from its row on the Transactions tab (a TRANSACTION_ROLLBACK batch); one a workflow wrote is refused there and its booking named, because its carry out and in go back together.
- **Write off interest** and **Non-accrual** (added 2026-12-11, `accounting/interest-shortfalls.ts`, pure, tested in `interest-shortfall-workflows.test.ts` and, for the engine, `interest-shortfalls.test.ts`; migration `20270140100000_accounting_interest_shortfalls.sql` adds the kinds). See "Short and late interest" below.
- Blocking flags CARRY_MISSING (a carry in whose out took nothing) and CARRY_OVER_SHARED (carry ins taking more than all of one out) stop the next lock.

Not yet: an undrawn commitment does not move with a transfer (book Commitment decrease and increase); realized FX is not booked on a carry; positions and tranches a rolled back booking created stay on file with nothing in them; no second approver.

#### Posting on the page (built 2026-12-15)

Asked for on 2026-12-15: interest payments, draws and principal payments had no posting screen on the facility, a roll meant leaving the facility for Workflows, and nothing showed the ledger impact at once.

- **Post activity** is a menu in the header controls of a facility, a position and a fund (`PostMenu` in `apps/web/components/accounting/PostViews.tsx`), shown to people who can manage the books with Known cleared. On a facility it posts Interest payment, Principal draw, Principal payment, Fee received and Contract roll in place, opens Restructuring in Workflows with the facility chosen, and links to Agent notices. On a position it posts the four activities on that position alone, opens Write off or reserve interest, Non-accrual and Cross transfer in Workflows with the position chosen, and links to Journals, Adjust a position. On a fund it opens New loan and Cross transfer in Workflows, Journals, New journal, and the fund's own Capital, Fees and carry and Close.
- **In place** means the posting panel (`PostPanel`) takes the place of the thing's tabs, with `?post=interest|draw|payment|fee|roll` in the URL. It is the Global activity or Contract roll workflow with the facility (and the holder) fixed: Set up, then Check, then Book. It plans and books through the same `planWorkflow` and `bookWorkflow`; there is no second booking path. A contract on a facility's Accruals tab has a **Roll** button that opens the roll with that contract ticked; on a facility's page every contract open to roll is listed, whenever it ends.
- **Journal entries at Check.** The preview resolver calls `previewWorkflow` (`workflow-store.ts`), which adds `plan.journal` from `planJournal` (`workflow-journal.ts`, pure, tested): each planned cash flow through the client's event types and posting rules on each basis the fund keeps, as debits and credits by account. It covers purchases and draws, interest, PIK and paydowns; anything else carries a note that the run works it out. It is a preview of the entries; the ledger is still written only by the run. The published Check step carries `journal` and `journalByAccount`.
- **After Book** the page goes back to the thing's Activity tab and shows "Booked", then asks for the books every three seconds until each fund the posting touched has a run finished after the booking, and reads the page again. After three minutes it says the books have not finished and points to Run the books on Close.

### Short and late interest (built 2026-12-11)

When a payment comes in short or late, the GAAP receivable (1100) holds what is still owed and the payment's true-up reads Short or Unpaid. The Inbox shows each such position (**Interest short**, **Interest unpaid**) with what is still owed, from the books' last run, and a next step.

- **Write off interest** writes one cash flow that moves no cash. INTEREST_WRITE_OFF posts Dr Interest income, Cr Interest receivable (cause INTEREST_WRITTEN_OFF) and settles the oldest payment still owed, whose true-up then reads Written off. INTEREST_RESERVE posts Dr Interest income, Cr Reserve for uncollectible interest (1105, role INTEREST_RESERVE, a control account; cause INTEREST_RESERVED); INTEREST_RESERVE_RELEASE reverses it (RESERVE_RELEASED). The reserve is a roll-forward balance (`interestReserve`), netted in GAV and receivables. A cash basis books none of them: it never took the interest in.
- **Non-accrual** writes the position's IS_NON_ACCRUAL with a valid-from day. The store reads the flag's history as known at the run's Known (`flagHistory`, walking back by valid-from) into dated periods. From a period's first day the engine stops accruing interest, PIK and overdue interest and stops amortizing; on that day it reverses the positive interest and PIK receivable (NON_ACCRUAL_REVERSAL, NON_ACCRUAL_PIK_REVERSAL: Dr income, Cr receivable) and the true-ups read Reversed on non-accrual. An INTEREST receipt while on non-accrual posts by INTEREST_ON_NON_ACCRUAL (Dr Cash, Cr Interest income). Taken off, accrual starts again from the day; what was reversed is not put back. An undated flag on file still means on non-accrual for the whole books.
- The Inbox suggests **Consider non-accrual** once a payment has been unpaid 90 days (`NON_ACCRUAL_DAYS`).

Not yet: cash on non-accrual applied to cost (cost recovery) by policy; a write-off of principal; the cash rec posting or expecting cash from the schedule.

### Equity investments (built 2026-12-15)

The engine books a private equity holding from its first close to its exit with the same events, lots and posting rules as a loan. Nothing about a client or a deal is in code: an equity holding is one whose security's `INSTRUMENT_TYPE` is an equity type (`EQUITY_INSTRUMENT_TYPES` in `accruals.ts`: EQUITY, COMMON_EQUITY, COMMON_STOCK, PREFERRED_EQUITY, PREFERRED_STOCK, WARRANT, LP_INTEREST, FUND_INTEREST), and every difference is an event type, a role, an account or a rule in `supabase/seed/accounting_standard.sql`.

**How it is held.**

- **Shares are the lot's face.** A cash flow's Face Amount is the number of shares. A purchase that gives none is flagged (FACE_ASSUMED_PAR, in words about shares).
- **Each close is a lot.** A first close, a second close and a follow-on are each a Purchase cash flow, so each is a lot with its own date, shares and cost. A sale relieves them by the book's Lot relief election, or the closes named on it (Specific lots). Shares still to be bought at a later close are an unfunded commitment (Commitment increase), drawn down by the purchase.
- **Each share class is a security, so a position.** Series A preferred and common sit side by side under the deal with their own lots, marks and income. One class converts into another at carrying value (CONVERSION_OUT and CONVERSION_IN, a carry): the lots keep their cost, trade dates and unrealized and take the new number of shares from the in cash flow.
- **Cost does not amortize.** An equity holding's amortization method defaults to None, so cost never accretes towards the share count and no maturity is asked for. The Amortization method election still overrides it for one security (a mandatorily redeemable preferred bought at a discount).
- **Nothing accrues without a contract**, and that is not flagged. Preferred equity is the exception: see below.

**Event types.** A close is BUY and a partial realization SELL, as for a loan. Equity adds:

| Event type | Effect | Cash flow types | What it books |
|---|---|---|---|
| TRANSACTION_COST | COST_ADJUSTMENT | TRANSACTION_COST, DEAL_COST, CAPITALIZED_COST, PRICE_ADJUSTMENT_PAID | Dr Investments at cost, Cr Cash. The cost goes into the open lots by shares; paid before the first close, it goes into that close's lot (COST_PENDING until then) |
| DEAL_EXPENSE | INCOME | DEAL_EXPENSE, BROKEN_DEAL_COST | Dr Deal and transaction costs (5710), Cr Cash |
| RETURN_OF_CAPITAL | RETURN_OF_CAPITAL | RETURN_OF_CAPITAL, CAPITAL_DISTRIBUTION, PRICE_ADJUSTMENT_RECEIVED | Dr Cash, Cr Investments at cost, Cr Realized gain for what a lot receives beyond its cost. Shares do not move |
| REDEMPTION | SELL | SHARE_REDEMPTION, SHARE_BUYBACK, TENDER_OFFER | A sale to the issuer |
| WRITE_OFF | WRITE_OFF | WRITE_OFF, WORTHLESS | Lots relieved for what is received, usually nothing: a realized loss, with the unrealized reversed. All the shares when it names none; needs no amount |
| STOCK_SPLIT | SPLIT | STOCK_SPLIT, STOCK_DIVIDEND, BONUS_ISSUE | Face Amount is the shares added, to each lot pro rata. Nothing posts; needs no amount |
| REVERSE_SPLIT | REVERSE_SPLIT | REVERSE_SPLIT, SHARE_CONSOLIDATION | Face Amount is the shares taken out, pro rata. Nothing posts |
| DIVIDEND_DECLARED | DECLARED | DIVIDEND_DECLARED | GAAP: Dr Dividends receivable (1130), Cr Dividend income. Cash: nothing |
| DIVIDEND | INCOME | DIVIDEND | GAAP: Dr Cash, Cr Dividends receivable for what was declared, Cr Dividend income for the rest. Cash: Dr Cash, Cr Dividend income |
| DIVIDEND_WRITE_OFF | INCOME | DIVIDEND_WRITE_OFF | GAAP: Dr Dividend income, Cr Dividends receivable, up to what is still owed. Cash: nothing |
| PIK_DIVIDEND | PIK | PIK_DIVIDEND, DIVIDEND_IN_KIND | Face Amount is the shares added. GAAP: Dr Investments at cost, Cr Dividend income paid in kind (4210). Cash: the shares only |
| WITHHOLDING_TAX | INCOME | WITHHOLDING_TAX, DIVIDEND_TAX | Dr Tax withheld on investment income (5700), Cr Dividends receivable or Dividend income: the dividend is income gross |
| ESCROW_RELEASE | INCOME | ESCROW_RELEASE, HOLDBACK_RELEASE, DEFERRED_CONSIDERATION | GAAP: Dr Cash, Cr Escrow receivable (1140), and Realized gain for anything beyond it. Cash: Dr Cash, Cr Realized gain |
| ESCROW_WRITE_OFF | INCOME | ESCROW_WRITE_OFF, ESCROW_CLAIM | GAAP: Dr Realized gain, Cr Escrow receivable. Cash: nothing |
| EARNOUT | INCOME | EARNOUT, EARN_OUT, CONTINGENT_CONSIDERATION | Dr Cash, Cr Realized gain |
| SALE_COST | INCOME | SALE_COST, SELLING_COST | Dr Realized gain, Cr Cash |
| CONVERSION_OUT, CONVERSION_IN | CARRY_OUT, CARRY_IN | the same codes | One share class into another at carrying value, through clearing |
| EXERCISE_OUT, EXERCISE_IN | CARRY_OUT, CARRY_IN | EXERCISE_OUT, WARRANT_EXERCISED; EXERCISE_IN, WARRANT_EXERCISE | A warrant exercised: its cost carries into the shares received, and the strike in the in cash flow's Amount is Dr Investments at cost, Cr Cash |
| PREFERRED_DIVIDEND_ACCRUAL, PREFERRED_PIK_ACCRUAL | INCOME | made by the engine | The day's accrual on preferred equity with a contract |

**Warrants.** A warrant is an equity holding in units (INSTRUMENT_TYPE WARRANT): it is marked and sold as any other, and one that expires is a Write-off. An exercise is a carry with a purchase in it: Exercised (EXERCISE_OUT) on the warrant takes out the units exercised, all or part, and Shares from an exercise (EXERCISE_IN) on the share position names it, with the shares received in Face Amount and the strike paid in Amount. The new lot's cost is the warrant's cost carried in plus the strike, no gain is booked, the warrant's unrealized moves with it, and other lots of the same shares are left alone. A cashless exercise leaves Amount blank and gives the smaller number of shares. Because the engine treats any carry in whose rules take AMOUNT as a purchase, the lot is held from the exercise day, not the warrant's; a conversion's rules take none, so its lots keep their original dates.

**Escrow on a sale.** A sale or redemption's cash flow carries the cash in Amount and what was held back in Deferred Proceeds (`CASHFLOW_DEFERRED_PROCEEDS`). On a basis whose sale rules have a DEFERRED_PROCEEDS line (GAAP), the gain is on the two together and the held-back part is Dr Escrow receivable. On Cash the gain is on the cash, and the release is gain when it comes in, so both bases reach the same total.

**Declared income.** A DECLARED event's debit is remembered by position and role. An income event whose rules carry the amount key RECEIVABLE_SETTLED settles what is owed there first, up to its amount, and takes the rest by INCOME_UNDECLARED. That one mechanism serves a dividend received, tax withheld, a dividend written off, an escrow release and an escrow write-off; the receivable never goes below nothing.

**Preferred equity with a contract.** A preferred whose security has interest contracts (or rate terms of its own) accrues on them exactly as a loan does: the same rate types, day counts, periods and PIK capitalization. The differences are where it posts and what does not happen:

- The day's cash accrual posts by PREFERRED_DIVIDEND_ACCRUAL (Dr Dividends receivable, Cr Dividend income) and its accrual in kind by PREFERRED_PIK_ACCRUAL (Dr PIK receivable, Cr Dividend income paid in kind), in place of the interest types. A basis with no rules for them falls back to the interest types, so nothing is left unposted.
- A dividend received settles Dividends receivable in full, as interest received settles interest receivable, and counts as a receipt for the payment true-up.
- In-kind dividends are capitalized at each payment period's end by the engine's PIK event: into cost and into face.
- The accrual base is the lot's face. Hold an accruing preferred at its liquidation preference (face = the amount the rate applies to), not at a share count, so the contract rate applies to the right amount and capitalized dividends add to it.
- Cost does not accrete to the liquidation preference unless the Amortization method election says so for that security.

**Chart, roles and statements.** Five roles and accounts are added to the shared chart: DIVIDEND_RECEIVABLE 1130 and ESCROW_RECEIVABLE 1140 (control accounts, open to a position adjustment), PIK_DIVIDEND_INCOME 4210, WITHHOLDING_TAX 5700 and DEAL_EXPENSE 5710, each with its NAV chart line. Cost stays in Investments at cost (1200), unrealized in 1300, dividends in 4200 and gains in 4500, shared with debt. The position roll-forward has two more balances, Dividends receivable and Escrow and deferred proceeds receivable, shown when a holding has them and included in the tie.

**The cash rec.** The cash flow types that move no cash (splits, declarations, write-offs, dividends in kind, tax withheld, conversions) are off the bank rec, and costs paid are cash out.

Not yet:

- No workflow books an equity investment in one step. A close, a realization or a corporate action is a cash flow on the position, loaded or entered, as any other; the securities and positions for each share class are created as records.
- Screens still label the lot's face Par or Face for an equity holding, and the Unamortized Discount figure (funded par less amortized cost) has no meaning for one.
- Non-accrual reverses interest and PIK receivable, not dividends receivable, and the opening balance brings accrued income into interest receivable. For an accruing preferred, move either by a position adjustment.
- Shares are kept to two decimal places, as face is.
- The cost of a loan bought with detachable warrants is not split between the two; each comes in at the cost on its own purchase.
- A liquidation preference per share, so an accruing preferred can be held in shares; cash in lieu of fractional shares on a split; and a fund interest's capital calls and distributions read from the investee's notices.

### Later: fund accounting

Built on these books once they are in place: fund-level expense accruals, management fees and carry (moving the calculation in `nav-pack.ts` to one shared module), investor allocation and capital accounts, capital calls and distributions, and the fund's trial balance against its administrator's in the NAV pack.

## How this competes

Broadridge's Sentry, Allvue and VPM are established, and much of their depth is in coverage of instruments and operational detail that this plan reaches over its phases. Where this design differs in kind:

- **Every ledger from one event log.** GAAP, Cash and each tax ledger cannot drift apart, and every difference traces to the event and policy behind it.
- **Daily P&L that explains itself.** Each day's P&L is that day's journals by cause, with late items shown as prior-day adjustments rather than silently restating a reported day.
- **Bitemporal books.** What the books said for any day as known at any instant, with locked days and certified months pinned.
- **Right-click to the document.** Every figure walks back through journal, event and calculation to the notice, agreement, trade file or bank line behind it.
- **Agents do the reading, people decide, the engine posts.** Notices, amendments and confirmations become proposed events; refinancing tests are drafted with their working; breaks are explained by cause.
- **Preview before posting.** A refinancing, transfer or call runs through every ledger in a provisional scope before anyone approves it.
- **Forecast and books agree.** One engine projects cashflows and books accruals.
- **The client's ledger stays theirs.** Mappings, segments and file layouts are data, so a new client's general ledger is set up, not built, and their trial balance is reconciled back to ours every day.
- **Lender and agent on one engine.** The global event an agency desk creates is the one our own positions are allocated from, and the notices it sends are built from the same allocation, so the agent's register, its notices and the lender's books cannot disagree.
- **Configured, not customized.** Policies, charts, posting rules, event types, jurisdictions and notice templates are data.

## Decisions

Agreed in review, 2026-12-03:

1. **Investment accounting first.** Fund accounting comes later and builds on it.
2. **GAAP and Cash ledgers first;** US and European tax ledgers next, on the same design.
3. **Posting is daily,** for daily P&L. Each day locks; late knowledge is a prior-day adjustment in the open day.
4. **The page is Accounting, in the app,** not a surface.
5. **Clients may keep an external general ledger.** The platform maps its journals to their chart and segments and feeds them batches.
6. **Phase order stays:** agency follows the life-cycle workflows.

Proposed with this plan:

7. **Events, lots, segments, schedules and journals live in the `accounting` schema,** not the attribute ledger; summary figures are DERIVED attributes.
8. **One event log; every basis is computed from it.** Basis differences, and a European jurisdiction's adjustments to its accounts basis, are policy data.
9. **Accrual and projection share one engine.** No second day count, rate builder or period loop.
10. **Facilities are kept global and positional.** Positions hold shares of the facility's contracts, never their own copies. A notice is processed once, as a global event, and the engine allocates it to lender of record, book, position and lot; positional amounts are derived, never entered, so a late trade re-allocates without the notice being processed again.
11. **Superseded runs:** keep the locked set for each day and a log line for each earlier recompute; drop the superseded journal lines.
12. **The engine runs in the worker, in TypeScript.** Postgres holds inputs, results and the queue, and enforces the invariants.
13. **Agents propose events; they never post.**
14. **Accounting is switched on per client, and coverage decides per book and position,** by basis, mode (reporting only, shadow, book of record) and date. Screens read golden values either way and do not branch on it.
15. **Expectations drive outstanding activities.** What the terms say should happen is written down; notices, events and cash meet it; what is unmet is outstanding and is counted with the app's other tasks.
16. **Agency runs the same engine the other way.** As agent we create the global event and allocate it to every lender on the register with the same interpreter, generate each notice from that allocation, and allocate our own positions from the same event. Third-party holdings live on the register, never as our positions. Agency is its own client switch. The platform instructs no payments; it produces payment instruction batches for the client's bank or treasury system.

## Open questions

1. **Books of record or shadow books first?** Whether accounting writes a position's main figures for a book, or writes beside an administrator's figures so the two are compared until the books here take over.
2. **Which GAAP?** US GAAP throughout, or IFRS 9 or local GAAP for the European books. It decides the GAAP policies and the basis the European tax ledgers derive from.
3. **Which external ledgers?** The general ledger products clients use decide the first file layouts and connections.
4. **Which system do clients convert from,** and in what form are its opening lots, contracts and unamortized balances available?
5. **Day lock time:** a fixed time per book, a person's sign-off, or both.
6. **Notices in an email's body.** Inbound email takes attachments only and never reads the body for data. Some agents put a rate set in the body; taking those needs a decision about reading bodies from allowed, signed senders.
7. **Where notices come from.** Which agent portals and delivery routes clients use decides the first connections.
8. **Agency scope.** Administrative agent only, or also collateral agent, paying agent and escrow? And do lenders expect notices through an industry portal or platform the client already uses, which decides the first delivery connection?
9. **A position's balance sheet.** This plan reads "asset and liability comparison" as everything a position holds and owes, across our ledgers and outside sources, with any financing against it. Confirm, or say what else it should compare.
