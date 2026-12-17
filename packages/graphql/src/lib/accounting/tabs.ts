/**
 * What each tab of the Accounting page shows, as a story the assistant reads.
 * The page draws these and publishes them, and read_surface builds the same
 * tabs from the same book read, so the two never disagree. No React here.
 * See docs/INVESTMENT_ACCOUNTING.md and docs/SURFACE_TABS.md.
 */

import { bookStatements } from './statements';
import { navStatementStory, type NavStatementRead } from './nav-statement';
import { priorPeriodStory, type PriorPeriodRead } from './prior-period';
import { manualJournalsStory, type ManualJournalsRead } from './manual-journals';
import { fundBookStory, type AdminBookRead } from './fund-book';
import { structureStory, type StructureRead } from '../fund-accounting/holdings';
import { structureDiagram, type DiagramSheet } from '../fund-accounting/structure-diagram';
import { capTableStory, type CapTableFacility, type SellDownRead } from '../fund-accounting/cap-table';
import { capitalStory, type CapitalRead } from '../fund-accounting/capital';
import { feesAndCarryStory, type FeesCarryRead } from '../fund-accounting/fees';
import { capitalAccountsStory, type OwnerAllocationsRead } from '../fund-accounting/capital-accounts';
import { closeOrderStory, type CloseOrderRead } from '../fund-accounting/close-order';
import { bookTree, type BookHolding } from './book-tree';
import { glFeedStory, type GlFeedRead } from './gl-feed';
import { adminPackStory, type AdminPackAccount, type AdminPackInput, type AdminPackPosition } from './admin-pack';
import { consolidationStory, type ConsolidationRead } from '../fund-accounting/consolidation';
import { CLOSE_STANDING_LABELS, closeStanding, lastEndedMonth, monthLabel, periodCloseStory, type AccountingPeriods } from './period-close';
import { flowSource, type FlowSource } from './lineage';
import type { BorrowingSegment, BorrowingSweep } from './borrowings';
import { dayBefore, nextDay } from './days';
import { cents, money } from './money';
import { AccountResolver } from './posting';
import { policiesInForce } from './policy-info';
import { accountLedger, dailyPnl, holdings, PNL_CAUSES, STATEMENT_LABELS, trialBalance, trialBalanceTree, type LedgerLine } from './reports';
import { BALANCE_LABELS, BALANCE_ROLES, PNL_GROUPS, positionRolls, totalRoll, type BalanceKey, type MoveColumn, type PositionRoll, type RollforwardData } from './rollforward';
import type { CoverageRow, Setup } from './run';
import { lotRow, reliefRow, type ReliefRecord } from './tax-lots';
import { BLOCKING_FLAG_KINDS, type CoverageMode, type LedgerFlag, type Lot, type LotRelief } from './types';
import { BOOK_OVERVIEW_INFO, bookOverviewData } from './overview';
import { bookStories } from './book-stories';

export const COVERAGE_LABELS: Record<CoverageMode, string> = {
  REPORTING_ONLY: 'Reported only',
  SHADOW: 'Shadow',
  BOOK_OF_RECORD: 'Book of record',
};

/**
 * The parts a book's tabs are built from: each is one figure set, published inside the tab that tells
 * its story (ACCOUNTING_TAB_INFO), and drawn by the part's own view.
 */
export const ACCOUNTING_PART_INFO = {
  overview: BOOK_OVERVIEW_INFO,
  today: {
    label: 'Today',
    purpose: "Where this book's ledger stands: the day it is locked through, the open days, what changed since the last run, what the engine flagged, and what to do next.",
    howToRead:
      'Days up to Locked through are posted and never change. Later days are computed and replaced on every run. A change that reaches a locked day is booked in the first open day as a prior-day adjustment naming that day. A blocking flag leaves an event unposted and stops the next lock; a position in another currency with no exchange rate on file for a day it moved is left out of the run and blocks the lock until a rate is loaded. PIK capitalized by the engine is flagged too, but does not block: book the PIK cash flow and the next run uses it instead. Restated by appears when the last run moved the P&L of days the run before had already computed: the events recorded or changed since that run and dated before it (a backdated paydown, a correction, a rate adjustment), and each day it moved, before and after. As Of ends the period and every balance counts each entry on the day it belongs to, a prior-day adjustment on the day it adjusts. Known picks the version: now reads the live books; an earlier time reads the books worked out from what was on record then (asKnownAt), so a booking recorded after that time is not in them. The chart, posting rules and client-wide policies are those in force now either way.',
  },
  positions: {
    label: 'Positions',
    purpose: "The book built from its positions: each position's par, amortized cost, accrued interest and fair value at the end of the period, its P&L by cause for the period, and its share of the book's P&L. The totals are checked against the trial balance.",
    howToRead:
      'P&L is positive for income and gains. Change in unrealized includes the unrealized reversed when a position is sold or repaid, which then shows in realized gain. Everything is in the book currency: a position in another currency is translated at the exchange rate of each day, and FX gain (loss) is the exchange gain realized when it settles or is relieved and the month-end change on what is still held. On the Cash basis there is no accrued interest or unrealized. A difference on the tie line means a figure in the trial balance is not on a position (a manual journal, say).',
  },
  rollforward: {
    label: 'Roll-forward',
    purpose: "Every position's fair value from the opening day to the closing day, the way a fund accountant rolls it: opening, purchases and PIK, proceeds of sales and paydowns, realized gain, accretion and amortization, the change in unrealized, and closing; with par at each end and the period's income by cause.",
    howToRead:
      'Closing = opening + brought in + purchases and PIK - proceeds + realized gain + amortized + change in unrealized + other. Proceeds are the amortized cost relieved plus the realized gain. Change in unrealized includes the unrealized reversed on what was sold or repaid. Check is closing less that sum: zero when the roll holds. Income columns are not part of the fair value roll: interest settles through the receivable.',
  },
  transactions: {
    label: 'Transactions',
    purpose: "Every transaction in the period: each trade, paydown, payment, PIK capitalization, mark and manual journal with its face, cash, cost, amortization relieved, receivable and gain; then each position's daily accrual and amortization added up by month, and each lot relieved.",
    howToRead:
      "Cash in is positive, out negative. Cost and amortization are the entry's lines in those accounts: a sale shows the cost and amortization it relieved as negatives. Income and gain are positive. Accrual rows add up the daily ACCRUAL entries for the position and month: interest and PIK accrued and discount accreted (a premium amortizing shows negative). Status Part means some of the month's days are locked and some are open. Amounts are in the book currency; an entry that arose in another currency shows that Currency and its Local cash, and FX is the exchange gain or loss it realized. An accrual row's FX is the month-end revaluation of what the position still holds in its currency.",
  },
  pnl: {
    label: 'Daily P&L',
    purpose: "Each day's P&L in the period by cause (interest, fees, dividends, realized gain), with prior-day adjustments shown apart from the day's own P&L.",
    howToRead:
      "Income and gains are positive, losses negative. Every figure counts on the day it belongs to: an adjustment booked after a day was locked counts on the day it adjusts, under Prior-day adjustments with the day it was booked, so a backdated booking shows As Of its own day once it is known. Reported is the day's own P&L plus those adjustments. On the Cash basis income is cash received, and a gain is proceeds over the cost of the lots relieved.",
  },
  trialBalance: {
    label: 'Trial balance',
    purpose: "Every account in the chart, in its own order with its headings: the balance brought forward the day before the period, the period's debits and credits, and the closing balance, with headings adding up the accounts under them and the totals that prove the ledger balances. Choose an account to open its ledger under its row: each line posted and the running balance.",
    howToRead:
      'Balances are debit positive, credit negative, so assets show positive and income and liabilities negative (in brackets). Opening plus debits less credits is closing. Debits and credits are equal, and every closing balance adds to zero, when the ledger balances. Computed days not yet locked are included. Not in the chart lists accounts posted to that the chart does not hold.',
  },
  journal: {
    label: 'Journal',
    purpose: 'Every journal entry in the period with its lines: the event or locked day it came from, and whether it is computed or posted.',
    howToRead: 'Lines are debit positive, credit negative, and each entry adds to zero. A prior-day adjustment names the locked day it corrects.',
  },
  borrowings: {
    label: 'Borrowings',
    purpose: "What the book owes on the credit facilities it borrows on: each facility's balance at each end of the period, what was drawn and repaid, the rate it is charged, the interest and unused fee accrued and paid, what is payable, and after the reinvestment period what the waterfall still owes it from principal collected. The balances are checked against the trial balance.",
    howToRead:
      "Amounts owed are positive here (the trial balance shows them as credits, in brackets). Interest is charged on what is drawn, or on the facility's minimum use once its ramp ends if that is more (Charged on). The unused fee is charged on the commitment not drawn, at the stepped rate when use is above the step. Accrued interest and fees post to Interest and fees payable each day on GAAP and settle when paid; on the Cash basis they are expense when paid. The rate is the facility's own contract when it has one (reset frequency and pay days as a loan's), else its pricing on file: the index plus the spread. Sweep due is principal collected on the loans pledged to the facility (or the whole book when none are linked) since its reinvestment end, less what was repaid on it: the waterfall owes it to the lender. Opening borrowings are drawn on file today less what was drawn net of repayments since the books start.",
  },
  lots: {
    label: 'Tax lots',
    purpose: "Every tax lot the book holds: when it was opened and how long it has been held, its face, cost, amortization and amortized cost, the yield it amortizes at and its maturity; every relief in the period with the method that chose the lot, the cost and amortization relieved, the proceeds and the gain, short or long-term; and the relief and amortization methods in force.",
    howToRead:
      "Amortized cost is cost plus the discount accreted (or less the premium amortized); the gain on a relief is proceeds less the amortized cost relieved. Sales relieve lots by the Lot relief on a sale policy (first in, first out unless set), paydowns by Lot relief on a paydown (pro rata unless set). A lot is long-term once held more than 365 days. An opening lot is the position's par and cost the day before accounting started. An up-front fee lowers a lot's cost and accretes to face over its life; an exit fee on the contract makes it accrete to face plus the fee. A lot's figures are in its own currency (Currency); positions in more than one currency are not totalled, and FX is the exchange gain realized on reliefs, in the book currency. Methods are set on Setup, Policies.",
  },
  coverage: {
    label: 'Coverage',
    purpose: 'Whether this book is accounted for on each basis, from which day, and any positions taken out of it.',
    howToRead:
      "Reported only: figures come from what is loaded and the engine leaves the book alone. Shadow: the engine keeps books beside the client's own, to compare. Book of record: the engine's books are the books.",
  },
} as const;

export type AccountingPartKey = keyof typeof ACCOUNTING_PART_INFO;
export const ACCOUNTING_PART_KEYS = Object.keys(ACCOUNTING_PART_INFO) as AccountingPartKey[];

/** A book's tabs: eight, and Fund on a fund that uses it (docs/INVESTMENT_ACCOUNTING.md, "A book's eight tabs"), told by book-stories.ts and statements.ts. */
export const ACCOUNTING_TAB_INFO = {
  overview: {
    label: 'Overview',
    purpose:
      "The fund at a glance: the things that change its numbers first (borrowings with no rate, days not locked, flags, entries not posted, a chart with no expense accounts), then NAV, GAV, cash, borrowings, income and P&L; the NAV bridge from opening to closing NAV by income, gains, expenses and capital; the balance sheet; the GAV story with each position's contribution; and the portfolio with each position's par, cost, fair value, share, par less cost, lots, what moved it and its flags.",
    howToRead:
      "NAV is total assets less liabilities from the trial balance. It is the investment book's net assets: management fees, fund expenses and investor capital are not booked here, so it is not the fund's NAV and the administrator's will differ by those. GAV is fair value plus interest, PIK and fee receivable (investments only; cash and borrowings are not in it). The NAV bridge reads the income and expense accounts over the period; Capital calls and distributions is what moved NAV that no income or expense account explains. Par less cost is discount not yet accreted, or PIK face with no cost on the Cash basis. A position's flags are the kinds the last run raised on it. "
      + BOOK_OVERVIEW_INFO.howToRead,
  },
  close: {
    label: 'Close',
    purpose:
      "Run, check, lock and close the books: the day they are locked through, the days open and those with new entries, the last run and what changed since; the month-end close (monthEnd: each ended month with its status Open, In review, Closed or Reopened, who submitted it and who closed it, the figures certified at the close, and the step open now) over the year as a timeline; the checklist before locking (blocking flags, run current, trial balance, positions and borrowings tie, warnings, borrowing terms); the flags from the last run grouped by kind; and which bases the engine keeps (coverage).",
    howToRead:
      ACCOUNTING_PART_INFO.today.howToRead
      + ' The suggested lock is the last month end before the end day, offered when nothing blocks and the run is current. '
      + "Locking a day and closing a month are different steps. A lock posts the days. Closing a month locks its days if they are not locked yet and certifies the book for the month end, with the name of who closed it and the figures as they stood; months close in order. With maker-checker on (approvalRequired) a month is submitted for review first and the person who submitted it cannot close it. Reopening a closed month needs a reason and withdraws the certification; its days stay locked, so a correction is booked as a prior-day adjustment and the month is closed again as a new version. closedKnowledgeAt is the moment the close was certified: set Known to it to read the books as they were closed. "
      + ACCOUNTING_PART_INFO.coverage.howToRead,
  },
  positions: {
    label: 'Positions',
    purpose:
      "Balances, roll-forward, lots and income by position, tied to the books: each position's par, amortized cost, receivables, fair value and P&L (Balances); its fair value from opening to closing (Roll-forward); the tax lots and how many turn long-term soon (Lots); and its interest, fees and gains with its contribution (Income).",
    howToRead: ACCOUNTING_PART_INFO.positions.howToRead + ' ' + ACCOUNTING_PART_INFO.rollforward.howToRead,
  },
  activity: {
    label: 'Activity',
    purpose:
      "Every trade, repayment and receipt with the cash it moved: cash in and out, the cash bridge from opening to closing cash by interest and fees received, repayments and sales, purchases and draws, borrowing cost and expenses, tied to the cash account; loans at cost from opening by purchases and repayments; each event; and each lot relieved.",
    howToRead:
      ACCOUNTING_PART_INFO.transactions.howToRead
      + ' The cash bridge classes each entry by what it moved: cost added is a purchase or draw, cost relieved a repayment or sale, cash on a credit facility is borrowing or its cost, and the rest is income received or an expense. Check is the cash account less that sum.',
  },
  pnl: {
    label: 'P&L',
    purpose:
      "What the fund earned, by type, by month and by position: income, expenses and gains, the return on opening NAV and the income yield on loans, the P&L by cause, each month, each position's interest, fees, gains and contribution, and each day's P&L with prior-day adjustments.",
    howToRead:
      ACCOUNTING_PART_INFO.pnl.howToRead
      + ' Income yield on loans is the period income over the average amortized cost, a year at the same pace. Contribution is the position\'s P&L in basis points of opening GAV.',
  },
  financing: {
    label: 'Financing',
    purpose:
      "What the fund owes, what it costs and how levered it is: drawn, commitment, rate, interest expense, debt to NAV and net debt; what missing borrowing terms are worth; leverage ratios; each facility's balance, draws and repayments, interest, fees and sweep; and the tie to the trial balance.",
    howToRead:
      ACCOUNTING_PART_INFO.borrowings.howToRead
      + ' What missing terms are worth is an illustration only: what is drawn at the end day at each all-in rate shown, for every day of the period, Act/360, with no unused fee.',
  },
  statements: {
    label: 'Statements',
    purpose:
      "The book's statement suite for the period, each ready to download: the statement of assets and liabilities (each asset and liability account at the end day and the day before the period, with net assets), the statement of operations (what each income and expense account moved in the period, and the net increase from operations), the statement of changes in net assets (opening, operations, capital and other movements, closing) and the schedule of investments (each position held with par, amortized cost, fair value and its share of net assets). standing says whether the period is closed, locked or still open. navStatement is the fund's full NAV statement, the one on the Reconciliation page: for the fund's close period that the As Of falls in, each line of its statements of assets and liabilities, operations, changes in net assets and cash flows with the fund administrator's figure, our own, the variance and the change from the prior period; it carries management fees, fund expenses and investor capital, which the investment book's statements do not.",
    howToRead:
      "Each statement is rows of amounts under its columns; a total row adds the lines above it. Liabilities and income are shown as positive amounts, expenses as positive amounts taken off. Net assets is total assets less total liabilities and ties to the trial balance on Ledger. Capital and other movements is what moved net assets that no income or expense account explains. These are the investment book's statements: management fees, fund expenses and investor capital are not booked here, so net assets are not the fund's NAV. Closed means the end day is in a certified month; Locked means its days are posted but the month is not certified; Open means days after the lock can still move on the next run. Set Known in the top bar to a close's time to read the statements as they were closed. In navStatement, administrator is the fund administrator's figure and internal is ours for the same line, both at periodEnd; variance is administrator less internal where both are on file, and varianceFlagged marks one past the fund's tolerance. prior is the administrator's figure at comparedWith (the prior period end) and change is administrator less prior; drift marks a change past the drift threshold that nothing explains. Amounts are dollars, except a line whose unit is SHARES (a share count) or PER_SHARE (dollars a share). A HEADER or NOTE line carries no amounts. The period follows the fund's close calendar, not the From day. available false gives the reason there is no NAV statement (no close calendar on the fund, say).",
  },
  fund: {
    label: 'Fund',
    purpose:
      "The fund above its investments: who owns it, what it holds in other entities, and the parts of its books beyond the investment book. The fund book (fundBook: who keeps each part of the fund's books, the NAV proof of our net assets against the administrator's with each account that differs, the administrator files loaded and its newest journals). The ownership diagram (structureDiagram: every entity joined to this fund by holdings in rows, each holder above what it holds, an edge for each holding with its share and method, and ownedByFund, the fund's share of each entity below it through every level; balance draws this fund as a balance sheet: assets, with each entity held at what is carried here, against liabilities and net assets, and owners splits the net assets among the entities that hold the fund by their share, so a holder above owns a share of net assets, not of assets). The cap table (capTable: what this entity has raised to hold its assets, most senior first, and who holds each piece: layers lists each facility's drawn balance, any other borrowings and the equity with its share of total capitalization; equity lists each owner with its kind, class, capital account, share of the equity, the method an entity holder accounts for it by, its share of the entity's assets, debt and net assets, and any planned sell-down or bridge with the part still to sell, the day it is due and who it is meant for; byKind adds the owners up by kind, now and after planned sell-downs). The structure (structure: each entity this fund holds with the share, the method it is accounted for by, the period's pickup worked out line by line and whether it is booked, and each entity that holds this fund). The owners' capital (capital: the fund's classes with their fee and carry terms, each owner's interest with its commitment, called, unfunded, receivable, distributions and payable, the tie of those to the ledger, the period's result and management fee shared among the owners, and every capital event). Consolidated (consolidated: the fund and each entity it controls added up account by account at the end day and for the period, with what is eliminated on each account, net assets and net result, the part belonging to outside owners of each entity, the entities held and left out with the reason, and the tie of the fund's owners' part to the fund's own net assets; it books nothing). The close order (closeOrder: every entity joined to this fund by holdings, any number of levels up or down, in the order they close for the period ending at the end day, each with the day it is locked through, its standing, what it holds and what it waits on). Capital accounts (capitalAccounts: each owner's capital account rolled from its opening balance through contributions, distributions, its share of net income and gains, the management fee and carried interest it bears, and transfers, to its closing balance, for the period and since inception; the tie of the accounts to the ledger's net assets; the period's allocation that can be kept and what it waits on; and each period kept). Fees and carry (feesCarry: the management fee for the period by owner at each owner's own rate against what is booked, the carried interest accrued at the end day as a liquidation at net assets run through the fund's waterfall tiers against what is accrued, the carry terms, and each accrual booked). The waterfall (waterfall: the fund's European waterfall told investor by investor, run on a liquidation at net assets as of the end day: the terms, the closes the investors came in at with what each admitted, paid in, paid back, paid in equalisation interest and called as fee catch-up, the fund's tiers added up over its investors, and for each investor that pays carry the close it came in at, what it contributed and was paid back, the capital and preferred return outstanding, its share of a liquidation, its tiers, its carry and what it would receive, and steps listing each of its contributions and returns with the preferred return grown between them; notPaying lists owners left out because their class pays no carry; the carry on Fees and carry is its total). inUse says whether the fund uses any of it; an investment-only book does not.",
    howToRead:
      "In capTable, nothing is entered for it: borrowings come from Financing, owners and their capital accounts from Capital and Capital accounts, and entity holders from Structure. An owner's sharePercent is its capital account over all owners' capital accounts; when no owner is on file, the holdings under Structure split the equity and the rest shows as owners not recorded. attributable is the owner's share of what the entity owns (assets), owes (debt) and is worth (netAssets): its look-through to the deal behind the entity. A sell-down is a plan only and books nothing: fractionPercent is the part of the owner's interest still to sell, amount is that part of its capital account, sharePercentAfter is its share of the equity once sold, bridge marks an interest held only until it is sold on, and overdue means the due day has passed. The sale itself is a Transfer under Capital. debtToEquity is borrowings over net assets. Percentages are percent points: 25 is 25 percent. In fundBook, a part of the fund's books (cash, capital, fees and expenses, allocation, carry) is Kept here, kept by The administrator (its journals are loaded and post to our books as written) or Off; investments are always kept here. The proof: investmentBook is the net assets on accounts kept here, fundAccounts the net assets on accounts the administrator keeps as its journals posted them, clearing what is left in the administrator clearing account, and ourNav their sum. administratorNav is the administrator's own journals added up. difference is administratorNav less ourNav, and it can only sit on accounts kept here or in clearing: breaks lists each, the administrator's balance less ours, and they add to the difference (unexplained is zero). notPosted lists administrator accounts whose journals are loaded and not yet in a run. Amounts are debit positive, so a liability reads negative. A journal line is Posted to our books or Kept beside ours (an account we keep: our own events book it). In consolidated, an entity is added in when a member holds more than half of it and its books are kept here; anything else stays as its holder carries it and is listed in outside with the reason. position amounts are debit positive (a liability reads negative) so they add to net assets; result amounts are income positive and expense negative for the period. eliminations take out what each holder's pickups booked for an entity now added in line by line. ownedPercent is the fund's part of an entity through every level; outsideOwners is the rest of each entity's own net assets and result. tie.difference is the fund's owners' part less the fund's own net assets: zero when each stake is carried at its share of the entity's net assets, and otherwise the stake is carried at something else (equity pickup, cost, or a pickup not yet booked). In structure, share is the fraction of the investee held. Fair value carries the stake at share times the investee's net assets and books the change, after capital, as change in value. Equity pickup books share times the investee's net result as one line, equity in earnings. Pass-through books share times each class of the investee's income and expense on that class's own account. Cost books only capital. pickup.lines are debit positive and add to zero; income is what the pickup adds to this fund's result. assumedCapital is share times what the investee's owners put in less took out, used unless the person gives the holder's own figure. A pickup can be booked only once the investee is locked through the period's end (waitingOn says so). booked is the pickup already on the books for this period end. In closeOrder, an entity held closes before its holder, because the holder's pickup carries the investee's locked figures: level 0 holds nothing, and each level above holds something on the level below. Locked means locked through the end day; Ready to lock means everything it holds is locked and picked up; Waiting lists what must happen first (lock an investee, or book its pickup); Not kept here means the entity's books are not on this basis here, so nothing waits on it. A holding at cost needs no pickup. next names the entities that can be locked now. readyPickups lists the pickups that can be booked now (the entity held is locked and the holder has not picked it up); the screen books them all in one step. A flag marks an entity locked before what it holds was ready. In capital, an interest is one owner's holding in one class. commitment is what it has agreed to put in; called is capital called so far (contributed capital from the day of the call); unfunded is commitment less calls inside commitment plus recallable distributions; receivable is called and not yet received; payable is distributed and not yet paid; netContributed is called less distributed, before any share of results. A class with no fee rate pays no management fee (the general partner's own commitment, affiliates); a side letter rate on an interest outranks its class's. keptBy says whether capital events book the ledger (OURS) or are the owners' record only (ADMINISTRATOR: the administrator's entries carry the ledger; OFF: capital is not in the fund's books). ties compares the owners' records with the ledger account for each; a difference is flagged. periodFee is the management fee for the period at each owner's own rate, periodResult the owner's share of every other class of income by capital weighted for days (by commitment until capital is called), and periodTotal the two together; they are worked out for the period above the tabs and are not booked to owners yet. In feesCarry, fee.byTerms is the period's management fee at each owner's own rate (an owner with no rate is exempt), fee.booked what this period's accrual booked, and fee.toBook the difference. Carry is accrued as a hypothetical liquidation: carry.payingNetAssets (net assets before carry times the share of the owners whose class pays carry) runs through the tiers in order: return of capital, the preferred return outstanding, the catch-up, then the split; worked.earned is what the carry receiver would get. carry.change is earned less what earlier periods accrued, and is what this period books; it is negative when carry falls. An accrual books an expense and a payable only where that part of the fund's books is kept here; otherwise it is a check against the administrator's figure. A class is measured by capital or by units. An owner in a unit class holds units: a subscription (a call with a price a unit) issues the amount divided by the price, a redemption (a distribution with a price a unit) cancels them, and a transfer moves them. capitalAccounts.unitClasses gives each unit class's units outstanding, its net assets (its owners' closing capital accounts) and navPerUnit, the value of a unit. A live call or distribution carries notice: for each owner it touches, its amount, its commitment, its unfunded commitment just before and just after the event, and what has been called from or distributed to it to date; the screen prints these a page per owner or downloads them as CSV. In capitalAccounts, an account's closing balance is what the owner put in less took out plus its share of every result. A period's result is shared among the owners when the period is kept (kept), which needs the book locked through the period's end; kept periods never move unless the newest is taken back. Days after the last period kept are worked out the same way and not kept (standing says which): the management fee in the ledger goes to the owners who bear one in proportion to their own terms, carried interest to the owners whose class pays carry, and every other account's result by capital weighted for the days it was in, where capital includes the results kept so far. distributions is shown as a positive amount taken off. transfers is what moved between owners. tie compares the accounts' total with the ledger's net assets; a difference means a result not yet allocated or a period kept from a day after the fund began. toKeep.waitingOn says why the period cannot be kept yet. Keeping an allocation books nothing: it is the owners' record. An investor close after the first resets every owner's called capital to its new share of commitments: later owners are called (purpose Rebalancing) and earlier owners get a recallable return of capital. Equalisation interest is what later owners pay earlier ones for the time their capital was not in; it passes through the fund as a receivable and a payable and is not fund income or capital. calls and firstClose are what a close is worked out from. In waterfall, each investor that pays carry runs its own dated contributions and returns through the tiers: return of capital, the preferred return (grown on its own contributions from the day each was paid in, compounded or simple as the terms say), the catch-up, then the split, on distributable (its capital account before carry; when no accounts are kept, net assets before carry shared by capital put in less taken out). The fund's tiers are those investors added up, so fund.earned equals carry.worked.earned. A later close puts a later investor's preferred return at the day it paid in. An earlier investor is paid back at a close as a return of capital that pays no preferred return (steps shows toPreferred 0 and what it had accrued stays owed). Equalisation interest passes between investors and is left out of the waterfall. carryPercentOfProfit is the carry over profit above capital: 20 means the catch-up has run in full. netMultiple is what the investor would receive after carry plus what it was already paid back, over what it contributed. A transfer moves capital only, not preferred return already accrued. Amounts are dollars; a contribution is a positive amount in steps and a return is negative.",
  },
  ledger: {
    label: 'Ledger',
    purpose:
      "The audit trail behind every page: the trial balance with what each balance account should equal on another tab, the journal, the tax lots, and the prior-period adjustments (priorPeriod: each month corrected after the fact with its P&L as closed, what was booked against it after its close and its P&L as known now; the schedule by month corrected and month booked; and the entries), and the manual journals (manualJournals: each journal a person booked by hand with its lines, who entered it, where it stands and who approved or voided it), and the general ledger feed (glFeed: each general ledger the client keeps outside the platform with this book's entity code there, the day the book is sent through, the journal lines waiting by account with those that have no mapping, what stands in the way of the next batch, the mappings in force, and each batch built with its days, lines, debits and whether it is built, sent, acknowledged or rejected). The administrator pack (adminPack) is the period's files for a third-party administrator: its key, whether the period is final, and each file with what it holds, its rows and its control total.",
    howToRead:
      ACCOUNTING_PART_INFO.trialBalance.howToRead + ' ' + ACCOUNTING_PART_INFO.journal.howToRead + ' ' + ACCOUNTING_PART_INFO.lots.howToRead
      + " In glFeed, a batch carries the journal lines of locked days not yet in a standing batch, mapped to the other ledger's accounts by the mapping in force on each line's day; amounts are debit positive and a batch adds to zero. A mapping is never changed, only replaced from a day, so a batch already built keeps the accounts it was built with. A rejected batch's days wait again and go out in a new batch. A batch is delivered as a file a person downloads and marks sent; nothing is sent to the other ledger from here."
      + " In adminPack, the pack is the files a third-party administrator takes for the period above the tabs: Transactions, Positions and valuation, Capital accounts and Trial balance. Each is the figures its own tab shows, one row a record, and every row carries the pack's key, which is the same whenever the book, basis, period and knowledge day are the same. Final means every day of the period is locked; until then the figures can change and a later pack with the same key may differ. Each file's control total is one column added up (net cash, fair value, closing capital, debits) for the administrator to check against what it loaded. Distributions are negative in the capital accounts file. Nothing is sent from here: a person downloads the files."
      + " In priorPeriod, a prior-day adjustment is booked in the first open day and names the day it corrects. After the close means it was recorded after the corrected month's close was certified, so it is not in the figures certified then: pnlAsClosed plus adjustedAfterClose is pnlAsKnownNow. Before the close means it was already in the certified figures. Month not closed means there is no certified figure to restate. The whole history of the book is read, not only the period above the tabs. A positive P&L amount raises the month's P&L. In manualJournals, a journal is lines of debits and credits that add to zero, on accounts that take postings (not headings, not control accounts). Waiting for approval means maker-checker is on and a second person has not approved it: it is in no balance yet. Booked means the next run posts it as written. Voided or Rejected means it is out of the books, with the reason. onLockedDay means its day is locked, so the run books it (or its reversal) in the first open day as a prior-day adjustment.",
  },
} as const;

export type AccountingTabKey = keyof typeof ACCOUNTING_TAB_INFO;
export const ACCOUNTING_TAB_KEYS = Object.keys(ACCOUNTING_TAB_INFO) as AccountingTabKey[];

/** Where each old tab key now lives: its tab and, for Positions and Ledger, its part. Old links keep working. */
export const ACCOUNTING_TAB_MOVED: Record<string, { tab: AccountingTabKey; part?: string }> = {
  today: { tab: 'close' },
  coverage: { tab: 'close' },
  rollforward: { tab: 'positions', part: 'rollforward' },
  transactions: { tab: 'activity' },
  borrowings: { tab: 'financing' },
  trialBalance: { tab: 'ledger', part: 'trialBalance' },
  journal: { tab: 'ledger', part: 'journal' },
  lots: { tab: 'ledger', part: 'lots' },
};
export const BOOK_POSITION_PARTS = { balances: 'Balances', rollforward: 'Roll-forward', lots: 'Lots', income: 'Income' } as const;
/** The Fund tab's story: the owners, the structure and the fund book, and whether the fund uses any of them. */
function fundTabData(view: AccountingBookView | null | undefined, balances: Array<{ account: string; balance: number }>, sheet?: DiagramSheet | null, facilities: ReadonlyArray<CapTableFacility> = []) {
  const fundBook = fundBookStory(view?.adminBook, balances);
  const structure = structureStory(view?.structure);
  const capital = capitalStory(view?.capital);
  const capitalAccounts = capitalAccountsStory(view?.capital, view?.ownerAllocations);
  const partsSet = (view?.adminBook?.parts || []).some((row) => (row.part === 'CASH' ? row.keptBy !== 'OURS' : row.part !== 'INVESTMENTS' && row.keptBy !== 'OFF'));
  const inUse = partsSet || Boolean(structure && (structure.holds.length || structure.heldBy.length)) || Boolean(capital && (capital.classes.length || capital.interests.length));
  const closeOrder = closeOrderStory(view?.closeOrder);
  // The cap table reads what the other parts already keep: the borrowings, the owners' capital accounts and the holders.
  const who = new Map((capital?.interests || []).map((row) => [row.code, row]));
  const capTable = sheet && structure ? capTableStory({
    to: structure.period.to,
    sheet,
    facilities,
    owners: (capitalAccounts?.accounts || []).map((row) => ({
      code: row.code, owner: row.owner, ownerId: who.get(row.code)?.ownerId ?? null, ownerKind: who.get(row.code)?.ownerKind || 'OTHER', ownerKindLabel: who.get(row.code)?.ownerKindLabel || 'Other',
      classCode: row.classCode, className: row.className, units: row.units, commitment: row.commitment, unfunded: row.unfunded, capital: row.period.closing,
    })),
    heldBy: structure.heldBy.map((row) => ({ holderId: row.holderId, holder: row.holder, sharePercent: row.sharePercent, methodLabel: row.methodLabel })),
    sellDowns: view?.sellDowns,
  }) : null;
  // The waterfall is the carry's calculation told investor by investor: one build, drawn on Fees and carry (the total) and on Waterfall.
  const feesStory = feesAndCarryStory(view?.feesCarry, view?.capital, capitalAccounts);
  const feesCarry = feesStory ? (({ waterfall: _waterfall, ...rest }) => rest)(feesStory) : null;
  return { fundBook, structure, structureDiagram: structureDiagram(closeOrder, sheet, structure), capTable, closeOrder, consolidated: consolidationStory(view?.consolidation), capital, capitalAccounts, feesCarry, waterfall: feesStory?.waterfall ?? null, inUse: inUse || Boolean(view?.feesCarry?.terms) };
}

export const BOOK_LEDGER_PARTS = { trialBalance: 'Trial balance', journal: 'Journal', lots: 'Tax lots', adjustments: 'Prior-period adjustments', manualJournals: 'Manual journals', glFeed: 'GL feed', adminPack: 'Administrator pack' } as const;
/** The parts of a book's Fund tab. */
export const BOOK_FUND_PARTS = { capital: 'Capital', capitalAccounts: 'Capital accounts', feesCarry: 'Fees and carry', waterfall: 'Waterfall', structure: 'Structure', capTable: 'Cap table', closeOrder: 'Close order', consolidated: 'Consolidated', fundBook: 'Fund book' } as const;

export interface AccountingRunView {
  id: string;
  finishedAt: string;
  lockedThrough?: string | null;
  events: number;
  entries: number;
  adjustments: number;
  flags: LedgerFlag[] | number;
  skipped?: Array<{ id: string; code: string; positionId: string; type: string; reason: string }>;
  replaced?: { entries?: number; pnl?: number };
}

export interface AccountingBookView {
  bookId: string;
  bookName: string;
  basis: string;
  from: string;
  to: string;
  lockedThrough: string | null;
  canManage: boolean;
  eventsSinceRun: number;
  setup: Setup;
  coverage: CoverageRow[];
  locks: Array<{ lockedThrough: string; postedEntries: number; note: string | null; lockedAt: string; lockedBy: string | null }>;
  lastRun: AccountingRunView | null;
  runs: AccountingRunView[];
  broughtForward: Array<{ account: string; amount: number }>;
  lines: LedgerLine[];
  lots: Lot[];
  reliefs: LotRelief[];
  /**
   * The positions the book's lines and lots name, by id: named by the security each holds (held.ts),
   * with the holding record's own name and a line of the security's terms.
   */
  positions: Record<string, { code: string; name: string; holding?: string | null; detail?: string }>;
  /** Each position's opening, movements and closing for the period (accounting_rollforward). */
  rollforward?: RollforwardData | null;
  /** The period's transactions, accruals by month and reliefs (accounting_transactions). */
  transactions?: TransactionsData | null;
  /** What the book owes its credit facilities (accounting_borrowings). */
  borrowings?: BorrowingsRead | null;
  /** What the latest run restated against the run before (accounting_restated); null before it is read. */
  restated?: RestatedRead | null;
  /** Read with a past Known: the as-known run read, worked out from what was on record at knowledgeAt. */
  asKnown?: { runId: string; knowledgeAt: string; finishedAt: string } | null;
  /** The book's ended months and where each one's close stands (accounting_periods). Null on a database without the month-end close. */
  periods?: AccountingPeriods | null;
  /** The book's prior-day adjustments by the month they correct (accounting_prior_period_adjustments). Null on a database without it. */
  adjustments?: PriorPeriodRead | null;
  /** The book's manual journals with who entered, approved or voided each (accounting_manual_journals). Null on a database without it. */
  manualJournals?: ManualJournalsRead | null;
  /** Who keeps each part of the fund's books and the administrator's side to the end day (accounting_admin_book). Null on a database without it. */
  adminBook?: AdminBookRead | null;
  /** What the book holds in other entities and who holds it (accounting_structure). Null on a database without it. */
  structure?: StructureRead | null;
  /** The book's owners: classes, interests and capital events (accounting_capital). Null on a database without it. */
  capital?: CapitalRead | null;
  /** The fund's carry terms and fee and carry accruals (accounting_fees_and_carry). Null on a database without it. */
  feesCarry?: FeesCarryRead | null;
  /** The allocations kept at each close (accounting_owner_allocations). Null on a database without it. */
  ownerAllocations?: OwnerAllocationsRead | null;
  /** The plans to sell part of an owner's interest on, for the cap table. */
  sellDowns?: SellDownRead | null;
  /** The family of entities joined to the book by holdings, with their locks (accounting_close_order). Null on a database without it. */
  closeOrder?: CloseOrderRead | null;
  /** The book and every entity under it with balances by account (accounting_consolidation). Null on a database without it. */
  consolidation?: ConsolidationRead | null;
  /** The general ledger feed: external ledgers, what waits for each and the batches built (accounting_gl_feed). Null on a database without it. */
  glFeed?: GlFeedRead | null;
  /**
   * The fund's full NAV statement for the close period the As Of falls in, as the Reconciliation page
   * reads it (nav-statement.ts). Read apart from the book, so undefined until it arrives.
   */
  navStatement?: NavStatementRead | null;
}

/** accounting_restated: the days the latest run moved the P&L of, and the backdated events since the run before. */
export interface RestatedRead {
  since?: string;
  pnl?: number;
  dayCount?: number;
  days?: Array<{ date: string; before: number; after: number }>;
  events?: Array<{ id: string; typeCode: string; positionId: string | null; effectiveDate: string; amount: number; recordedAt: string; change: 'NEW' | 'CHANGED' | 'CANCELLED'; label: string | null }>;
}

/** accounting_borrowings: each facility's segments in the period, the latest run's sweep, and the facility events. */
export interface BorrowingsRead {
  segments: BorrowingSegment[];
  sweeps: BorrowingSweep[];
  events: Array<{
    id: string; typeCode: string; facilityId: string; effectiveDate: string; amount: number; currency: string;
    source: { kind: string; id: string | null; label: string | null };
  }>;
}

/** The credit facilities the book borrows on: they post through the ledger as positions, but are not investments. */
export function facilityIdsOf(view: Partial<Pick<AccountingBookView, 'borrowings'>>): Set<string> {
  const read = view.borrowings;
  return new Set([...(read?.segments || []).map((row) => row.facilityId), ...(read?.events || []).map((row) => row.facilityId), ...(read?.sweeps || []).map((row) => row.facilityId)]);
}

export interface TransactionsData {
  entries: Array<{
    entryId: string; date: string; adjustsDate: string | null; kind: string; status: string; eventId: string | null; description: string;
    positionId: string | null; byRole: Record<string, number> | null; causes: string[] | null;
    /** For an entry with lines in a foreign currency: each role's amount in the currency it arose in. */
    byRoleLocal?: Record<string, { currency: string | null; amount: number }> | null;
    currencies?: string[] | null;
    event: { typeCode: string; effectiveDate: string; settleDate: string | null; amount: number; face: number | null; currency: string; sourceKind: string; sourceId?: string | null; sourceLabel: string | null } | null;
  }>;
  accruals: Array<{ positionId: string | null; month: string; from: string; to: string; days: number; cause: string; role: string; amount: number; status: string }>;
  reliefs: ReliefRecord[];
}

/** The account each balance is kept in, for a book on a basis. */
export function balanceAccounts(setup: Setup, basis: string, bookId: string): Partial<Record<BalanceKey, string>> {
  const resolver = new AccountResolver(setup.accountMap, setup.accounts);
  const out: Partial<Record<BalanceKey, string>> = {};
  for (const [key, role] of Object.entries(BALANCE_ROLES) as Array<[BalanceKey, string]>) {
    const account = resolver.account(role, basis, bookId);
    if (account) out[key] = account.code;
  }
  return out;
}

const closingOf = (roll: Pick<PositionRoll, 'balances'>, key: BalanceKey) => roll.balances.find((row) => row.key === key)?.closing ?? 0;

/** The Positions tab's story, from the book's roll-forward. */
export function positionsData(view: AccountingBookView, figures: ReturnType<typeof accountingFigures>) {
  if (!view.rollforward) return null;
  const facilities = facilityIdsOf(view);
  const all = positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap);
  const rolls = all.filter((roll) => !roll.positionId || !facilities.has(roll.positionId));
  const borrowingPnl = money(all.filter((roll) => roll.positionId && facilities.has(roll.positionId)).reduce((sum, roll) => sum + roll.pnlTotal, 0));
  const total = totalRoll(rolls);
  const accounts = balanceAccounts(view.setup, view.basis, view.bookId);
  const trialOf = (account: string | undefined) => (account ? figures.trial.rows.find((row) => row.account === account)?.balance ?? 0 : 0);
  const tie = (['cost', 'amortization', 'interestReceivable', 'interestReserve', 'pikReceivable', 'feeReceivable', 'deferredFee', 'unrealized'] as BalanceKey[])
    .filter((key) => accounts[key])
    .map((key) => {
      const positions = closingOf(total, key);
      const trial = trialOf(accounts[key]);
      return { key, balance: BALANCE_LABELS[key], account: accounts[key]!, positions, trialBalance: trial, difference: money(trial - positions) };
    })
    .filter((row) => cents(row.positions) !== 0 || cents(row.trialBalance) !== 0);
  const share = (value: number) => (cents(total.pnlTotal) === 0 ? null : Math.round((value / total.pnlTotal) * 10000) / 100);
  return {
    period: { from: view.from, to: view.to },
    basis: view.basis,
    positions: rolls
      .map((roll) => ({
        positionId: roll.positionId,
        position: roll.positionId ? positionName(view, roll.positionId) : 'Not on a position',
        par: closingOf(roll, 'par'),
        amortizedCost: closingOf(roll, 'amortizedCost'),
        interestReceivable: closingOf(roll, 'interestReceivable'),
        pikReceivable: closingOf(roll, 'pikReceivable'),
        fairValue: closingOf(roll, 'fairValue'),
        pnl: Object.fromEntries(PNL_GROUPS.map((group) => [group.key, roll.pnl[group.key] || 0]).concat([['other', roll.pnl.other || 0]])),
        total: roll.pnlTotal,
        sharePct: share(roll.pnlTotal),
        ties: cents(roll.untied) === 0,
      }))
      .sort((a, b) => b.total - a.total || (a.position || '').localeCompare(b.position || '')),
    totals: {
      par: closingOf(total, 'par'),
      amortizedCost: closingOf(total, 'amortizedCost'),
      interestReceivable: closingOf(total, 'interestReceivable'),
      pikReceivable: closingOf(total, 'pikReceivable'),
      fairValue: closingOf(total, 'fairValue'),
      pnl: Object.fromEntries(PNL_GROUPS.map((group) => [group.key, total.pnl[group.key] || 0]).concat([['other', total.pnl.other || 0]])),
      total: total.pnlTotal,
    },
    pnlGroups: [...PNL_GROUPS.map((group) => ({ key: group.key, label: group.label })), { key: 'other', label: 'Other' }],
    tie,
    pnlTie: { positions: total.pnlTotal, borrowings: borrowingPnl, dailyPnl: figures.pnl.total, difference: money(figures.pnl.total - total.pnlTotal - borrowingPnl) },
    positionsThatDoNotTie: rolls.filter((roll) => cents(roll.untied) !== 0).map((roll) => positionName(view, roll.positionId)),
  };
}

const JOURNAL_CAP = 400;

function positionName(view: Pick<AccountingBookView, 'positions'>, id: string | null): string | null {
  if (!id) return null;
  return view.positions[id]?.name || view.positions[id]?.code || id;
}

/** What the last run restated, for the Today tab: null when it moved nothing the run before had computed. */
export function restatedBy(view: Pick<AccountingBookView, 'restated' | 'positions' | 'setup'>) {
  const read = view.restated;
  if (!read || !read.since || !(read.days || []).length) return null;
  const types = new Map((view.setup?.eventTypes || []).map((type) => [type.code, type.label]));
  const CHANGE_LABELS = { NEW: 'Recorded', CHANGED: 'Changed', CANCELLED: 'Cancelled' } as const;
  return {
    since: read.since,
    pnlMoved: money(Number(read.pnl || 0)),
    daysMoved: Number(read.dayCount || (read.days || []).length),
    days: (read.days || []).slice(0, 60).map((day) => ({ date: day.date, before: money(Number(day.before)), after: money(Number(day.after)), moved: money(Number(day.after) - Number(day.before)) })),
    daysLeftOut: Math.max(0, (read.days || []).length - 60),
    backdated: (read.events || []).map((event) => ({
      change: CHANGE_LABELS[event.change] || event.change,
      type: types.get(event.typeCode) || event.typeCode,
      position: event.positionId ? view.positions?.[event.positionId]?.name || null : null,
      effectiveDate: event.effectiveDate,
      recordedAt: event.recordedAt,
      amount: money(Number(event.amount)),
      label: event.label,
    })),
  };
}

/** Everything the tabs draw, worked out once from the book read. */
export function accountingFigures(view: AccountingBookView) {
  const accounts = view.setup.accounts;
  const opening = dayBefore(view.from);
  const carried: LedgerLine[] = view.broughtForward.map((row) => ({
    entryId: 'brought-forward', accountingDate: opening, adjustsDate: null, kind: 'ENGINE', status: 'POSTED', eventId: null,
    description: 'Brought forward', account: row.account, positionId: null, cause: 'BROUGHT_FORWARD', amount: Number(row.amount),
  }));
  const { accountName, lines, tree, pnl, entries } = sliceFigures({ from: view.from, to: view.to, accounts, broughtForward: view.broughtForward, lines: view.lines, named: (id) => positionName(view, id) });
  const trial = trialBalance([...carried, ...lines], accounts, view.to);
  const held = holdings(view.lots, view.reliefs);

  const book = view.coverage.find((row) => row.basis === view.basis && !row.positionId) || null;
  const lastFlags = Array.isArray(view.lastRun?.flags) ? (view.lastRun!.flags as LedgerFlag[]) : [];
  const blocking = lastFlags.filter((flag) => BLOCKING_FLAG_KINDS.includes(flag.kind));
  const openDays = [...new Set(lines.filter((line) => line.status === 'COMPUTED').map((line) => line.accountingDate))].sort();
  const nextToLock = view.lockedThrough ? nextDay(view.lockedThrough) : book?.startsOn ? dayBefore(book.startsOn) : null;

  return { accountName, trial, tree, pnl, held, entries, book, lastFlags, blocking, openDays, nextToLock };
}

function nextStep(view: AccountingBookView, figures: ReturnType<typeof accountingFigures>): string {
  if (view.asKnown) return `These are the books as known at ${view.asKnown.knowledgeAt}, worked out from what was on record then. Set Known to now to run, lock or change them.`;
  if (!figures.book || figures.book.mode === 'REPORTING_ONLY') return 'This book is reported on only. Set its coverage to Shadow or Book of record to keep its ledger.';
  if (!view.lastRun) return 'Run the books: nothing has been computed yet.';
  if (view.eventsSinceRun > 0) return `${view.eventsSinceRun} event${view.eventsSinceRun === 1 ? '' : 's'} changed since the last run. Run the books before locking.`;
  if (figures.blocking.length) return `${figures.blocking.length} event${figures.blocking.length === 1 ? ' is' : 's are'} unposted (blocking flags). Fix the setup, run again, then lock.`;
  if (figures.nextToLock) return `Ready to lock through ${figures.nextToLock} or later.`;
  return 'Up to date.';
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] || 0) + 1;
  return out;
}

const fairValueParts = (roll: Pick<PositionRoll, 'balances'>) => {
  const of = (key: BalanceKey) => roll.balances.find((row) => row.key === key)!;
  const parts = [of('cost'), of('amortization'), of('unrealized')];
  const column = (name: MoveColumn) => money(parts.reduce((sum, row) => sum + row.moves[name], 0));
  return { of, parts, column };
};

/**
 * One position's fair value roll: opening, purchases, proceeds, realized gain, accretion, the change in
 * unrealized and closing, from its roll-forward. Proceeds are the amortized cost relieved plus the gain.
 */
export function fairValueRoll(roll: Pick<PositionRoll, 'balances' | 'pnl' | 'pnlTotal'>) {
  const { of, parts, column } = fairValueParts(roll);
  const relievedAtAmortizedCost = money(of('cost').moves.relieved + of('amortization').moves.relieved);
  const realized = roll.pnl.realized || 0;
  const unrealizedChange = money(of('unrealized').moves.relieved + of('unrealized').moves.revalued);
  const opening = money(parts.reduce((sum, row) => sum + row.opening, 0));
  const closing = money(parts.reduce((sum, row) => sum + row.closing, 0));
  const broughtIn = column('broughtIn');
  const purchases = column('added');
  const proceeds = money(realized - relievedAtAmortizedCost);
  const amortized = column('amortized');
  const other = column('other');
  return {
    parOpening: of('par').opening,
    parClosing: of('par').closing,
    opening, broughtIn, purchases, proceeds, realized, amortized, unrealizedChange, other, closing,
    relievedAtAmortizedCost,
    check: money(closing - (opening + broughtIn + purchases - proceeds + realized + amortized + unrealizedChange + other)),
    interestReceivable: of('interestReceivable').closing,
    pikReceivable: of('pikReceivable').closing,
    income: { interest: roll.pnl.interest || 0, pik: roll.pnl.pik || 0, amortization: roll.pnl.amortization || 0, fees: roll.pnl.fees || 0 },
    pnlTotal: roll.pnlTotal,
  };
}

/** The Roll-forward tab's story: every position's fair value roll and the book's. */
export function rollforwardData(view: Pick<AccountingBookView, 'rollforward' | 'setup' | 'from' | 'to' | 'basis' | 'positions'> & Partial<Pick<AccountingBookView, 'borrowings'>>) {
  if (!view.rollforward) return null;
  const facilities = facilityIdsOf(view);
  const rolls = positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap).filter((roll) => !roll.positionId || !facilities.has(roll.positionId));
  const total = fairValueRoll(totalRoll(rolls));
  return {
    period: { from: view.from, to: view.to },
    basis: view.basis,
    positions: rolls
      .map((roll) => ({ positionId: roll.positionId, position: roll.positionId ? positionName(view, roll.positionId) : 'Not on a position', ...fairValueRoll(roll) }))
      .sort((a, b) => b.closing - a.closing || (a.position || '').localeCompare(b.position || '')),
    total,
    holds: cents(total.check) === 0,
    positionsThatDoNotRoll: rolls.filter((roll) => cents(fairValueRoll(roll).check) !== 0).map((roll) => positionName(view, roll.positionId)),
  };
}

const BORROWING_SEGMENT_CAP = 300;
/** What a facility movement is, from the cash flow type its event type takes. */
const MOVE_OF: Record<string, 'drawn' | 'repaid' | 'interestPaid' | 'feesPaid'> = {
  FACILITY_DRAW: 'drawn', FACILITY_REPAYMENT: 'repaid', FACILITY_INTEREST: 'interestPaid', FACILITY_FEE: 'feesPaid',
};

/** The Borrowings tab's story: each facility the book borrows on, from its segments, events and roll-forward. */
export function borrowingsData(view: AccountingBookView, figures: ReturnType<typeof accountingFigures>) {
  const read = view.borrowings;
  if (!read) return null;
  const ids = facilityIdsOf(view);
  const rolls = view.rollforward ? positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap).filter((roll) => roll.positionId && ids.has(roll.positionId)) : [];
  const kindOf = new Map<string, (typeof MOVE_OF)[string]>();
  for (const type of view.setup.eventTypes) for (const flow of type.cashflowTypes) if (MOVE_OF[flow]) kindOf.set(type.code, MOVE_OF[flow]);
  const owed = (roll: PositionRoll | undefined, key: BalanceKey) => {
    const row = roll?.balances.find((item) => item.key === key);
    return { opening: money(-(row?.opening || 0)), closing: money(-(row?.closing || 0)) };
  };
  const inPeriod = (date: string) => date >= view.from && date <= view.to;
  const facilities = [...ids].map((facilityId) => {
    const segments = read.segments.filter((row) => row.facilityId === facilityId).sort((a, b) => a.startsOn.localeCompare(b.startsOn));
    const period = segments.filter((row) => row.startsOn <= view.to && row.endsOn > view.from);
    const last = period.at(-1) || segments.at(-1) || null;
    const roll = rolls.find((item) => item.positionId === facilityId);
    const moves = { drawn: 0, repaid: 0, interestPaid: 0, feesPaid: 0 };
    let opened: { date: string; amount: number; basis: string | null } | null = null;
    for (const event of read.events.filter((row) => row.facilityId === facilityId)) {
      if (event.source.kind === 'BORROWING_OPENING') { opened = { date: event.effectiveDate, amount: Number(event.amount), basis: event.source.label }; continue; }
      const kind = kindOf.get(event.typeCode);
      if (kind && inPeriod(event.effectiveDate)) moves[kind] = money(moves[kind] + Number(event.amount));
    }
    const balance = owed(roll, 'borrowings');
    const payable = owed(roll, 'interestPayable');
    const sweep = read.sweeps.find((row) => row.facilityId === facilityId) || null;
    return {
      facilityId,
      facility: positionName(view, facilityId),
      opening: balance.opening,
      drawn: moves.drawn,
      repaid: moves.repaid,
      closing: balance.closing,
      commitment: last?.commitment ?? null,
      undrawn: last ? Number(last.undrawn) : null,
      chargedOn: last ? Number(last.charged) : null,
      rate: last ? { allIn: last.allInRate, index: last.index, indexRate: last.indexRate, spread: last.spread, dayCount: last.dayCount, terms: last.termLabel } : null,
      interest: money(period.reduce((sum, row) => sum + Number(row.interest), 0)),
      fees: money(period.reduce((sum, row) => sum + Number(row.fee), 0)),
      interestPaid: moves.interestPaid,
      feesPaid: moves.feesPaid,
      payableOpening: payable.opening,
      payable: payable.closing,
      expense: money(-(roll?.pnl.borrowing || 0)),
      openedWith: opened,
      sweep: sweep ? { from: sweep.from, collected: sweep.collected, repaid: sweep.repaid, due: sweep.due, pool: sweep.pool === 'PLEDGED' ? 'Loans pledged to the facility' : 'The whole book' } : null,
      ties: roll ? cents(roll.untied) === 0 : true,
    };
  }).sort((a, b) => b.closing - a.closing || (a.facility || '').localeCompare(b.facility || ''));
  const accounts = balanceAccounts(view.setup, view.basis, view.bookId);
  const trialOf = (account: string | undefined) => (account ? -(figures.trial.rows.find((row) => row.account === account)?.balance ?? 0) : 0);
  const tie = (['borrowings', 'interestPayable'] as BalanceKey[]).filter((key) => accounts[key]).map((key) => {
    const owedOn = money(facilities.reduce((sum, row) => sum + (key === 'borrowings' ? row.closing : row.payable), 0));
    const trial = money(trialOf(accounts[key]));
    return { balance: BALANCE_LABELS[key], account: accounts[key]!, facilities: owedOn, trialBalance: trial, difference: money(trial - owedOn) };
  });
  const segments = read.segments
    .filter((row) => row.startsOn <= view.to && row.endsOn > view.from)
    .map((row) => ({ ...row, facility: positionName(view, row.facilityId) }));
  return {
    period: { from: view.from, to: view.to },
    basis: view.basis,
    facilities,
    totals: {
      opening: money(facilities.reduce((sum, row) => sum + row.opening, 0)),
      drawn: money(facilities.reduce((sum, row) => sum + row.drawn, 0)),
      repaid: money(facilities.reduce((sum, row) => sum + row.repaid, 0)),
      closing: money(facilities.reduce((sum, row) => sum + row.closing, 0)),
      interest: money(facilities.reduce((sum, row) => sum + row.interest, 0)),
      fees: money(facilities.reduce((sum, row) => sum + row.fees, 0)),
      paid: money(facilities.reduce((sum, row) => sum + row.interestPaid + row.feesPaid, 0)),
      payable: money(facilities.reduce((sum, row) => sum + row.payable, 0)),
      expense: money(facilities.reduce((sum, row) => sum + row.expense, 0)),
      sweepDue: money(facilities.reduce((sum, row) => sum + (row.sweep?.due || 0), 0)),
    },
    tie,
    segments: segments.slice(0, BORROWING_SEGMENT_CAP),
    segmentsLeftOut: Math.max(0, segments.length - BORROWING_SEGMENT_CAP),
    facilitiesThatDoNotTie: facilities.filter((row) => !row.ties).map((row) => row.facility),
  };
}

const TRANSACTION_CAP = 500;

/** Every entry of the period as one row of what it moved, uncut: the Transactions tab shows the first of them, a file carries them all. */
export function transactionRows(view: Pick<AccountingBookView, 'transactions' | 'setup' | 'basis' | 'bookId' | 'positions'>) {
  return transactionParts(view)?.rows || [];
}

function transactionParts(view: Pick<AccountingBookView, 'transactions' | 'setup' | 'basis' | 'bookId' | 'positions'>) {
  const data = view.transactions;
  if (!data) return null;
  const resolver = new AccountResolver(view.setup.accountMap, view.setup.accounts);
  const typeOfRole = new Map<string, string | undefined>();
  const roleType = (role: string) => {
    if (!typeOfRole.has(role)) typeOfRole.set(role, resolver.account(role, view.basis, view.bookId)?.type);
    return typeOfRole.get(role);
  };
  const eventLabel = new Map(view.setup.eventTypes.map((type) => [type.code, type.label]));
  const role = (entry: TransactionsData['entries'][number], code: string) => money(Number(entry.byRole?.[code] || 0));
  const named = (id: string | null) => positionName(view, id);
  const rows = data.entries.map((entry) => {
    const byRole = entry.byRole || {};
    const pnl = money(Object.entries(byRole).reduce((sum, [code, amount]) => (roleType(code) === 'INCOME' || roleType(code) === 'EXPENSE' ? sum - Number(amount) : sum), 0));
    const realized = money(-role(entry, 'REALIZED_GAIN'));
    const local = entry.byRoleLocal || null;
    const foreign = local ? local.CASH || local.INVESTMENT_COST || Object.values(local).find((item) => item.currency) || null : null;
    return {
      entryId: entry.entryId,
      date: entry.date,
      settles: entry.event?.settleDate || null,
      type: entry.kind === 'PRIOR_DAY' ? 'Prior-day adjustment' : entry.kind === 'MANUAL' ? 'Manual journal' : entry.event ? eventLabel.get(entry.event.typeCode) || entry.event.typeCode : entry.description,
      description: entry.description,
      position: named(entry.positionId),
      positionId: entry.positionId,
      face: entry.event?.face == null ? null : Number(entry.event.face),
      cash: role(entry, 'CASH'),
      cost: role(entry, 'INVESTMENT_COST'),
      amortization: role(entry, 'INVESTMENT_AMORTIZATION'),
      interestReceivable: role(entry, 'INTEREST_RECEIVABLE'),
      unrealized: role(entry, 'UNREALIZED_APPRECIATION'),
      realizedGain: realized,
      fxGain: money(-role(entry, 'FX_REALIZED_GAIN') - role(entry, 'FX_UNREALIZED_GAIN')),
      pnl,
      currency: foreign?.currency || null,
      cashLocal: local?.CASH ? money(Number(local.CASH.amount)) : null,
      status: entry.status === 'POSTED' ? 'Posted' : 'Computed',
      adjustsDay: entry.adjustsDate,
      source: entry.event?.sourceLabel || entry.event?.sourceKind || null,
      flow: entry.event ? flowSource(entry.event.sourceKind, entry.event.sourceId, entry.event.sourceLabel, entry.event.effectiveDate, entry.event.amount, entry.event.face) : null,
    };
  });
  return { data, rows, roleType, named };
}

/** The Transactions tab's story: the period's entries by what they moved, accruals by month, reliefs. */
export function transactionsData(view: Pick<AccountingBookView, 'transactions' | 'setup' | 'basis' | 'bookId' | 'from' | 'to' | 'positions'>) {
  const parts = transactionParts(view);
  if (!parts) return null;
  const { data, rows, roleType, named } = parts;

  const months = new Map<string, { month: string; positionId: string | null; position: string | null; from: string; to: string; days: number; interest: number; pik: number; amortization: number; fx: number; status: string }>();
  for (const row of data.accruals) {
    const type = roleType(row.role);
    if (type !== 'INCOME') continue;
    const key = `${row.month}|${row.positionId || ''}`;
    const held = months.get(key) || { month: row.month, positionId: row.positionId, position: named(row.positionId), from: row.from, to: row.to, days: 0, interest: 0, pik: 0, amortization: 0, fx: 0, status: row.status };
    const amount = -Number(row.amount);
    if (row.cause === 'AMORTIZATION') held.amortization = money(held.amortization + amount);
    else if (row.cause.startsWith('FX_')) held.fx = money(held.fx + amount);
    else if (row.cause === 'PIK_INCOME') held.pik = money(held.pik + amount);
    else held.interest = money(held.interest + amount);
    if (row.from < held.from) held.from = row.from;
    if (row.to > held.to) held.to = row.to;
    held.days = Math.max(held.days, Number(row.days));
    if (held.status !== row.status) held.status = 'PART';
    months.set(key, held);
  }
  const accruals = [...months.values()].sort((a, b) => a.month.localeCompare(b.month) || (a.position || '').localeCompare(b.position || ''));
  const sum = <T>(items: readonly T[], pick: (item: T) => number) => money(items.reduce((acc, item) => acc + pick(item), 0));
  const reliefs = data.reliefs.map((relief) => ({ ...reliefRow(relief), position: named(relief.positionId) }));
  return {
    period: { from: view.from, to: view.to },
    transactions: rows.slice(0, TRANSACTION_CAP),
    transactionsLeftOut: Math.max(0, rows.length - TRANSACTION_CAP),
    byType: countBy(rows, (row) => row.type),
    totals: {
      cashIn: sum(rows, (row) => Math.max(0, row.cash)),
      cashOut: sum(rows, (row) => Math.min(0, row.cash)),
      realizedGain: sum(rows, (row) => row.realizedGain),
      interestAccrued: sum(accruals, (row) => row.interest),
      pikAccrued: sum(accruals, (row) => row.pik),
      amortized: sum(accruals, (row) => row.amortization),
      fxGain: money(sum(rows, (row) => row.fxGain) + sum(accruals, (row) => row.fx)),
    },
    accruals: accruals.map((row) => ({ ...row, status: row.status === 'POSTED' ? 'Posted' : row.status === 'PART' ? 'Part' : 'Computed' })),
    reliefs,
  };
}

/**
 * A ledger the book's ledger tabs read: the book's own, or the lines of one position or of a facility's
 * holders within their books (docs/INVESTMENT_ACCOUNTING.md, "Book tabs on a position and a facility").
 */
export interface LedgerSlice {
  from: string;
  to: string;
  accounts: Setup['accounts'];
  /** What the slice's lines added up to before the first day, by account. */
  broughtForward: ReadonlyArray<{ account: string; amount: number }>;
  lines: readonly LedgerLine[];
  named: (id: string | null) => string | null;
  /** What the journal calls a daily accrual entry: all positions in a book, the position's own lines in a slice. */
  accrualKind?: string;
  /** The cash flow each event came from, by event id, for the entries that came from one. */
  flows?: ReadonlyMap<string, FlowSource>;
}

type SliceEntry = { entryId: string; date: string; adjusts: string | null; kind: string; status: string; event: string | null; description: string; lines: LedgerLine[] };

/** The trial balance tree, the daily P&L and the entries of a ledger slice. */
export function sliceFigures(slice: LedgerSlice) {
  const accountName = new Map(slice.accounts.map((account) => [account.code, account.name]));
  const lines = slice.lines.map((line) => ({ ...line, amount: Number(line.amount) }));
  const tree = trialBalanceTree(slice.broughtForward, lines, slice.accounts, slice.from, slice.to);
  const pnl = dailyPnl(lines, slice.accounts, slice.from, slice.to);
  const byEntry = new Map<string, SliceEntry>();
  for (const line of lines) {
    const entry = byEntry.get(line.entryId) || {
      entryId: line.entryId, date: line.accountingDate, adjusts: line.adjustsDate, kind: line.kind, status: line.status,
      event: line.eventId, description: line.description, lines: [],
    };
    entry.lines.push(line);
    byEntry.set(line.entryId, entry);
  }
  return { accountName, lines, tree, pnl, entries: [...byEntry.values()] };
}

type SliceFigures = Pick<ReturnType<typeof sliceFigures>, 'accountName' | 'tree' | 'pnl' | 'entries'>;

/** The Daily P&L tab: each day's P&L by cause, with prior-day adjustments apart. */
export function pnlTabData(slice: LedgerSlice, figures: SliceFigures) {
  return {
    period: { from: slice.from, to: slice.to },
    total: figures.pnl.total,
    byCause: Object.fromEntries(Object.keys(PNL_CAUSES).map((cause) => [PNL_CAUSES[cause], money(figures.pnl.days.reduce((acc, day) => acc + (day.byCause[cause] || 0), 0))]).filter(([, value]) => value !== 0)),
    days: figures.pnl.days.map((day) => ({
      date: day.date,
      ownPnl: day.today,
      byCause: Object.fromEntries(Object.entries(day.byCause).map(([cause, value]) => [PNL_CAUSES[cause] || cause, value])),
      priorDayAdjustments: day.priorDayAdjustments.map((item) => ({ bookedOn: item.bookedOn, amount: item.amount })),
      reported: day.reported,
    })),
  };
}

/**
 * The Trial balance tab: the chart in its order with each account's opening, debits, credits and
 * closing, and one account's ledger. A slice that is not the whole book shows only the accounts it
 * touches (onlyTouched).
 */
export function trialBalanceTabData(slice: LedgerSlice, figures: SliceFigures, account?: string | null, onlyTouched = false) {
  const tree = figures.tree;
  const rows = onlyTouched ? tree.rows.filter((row) => row.opening !== 0 || row.debit !== 0 || row.credit !== 0 || row.closing !== 0 || row.lines > 0) : tree.rows;
  const chosen = account && rows.some((row) => row.code === account && !row.isHeader) ? account : null;
  const ledger = chosen ? accountLedger(slice.broughtForward, slice.lines.map((line) => ({ ...line, amount: Number(line.amount) })), chosen, slice.from, slice.to) : null;
  const statementTotal = (statement: keyof typeof STATEMENT_LABELS) =>
    money(tree.rows.filter((row) => !row.isHeader && row.statement === statement).reduce((sum, row) => sum + row.closing, 0));
  return {
    period: { from: slice.from, to: slice.to },
    balances: tree.balances,
    totals: tree.totals,
    statements: (Object.keys(STATEMENT_LABELS) as Array<keyof typeof STATEMENT_LABELS>).map((key) => ({ statement: STATEMENT_LABELS[key], closing: statementTotal(key), accounts: tree.rows.filter((row) => !row.isHeader && row.statement === key && cents(row.closing) !== 0).map((row) => ({ account: row.code, name: row.name, closing: row.closing })) })),
    notInChart: tree.notInChart,
    accounts: rows.map((row) => ({
      account: row.code, name: row.name, type: row.type, level: row.level, heading: row.isHeader, parent: row.parent,
      opening: row.opening, debit: row.debit, credit: row.credit, closing: row.closing, lines: row.lines,
    })),
    ledger: ledger
      ? {
          account: ledger.account,
          name: figures.accountName.get(ledger.account) || ledger.account,
          opening: ledger.opening,
          closing: ledger.closing,
          lines: ledger.rows.slice(0, JOURNAL_CAP).map((line) => ({ entryId: line.entryId, date: line.accountingDate, description: line.description, position: line.positionId ? slice.named(line.positionId) : line.positions ? `All accruing (${line.positions} ${line.positions === 1 ? 'position' : 'positions'})` : null, cause: line.cause, status: line.status === 'POSTED' ? 'Posted' : 'Computed', debit: line.debit, credit: line.credit, balance: line.balance })),
          linesLeftOut: Math.max(0, ledger.rows.length - JOURNAL_CAP),
        }
      : null,
  };
}

/** The Journal tab: every entry in the period with its lines. */
export function journalTabData(slice: LedgerSlice, figures: SliceFigures) {
  const entries = figures.entries;
  return {
    period: { from: slice.from, to: slice.to },
    entryCount: entries.length,
    posted: entries.filter((entry) => entry.status === 'POSTED').length,
    computed: entries.filter((entry) => entry.status === 'COMPUTED').length,
    entries: entries.slice(0, JOURNAL_CAP).map((entry) => ({
      entryId: entry.entryId,
      date: entry.date,
      status: entry.status === 'POSTED' ? 'Posted' : 'Computed',
      kind: entry.kind === 'PRIOR_DAY' ? 'Prior-day adjustment' : entry.kind === 'MANUAL' ? 'Manual' : entry.kind === 'ACCRUAL' ? slice.accrualKind || 'Daily accrual, all positions' : 'Engine',
      adjustsDay: entry.adjusts,
      description: entry.description,
      event: entry.event,
      flow: (entry.event && slice.flows?.get(entry.event)) || null,
      lines: entry.lines.map((line) => ({ account: line.account, accountName: figures.accountName.get(line.account) || line.account, position: slice.named(line.positionId), cause: line.cause, amount: line.amount })),
    })),
    entriesLeftOut: Math.max(0, entries.length - JOURNAL_CAP),
  };
}

/** The Tax lots tab: the lots held and each position's holding, the reliefs in the period and the methods in force. */
export function lotsTabData(input: {
  from: string;
  to: string;
  lots: readonly Lot[];
  reliefs: readonly LotRelief[];
  named: (id: string | null) => string | null;
  methods: ReturnType<typeof policiesInForce>;
}) {
  const held = holdings(input.lots, input.reliefs);
  const lotRows = input.lots.map((lot) => ({ ...lotRow(lot, input.reliefs, input.to), position: input.named(lot.positionId) }));
  const periodReliefs = input.reliefs.filter((relief) => relief.date >= input.from && relief.date <= input.to);
  const lotCurrencies = [...new Set(held.map((row) => row.currency).filter((code): code is string => Boolean(code)))].sort();
  // Positions in more than one currency do not add up: their face and cost totals are left out.
  const heldTotal = (pick: (row: (typeof held)[number]) => number) => (lotCurrencies.length <= 1 ? money(held.reduce((acc, row) => acc + pick(row), 0)) : null);
  return {
    asOf: input.to,
    currencies: lotCurrencies,
    methods: input.methods.filter((item) => item.applies).map((item) => ({ policy: item.policy, choice: item.choice, description: item.description, setFor: item.scope === 'Default' ? 'Default' : item.scope, from: item.validFrom })),
    positions: held.map((row) => ({
      positionId: row.positionId,
      position: input.named(row.positionId),
      openLots: row.openLots,
      lots: row.lots,
      face: row.face,
      cost: row.cost,
      amortized: row.amortized,
      amortizedCost: money(row.cost + row.amortized),
      realizedGain: row.realizedGain,
      proceeds: row.proceeds,
      currency: row.currency,
    })),
    totals: {
      face: heldTotal((row) => row.face),
      cost: heldTotal((row) => row.cost),
      amortized: heldTotal((row) => row.amortized),
      amortizedCost: heldTotal((row) => row.cost + row.amortized),
      realizedGain: heldTotal((row) => row.realizedGain),
      realizedFx: money(input.reliefs.reduce((acc, relief) => acc + Number(relief.fxGain || 0), 0)),
    },
    openLots: lotRows.filter((row) => row.open).length,
    longTerm: lotRows.filter((row) => row.open && row.term === 'Long-term').length,
    lots: lotRows.slice(0, 300),
    lotsLeftOut: Math.max(0, lotRows.length - 300),
    reliefs: periodReliefs.slice(0, 300).map((relief) => ({ ...reliefRow(relief), position: input.named(relief.positionId) })),
    reliefsInPeriod: periodReliefs.length,
  };
}

export interface AccountingTabOptions {
  /** The account whose ledger the Trial balance tab shows. */
  account?: string | null;
  /** With no view: the Known instant the books are being worked out as of (an as-known run is queued). */
  pending?: string | null;
  /** With no view: the Known instant there is nothing to show for, and why (no books kept then, or the work failed). */
  unavailable?: { at: string; reason: string } | null;
}

/** Each part's figures for one book, or every part with data null while it loads. */
function accountingParts(view: AccountingBookView | null, options: AccountingTabOptions = {}) {
  if (!view) {
    const tabs = Object.fromEntries(ACCOUNTING_PART_KEYS.map((key) => [key, { ...ACCOUNTING_PART_INFO[key], data: null }])) as Record<AccountingPartKey, { label: string; purpose: string; howToRead: string; data: null }>;
    // Books as known at an earlier time are being worked out: Today says so, and when to ask again.
    if (options.pending) {
      (tabs.today as { data: unknown }).data = { asKnownAt: options.pending, status: `The books as known at ${options.pending} are being worked out from what was on record then. Ask again in a few seconds.` };
    }
    if (options.unavailable) {
      (tabs.today as { data: unknown }).data = { asKnownAt: options.unavailable.at, status: `No books as known at ${options.unavailable.at}: ${options.unavailable.reason}` };
    }
    return tabs;
  }
  const figures = accountingFigures(view);
  const named = (id: string | null) => positionName(view, id);

  const today = {
    book: view.bookName,
    basis: view.basis,
    coverage: figures.book ? COVERAGE_LABELS[figures.book.mode] : COVERAGE_LABELS.REPORTING_ONLY,
    accountingStarts: figures.book?.startsOn || null,
    lockedThrough: view.lockedThrough,
    openDaysWithEntries: figures.openDays,
    eventsChangedSinceLastRun: view.eventsSinceRun,
    lastRun: view.lastRun
      ? {
          finishedAt: view.lastRun.finishedAt,
          events: view.lastRun.events,
          entries: view.lastRun.entries,
          priorDayAdjustments: view.lastRun.adjustments,
          replacedOpenDayEntries: view.lastRun.replaced?.entries ?? null,
          replacedOpenDayPnl: view.lastRun.replaced?.pnl == null ? null : money(Number(view.lastRun.replaced.pnl)),
        }
      : null,
    flags: {
      total: figures.lastFlags.length,
      blocking: figures.blocking.length,
      byKind: countBy(figures.lastFlags, (flag) => flag.kind),
      first: figures.lastFlags.slice(0, 20).map((flag) => ({ kind: flag.kind, blocking: BLOCKING_FLAG_KINDS.includes(flag.kind), position: named(flag.positionId), message: flag.message })),
    },
    cashFlowsNotTaken: (view.lastRun?.skipped || []).length,
    notTakenByReason: countBy(view.lastRun?.skipped || [], (item) => item.reason),
    restatedBy: restatedBy(view),
    nextStep: nextStep(view, figures),
    // The month-end close: each ended month, who submitted and closed it, and the step open now.
    monthEnd: periodCloseStory(view.periods),
    // Read with a past Known: the books as worked out from what was on record then, not the live books.
    asKnownAt: view.asKnown?.knowledgeAt || null,
  };

  const flows = new Map<string, FlowSource>();
  for (const entry of view.transactions?.entries || []) {
    const flow = entry.eventId && entry.event ? flowSource(entry.event.sourceKind, entry.event.sourceId, entry.event.sourceLabel, entry.event.effectiveDate, entry.event.amount, entry.event.face) : null;
    if (flow && entry.eventId) flows.set(entry.eventId, flow);
  }
  const slice: LedgerSlice = { from: view.from, to: view.to, accounts: view.setup.accounts, broughtForward: view.broughtForward, lines: view.lines, named, flows };
  const pnl = pnlTabData(slice, figures);
  const trialBalanceData = trialBalanceTabData(slice, figures, options.account);
  const journal = journalTabData(slice, figures);
  const basisRow = view.setup.bases.find((basis) => basis.code === view.basis) || { code: view.basis, kind: 'OTHER' as const };
  const inForce = policiesInForce(view.setup.policies || [], basisRow, { bookId: view.bookId, positionId: null, date: view.to });
  const lots = lotsTabData({ from: view.from, to: view.to, lots: view.lots, reliefs: view.reliefs, named, methods: inForce });

  const borrowings = borrowingsData(view, figures);
  const overview = view.rollforward ? bookOverview(view, figures, pnl, borrowings?.totals.closing ?? null, today) : null;

  const coverage = {
    rows: view.coverage.map((row) => ({
      basis: row.basis,
      position: row.positionId ? named(row.positionId) : 'Whole book',
      mode: COVERAGE_LABELS[row.mode],
      startsOn: row.startsOn,
      note: row.note || null,
      setAt: row.setAt || null,
    })),
    bases: view.setup.bases.map((basis) => ({ basis: basis.code, label: basis.label, kept: basis.engineReady ? 'The engine keeps this ledger' : 'Not kept by the engine yet' })),
  };

  const positions = positionsData(view, figures);
  const rollforward = rollforwardData(view);
  const transactions = transactionsData(view);
  const parts = {
    overview: { ...ACCOUNTING_PART_INFO.overview, data: overview },
    today: { ...ACCOUNTING_PART_INFO.today, data: today },
    positions: { ...ACCOUNTING_PART_INFO.positions, data: positions },
    rollforward: { ...ACCOUNTING_PART_INFO.rollforward, data: rollforward },
    transactions: { ...ACCOUNTING_PART_INFO.transactions, data: transactions },
    pnl: { ...ACCOUNTING_PART_INFO.pnl, data: pnl },
    trialBalance: { ...ACCOUNTING_PART_INFO.trialBalance, data: trialBalanceData },
    journal: { ...ACCOUNTING_PART_INFO.journal, data: journal },
    borrowings: { ...ACCOUNTING_PART_INFO.borrowings, data: borrowings },
    lots: { ...ACCOUNTING_PART_INFO.lots, data: lots },
    coverage: { ...ACCOUNTING_PART_INFO.coverage, data: coverage },
  };
  // The stories read the roll-forward when it is read; without it, the ledger's parts of them still tell.
  const facilityIds = facilityIdsOf(view);
  const rolls = view.rollforward ? positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap).filter((roll) => !roll.positionId || !facilityIds.has(roll.positionId)) : [];
  const resolver = new AccountResolver(view.setup.accountMap, view.setup.accounts);
  const stories = bookStories({
    book: view.bookName,
    basis: view.basis,
    basisKind: basisRow.kind,
    from: view.from,
    to: view.to,
    accountingStarts: figures.book?.startsOn || null,
    lockedThrough: view.lockedThrough,
    rolls: rolls.map((roll) => ({ positionId: roll.positionId, name: roll.positionId ? named(roll.positionId) || roll.positionId : 'Not on a position', roll })),
    total: totalRoll(rolls),
    trial: trialBalanceData.accounts,
    pnlDays: pnl.days,
    accounts: balanceAccounts(view.setup, view.basis, view.bookId),
    cashAccount: resolver.account('CASH', view.basis, view.bookId)?.code || null,
    borrowings,
    transactions,
    lots,
    flags: figures.lastFlags,
    entries: { count: journal.entryCount, posted: journal.posted, computed: journal.computed },
    openDays: figures.openDays,
    lastRun: view.lastRun ? { finishedAt: view.lastRun.finishedAt, events: view.lastRun.events, entries: view.lastRun.entries } : null,
    eventsSinceRun: view.eventsSinceRun,
    positionTie: positions?.tie || [],
    pnlTie: positions?.pnlTie || { difference: 0 },
    rollHolds: rollforward?.holds ?? true,
    policies: lots.methods.map((item) => ({ policy: item.policy, choice: item.choice, setFor: item.setFor })),
    nameOf: (id) => named(id) || null,
  });
  return { parts, stories };
}

/** Every tab's published entry for one book (its story and the parts it draws), or every tab with data null while it loads. */
export function accountingTabs(view: AccountingBookView | null, options: AccountingTabOptions = {}) {
  const built = accountingParts(view, options);
  const isParts = (value: unknown): value is { parts: Record<AccountingPartKey, { data: unknown }>; stories: ReturnType<typeof bookStories> | null } => !!value && typeof value === 'object' && 'parts' in value;
  if (!isParts(built)) {
    // Loading, or an as-known run being worked out: Close carries the status Today did.
    const empty = Object.fromEntries(ACCOUNTING_TAB_KEYS.map((key) => [key, { ...ACCOUNTING_TAB_INFO[key], data: null }])) as Record<AccountingTabKey, { label: string; purpose: string; howToRead: string; data: null }>;
    const status = (built as Record<string, { data: unknown }>).today?.data;
    if (status) (empty.close as { data: unknown }).data = status;
    return empty as unknown as BookTabs;
  }
  return bookTabsOf(built.parts as BookParts, built.stories, view);
}

type BookParts = Extract<ReturnType<typeof accountingParts>, { parts: unknown }>['parts'];
type BookStories = ReturnType<typeof bookStories>;

const NO_CLOSE_STORY: Pick<BookStories['close'], 'checklist' | 'flagGroups'> & { measures: null; timeline: null } = { measures: null, timeline: null, checklist: [], flagGroups: [] };

function bookTabsOf(parts: BookParts, stories: BookStories | null, view: AccountingBookView | null) {
  const data = <T>(value: T | null | undefined) => (value == null ? null : value);
  const s = stories;
  return {
    overview: { ...ACCOUNTING_TAB_INFO.overview, data: parts.overview.data && s ? { ...parts.overview.data, ...s.overview } : null },
    close: { ...ACCOUNTING_TAB_INFO.close, data: parts.today.data ? { ...parts.today.data, ...(s ? s.close : NO_CLOSE_STORY), coverageByBasis: parts.coverage.data } : null },
    positions: { ...ACCOUNTING_TAB_INFO.positions, data: s && parts.positions.data ? { ...s.positions, balances: parts.positions.data, rollforward: data(parts.rollforward.data), lots: { openLots: parts.lots.data.openLots, longTerm: parts.lots.data.longTerm, positions: parts.lots.data.positions, totals: parts.lots.data.totals } } : null },
    activity: { ...ACCOUNTING_TAB_INFO.activity, data: parts.transactions.data && s ? { ...parts.transactions.data, ...s.activity } : null },
    pnl: { ...ACCOUNTING_TAB_INFO.pnl, data: s ? { ...parts.pnl.data, ...s.pnl } : null },
    financing: { ...ACCOUNTING_TAB_INFO.financing, data: s ? { ...(parts.borrowings.data || { facilities: [], totals: null, tie: [], segments: [], segmentsLeftOut: 0, facilitiesThatDoNotTie: [] }), ...s.financing, kept: !!parts.borrowings.data } : null },
    statements: {
      ...ACCOUNTING_TAB_INFO.statements,
      data: view && parts.trialBalance.data && parts.overview.data && s
        ? {
            ...bookStatements({
              book: view.bookName, basis: view.basis, from: view.from, to: view.to,
              accounts: parts.trialBalance.data.accounts,
              portfolio: s.overview.portfolio,
              lockedThrough: view.lockedThrough,
              closedThrough: periodCloseStory(view.periods)?.closedThrough ?? null,
              chart: statementChart(view),
            }),
            // Null until the fund's NAV statement is read (it is read apart from the book).
            navStatement: navStatementStory(view.navStatement),
          }
        : null,
    },
    fund: { ...ACCOUNTING_TAB_INFO.fund, data: s ? fundTabData(view, (parts.trialBalance.data?.accounts || []).filter((row) => !row.heading).map((row) => ({ account: row.account, balance: row.closing })), s.overview.balanceSheet, parts.borrowings.data?.facilities || []) : null },
    ledger: { ...ACCOUNTING_TAB_INFO.ledger, data: s ? { ...s.ledger, trialBalance: parts.trialBalance.data, journal: parts.journal.data, lots: parts.lots.data, priorPeriod: priorPeriodStory(view?.adjustments, view?.periods), manualJournals: manualJournalsStory(view?.manualJournals, view?.lockedThrough ?? null), glFeed: glFeedStory(view?.glFeed), adminPack: adminPackStory(adminPackInput(view, { positions: parts.positions.data?.positions, accounts: parts.trialBalance.data?.accounts })) } : null },
  };
}

/**
 * What the administrator pack is built from: the period's entries uncut, the positions and accounts as
 * their tabs show them, and the owners' capital accounts. One builder, so the page's files and the
 * story the assistant reads cannot differ.
 */
export function adminPackInput(view: AccountingBookView | null | undefined, shown: { positions: readonly AdminPackPosition[] | null | undefined; accounts: readonly AdminPackAccount[] | null | undefined }): AdminPackInput | null {
  if (!view) return null;
  const owners = capitalAccountsStory(view.capital, view.ownerAllocations)?.accounts;
  return {
    bookId: view.bookId, book: view.bookName, basis: view.basis, from: view.from, to: view.to, lockedThrough: view.lockedThrough,
    knownAt: view.asKnown?.knowledgeAt || null,
    transactions: view.transactions ? transactionRows(view) : null,
    positions: shown.positions || null,
    owners: owners && owners.length ? owners : null,
    accounts: shown.accounts || null,
  };
}

export type BookTabs = ReturnType<typeof bookTabsOf>;

/** The NAV chart the book's statements are laid out in, each account's line, and the lines the fund's NAV statement shows. */
function statementChart(view: AccountingBookView) {
  const lines = view.setup?.statementLines || [];
  if (!lines.length) return null;
  const lineOf = new Map((view.setup?.accounts || []).map((account) => [account.code, account.statementLine ?? null]));
  const nav = view.navStatement?.status === 'READY' ? view.navStatement.statements : [];
  const onNavStatement = new Set(nav.flatMap((sheet) => sheet.lines.map((line) => line.code).filter((code): code is string => !!code)));
  return { lines, lineOf: (account: string) => lineOf.get(account), onNavStatement };
}

/**
 * The parts back out of a book's published tabs, in the shape each part's view draws (label, purpose,
 * howToRead and data). The page receives the tabs; this hands each part view its own figures.
 */
export function bookParts(tabs: BookTabs | null) {
  const info = <K extends AccountingPartKey>(key: K) => ({ label: ACCOUNTING_PART_INFO[key].label, purpose: ACCOUNTING_PART_INFO[key].purpose, howToRead: ACCOUNTING_PART_INFO[key].howToRead });
  const t = tabs;
  return {
    overview: { ...info('overview'), data: t?.overview.data ?? null },
    today: { ...info('today'), data: t?.close.data ?? null },
    positions: { ...info('positions'), data: t?.positions.data?.balances ?? null },
    rollforward: { ...info('rollforward'), data: t?.positions.data?.rollforward ?? null },
    transactions: { ...info('transactions'), data: (t?.activity.data ?? null) as BookParts['transactions']['data'] | null },
    pnl: { ...info('pnl'), data: (t?.pnl.data ?? null) as BookParts['pnl']['data'] | null },
    trialBalance: { ...info('trialBalance'), data: t?.ledger.data?.trialBalance ?? null },
    journal: { ...info('journal'), data: t?.ledger.data?.journal ?? null },
    borrowings: { ...info('borrowings'), data: t?.financing.data?.kept ? (t.financing.data as unknown as NonNullable<BookParts['borrowings']['data']>) : null },
    lots: { ...info('lots'), data: t?.ledger.data?.lots ?? null },
    coverage: { ...info('coverage'), data: t?.close.data && 'coverageByBasis' in t.close.data ? t.close.data.coverageByBasis : null },
  };
}
export type AccountingParts = ReturnType<typeof bookParts>;

/** The Overview tab: the book's GAV story and each position's contribution, from the same roll-forward as Positions. */
function bookOverview(
  view: AccountingBookView,
  figures: ReturnType<typeof accountingFigures>,
  pnl: ReturnType<typeof pnlTabData>,
  borrowings: number | null,
  today: { lastRun: { finishedAt: string } | null; nextStep: string },
) {
  const facilities = facilityIdsOf(view);
  const rolls = positionRolls(view.rollforward!, view.setup.accounts, view.setup.accountMap).filter((roll) => !roll.positionId || !facilities.has(roll.positionId));
  return bookOverviewData({
    book: view.bookName,
    basis: view.basis,
    from: view.from,
    to: view.to,
    rolls: rolls.map((roll) => ({ roll, name: roll.positionId ? positionName(view, roll.positionId) || roll.positionId : 'Not on a position' })),
    total: totalRoll(rolls),
    borrowings: borrowings && cents(borrowings) !== 0 ? borrowings : null,
    status: {
      lockedThrough: view.lockedThrough,
      lastRun: today.lastRun?.finishedAt || null,
      eventsSinceRun: view.eventsSinceRun,
      flags: figures.lastFlags.length,
      blocking: figures.blocking.length,
      nextStep: today.nextStep,
    },
    days: pnl.days.map((day) => ({ date: day.date, reported: day.reported })),
  });
}

/** The All books panel: every book with coverage the caller can see, and where it stands. */
export const ACCOUNTING_BOOKS_TAB = {
  label: 'Funds',
  purpose: "The close board: every fund the client has set up in Accounting with where its month-end close stands (the month it is closed through, the month to work on and whether that month is open, in review or reopened, and how many ended months are not closed), the basis, whether it is accounted for or reported only, the day it is locked through, and the last run. Each fund also carries its strategy, the family it belongs to (a master with its feeders and blockers, named for the fund the others are joined to) and its place in that family. close counts the funds closed through the last ended month, in review, reopened and with months to close.",
  howToRead: 'A fund here is its investment book, one row whatever its bases: close is the basis furthest behind (basisFurthestBehind), closedThrough and lockedThrough the earliest across bases, lastRun the latest, flags and eventsSinceRun added up, and byBasis has each basis on its own. strategy is the fund\'s own, or No strategy set; a fund in a family is listed in the tree under the strategy of the family\'s head. family is null for a fund joined to no other by a holding. Closed means closed through the last ended month (lastEndedMonth). To close counts ended months not closed yet; months close in order, on the fund\'s Close tab. This is the accounting close of the investment book; the NAV close against the administrator is on Reconciliation. Locked through is the last posted day. Events since run counts changes not yet in the books. A book reported on only is not kept by the engine. The list follows the view scope picked in the top bar (its fund conditions, or My Follows): outsideScope counts the books it leaves out. The scope narrows the list only, never the figures of a book.',
} as const;

export interface AccountingBookSummary {
  bookId: string;
  bookCode: string;
  bookName: string;
  /** The fund's strategy as its record says it on the day read; null when none is set. */
  strategy?: string | null;
  basis: string;
  mode: CoverageMode;
  startsOn: string;
  lockedThrough: string | null;
  positionOverrides: number;
  lastRun: { finishedAt: string; events: number; entries: number; adjustments: number; flags: number } | null;
  eventsSinceRun: number;
  canManage: boolean;
  /** The month-end close: the latest closed month, the month in review and a reopened month (absent before the close migration). */
  closedThrough?: string | null;
  inReview?: { periodEnd: string; byName: string | null; at: string } | null;
  reopened?: string | null;
}

/** Where a book's month-end close stands on a day. */
export function bookClose(book: AccountingBookSummary, today: string) {
  const standing = closeStanding({ startsOn: book.startsOn, reportedOnly: book.mode === 'REPORTING_ONLY', closedThrough: book.closedThrough, inReview: book.inReview, reopened: book.reopened }, today);
  return { ...standing, label: CLOSE_STANDING_LABELS[standing.standing], closedThroughMonth: standing.closedThrough ? monthLabel(standing.closedThrough) : null, nextMonth: standing.next ? monthLabel(standing.next) : null };
}

const STANDING_RANK: Record<string, number> = { REOPENED: 0, BEHIND: 1, IN_REVIEW: 2, NOT_STARTED: 3, CURRENT: 4, NOT_KEPT: 5 };
const COVERAGE_RANK: Record<string, number> = { BOOK_OF_RECORD: 0, SHADOW: 1, REPORTING_ONLY: 2 };
const earliest = (days: Array<string | null | undefined>) => (days.some((day) => !day) ? null : [...(days as string[])].sort()[0] || null);

/** One row a fund: its bases rolled up. The close is the basis furthest behind, closed and locked through are the earliest, the last run is the latest, and flags and events are added up. */
export function fundCloseRows(books: AccountingBookSummary[], today: string) {
  const byFund = new Map<string, AccountingBookSummary[]>();
  for (const book of books) byFund.set(book.bookId, [...(byFund.get(book.bookId) || []), book]);
  return [...byFund.values()].map((rows) => {
    const closes = rows.map((book) => ({ book, close: bookClose(book, today) }));
    const worst = [...closes].sort((a, b) => (STANDING_RANK[a.close.standing] ?? 9) - (STANDING_RANK[b.close.standing] ?? 9) || b.close.monthsToClose - a.close.monthsToClose)[0];
    const same = closes.every((row) => row.close.standing === worst.close.standing && row.close.line === worst.close.line);
    const closedThrough = earliest(closes.map((row) => row.close.closedThrough));
    const runs = rows.map((book) => book.lastRun?.finishedAt).filter(Boolean) as string[];
    const head = rows[0];
    return {
      bookId: head.bookId, bookName: head.bookName, bookCode: head.bookCode,
      bases: rows.map((book) => book.basis).sort(),
      mode: [...rows].sort((a, b) => (COVERAGE_RANK[a.mode] ?? 9) - (COVERAGE_RANK[b.mode] ?? 9))[0].mode,
      close: { ...worst.close, line: same || rows.length === 1 ? worst.close.line : `${worst.book.basis}: ${worst.close.line}` },
      closeBasis: worst.book.basis,
      closedThroughMonth: closedThrough ? monthLabel(closedThrough) : null,
      lockedThrough: earliest(rows.map((book) => book.lockedThrough)),
      lastRun: runs.length ? runs.sort().slice(-1)[0] : null,
      flags: rows.reduce((sum, book) => sum + (book.lastRun?.flags ?? 0), 0),
      eventsSinceRun: rows.reduce((sum, book) => sum + (book.eventsSinceRun || 0), 0),
      perBasis: closes.map(({ book, close }) => ({ basis: book.basis, coverage: COVERAGE_LABELS[book.mode], standing: close.label, closedThrough: close.closedThroughMonth, line: close.line, lockedThrough: book.lockedThrough, lastRun: book.lastRun?.finishedAt || null, flags: book.lastRun?.flags ?? 0, eventsSinceRun: book.eventsSinceRun })),
    };
  });
}
export type FundCloseRow = ReturnType<typeof fundCloseRows>[number];

export function accountingBooksTab(books: AccountingBookSummary[] | null, outsideScope = 0, today: string = new Date().toISOString().slice(0, 10), holdings: BookHolding[] = []) {
  // The same grouping the tree draws: one row a fund, whatever its bases.
  const tree = bookTree([...new Map((books || []).map((book) => [book.bookId, book])).values()], holdings);
  const placeOf = new Map<string, { strategy: string; family: string | null; relation: string | null }>();
  for (const strategy of tree.strategies) for (const family of strategy.families) for (const member of family.members) {
    placeOf.set(member.bookId, { strategy: strategy.label, family: family.members.length > 1 ? (books || []).find((book) => book.bookId === family.headId)?.bookName || null : null, relation: member.relation });
  }
  const funds = fundCloseRows(books || [], today);
  const closes = funds.map((fund) => fund.close);
  const count = (standing: string) => closes.filter((close) => close.standing === standing).length;
  return {
    ...ACCOUNTING_BOOKS_TAB,
    data: books
      ? {
          lastEndedMonth: monthLabel(lastEndedMonth(today)),
          close: { closed: count('CURRENT'), inReview: count('IN_REVIEW'), reopened: count('REOPENED'), toClose: count('BEHIND'), monthsToClose: closes.reduce((sum, close) => sum + close.monthsToClose, 0) },
          funds: funds.map((fund) => ({
            fund: fund.bookName,
            strategy: placeOf.get(fund.bookId)?.strategy || null,
            family: placeOf.get(fund.bookId)?.family || null,
            placeInFamily: placeOf.get(fund.bookId)?.relation || null,
            bases: fund.bases,
            coverage: COVERAGE_LABELS[fund.mode],
            close: { standing: fund.close.label, closedThrough: fund.closedThroughMonth, monthToWorkOn: fund.close.nextMonth, monthsToClose: fund.close.monthsToClose, line: fund.close.line, basisFurthestBehind: fund.closeBasis },
            lockedThrough: fund.lockedThrough,
            lastRun: fund.lastRun,
            flags: fund.flags,
            eventsSinceRun: fund.eventsSinceRun,
            byBasis: fund.perBasis,
          })),
          accounted: books.filter((book) => book.mode !== 'REPORTING_ONLY').length,
          reportedOnly: books.filter((book) => book.mode === 'REPORTING_ONLY').length,
          outsideScope,
        }
      : null,
  };
}
