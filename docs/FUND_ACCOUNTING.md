# Fund accounting: design plan

Status: design, 2026-12-09. Nothing here is built. It follows the audit of the same day ("Accounting audit: fund operations readiness") and builds on the investment books in [INVESTMENT_ACCOUNTING.md](INVESTMENT_ACCOUNTING.md). What is still open is under [Open questions](#open-questions).

Fund accounting turns the investment book's GAV into a fund's NAV and says who owns it. It keeps the fund's own books (capital, fees, expenses, financing, carry), allocates each period's result to every owner, and carries that result up through any chain of entities: feeders, masters, parallel funds, blockers, holding companies and the GP's own vehicles.

**Not every manager wants all of it.** Most managers pay an administrator to keep the official books. So fund accounting is taken a piece at a time, and the lightest useful setting needs no shadow booking at all: keep the investment book here, load the administrator's transactions for everything else, and build the NAV from the two.

| Requirement (2026-12-09) | Where in this plan |
|---|---|
| Support only the investment book under the fund | [How much of it a fund takes](#1-how-much-of-it-a-fund-takes), setting 1 |
| Load the administrator's transactions onto our books instead of shadow booking, and build NAV against our GAV | [The administrator-fed fund book](#2-the-administrator-fed-fund-book) |
| Multi-unit ownership structures | [Ownership: interests, classes and units](#4-ownership-interests-classes-and-units) |
| Different equity share classes | Section 4, Classes |
| Multiple investor closes | [Investor closes and equalisation](#6-investor-closes-and-equalisation) |
| On-shore and off-shore feeder vehicles | [Entities and how one holds another](#3-entities-and-how-one-holds-another) |
| Equity pickups and pass-through entities | Section 3, How a holder accounts for what it holds |
| GP and other non-fee-paying entities | Section 4, Classes; [Fees and expenses](#7-management-fees-and-fund-expenses) |
| A highly diversified fund strategy | [A diversified fund](#9-a-diversified-fund) |
| Close fund by fund, simply and visibly | [The close](#10-the-close) |
| Standard reports | [Reports](#11-reports) |
| The UX changes | [The user experience](#12-the-user-experience) |

## What we already have, and what this reuses

| Need | Existing piece | How fund accounting uses it |
|---|---|---|
| Journals, posting, day lock, runs, As Of and Known | The `accounting` schema and engine (`packages/graphql/src/lib/accounting/`) | A fund book is one more ledger on the same engine: events in, postings by rule, balanced journals out. No second ledger |
| Investment GAV | The investment book of each fund (cost, amortization, unrealized, receivables, borrowings) | The fund book reads it. It never copies it |
| Fund and vehicle records | `FUND`, `FUND_PARENT`, `FUND_VEHICLE_ROLE`, `FUND_AFFILIATION` (parent and subsidiary, master and feeder, blocker), `FUND_STRUCTURE`, `FUND_CAPITAL_MODEL`, `FUND_BASE_CURRENCY` | The entity graph. Sections 3 and 4 add what one entity holds in another |
| Investors and commitments | `INVESTOR`, `INVESTOR_COMMITMENT`, `INVESTOR_TYPE` (with `GENERAL_PARTNER`) | The owners. A commitment becomes an interest in a class |
| Capital accounts and activity from the administrator | `CAPITAL_ACCOUNT` (`CAPACCT_*`), `CAPITAL_ACTIVITY`, `TRIAL_BALANCE_LINE` (`TB_*`), the NAV chart | Loaded today and only checked. They become the inputs of the administrator-fed book, and the other side of every comparison once we keep the books ourselves |
| Fee and waterfall arithmetic | `nav-pack.ts` (fee with step-down, per investor rates, the waterfall tier by tier), as checks | Moved to one shared module that both the check and the book call (Guardrails rule 2: one interpreter) |
| NAV reconciliation, break desk, certification, reopen | The Reconciliation surface, `fund-rec.ts`, `golden_master.certification_processes` | The close reuses them. The fund's NAV from our books is one more side of the same reconciliation |
| Loading files | Load data and saved import maps; the NAV pack reader | The administrator's general ledger detail and capital activity load the same way |
| Chart, account roles, posting rules, policies as data | `accounting.accounts`, `account_roles`, `posting_rules`, `policies`, elections on the record | Fund-level accounts, rules and elections are new rows, not new code |
| Workflows with checks, drafts and maker-checker | Accounting Workflows | Capital calls, distributions, closes and transfers are workflows of the same shape |

## The core idea: one engine, a ledger per entity, owners as a subledger

```
Investment book of each entity          (built: lots, accruals, marks, borrowings)
        |  GAV by position and cause
        v
Fund book of the same entity            capital, fees, expenses, carry, holdings in other entities
        |  either booked here, or loaded from the administrator (section 2)
        v
Net assets and the period's result, by class of income
        |  allocation rules (section 5)
        v
Owners' subledger                       every interest: class, units or capital, each period's share
        |
        +--> an owner that is an investor: its capital account statement
        +--> an owner that is another entity we keep: an event in that entity's book
                 (fair value, equity pickup, pass-through or consolidation, section 3)
```

1. **An entity is a book.** Every legal entity we keep (fund, feeder, master, parallel fund, alternative investment vehicle, blocker, holding company, GP vehicle) has its own ledger on the engine, with its own chart, currency, bases and locks.
2. **Owners are to a fund book what lots are to an investment book.** The owners' subledger is computed from capital events and allocation rules, and it ties to the net assets accounts on every day, as lots tie to cost.
3. **An entity that owns another is just an owner.** A feeder is an interest holder in its master. What the master allocates to that interest becomes an event in the feeder's book. Nothing about feeders, blockers or parallel funds is special code: it is the graph plus the method chosen for each link.
4. **Everything from section 1 of the investment plan still holds.** Events are the only input. Every basis reads the same events. A day is computed until locked. Every figure explains itself by right-click.

## 1. How much of it a fund takes

Coverage today says, per book and basis, whether the engine keeps the investments (reporting only, shadow, book of record). Fund accounting adds a second question per fund: **who keeps each part of the fund's own books.** It is set per part, from a date, as data on `accounting.coverage` (a `component` column), not as one switch.

| Part | Ours | The administrator's |
|---|---|---|
| Investments | The investment book, as today | Reported figures only |
| Cash and financing | Booked from cash flows and facility movements (built) | Loaded |
| Capital (commitments, calls, distributions, units) | Booked here by workflow | Loaded from capital activity and capital accounts |
| Fees and expenses | Accrued by the fee and expense schedules | Loaded |
| Allocation to owners | Worked out by the allocation rules | Loaded capital accounts, taken as given |
| Carry | Worked out by the waterfall | Loaded |

Three settings cover most managers, and each is only a preset of the table:

1. **Investment book only.** Every part but Investments is off. The fund shows GAV, the investment P&L and its locks, as today. No NAV is claimed. The fund's Overview says "Investment book" and shows no net assets figure of its own.
2. **Administrator-fed fund book** (section 2). Investments ours; every other part the administrator's, loaded. NAV is built here without anyone booking fund entries during the month.
3. **Full fund book.** Every part ours. The administrator's pack becomes the comparison, part by part, through the checks the NAV pack already has.

A fund can sit between them: administrator-fed, but with management fees and carry worked out here to check the administrator before the NAV is struck. Screens do not branch on the setting. They read the same fund book and label each figure "Booked here" or "From the administrator" on right-click.

## 2. The administrator-fed fund book

The administrator's transactions for the period go onto our books as they are, and our investment book supplies the investments. The result is a full trial balance and a NAV with a proof, with no shadow booking through the month.

**What is loaded.** Any of these, by a saved import map, in order of preference:

| File | Becomes |
|---|---|
| General ledger detail (each journal line: date, account, debit, credit, description, investor or class where given, the administrator's transaction id) | One `ADMIN_ENTRY` event per administrator journal, with its lines |
| Trial balance at two dates, with no detail | One `ADMIN_MOVEMENT` event per account for the period: the change in balance |
| Capital activity (calls, distributions, transfers, by investor) | Capital events on the owners' subledger (section 4) |
| Capital account summary (PCAP) | The period's allocation to each owner, taken as given |

**The account map.** Each administrator account maps to one of our accounts by mapping rows, the same rows the general ledger feed uses the other way (INVESTMENT_ACCOUNTING.md section 9, "Bringing books in"). An account with no mapping goes to the mapping queue and holds the load. Each of our accounts carries one new flag, `kept_by`:

- **Fund accounts** (capital, fees, expenses, payables, cash where we do not keep it): the administrator's lines post to our fund book as loaded.
- **Investment accounts** (cost, amortization, unrealized, interest, PIK and fee receivable, investment income, realized and unrealized gains, and borrowings when we keep them): our investment book already posts these. The administrator's lines for them do **not** post. They are kept beside ours as the administrator's side.

**The NAV proof.** For each fund and period:

```
Our GAV, from the investment book                          a
+ Fund accounts, from the administrator's entries          b
= Our NAV                                                  a + b
Administrator's NAV, from its trial balance                c
Difference                                                 c - (a + b)
= the administrator's investment accounts less ours, account by account and position by position
```

The difference can only come from the investment accounts, because every other account is the administrator's own figure. So each break lands on a position and a cause (a mark, an accrual, a missing trade, a paydown booked on another day), and it opens in the Reconciliation break desk like any other break.

**Rules.**

- An administrator entry is idempotent by the administrator's transaction id and file. Loading a file twice writes nothing.
- A load must balance per entity and currency after mapping, or it is refused whole.
- Entries are bitemporal like every event. A corrected file for a locked period books prior-period adjustments in the open period, so the NAV as reported and as known now can both be shown.
- A line the administrator books between an investment account and a fund account (interest received: cash against receivable) posts its fund side, and its investment side goes to a clearing account that our own event for the same cash clears. A balance left in clearing is a timing break with a name.
- Nothing is entered by hand in this setting. A manual adjustment is a manual journal with a preparer, an approver and a reason, and it is listed apart from the administrator's entries.
- With maker-checker on, capital events, investor closes, fee and carry accruals, pickups and administrator files entered by a person wait for a second person on Accounting > Journals > Inbox before they book (docs/JOURNALS.md, Phase 4).

**Why this and not a shadow book.** The manager gets a NAV it can explain down to the position without a team re-keying capital calls and expense accruals. The work it does is the work only it can do: marks, accruals and trades.

## 3. Entities and how one holds another

**The entities.** Each is a `FUND` record with a `FUND_VEHICLE_ROLE`: main fund, master, on-shore feeder, off-shore feeder, parallel fund, alternative investment vehicle, blocker, holding company, co-investment vehicle, GP vehicle, carry vehicle, management company. The role is a label for people and reports. The engine reads only the links.

**The link.** One entity's holding in another is an **interest** (section 4), the same record an outside investor has. `FUND_AFFILIATION` keeps describing the relationship in words; the interest says what is owned: which class, how many units or what commitment, from when.

**How a holder accounts for what it holds.** Set per interest and basis, as a policy (`HOLDING_METHOD`), with a default per vehicle role held as data:

| Method | The holder's book shows | Typical use |
|---|---|---|
| **Fair value** | One asset, the interest at its share of the investee's NAV. The change is unrealized gain | A feeder in its master under investment company accounting; a fund of funds stake |
| **Equity pickup** | One asset at cost plus its share of the investee's net income to date, less distributions. Its share of each period's income is one line, equity in earnings | A GP vehicle or management company holding a fund interest; an operating joint venture; a holding not at fair value |
| **Pass-through** | The investee's income and expense by class (interest, dividends, fees, short and long-term realized, unrealized, expenses, each kept apart), as if earned directly, beside the one asset | A feeder that reports its share of the master's income by character; tax-transparent vehicles; alternative investment vehicles |
| **Consolidation** | Every line of the investee, with eliminations of the intercompany balances and a line for other owners' share | Blockers and wholly owned holding companies; a master and feeders presented as one |
| **Cost** | The amount paid, with distributions as income or return of capital | Where no reliable figures arrive |

- **One event carries it.** When the investee's period locks, its allocation to each interest is written. For an interest held by an entity we keep, the engine makes a `PICKUP` event in the holder's book, carrying the amounts by class of income. The holder's posting rules for its method decide the lines. The classes travel with it, so a pass-through keeps its character through any number of levels.
- **Close order follows the graph.** An entity cannot lock a period before every entity it holds by pickup, pass-through or consolidation has locked it. The close board shows the chain and what each fund is waiting on. A loop in the graph is refused when the interest is saved.
- **An investee we do not keep** (an outside fund) sends no events. Its statement is loaded (NAV, the period's result by class when it gives one) and the same `PICKUP` event is made from the file, dated to the statement and flagged with its lag. A lagged statement is rolled forward for the cash since, by policy.
- **Blockers.** A blocker is a corporation in the chain: it is consolidated or held at fair value net of its tax. Its tax provision (current and deferred, at rates held as data on the entity) is an accrual in its own book, so the fund above sees after-tax value. The provision schedule is phase F6.
- **Eliminations** are computed, not entered: each interest names both ends, so the investment in the investee and the investee's capital held by the holder cancel by construction.
- **The cap table is read, not kept.** An investing entity's cap table (Fund > Cap table, `fund-accounting/cap-table.ts`) is its borrowings facility by facility from Financing, then its equity, then each owner of the equity: the owners and their capital accounts from section 4, with the method of any owner that is an entity holding it. A holding company that borrows against a deal and is owned by a fund, a co-invest vehicle and an employee plan reads as one statement, with each owner's share of the equity, of the debt ahead of it and of the assets behind both. Where no owner is on file, the holdings split the equity and the rest shows as not recorded. An owner's kind may be a co-invest vehicle, an employee co-invest plan, the sponsor or management as well as an investor, feeder, general partner or affiliate.
- **A sell-down is a plan until it is a transfer.** A bridge, or equity held for co-investors, carries a plan (`accounting.sell_down_plans`): the part of the interest still to sell, the day it is due and who it is meant for. The plan books nothing and is flagged when its day passes. The sale itself is a `TRANSFER` capital event, which moves the capital, so the cap table at an earlier date still shows the interest as it stood.

## 4. Ownership: interests, classes and units

**An interest** is one owner's holding in one class of one entity. The owner is an `INVESTOR` or a `FUND` (so a feeder, the GP and an outside limited partner are the same kind of row). It is an entity record, `FUND_INTEREST`, linked to its owner, its entity and its class, so it has sources, history, right-click and import maps like every record. `INVESTOR_COMMITMENT` records convert to interests in the default class.

**A class** (`FUND_CLASS`, a record under the entity) holds the terms its interests share. All of it is data:

| Term | Values |
|---|---|
| How ownership is measured | Capital (a partnership: each owner's capital account), Units (a unit count at a NAV per unit), Shares (a corporation) |
| Currency | The class's own; a hedged class carries its hedge results alone |
| Management fee | Rate, base, step-down, or **none** (the GP's commitment, affiliates, employees, a seed investor) |
| Carry | The waterfall it is subject to, or **none**, or receives carry (the carry class) |
| Share of each kind of result | All investments, or only some (a tracking class over one deal or sleeve; excused investors left out of an investment) |
| Distributions | Reinvested, paid, or by election |
| Liquidity | Closed (calls and distributions), or open (subscriptions and redemptions at NAV, with notice, gates and lock-ups held as data) |
| New issue treatment for performance fees | Series (a new series per subscription date, rolled into the lead series at year end), equalisation credits, or none |
| Voting, reporting group | Labels for reports |

An interest can override a class term (a side letter fee rate, an excuse right) with its own value, the way a position's policy outranks its book's.

**Multi-unit structures.** An entity can have any number of classes at once, measured differently: Class A units paying a fee and carry, Class B units for the GP paying neither, a tracking class over one co-investment, and a carry class that receives the carry the others pay. Units are issued and redeemed by capital events at the class's NAV per unit on the dealing date; a capital class has no units and its owners' shares come from their capital.

**Capital events.** The only inputs, each made by a workflow or loaded:

| Event | Effect |
|---|---|
| Commitment, increase, decrease, cancellation | Memo only: unfunded commitment by owner |
| Capital call (notice, due date, purpose: investment, fee, expense) | Receivable from each owner; contributed capital when funded. Fees called outside commitment are marked so |
| Distribution (return of capital, income, gain; recallable or not; in kind) | Payable to each owner, then paid; recallable amounts restore unfunded commitment |
| Subscription and redemption (unit classes) | Units issued or cancelled at the NAV per unit; subscriptions received ahead and redemptions payable until dealt |
| Transfer between owners | The capital account and commitment move at carrying value; no fund P&L |
| Investor close | Section 6 |
| Conversion or exchange between classes | Units out of one class and into another at each class's NAV |

**What is stored.** `accounting.interests` holds each interest's balances over time (commitment, units, contributed, distributed, capital by component), `accounting.allocations` (already in the storage plan) holds each period's share to each interest, and journal lines carry the interest and class as dimensions. Each interest's figures are written back as derived attributes (`ACCT_<BASIS>_<MEASURE>` on the interest), so reports, populations and the NAV pack checks read them like any value.

## 5. Allocating the result

One interpreter, `fund-accounting/allocate.ts`, allocates anything to owners: the period's result, a capital call, a distribution, a fee. It is the same idea as the investment book's allocation of a global event to holders.

- **What is allocated.** The entity's result for the period by class of income (the `cause` on every journal line: interest, dividends, fees, realized, unrealized, FX, each expense kind, pickups from entities below). Classes of income are never netted before allocation, so pass-through and tax reporting can read them later.
- **In layers.** Entity to class, class to series, series to interest. Each layer has a key, as data:

| Key | Share |
|---|---|
| Capital | Opening capital, weighted for the days of each contribution and distribution in the period |
| Commitment | Commitment in force |
| Units | Units outstanding each day |
| Participation | The interest's share of the one investment the income came from (tracking classes, excused investors, deal-by-deal co-investment) |
| Stated | A percentage on the class or interest |
| Target | Whatever makes each owner's capital equal what the waterfall would pay it on liquidation (targeted capital account allocations) |

- **Specific items go first.** A management fee is charged to the interests that bear it at their own rates before the rest of the result is shared. So a non-fee-paying class simply receives no fee line; nothing is "refunded".
- **Carry is an allocation.** The waterfall (section 8) says how much of the result moves from the paying interests to the carry class. It posts as a reallocation within net assets, not as an expense, unless the entity's basis says expense.
- **Exact.** Every allocation adds up to the amount allocated, with cents to the largest holder, checked on every run.
- **Period.** Daily for unit classes that deal daily; otherwise at each dealing date, capital event and period end. An allocation is computed until the period locks.

## 6. Investor closes and equalisation

A fund that admits investors at several closes must put a later investor where it would have been had it come in at the first close. A close is an event (`INVESTOR_CLOSE`: date, the interests admitted or increased) and its workflow shows what it will book before it books.

| Step | Worked out as | Posts |
|---|---|---|
| Rebalance contributions | Every owner's contributed capital reset to its new share of commitments. Later investors pay in; earlier ones are paid back (and their unfunded commitment restored where the terms say) | Capital, through the fund |
| Equalisation interest | The terms' rate on what the later investor would have contributed, from each earlier call date to the close | Paid to the earlier investors (not fund income) or to the fund, by the class's term |
| Fee catch-up | The management fee the later investor would have borne from the first close, with interest where the terms say | Fee income to the manager through the fund, or to the fund |
| Results to date | By policy: reallocate from inception as if always there; or buy in at cost; or buy in at NAV (unit and open-end classes, with a premium paid to earlier owners) | Reallocation within net assets |
| Organisational and other costs | Re-shared on the new commitments | Reallocation |

Each choice is a term on the class with a default, so two funds with different agreements differ in data only. Every close keeps its own rows, so the capital account statement can show "Third close, 2027-03-31" as a line with its parts.

## 7. Management fees and fund expenses

**Fees** (`fund-accounting/fees.ts`, the arithmetic moved out of `nav-pack.ts`): a schedule per class, with each interest's overrides. Base (commitments, called capital, invested capital, cost of unrealized investments, NAV, or a stated amount), rate and step-downs by date or event (end of the investment period, a successor fund), billing (quarterly or semi-annual, in advance or arrears), offsets (a share of transaction, monitoring and director fees earned by the manager, carried forward when unused), waivers and fee holidays, and the catch-up at a later close. The fee accrues daily, is charged to the interests that bear it, and is payable to the management company. Where the management company is an entity we keep, the other side is its fee income.

**Expenses.** A fund expense is an event: an invoice, an accrual schedule (audit, administration, legal, a fixed amount or a rate on a base, spread over its period), a prepaid amount amortized, or the administrator's entry. Organisational costs carry a cap, with the excess borne by the manager. Each expense kind is a cause, so expense ratios and caps read the ledger. Budgets are schedules with no posting, compared with actuals.

## 8. Carry and the waterfall

One waterfall interpreter (`fund-accounting/waterfall.ts`), also moved out of `nav-pack.ts`, run over a set of interests and a set of cash flows:

- **Tiers as data:** return of capital, preferred return (rate, simple or compounded, day count), catch-up (share to the GP until it holds its split), the split, and further hurdles with their own splits. Whole fund or deal by deal, with or without a loss carry-forward and with netting across deals by term.
- **Three uses of the one interpreter.** A real distribution runs it on the cash being paid. The period-end accrual runs it on a hypothetical liquidation at NAV, and the change in what the GP would receive is the period's carry allocation. The NAV pack check runs it on the administrator's figures.
- **Built: the European waterfall, investor by investor** (`fund-accounting/waterfall-story.ts`, drawn on Fund > Waterfall and summed on Fees and carry). Each owner whose class pays carry runs its own dated contributions and returns through the tiers on its share of a liquidation at net assets (its capital account before carry), and the fund's waterfall is those owners added up, so the carry accrual, the fund view and each investor's view are one calculation. The preferred return grows on each owner's own contribution days, so an investor admitted at a later close starts at the day it paid in. At a close an earlier owner is paid back as a return of capital that pays no preferred return (what it had accrued stays owed), and equalisation interest, which passes between owners, is left out. Sample data: Halyard Senior Credit Fund II has three closes and 12 owners (`supabase/seed/halyard_investors_and_closes.sql`, generated by `scripts/seed-gen/halyard-investor-closes.ts`). Not built: deal by deal, a loss carry-forward, clawback escrow, and a preferred return that follows a transferred interest.
- **Per class.** A class with no carry is left out of the tiers; a carry class receives. Different classes can run different waterfalls in one fund.
- **Clawback and escrow.** Carry paid above what a liquidation today would give is a clawback receivable from the carry class, net of tax where the terms say. Escrowed carry is a liability of the fund until released.
- **Open-end performance fees.** High-water mark and hurdle per series or with equalisation credits, crystallised at the dates the class sets.

## 9. A diversified fund

The fund book does not know what the fund invests in. It reads GAV by position and cause from investment books, and those are built instrument by instrument as event types and posting rules (data). One fund can hold all of these at once:

| Holding | Kept as | State |
|---|---|---|
| Loans and bonds | Lots, contracts, accruals, amortization | Built |
| Direct equity and warrants | Lots at cost, marks, dividends, corporate actions | Dividends and marks built; splits, conversions and return of capital to build |
| Interests in other funds (primaries, secondaries, fund of funds) | An interest in an outside entity: calls and distributions, statement NAV, fair value or equity pickup, lag roll-forward | To build (section 3) |
| Real estate, infrastructure and operating assets through holding companies | An entity we keep, consolidated or picked up | To build (section 3) |
| Co-investments through vehicles | A tracking class or a co-investment vehicle | To build |
| Foreign exchange forwards, swaps and other hedges | Contract positions marked daily, realized at settlement, by class where the class is hedged | To build |
| Fund-level credit facilities and subscription lines | Borrowings | Built |

A sleeve (strategy) is a dimension on every journal line, from the position's strategy, so a multi-strategy fund reports and allocates by sleeve without separate books, and a tracking class can own one sleeve.

## 10. The close

Closing is per entity, per basis, per period. It is the same act in every setting of section 1; only the checklist's lines differ.

- **A period** (`accounting.periods`) has a status: Open, In review, Closed, Reopened. A day lock still exists underneath for daily P&L.
- **Preparer and reviewer.** The preparer submits; a different person with the right on that fund closes it. It is the workflows' maker-checker setting, applied to the lock.
- **Closing certifies.** A close writes an `ACCOUNTING_CLOSE` certification at its knowledge instant, so every later read of the period is pinned, and the banner shows what has changed since.
- **Reopen** needs a reason and an approver and is kept in history. Above it sits a policy: below a materiality amount, a late item is a prior-period adjustment in the open period and the period stays closed.
- **The checklist** is automatic checks (run current, trial balance in balance, positions tie, owners' subledger ties to net assets, allocation adds up, NAV proof within tolerance, entities below closed) and manual tasks held as data per fund (bank reconciled, valuations approved, fee calculation reviewed), each with an owner, a due working day and evidence. A warning is acknowledged with a note.
- **The close board** lists every fund the person can see: strategy, administrator, period, each step's status, owner, days to the deadline, and what it is waiting on in the chain. It is the landing view of fund accounting, with one summary read and a perf case.

## 11. Reports

Each is a reader over the ledger, registered once and used by the page, the report builder, the Excel add-in, the assistant and exports. None is a second calculation.

| Report | From |
|---|---|
| Statement of assets and liabilities; operations; changes in net assets (or partners' capital); cash flows; financial highlights | The trial balance by statement line, with comparatives |
| Schedule of investments | The investment book, grouped by sleeve, industry and instrument, with percent of net assets |
| Capital account statement per interest; the capital account summary | The owners' subledger: opening, contributions, distributions, each class of income, fees, carry, transfers, closing, unfunded commitment |
| Capital call and distribution notices | The capital event's allocation |
| Management fee calculation; expense schedule; carry and waterfall | Sections 7 and 8, with every step shown |
| NAV pack | The parts above, assembled; beside the administrator's where one is loaded |
| NAV proof | Section 2 |
| As reported against as known now; prior-period adjustments | Two knowledge instants of the same reader |
| Structure chart with look-through | The entity graph and interests |

## 12. The user experience

**One area.** Fund accounting is an area of the sidebar, not a tool: **Close** (the board), **Today** (what is outstanding across funds), **Funds**, **Reconciliation**, **Performance**, **Investors**. Setup moves under Admin.

**The tree** is strategy, then fund family, then entity, then (by a switch) positions or owners. A feeder sits under its master. Coverage is a badge, not a group.

**An entity's tabs,** following [NAVIGATION.md](NAVIGATION.md):

| Tab | Question it answers |
|---|---|
| Overview | What is the fund worth, what moved it, and what needs attention |
| Close | Where is this period, and what stops it closing |
| Positions | What does it hold, and how did each holding move |
| P&L | What did it earn, by cause |
| Capital | Who owns it: classes, owners, calls, distributions, closes, the allocation of the period |
| Fees and carry | What was charged and accrued, and how each was worked out |
| Structure | What it holds in other entities and who holds it, with the method on each link |
| Ledger | Trial balance, journal, tax lots, administrator entries |
| Reports | The statement suite for the period, each exportable |

That is nine, one over the limit of eight. Fees and carry folds into Capital as a part when the fund has neither, and Structure is shown only for an entity with a link, so no fund shows more than eight.

An owner chosen in the tree opens its capital account statement, its commitment and calls, and its allocation by period.

Each tab is built by one builder, published to the assistant and readable with `read_surface`; each page has its guide; every figure answers right-click.

## Controls

- Everything in INVESTMENT_ACCOUNTING.md section 18 applies to fund books.
- The owners' subledger ties to net assets on every run, or the run fails.
- A capital workflow books only when its allocation adds up and its checks pass, and goes through maker-checker when the client has it on.
- No code names a client, fund, class, vehicle role, fee or waterfall. Roles, classes, methods, keys, tiers, schedules and maps are data (Guardrails rule 1). One interpreter each: `allocate.ts`, `fees.ts`, `waterfall.ts`, and the existing posting interpreter (rule 2).
- Access follows the entity. An owner's figures are visible only to people with access to that investor.

## Phases

Built since (checked 2026-12-16): the owners' subledger and capital events (F2), investor closes with equalisation and fee catch-up (F3), carry terms with fee and carry accruals, and the whole-fund European waterfall by investor (the first part of F5). The paragraph below is the state on 2026-12-09.

Built so far (2026-12-09): F0's parts and fund-level chart rows, and F1 for general ledger detail with the account-level NAV proof. Who keeps each part is its own table, `accounting.fund_parts`, not a column on `accounting.coverage` (coverage is per basis; a part is not). See INVESTMENT_ACCOUNTING.md, "Fund book, administrator-fed".

The audit's other findings run beside these as their own changes: the UX fixes and navigation, the close (section 10) and the reports that need no fund book (exports, statements from the investment book, as reported against as known).

| Phase | Delivers | Lets a manager |
|---|---|---|
| F0 | Coverage by part; fund-level chart rows and roles; `FUND_CLASS` and `FUND_INTEREST` records; the entity graph read | Choose a setting per fund |
| F1 | The administrator-fed book: general ledger detail and trial balance loads, the account map, clearing, the NAV proof, breaks into Reconciliation | Strike a NAV against our GAV with no shadow booking |
| F2 | Capital events and workflows, the owners' subledger, the allocation interpreter, capital classes and unit classes, capital account statements | Keep or check capital accounts; run non-fee classes |
| F3 | Investor closes and equalisation; holdings between entities by fair value, equity pickup and pass-through; close order | Run feeders, parallel funds and GP vehicles |
| F4 | Fee and expense schedules; offsets, waivers, caps | Check or produce the fee calculation |
| F5 | The waterfall interpreter in all three uses; clawback; open-end performance fees | Accrue and distribute carry |
| F6 | Consolidation and eliminations; blocker tax provisions; outside fund interests with lag; hedges | Hold the whole of a diversified structure |

## Open questions

1. **What do the administrators send?** General ledger detail with transaction ids, or only a trial balance and capital activity? The first gives entry-level lineage; the second gives movements. The plan takes both; the answer decides which import maps are built first.
2. **Defaults for a later close:** equalisation interest to earlier investors or to the fund, and results reallocated from inception or bought in at cost.
3. **Open-end classes:** series or equalisation credits as the default for performance fees.
4. **Tax.** Is the blocker's tax provision and income by tax character (for K-1 style reporting) wanted with F3, or after F6?
5. **Whose books are official.** In the full setting, does the manager intend our books to replace the administrator's, or always to stand beside them?
