/**
 * The position and facility views of the Accounting page, as stories the assistant reads. The page
 * draws these and publishes them; read_surface builds the same tabs from the same reads. No React.
 * See docs/INVESTMENT_ACCOUNTING.md, "Built from the position up".
 */

import { indexLabel } from '../cashflow-engine/indexes';
import { flowSource, type FlowSource } from './lineage';
import { aalPieceOf, PIECE_LABELS, type AalRules } from '../cashflow-engine/distribute';
import type { BondCoupons } from './bond-trades';
import { dayBefore, nextDay } from './days';
import { cents, money } from './money';
import { BALANCE_LABELS, MOVE_LABELS, PNL_GROUPS, positionRolls, totalRoll, type BalanceKey, type MoveColumn, type PositionRoll, type RollforwardData } from './rollforward';
import { ACCOUNTING_PART_INFO, balanceAccounts, journalTabData, lotsTabData, pnlTabData, rollforwardData, sliceFigures, transactionsData, trialBalanceTabData, type LedgerSlice, type TransactionsData } from './tabs';
import type { LedgerLine } from './reports';
import { policiesInForce } from './policy-info';
import type { Setup } from './run';
import { lotRow, reliefRow } from './tax-lots';
import { TRUE_UP_LABELS, type InterestTrueUp } from './true-up';
import type { CommitmentSegment, Lot, LotRelief, PolicyRow, SegmentAdjustment } from './types';
import { FACILITY_OVERVIEW_INFO, facilityOverviewData, POSITION_OVERVIEW_INFO, positionOverviewData } from './overview';
import { facilityStories } from './facility-stories';
import { facilityGlobal, parFromGlobalToHeld, type GlobalOnFile } from './facility-global';
import { principalSchedule, type PrincipalTerms } from './principal-schedule';

export interface SegmentRow {
  bookId: string;
  lotId: string;
  positionId: string;
  startsOn: string;
  endsOn: string;
  days: number;
  face: number;
  kind: 'FIXED' | 'FLOATING' | 'NONE';
  index: string | null;
  indexRate: number | null;
  indexFrom: string | null;
  spread: number | null;
  floor: number | null;
  allInRate: number | null;
  pikRate: number;
  dayCount: string;
  yearFraction: number;
  cash: number;
  pik: number;
  termsFrom: 'CONTRACT' | 'SECURITY' | 'POSITION' | null;
  contractId: string | null;
  termLabel: string;
  note: string | null;
  /** When the segment's interest is due and the end of its payment period (none on a database before true-ups). */
  payDate?: string | null;
  paymentEnd?: string | null;
  /** What a rate adjustment added; appliesTo OVERDUE is a segment of its own on interest overdue, its face the amount overdue. */
  adjustment?: SegmentAdjustment | null;
}

export interface ActivityLine {
  bookId: string;
  entryId: string;
  accountingDate: string;
  adjustsDate: string | null;
  kind: string;
  status: string;
  eventId: string | null;
  description: string;
  account: string;
  role: string;
  positionId: string;
  lotId: string | null;
  cause: string;
  /** In the book currency. */
  amount: number;
  /** The currency the line arose in, and the line in it (none on a database before currencies). */
  currency?: string | null;
  localAmount?: number | null;
}

export interface ActivityData {
  lines: ActivityLine[];
  segments: SegmentRow[];
  faceMoves: Array<{ bookId: string; lotId: string; positionId: string; eventId: string; date: string; face: number; cost?: number; cause: string; currency?: string | null }>;
  lots: Array<{
    bookId: string; id: string; positionId: string; openedBy: string; tradeDate: string; originalFace: number; originalCost: number; face: number; cost: number;
    amortized?: number; amortization?: { method: string; maturity: string | null; yield: number | null; redemption?: number | null } | null; currency?: string | null;
  }>;
  reliefs: Array<{ bookId: string; lotId: string; positionId: string; eventId: string; date: string; face: number; cost: number; amortization?: number; proceeds: number; gain: number; method?: string | null; holdingDays?: number | null; fxGain?: number | null }>;
  /** Each lot's amortization stretches up to the end day (none on a database before amortization). */
  amortization?: AmortizationRow[];
  /** The position's undrawn commitment in stretches over the period, with the unfunded fee on each (none on a database before commitments). */
  commitments?: CommitmentRow[];
  events: Array<{ bookId: string; id: string; typeCode: string; positionId: string; effectiveDate: string; amount: number; face: number | null; currency?: string | null; source: { kind: string; id: string | null; label: string | null } }>;
  /** Interest received against accrued, payment by payment, from each book's latest run (none on a database before true-ups). */
  trueUps?: Array<InterestTrueUp & { bookId: string }>;
  /** What the positions' lines added up to before the first day, by book, position and account (none on a database before it). */
  broughtForward?: Array<{ bookId: string; positionId: string; account: string; amount: number }>;
  /** With more than five positions read: each day's accrual entry added up by account and cause over them (their lines are not listed). */
  accrualDays?: Array<{ bookId: string; entryId: string; accountingDate: string; adjustsDate: string | null; status: string; description: string; account: string; role: string; cause: string; amount: number; positions: number }>;
}

export interface AmortizationRow {
  bookId: string;
  lotId: string;
  positionId: string;
  startsOn: string;
  endsOn: string;
  days: number;
  face: number;
  carryingStart: number;
  carryingEnd: number;
  amount: number;
  method: 'EFFECTIVE_INTEREST' | 'STRAIGHT_LINE';
  yield: number | null;
  couponRate: number | null;
  maturity: string;
  note: string | null;
  /** What the lot accretes to: face, plus the exit fee when the contract states one. */
  redemption?: number | null;
}

export type CommitmentRow = CommitmentSegment & { bookId: string };

/** A value as it is on file for a position at the end day, with the attribute it is read from. */
export interface OnFileValue {
  code: string;
  name: string;
  value: number | string | null;
}

export interface AccountingPositionView {
  bookId: string;
  bookName: string;
  basis: string;
  from: string;
  to: string;
  canManage: boolean;
  /** Named by the security it holds (held.ts); holding is the position record's own name. */
  position: { id: string; code: string; name: string; holding?: string | null; detail?: string };
  security: { id: string; name: string } | null;
  setup: Pick<Setup, 'accounts' | 'accountMap'> & Partial<Pick<Setup, 'policies' | 'bases'>>;
  rollforward: RollforwardData;
  activity: ActivityData;
  onFile: Record<string, OnFileValue>;
  /** The loan's terms and dated principal rows the forward schedule is run from (none before they are read, or with no security). */
  principalTerms?: PrincipalTerms | null;
}

export interface AccountingFacilityView {
  security: { id: string; code: string; name: string };
  /** Read at a past Known: the holders' books as worked out from what was on record then, and when. None for the live books. */
  asKnown?: { knowledgeAt: string; finishedAt: string } | null;
  basis: string;
  from: string;
  to: string;
  canManage: boolean;
  holders: Array<{ bookId: string; bookName: string; positionId: string; positionName: string; canManage: boolean }>;
  setup: Pick<Setup, 'accounts' | 'accountMap'>;
  rollforward: RollforwardData;
  segments: SegmentRow[];
  /** How the loan is split under an agreement among lenders (AAL_* on the security): null when it is not. */
  split?: AalRules | null;
  /** The bond's coupon schedule from the security's dates, at the end day: null when it states none. */
  coupons?: BondCoupons | null;
  /** The facility's interest contracts, each with the terms the resolver reads. */
  contracts: Array<{ id: string; name: string; attributes: Record<string, string | null> }>;
  /** The client's policies, for the discount amortization in force for the facility (none before they are read). */
  policies?: PolicyRow[];
  bases?: Array<{ code: string; label: string; kind: string }>;
  /** Each holder's values on file at the end day, by position id. */
  onFile: Record<string, Record<string, OnFileValue>>;
  /** The holders' lines, balances brought forward, lots and reliefs (none before they are read). */
  ledger?: Pick<ActivityData, 'lines' | 'broughtForward' | 'accrualDays' | 'lots' | 'reliefs'> & { faceMoves?: ActivityData['faceMoves'] };
  /** The holders' books' transactions, accruals by month and reliefs, kept to the holders' positions (none before they are read). */
  transactions?: TransactionsData | null;
  eventTypes?: Setup['eventTypes'];
  /** The security's own maturity, currency and payment frequency at the end day (none before they are read). */
  securityTerms?: { maturity: string | null; currency: string | null; frequency: string | null };
  /** The loan's terms and dated principal rows the forward schedule is run from (none before they are read). */
  principalTerms?: PrincipalTerms | null;
  /** The facility's global values on file (outstanding, commitment, our role) by day, as known on the Knowledge date; null when they could not be read. */
  global?: GlobalOnFile | null;
}

/** The parts a position's tabs are built from, each published inside the tab that tells its story (POSITION_TAB_INFO). */
export const POSITION_PART_INFO = {
  overview: POSITION_OVERVIEW_INFO,
  build: {
    label: 'P&L build',
    purpose: "The position's books from opening to closing for the days chosen: par, amortized cost, interest and PIK receivable, unrealized and fair value, each with its movements by cause, then the P&L by cause and the check that ties them.",
    howToRead:
      'Accrued adds to a receivable and is income; Received takes it off when cash or PIK settles it. Revalued is the change from marks, and for a position in another currency the month-end revaluation at the new exchange rate. Sales and paydowns relieve cost and par, and reverse the unrealized on what was relieved. An up-front fee taken into cost shows as a negative purchase: it lowers cost, not par, and accretes back through Amortized. Deferred fee income is a fee received before the loan funded, held until it does. The build is in the book currency; FX gain (loss) is realized on what was settled or relieved and unrealized on what is still held. The check holds when P&L equals the change in what the position holds, less what was brought in, plus net cash. On file is the value loaded for the position at the end day.',
  },
  terms: {
    label: 'Accrual terms',
    purpose: 'What the position accrues at: each rate term over the days chosen (fixed or floating, index and fixing, spread, floor, all-in rate, PIK rate, day count) and where it came from, and the terms in force at the end day.',
    howToRead:
      "Terms come from the facility's interest contracts first, then the security, then the position's own coupon. The rate is set once for each interest period: periods at the facility's payment frequency, ending on calendar period ends (the last day of each quarter for quarterly) unless a roll day is on file, and cut at each contract's start and end. A bond whose security states a Dated Date, First Coupon Date or Penultimate Coupon Date accrues on its coupon periods instead: the coupon dates worked back from maturity (or the penultimate coupon), each on a month end under End-of-Month Coupons, accrued to unadjusted and paid on the next business day; an odd first or last period on Actual/Actual ICMA is measured against the regular periods it would have had. A term rate set in advance is read the lookback before the period's start. An overnight rate in arrears is compounded or averaged day by day on its index's calendar (U.S. Government Securities days for SOFR, London days for SONIA, TARGET2 for the euro rates) and day basis (365 for SONIA): a lookback takes each day's rate that many open days earlier, an observation shift moves the whole window back, a lockout freezes the rate that many days before the end, and a payment delay pays that many days after it. The lookback counts the index's open days unless the contract says calendar days. A floating term with no index fixing or curve on file accrues nothing until a fixing is set on the facility's Accrual terms tab. A position holding one piece of a split unitranche (first-out or last-out) accrues at its piece's rate, worked out from the loan's and shown with the piece in the term's name. A rate adjustment (default interest, a covenant step-up, a pricing grid step) adds its rate from its effective day to its end without a new interest period: the period keeps its index fixing, pay date and PIK date, and the term shows with the adjustment named. Default interest on overdue amounts accrues on interest past its pay date and not yet received, as its own term.",
  },
  commitment: {
    label: 'Commitment',
    purpose: 'What the borrower may still draw on the position: the commitment, the face drawn and the undrawn at the end day against the unfunded commitment on file, the unfunded fee rate, the fee accrued in the period and the fee receivable, and each stretch of days at one undrawn and fee rate.',
    howToRead:
      "The commitment is the face drawn plus the undrawn, starting from the unfunded commitment on file the day before the books begin. A draw, a funding or loan-funded interest takes the undrawn down first, and only what goes past it raises the commitment; PIK adds face and commitment together without using the undrawn. A revolver's repayment can be drawn again, so its undrawn goes back up; a term or delayed draw loan's repayment takes the commitment down. A sale sells its share of the undrawn. A commitment increase or decrease (an amendment or a termination) changes the commitment alone. The unfunded fee accrues every day on the undrawn at the Unfunded rate of the facility's unfunded or delayed draw contract (else any contract that states one), on that contract's day count, into the fee receivable; a commitment fee received settles it. Loan-funded interest is interest paid by a draw: it settles the interest receivable with new face, so it shows here as a draw and on Balances as interest received. The commitment itself is a memo balance and posts nothing.",
  },
  activity: {
    label: 'Activity',
    purpose: 'Every transaction on the position in date order, cash and non-cash: each stretch of days accrued at one face and rate, each stretch of discount accreted or premium amortized, and each trade, paydown, payment, PIK and mark, with what it did to cash, cost, amortization and P&L and the interest receivable after each. Then each payment the days touch: the cash interest accrued for it, what was received and the difference.',
    howToRead:
      'An accrual row is face x all-in rate x the day-count fraction for its days, measured from the start of the interest period, summed from the daily journal. PIK accrued in a period is added to par at the period\'s end: by the PIK capitalization on file or, when none is booked, by the engine (described "by the engine (none on file)" and flagged), so PIK compounds either way. An amortization row is what the lots accreted (a premium shows negative) at their yield, or straight line, with amortized cost at each end. Interest received takes the receivable down; when the terms are right it reaches about zero on a payment date. A bond bought between coupons pays the seller the interest accrued from the last coupon to the settle date: Accrued interest bought adds it to the receivable (on a cash basis, it is taken off interest income), and the buyer accrues from the settle date, so the coupon clears both. A sale receives the interest accrued on the face sold the same way (Accrued interest sold). The amount is the trade\'s own, else its own cash flow, else worked out from the coupon schedule and flagged; the settle date is the trade\'s own, else the security\'s settlement cycle after the trade date. Amounts are in the book currency; for a position in another currency, Local is the cash in that currency, and FX is the exchange gain or loss the entry realized. Interest due and received: a payment is the interest periods paid together; Accrued is the cash interest they accrued on the principal as the books now have it (interest owed only on demand and default interest on overdue amounts left out), Received what came in on or after the payment period ended and before the next one ended. What a receipt pays beyond its own payment first pays earlier payments that are due and still short, oldest first, and the payment\'s note says what moved where. Owed back means more was received than now accrued even after that, as when a principal payment was dated back into a period already paid: return it or net it against the next payment. Short or Unpaid is still owed; Began before the books cannot be judged, since part of the period was accrued before them; No rate on file means the position has no rate for the period, so it accrued nothing and what came in is not set against it. A default interest row on overdue amounts has the amount overdue as its face.',
  },
  pnl: {
    label: 'Daily P&L',
    purpose: "The position's P&L each day in the period by cause (interest, fees, amortization, realized gain, FX), with prior-day adjustments shown apart from the day's own P&L: the position's part of the book's Daily P&L.",
    howToRead: ACCOUNTING_PART_INFO.pnl.howToRead,
  },
  trialBalance: {
    label: 'Trial balance',
    purpose: "The position's lines in the book's ledger by account, in the chart's order: each account it posts to with the balance brought forward the day before the period, the period's debits and credits and the closing balance. Choose an account for the position's ledger in it.",
    howToRead:
      ACCOUNTING_PART_INFO.trialBalance.howToRead +
      " Only the accounts the position posts to are listed, with the position's own lines. They balance when every entry that names the position puts both its sides on it; a line on no position, such as a manual journal, is in the book's trial balance only.",
  },
  journal: {
    label: 'Journal',
    purpose: "Every journal entry in the period with a line on the position, with those lines: the event or day it came from, and whether it is computed or posted.",
    howToRead: ACCOUNTING_PART_INFO.journal.howToRead + " A daily accrual entry shows only the position's own lines.",
  },
  lots: {
    label: 'Tax lots',
    purpose: "The position's tax lots: each lot's holding period, face, cost, amortization and amortized cost, yield and maturity, every relief from it with the method, proceeds and gain, its accrual and amortization in the period, and the relief and amortization methods in force for the position.",
    howToRead:
      'Each lot accrues and amortizes on its own face, in its own currency. Amortized cost is cost plus the discount accreted (less a premium amortized), and a gain is proceeds less the amortized cost relieved. An up-front fee lowers cost and accretes over the life; an exit fee stated on the contract makes the lot accrete to Redeems at, face plus the fee, and the repayment takes the fee into proceeds. FX is the exchange gain realized on a relief, in the book currency; lots in more than one currency are not totalled. A sale relieves lots by the sale method in force, a paydown by the paydown method. Long-term means held more than 365 days. Choose a lot for everything applied to it.',
  },
} as const;

export type PositionPartKey = keyof typeof POSITION_PART_INFO;
export const POSITION_PART_KEYS = Object.keys(POSITION_PART_INFO) as PositionPartKey[];

/** The Schedule tab on a facility and on a position: the same story at each level. */
const SCHEDULE_PURPOSE =
  "The principal still to come on the loan and the kind of schedule it follows (bullet, amortizing by a percent a year, level payment, a fixed schedule of rows, or ad hoc), date by date from the end day to maturity on our par, with draws and PIK to come; and, when a prepayment has been made, is on the security's schedule or is tried here, what it does to the payments to come: before beside after, under the treatment the contract states and under the other two.";
const SCHEDULE_HOW_TO_READ =
  "Forward looking: only dates after the end day are listed, and par is ours on the end day, as on the other tabs. The schedule is the cashflow engine's, run for the whole facility from the terms on file as known on the Knowledge date and scaled to ours: every lender is repaid in proportion, so our share of an installment is our par over the schedule's balance on the end day. The type comes from the contract's Principal method, else the security's dated principal rows (equal amounts at an even spacing are a fixed schedule, anything else ad hoc), else a bullet. A paydown is booked as principal repaid whatever it pays, so a prepayment is found by comparing: the share of our par a booked paydown took off against the share the schedule had due within 15 days of it; what is over is a prepayment. Rows on the security typed Voluntary, Mandatory prepay or Excess cash flow count too. Where a prepayment goes is the contract's Prepayments term: Inverse order of maturity takes it off the final payment (the installments stay and the bullet shrinks), Direct order off the next installments due (they are skipped until it is used up), Pro rata off every installment to come (the schedule is re-amortized on the lower balance). When the contract states none, inverse order is used and flagged. Before is the schedule without the prepayment; for a prepayment already made, the other treatments show what the payments since would have been too, so their par on the end day can differ from ours. A prepayment tried here is in our par, changes nothing in the books, and is put against the schedule as it stands: only its own treatment varies across the columns, and prepayments already made stay as they were applied. Average life is the years from the end day to each repayment, weighted by amount. Interest is not on this tab (Accruals and Overview have it).";

/**
 * A position's seven tabs, on the same arc as a facility's (docs/INVESTMENT_ACCOUNTING.md, "A position's
 * seven tabs"): Overview, Accruals, Schedule, Balances, Activity, P&L and Ledger.
 */
export const POSITION_TAB_INFO = {
  overview: {
    label: 'Overview',
    purpose: 'The things to resolve on the position first (ours against what is on file, accruing nothing, entries not posted), then ' + POSITION_PART_INFO.overview.purpose.replace(/^The position at a glance: /, ''),
    howToRead: POSITION_PART_INFO.overview.howToRead,
  },
  accruals: {
    label: 'Accruals',
    purpose: POSITION_PART_INFO.terms.purpose + ' Then the commitment: ' + POSITION_PART_INFO.commitment.purpose.replace(/^What the borrower/, 'what the borrower'),
    howToRead: POSITION_PART_INFO.terms.howToRead + ' ' + POSITION_PART_INFO.commitment.howToRead,
  },
  schedule: {
    label: 'Schedule',
    purpose: SCHEDULE_PURPOSE.replace('the loan', 'the position\'s loan'),
    howToRead: SCHEDULE_HOW_TO_READ,
  },
  balances: {
    label: 'Balances',
    purpose: POSITION_PART_INFO.build.purpose,
    howToRead: POSITION_PART_INFO.build.howToRead,
  },
  activity: POSITION_PART_INFO.activity,
  pnl: { ...POSITION_PART_INFO.pnl, label: 'P&L' },
  ledger: {
    label: 'Ledger',
    purpose: 'The audit trail behind the position: ' + [POSITION_PART_INFO.trialBalance.purpose, POSITION_PART_INFO.journal.purpose, POSITION_PART_INFO.lots.purpose].join(' '),
    howToRead: [POSITION_PART_INFO.trialBalance.howToRead, POSITION_PART_INFO.journal.howToRead, POSITION_PART_INFO.lots.howToRead].join(' '),
  },
} as const;

export type PositionTabKey = keyof typeof POSITION_TAB_INFO;
export const POSITION_TAB_KEYS = Object.keys(POSITION_TAB_INFO) as PositionTabKey[];
export const POSITION_LEDGER_PARTS = { trialBalance: 'Trial balance', journal: 'Journal', lots: 'Tax lots' } as const;
/** Where each old position tab key now lives. Old links keep working. */
export const POSITION_TAB_MOVED: Record<string, { tab: PositionTabKey; part?: string }> = {
  build: { tab: 'balances' },
  terms: { tab: 'accruals' },
  commitment: { tab: 'accruals' },
  trialBalance: { tab: 'ledger', part: 'trialBalance' },
  journal: { tab: 'ledger', part: 'journal' },
  lots: { tab: 'ledger', part: 'lots' },
};

export const FACILITY_TAB_INFO = {
  overview: {
    label: 'Overview',
    purpose:
      "The facility's whole story on one page: what to resolve first, its life from the first lot to maturity, par, amortized cost and fair value against what is on file, the value from cost to GAV, income and cash for the period, its returns, the terms in force, what it pays to maturity, each holder, and the global facility and key activity.",
    howToRead:
      FACILITY_OVERVIEW_INFO.howToRead +
      " Issues are what keeps a figure from being whole (entries computed but not posted, par that differs from the par on file, no payment schedule, a contract with no end date, a coupon on file that differs from the contract in force), each naming the tab that shows it. The value bridge goes from the lots' cost as bought, through PIK and add-ons, sales and accretion to amortized cost, then the mark to fair value, then the receivables to GAV; its check is the lots against the ledger. Period figures (income, cash, return) are for the days chosen; choose Since opening for the facility's whole life, which also gives the return since opening (an IRR of the cash in and out with GAV at the end day). Yield at cost and current yield are the annual coupon at the rate in force over amortized cost and fair value. Interest to maturity is today's rate on today's par to maturity, on the contract's day count; a floating rate is held where it is.",
  },
  global: {
    label: 'Global',
    purpose:
      "The facility as a whole, for every lender, and what we hold of it: the global commitment, funded outstanding and undrawn at the end day, our role on it (lender, administrative agent or both), our books' par and its share of the global outstanding, the share held outside the platform by other lenders, the checks that ours fits inside the whole, and our share of the facility day by day over the period.",
    howToRead:
      "Global figures are the facility across every lender, as the agent's register or notices have them: Current Outstanding Amount is the funded outstanding and Global Commitment Amount the commitment, funded plus undrawn, each a dated value on the facility read at the end day as known on the Knowledge date. When no outstanding is on file, the Amount on the contract in force stands in, and is flagged: it is the size when that contract started and does not move with paydowns or PIK. Ours is our holders' funded par at the end day, as on the Positions tab; our commitment adds each holder's unfunded commitment on file. Our share is our par over the global outstanding; Other lenders is the global outstanding less ours, held outside the platform (named lenders come with the lender register, a later step). When we are administrative agent, the other lenders' holdings are ones we administer but do not own. Share over time puts the global outstanding on each day read (the period's ends, each month end and each day our face moved) against our par worked back from the end day by our face moves; a step in our share with no step in the global outstanding is a trade or a non-pro-rata move of ours, and a step in the global outstanding alone is a move by the other lenders.",
  },
  accruals: {
    label: 'Accruals',
    purpose:
      "What is accruing, on which terms, and how each figure is worked out: the term issues, the contracts on a timeline and which one the engine uses on the end day, each component (cash coupon, PIK, accretion, fees) daily and for the period, the coupon worked as face x rate x day fraction, the interest receivable from opening to closing, each holder's accrual against its coupon on file, the contracts and their terms (add or change one here), the principal method and discount policy, and each day's accrual.",
    howToRead:
      "A contract runs from its effective date to its end date; one with no end date runs to the day before the next contract starts, which is flagged so its end can be set. A contract's name is only its label; when it states a rate (\"PIK pay 16%\") that is not one of its terms, it is flagged so it can be renamed. Known reads the terms as they were on record then: a rate changed later shows from that Known on. Rate applied is the rate of the accrual stretches the engine ran. The receivable rolls opening + interest accrued + PIK accrued - cash received - PIK capitalized +/- other = closing; Posted is the receivable in the ledger from posted lines only, so it lags until the days are locked. Implied days is the receivable over one day's accrual at today's rate: whole days when the last payment cleared the receivable. Daily rows come from the journal: each day's interest, PIK and accretion income for the holders, the stretch it fell in, the period to date and the receivable after it. " +
      'Terms: ' + "Each contract runs from its effective date to its end, or to the next contract's start. The PIK election splits the period's rate: Cash pays it all in cash; Full PIK pays the rate plus any PIK rate in kind; Partial pays the PIK rate in kind out of the rate and the rest in cash; Mandatory, or none, pays the PIK rate in kind on top. Frequency is how often interest is paid; Resets how often the rate is set. Principal method outranks the security's schedule: Fixed schedule, Percent of original, Percent of outstanding, Level payment or Bullet; Prepayments says where a prepayment goes against the installments to come. A saved change applies to every holder from its effective date at their next run. Discount and premium shows the amortization method in force for the facility on each basis and where it is set; a facility's own choice outranks a book's.",
  },
  schedule: {
    label: 'Schedule',
    purpose: SCHEDULE_PURPOSE,
    howToRead: SCHEDULE_HOW_TO_READ + ' On a facility the figures are our holders\' par added up; each position has the same tab for its own.',
  },
  positions: {
    label: 'Positions',
    purpose:
      "From the whole facility down to what each of our books holds, how it moved and whether it ties: the global commitment and outstanding, our par and share, the share held outside by other lenders and each of our books, on one strip; par from opening to closing for the global outstanding, ours, each book and the share held outside, with each one's share of global at both ends; our books' balances (par, amortized cost, fair value, receivables, GAV) from opening to closing by movement with the P&L beside it; each balance against what is on file with the likely cause of a par break; how our par got to where it is; and the liabilities and items to clear.",
    howToRead:
      "Global is the facility across every lender: Current Outstanding Amount on the facility, read at each day as known on the Knowledge date (when none is on file, the Amount on the contract in force stands in and is flagged; when neither is, only our side is shown). Ours is our books' par; held outside is global less ours, held by other lenders, so ours and outside add up to global at both ends. In the par roll our rows are our own trades, PIK capitalized and paydowns; the global outstanding moves only by what is on file for it, so its change is one line, and the share held outside moves by that change less ours. A pro-rata paydown leaves every share where it was; a step in our share with no step in global is a trade or a non-pro-rata move of ours. Check is zero when a column rolls. In the balances roll each row is a movement and each column a balance: amortized cost is cost plus accretion; fair value is amortized cost plus unrealized; GAV is fair value plus interest, PIK and fee receivable. PIK capitalized moves the PIK receivable into par and cost, so it leaves GAV where it was. The P&L column ties to the P&L tab. On file is the value loaded for each holder's position at the end day; Difference is ours less on file. A par break that equals a face move or the growth of a lot's face since it opened is named as the likely cause. A credit interest receivable is interest received ahead of accrual: a liability until it is earned.",
  },
  activity: {
    label: 'Activity',
    purpose:
      "Every event in the period that moved cash, par, the receivable or P&L, cash and non-cash: trades, paydowns, interest and fees received, PIK, marks, contracts taking effect and ending, and the accrual by month, with the cash in and out, interest and PIK accrued, realized and unrealized for the period; then the accrual by month and the lots (open, relieved, turning long-term).",
    howToRead:
      "Cash is in (positive) or out (negative). Accrual rows are each month's daily accruals added up; open a month on Accruals for its days. A contract taking effect changes the rate from that day without a cash event. Type groups the events: Cash, Accruals, PIK, Terms, Marks, Lots. Sales relieve lots by the sale method in force and paydowns by the paydown method (Ledger, Policies). A lot turns long-term after 365 days held.",
  },
  pnl: {
    label: 'P&L',
    purpose:
      "What the facility earned in the period, by cause (interest, PIK, accretion, unrealized, realized, fees, FX) and by day, with prior-day adjustments apart from the day's own P&L, the months in the period, and carry against the mark: how much of the income the change in value used up.",
    howToRead:
      ACCOUNTING_PART_INFO.pnl.howToRead +
      " Each holder's lines on the facility in its own book are added up; each book is in its own currency. Return is P&L over opening GAV, annualized on a 365-day year. Carry is interest, PIK and fees; mark is the change in unrealized. Days of carry in the mark is the unrealized loss over one day's accrual at today's rate.",
  },
  ledger: {
    label: 'Ledger',
    purpose:
      "The audit trail behind the other tabs: how many entries are computed and posted and what the ledger is short until they post, each balance account against the figure the other tabs show, and the Journal, Trial balance, Tax lots and Policies (the relief, amortization and recognition methods in force and whether each is set for the facility or only a default).",
    howToRead:
      ACCOUNTING_PART_INFO.journal.howToRead +
      ' ' + ACCOUNTING_PART_INFO.trialBalance.howToRead +
      " Only the accounts the holders' positions post to are listed. Entries post when their day is locked (Setup, Lock days). Ties compares each balance account's closing with the Positions and Tax lots figures. A policy set for the facility outranks a book's; Default means no one has set it, and Confirm for this facility sets the default for the facility so it reads as chosen.",
  },
} as const;

export type FacilityTabKey = keyof typeof FACILITY_TAB_INFO;
export const FACILITY_TAB_KEYS = Object.keys(FACILITY_TAB_INFO) as FacilityTabKey[];

const percent = (rate: number | null) => (rate == null ? null : Math.round(rate * 1e8) / 1e6);
const closing = (roll: Pick<PositionRoll, 'balances'>, key: BalanceKey) => roll.balances.find((row) => row.key === key)?.closing ?? 0;
const num = (value: OnFileValue | undefined) => (value && value.value != null && value.value !== '' && Number.isFinite(Number(value.value)) ? Number(value.value) : null);

/** Days of a stretch [startsOn, endsOn) that fall from `from` to `to`, inclusive. */
function daysInside(startsOn: string, endsOn: string, from: string, to: string): number {
  const start = startsOn > from ? startsOn : from;
  const end = endsOn < nextDay(to) ? endsOn : nextDay(to);
  return Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000));
}

/** A segment's accrual inside the period: whole when it lies inside, by days when it runs past an end. */
export function segmentInside(segment: Pick<SegmentRow, 'startsOn' | 'endsOn' | 'days' | 'cash' | 'pik'>, from: string, to: string): { days: number; cash: number; pik: number } {
  const days = daysInside(segment.startsOn, segment.endsOn, from, to);
  if (days === segment.days) return { days, cash: Number(segment.cash), pik: Number(segment.pik) };
  const share = segment.days ? days / segment.days : 0;
  return { days, cash: money(Number(segment.cash) * share), pik: money(Number(segment.pik) * share) };
}

/** The rate a segment runs at, in words, such as "SOFR 4.30% + 5.75% = 10.05%" or "12.00% fixed". */
export function rateText(segment: Pick<SegmentRow, 'kind' | 'index' | 'indexRate' | 'spread' | 'allInRate' | 'pikRate' | 'note' | 'adjustment'>): string {
  const pct = (rate: number | null) => (rate == null ? '?' : `${(Number(rate) * 100).toFixed(2)}%`);
  // Default interest on overdue amounts is a segment of its own: its rate is the adjustment's.
  if (segment.adjustment?.appliesTo === 'OVERDUE') return `${pct(Number(segment.adjustment.rate))} on interest overdue (${segment.adjustment.label})`;
  const base = rateTextOf(segment, pct);
  return segment.adjustment ? `${base}, with ${segment.adjustment.label}` : base;
}

function rateTextOf(segment: Pick<SegmentRow, 'kind' | 'index' | 'indexRate' | 'spread' | 'allInRate' | 'pikRate' | 'note'>, pct: (rate: number | null) => string): string {
  const pik = Number(segment.pikRate) ? ` + ${pct(Number(segment.pikRate))} PIK` : '';
  if (segment.kind === 'NONE') return 'No terms';
  // A full PIK election: nothing in cash, the whole rate paid in kind.
  if (segment.allInRate != null && Number(segment.allInRate) === 0 && Number(segment.pikRate) > 0) {
    return segment.kind === 'FIXED' ? `${pct(Number(segment.pikRate))} fixed, paid in kind` : `${indexLabel(segment.index) || 'Index'} ${pct(segment.indexRate)} + ${pct(segment.spread)}, ${pct(Number(segment.pikRate))} paid in kind`;
  }
  if (segment.kind === 'FIXED') return `${pct(segment.allInRate)} fixed${pik}`;
  if (segment.allInRate == null) return `${indexLabel(segment.index) || 'Index'} (no fixing) + ${pct(segment.spread)}${pik}`;
  return `${indexLabel(segment.index) || 'Index'} ${pct(segment.indexRate)} + ${pct(segment.spread)} = ${pct(segment.allInRate)}${pik}`;
}

/** Day counts as an accountant writes them. */
export const DAY_COUNT_LABELS: Record<string, string> = {
  ACT_360: 'Actual/360', ACT_365F: 'Actual/365 Fixed', ACT_365L: 'Actual/365L', ACT_ACT_ISDA: 'Actual/Actual ISDA', ACT_ACT_ICMA: 'Actual/Actual ICMA',
  ACT_ACT_AFB: 'Actual/Actual AFB', THIRTY_360: '30/360', THIRTY_E_360: '30E/360', THIRTY_E_360_ISDA: '30E/360 ISDA', BUS_252: 'Business/252', ACT_365_25: 'Actual/365.25',
};
const dayCountLabel = (code: string | null | undefined) => (code ? DAY_COUNT_LABELS[code] || code : '');

const TERMS_FROM_LABELS = { CONTRACT: "The facility's contract", SECURITY: "The security's terms", POSITION: "The position's coupon" } as const;

/** What an amortization stretch amortized inside the period: whole when it lies inside, by days when it runs past an end. */
export function amortizationInside(row: Pick<AmortizationRow, 'startsOn' | 'endsOn' | 'days' | 'amount'>, from: string, to: string): number {
  const days = daysInside(row.startsOn, row.endsOn, from, to);
  if (days === Number(row.days)) return Number(row.amount);
  return row.days ? money((Number(row.amount) * days) / Number(row.days)) : 0;
}

const AMORTIZATION_LABELS: Record<string, string> = { EFFECTIVE_INTEREST: 'Effective interest', STRAIGHT_LINE: 'Straight line' };

/** The position's amortization by stretch: its lots' stretches for the same days, added up, inside the period. */
export function amortizationWindows(rows: readonly AmortizationRow[], from: string, to: string) {
  const held = new Map<string, { date: string; through: string; days: number; face: number; method: string; yieldPct: number | null; carryingStart: number; carryingEnd: number; amount: number; note: string | null }>();
  for (const row of rows) {
    const days = daysInside(row.startsOn, row.endsOn, from, to);
    if (!days) continue;
    const key = `${row.startsOn}|${row.endsOn}`;
    const window = held.get(key) || {
      date: row.startsOn < from ? from : row.startsOn, through: dayBefore(row.endsOn > nextDay(to) ? nextDay(to) : row.endsOn), days,
      face: 0, method: AMORTIZATION_LABELS[row.method] || row.method, yieldPct: row.yield == null ? null : percent(Number(row.yield)),
      carryingStart: 0, carryingEnd: 0, amount: 0, note: row.note,
    };
    window.face = money(window.face + Number(row.face));
    window.carryingStart = money(window.carryingStart + Number(row.carryingStart));
    window.carryingEnd = money(window.carryingEnd + Number(row.carryingEnd));
    window.amount = money(window.amount + amortizationInside(row, from, to));
    if ((AMORTIZATION_LABELS[row.method] || row.method) !== window.method) window.method = 'Mixed';
    held.set(key, window);
  }
  return [...held.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * One stretch of the position's accrual: its lots' segments for the same days, added up. Default interest
 * on overdue amounts is kept in stretches of its own, since its face is the amount overdue, not par.
 */
function positionWindows(segments: readonly SegmentRow[], from: string, to: string) {
  const overdue = (segment: SegmentRow) => segment.adjustment?.appliesTo === 'OVERDUE';
  return [...windowsOf(segments.filter((segment) => !overdue(segment)), from, to), ...windowsOf(segments.filter(overdue), from, to).map((window) => ({ ...window, overdue: true }))]
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn) || Number(Boolean((a as { overdue?: boolean }).overdue)) - Number(Boolean((b as { overdue?: boolean }).overdue)));
}

function windowsOf(segments: readonly SegmentRow[], from: string, to: string) {
  const cuts = new Set<string>();
  for (const segment of segments) { cuts.add(segment.startsOn); cuts.add(segment.endsOn); }
  const days = [...cuts].sort();
  const out: Array<{ startsOn: string; endsOn: string; days: number; face: number; rate: string; allInRate: number | null; pikRate: number; dayCount: string; termLabel: string; termsFrom: SegmentRow['termsFrom']; note: string | null; cash: number; pik: number }> = [];
  for (let index = 0; index < days.length - 1; index += 1) {
    const startsOn = days[index];
    const endsOn = days[index + 1];
    const covering = segments.filter((segment) => segment.startsOn <= startsOn && segment.endsOn >= endsOn);
    if (!covering.length) continue;
    const inside = daysInside(startsOn, endsOn, from, to);
    if (!inside) continue;
    const span = { startsOn: startsOn < from ? from : startsOn, endsOn: endsOn > nextDay(to) ? nextDay(to) : endsOn };
    const lead = covering[0];
    // Each covering segment's share for the days of this stretch inside the period.
    const amounts = covering.map((segment) => {
      if (segment.startsOn === startsOn && segment.endsOn === endsOn) return segmentInside(segment, from, to);
      const share = segment.days ? inside / segment.days : 0;
      return { cash: money(Number(segment.cash) * share), pik: money(Number(segment.pik) * share) };
    });
    out.push({
      ...span,
      days: inside,
      face: money(covering.reduce((sum, segment) => sum + Number(segment.face), 0)),
      rate: rateText(lead),
      allInRate: lead.allInRate == null ? null : Number(lead.allInRate),
      pikRate: Number(lead.pikRate),
      dayCount: dayCountLabel(lead.dayCount),
      termLabel: lead.termLabel,
      termsFrom: lead.termsFrom,
      note: lead.note,
      cash: money(amounts.reduce((sum, item) => sum + item.cash, 0)),
      pik: money(amounts.reduce((sum, item) => sum + item.pik, 0)),
    });
  }
  return out;
}

function rollRows(roll: Pick<PositionRoll, 'balances'>) {
  // The fee receivable shows only for a position that accrues an unfunded fee, deferred fee income only while a fee waits for the loan to fund.
  const used = (row: PositionRoll['balances'][number]) => cents(row.opening) !== 0 || cents(row.closing) !== 0 || Object.values(row.moves).some((value) => cents(value) !== 0);
  return roll.balances.filter((row) => !['feeReceivable', 'deferredFee', 'borrowings', 'interestPayable'].includes(row.key) || used(row)).map((row) => ({
    balance: row.label,
    key: row.key,
    opening: row.opening,
    ...Object.fromEntries((Object.keys(MOVE_LABELS) as MoveColumn[]).map((column) => [column, row.moves[column]])),
    closing: row.closing,
  })) as Array<{ balance: string; key: BalanceKey; opening: number; closing: number } & Record<MoveColumn, number>>;
}

/** Every position tab's published entry, or every tab with data null while it loads. */
/** An activity line as a ledger line, and an accrual day added up over the holders as one. */
const asLedgerLine = (line: ActivityLine): LedgerLine => ({
  entryId: line.entryId, accountingDate: line.accountingDate, adjustsDate: line.adjustsDate, kind: line.kind as LedgerLine['kind'], status: line.status as LedgerLine['status'], eventId: line.eventId,
  description: line.description, account: line.account, positionId: line.positionId, cause: line.cause, amount: Number(line.amount),
});
const accrualDayLine = (row: NonNullable<ActivityData['accrualDays']>[number]): LedgerLine => ({
  entryId: row.entryId, accountingDate: row.accountingDate, adjustsDate: row.adjustsDate, kind: 'ACCRUAL', status: row.status as LedgerLine['status'], eventId: null,
  description: row.description, account: row.account, positionId: null, cause: row.cause, amount: Number(row.amount), positions: Number(row.positions),
});
const broughtForwardOf = (rows: ActivityData['broughtForward'], keep: (row: { bookId: string; positionId: string }) => boolean) => {
  const byAccount = new Map<string, number>();
  for (const row of rows || []) if (keep(row)) byAccount.set(row.account, money((byAccount.get(row.account) || 0) + Number(row.amount)));
  return [...byAccount.entries()].map(([account, amount]) => ({ account, amount }));
};
const asLot = (lot: ActivityData['lots'][number]): Lot => ({ ...lot, currency: lot.currency || undefined });
const asRelief = (relief: ActivityData['reliefs'][number]): LotRelief => ({ ...relief, method: relief.method || undefined, holdingDays: relief.holdingDays ?? undefined, fxGain: relief.fxGain ?? undefined });

/** The book's ledger tabs over a slice: the Daily P&L, the Trial balance (accounts touched) and the Journal. */
function ledgerTabs(slice: LedgerSlice, account?: string | null) {
  const figures = sliceFigures(slice);
  return { pnl: pnlTabData(slice, figures), trialBalance: trialBalanceTabData(slice, figures, account, true), journal: journalTabData(slice, figures) };
}

export interface LedgerTabOptions {
  /** The account whose ledger the Trial balance tab shows. */
  account?: string | null;
  /** A prepayment to try on the Schedule tab, in our par: nothing is booked. */
  whatIf?: { date: string; amount: number } | null;
}

/** The index level the latest accrual stretch ran at, as a decimal. */
function latestIndexRate(segments: readonly SegmentRow[], to: string): number | null {
  const latest = segments.filter((segment) => segment.startsOn <= to && segment.indexRate != null).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];
  return latest && Number.isFinite(Number(latest.indexRate)) ? Number(latest.indexRate) : null;
}

export function positionTabs(view: AccountingPositionView | null, options: LedgerTabOptions = {}) {
  if (!view) {
    return Object.fromEntries(POSITION_TAB_KEYS.map((key) => [key, { ...POSITION_TAB_INFO[key], data: null }])) as unknown as PositionTabs;
  }
  const rolls = positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap).filter((roll) => roll.positionId === view.position.id);
  const moves = (view.activity.faceMoves || []).filter((move) => move.positionId === view.position.id);
  const schedule = principalSchedule({
    name: view.position.name, asOf: view.to, terms: view.principalTerms ?? null,
    par: rolls.length ? closing(totalRoll(rolls), 'par') : 0,
    moves: moves.map((move) => ({ date: move.date, face: Number(move.face), cause: move.cause })),
    firstHeld: moves.map((move) => String(move.date).slice(0, 10)).sort()[0] || null,
    unfunded: num(view.onFile.UNFUNDED_COMMITMENT_AMOUNT),
    indexRate: latestIndexRate(view.activity.segments.filter((segment) => segment.positionId === view.position.id), view.to),
    whatIf: options.whatIf ?? null,
  });
  return positionTabsOf(positionPartsOf(view, options), schedule);
}

/** Things to resolve on a position: ours against what is on file, accruing nothing, entries not posted. */
function positionIssues(parts: PositionPartsBuilt) {
  const issues: Array<{ key: string; tab: PositionTabKey; title: string; detail: string }> = [];
  for (const row of parts.balances.onFile) {
    if (row.difference == null || cents(row.difference) === 0) continue;
    issues.push({ key: `onfile:${row.attribute}`, tab: 'balances', title: `${row.balance} differs from on file by ${row.difference.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`, detail: `Ours ${row.ours.toLocaleString('en-US', { minimumFractionDigits: 2 })} against ${row.onFile!.toLocaleString('en-US', { minimumFractionDigits: 2 })} loaded. Confirm which side is right.` });
  }
  const current = parts.terms.current as { accruing?: boolean; note?: string | null } | null;
  if (current && current.accruing === false) issues.push({ key: 'not-accruing', tab: 'accruals', title: 'Accruing nothing at the end day.', detail: current.note || 'No rate on file for the position.' });
  if (parts.journal.computed) issues.push({ key: 'unposted', tab: 'ledger', title: `${parts.journal.computed} ${parts.journal.computed === 1 ? 'entry' : 'entries'} computed, ${parts.journal.posted} posted.`, detail: "They post when their days are locked on the book's Close tab." });
  return issues;
}

type PositionPartsBuilt = { overview: unknown; balances: { onFile: Array<{ balance: string; ours: number; onFile: number | null; attribute: string; difference: number | null }> }; terms: { current: unknown }; journal: { computed: number; posted: number } };

function positionTabsOf(parts: ReturnType<typeof positionPartsOf>, schedule: ReturnType<typeof principalSchedule>) {
  const issues = positionIssues({ overview: parts.overview, balances: parts.build, terms: parts.terms as unknown as { current: unknown }, journal: parts.journal });
  return {
    overview: { ...POSITION_TAB_INFO.overview, data: { ...parts.overview, issues } },
    accruals: { ...POSITION_TAB_INFO.accruals, data: { terms: parts.terms, commitment: parts.commitment } },
    schedule: { ...POSITION_TAB_INFO.schedule, data: schedule },
    balances: { ...POSITION_TAB_INFO.balances, data: parts.build },
    activity: { ...POSITION_TAB_INFO.activity, data: parts.activity },
    pnl: { ...POSITION_TAB_INFO.pnl, data: parts.pnl },
    ledger: { ...POSITION_TAB_INFO.ledger, data: { trialBalance: parts.trialBalance, journal: parts.journal, lots: parts.lots } },
  };
}

export type PositionTabs = ReturnType<typeof positionTabsOf>;

/** The parts back out of a position's published tabs, in the shape each part's view draws. */
export function positionParts(tabs: PositionTabs | null) {
  const info = <K extends PositionPartKey>(key: K) => ({ label: POSITION_PART_INFO[key].label, purpose: POSITION_PART_INFO[key].purpose, howToRead: POSITION_PART_INFO[key].howToRead });
  const t = tabs;
  return {
    overview: { ...info('overview'), data: t?.overview.data ?? null },
    build: { ...info('build'), data: t?.balances.data ?? null },
    terms: { ...info('terms'), data: t?.accruals.data?.terms ?? null },
    commitment: { ...info('commitment'), data: t?.accruals.data?.commitment ?? null },
    activity: { ...info('activity'), data: t?.activity.data ?? null },
    pnl: { ...info('pnl'), data: t?.pnl.data ?? null },
    trialBalance: { ...info('trialBalance'), data: t?.ledger.data?.trialBalance ?? null },
    journal: { ...info('journal'), data: t?.ledger.data?.journal ?? null },
    lots: { ...info('lots'), data: t?.ledger.data?.lots ?? null },
  };
}
export type PositionParts = ReturnType<typeof positionParts>;

function positionPartsOf(view: AccountingPositionView, options: LedgerTabOptions) {
  const rolls = positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap).filter((roll) => roll.positionId === view.position.id);
  const roll = rolls.length ? totalRoll(rolls) : totalRoll([]);
  const accounts = balanceAccounts(view.setup as Setup, view.basis, view.bookId);
  const segments = view.activity.segments.filter((segment) => segment.positionId === view.position.id);
  const windows = positionWindows(segments, view.from, view.to);
  const onFile = (code: string) => num(view.onFile[code]);

  const comparisons = [
    { balance: 'Par', ours: closing(roll, 'par'), code: 'FUNDED_PAR_AMOUNT' },
    { balance: 'Interest receivable', ours: closing(roll, 'interestReceivable'), code: 'ACCRUED_CASH_INTEREST_AMOUNT' },
    { balance: 'Fair value', ours: closing(roll, 'fairValue'), code: 'MARKET_VALUE' },
  ].map((row) => {
    const theirs = onFile(row.code);
    return { balance: row.balance, ours: row.ours, onFile: theirs, attribute: row.code, difference: theirs == null ? null : money(row.ours - theirs) };
  });

  const build = {
    position: view.position.name,
    book: view.bookName,
    basis: view.basis,
    period: { from: view.from, to: view.to },
    columns: (Object.keys(MOVE_LABELS) as MoveColumn[]).map((key) => ({ key, label: MOVE_LABELS[key] })),
    balances: rollRows(roll),
    pnl: [...PNL_GROUPS.map((group) => ({ key: group.key, label: group.label, amount: roll.pnl[group.key] || 0 })), { key: 'other', label: 'Other', amount: roll.pnl.other || 0 }],
    pnlTotal: roll.pnlTotal,
    netCash: roll.netCash,
    ties: cents(roll.untied) === 0,
    untied: roll.untied,
    onFile: comparisons,
    accounts,
    /** The currencies the position's lots are held in; the build is in the book currency. */
    currencies: [...new Set(view.activity.lots.filter((lot) => lot.positionId === view.position.id).map((lot) => lot.currency).filter((code): code is string => Boolean(code)))].sort(),
  };

  const current = [...segments].filter((segment) => segment.startsOn <= view.to).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0] || null;
  const termsSeen = new Map<string, { term: string; from: string; to: string; days: number; kind: string; rate: string; index: string | null; indexRate: number | null; indexFrom: string | null; spread: number | null; floor: number | null; allInRate: number | null; pikRate: number; dayCount: string; source: string | null; contractId: string | null; note: string | null; adjustment: { label: string; ratePct: number | null; appliesTo: string; contractIds: string[] } | null }>();
  for (const segment of segments) {
    const inside = daysInside(segment.startsOn, segment.endsOn, view.from, view.to);
    if (!inside) continue;
    const key = [segment.termLabel, segment.kind, segment.indexRate, segment.spread, segment.allInRate, segment.pikRate, segment.dayCount, segment.contractId, segment.adjustment?.label || ''].join('|');
    const held = termsSeen.get(key);
    const start = segment.startsOn < view.from ? view.from : segment.startsOn;
    const last = dayBefore(segment.endsOn > nextDay(view.to) ? nextDay(view.to) : segment.endsOn);
    if (held) {
      if (start < held.from) held.from = start;
      if (last > held.to) held.to = last;
      continue;
    }
    termsSeen.set(key, {
      term: segment.termLabel || 'Terms', from: start, to: last, days: 0, kind: segment.kind, rate: rateText(segment), index: segment.index,
      indexRate: percent(segment.indexRate == null ? null : Number(segment.indexRate)), indexFrom: segment.indexFrom, spread: percent(segment.spread == null ? null : Number(segment.spread)),
      floor: percent(segment.floor == null ? null : Number(segment.floor)), allInRate: percent(segment.allInRate == null ? null : Number(segment.allInRate)),
      pikRate: percent(Number(segment.pikRate)) || 0, dayCount: dayCountLabel(segment.dayCount), source: segment.termsFrom ? TERMS_FROM_LABELS[segment.termsFrom] : null,
      contractId: segment.contractId, note: segment.note,
      adjustment: segment.adjustment
        ? { label: segment.adjustment.label, ratePct: percent(Number(segment.adjustment.rate)), appliesTo: segment.adjustment.appliesTo === 'OVERDUE' ? 'Interest overdue' : 'All principal', contractIds: segment.adjustment.contractIds || [] }
        : null,
    });
  }
  for (const term of termsSeen.values()) term.days = Math.round((Date.parse(`${nextDay(term.to)}T00:00:00Z`) - Date.parse(`${term.from}T00:00:00Z`)) / 86400000);
  const terms = {
    position: view.position.name,
    facility: view.security?.name || null,
    current: current
      ? { asOf: view.to, rate: rateText(current), allInRatePct: percent(current.allInRate == null ? null : Number(current.allInRate)), pikRatePct: percent(Number(current.pikRate)), dayCount: dayCountLabel(current.dayCount), term: current.termLabel, source: current.termsFrom ? TERMS_FROM_LABELS[current.termsFrom] : null, accruing: current.allInRate != null && !current.note, note: current.note }
      : null,
    coupon: view.onFile.POSITION_COUPON?.value ?? null,
    terms: [...termsSeen.values()].sort((a, b) => a.from.localeCompare(b.from)),
    accruingNothing: windows.filter((window) => window.allInRate == null).reduce((sum, window) => sum + window.days, 0),
  };

  // Activity: journal entries for the position (not the daily accruals) and accrual stretches, in date order.
  const receivableAccount = accounts.interestReceivable;
  const entries = new Map<string, { entryId: string; date: string; adjusts: string | null; description: string; kind: string; status: string; cash: number; cost: number; amortization: number; receivable: number; pnl: number; fx: number; currency: string | null; cashLocal: number | null; flow: FlowSource | null }>();
  const flows = new Map<string, FlowSource>();
  for (const event of view.activity.events || []) {
    const flow = flowSource(event.source?.kind, event.source?.id, event.source?.label, event.effectiveDate, event.amount, event.face);
    if (flow && event.bookId === view.bookId) flows.set(event.id, flow);
  }
  const types = new Map(view.setup.accounts.map((account) => [account.code, account.type]));
  for (const line of view.activity.lines) {
    if (line.positionId !== view.position.id || line.kind === 'ACCRUAL') continue;
    const entry = entries.get(line.entryId) || { entryId: line.entryId, date: line.accountingDate, adjusts: line.adjustsDate, description: line.description, kind: line.kind, status: line.status, cash: 0, cost: 0, amortization: 0, receivable: 0, pnl: 0, fx: 0, currency: null, cashLocal: null, flow: (line.eventId && flows.get(line.eventId)) || null };
    const amount = Number(line.amount);
    if (line.role === 'CASH') {
      entry.cash = money(entry.cash + amount);
      // A cash line that arose in another currency: its amount in that currency beside the book amount.
      if (line.currency && line.localAmount != null && cents(Number(line.localAmount)) !== cents(amount)) {
        entry.currency = line.currency;
        entry.cashLocal = money((entry.cashLocal || 0) + Number(line.localAmount));
      }
    }
    if (line.cause.startsWith('FX_') && (types.get(line.account) === 'INCOME' || types.get(line.account) === 'EXPENSE')) entry.fx = money(entry.fx - amount);
    if (line.account === accounts.cost) entry.cost = money(entry.cost + amount);
    if (accounts.amortization && line.account === accounts.amortization) entry.amortization = money(entry.amortization + amount);
    if (line.account === receivableAccount) entry.receivable = money(entry.receivable + amount);
    const type = types.get(line.account);
    if (type === 'INCOME' || type === 'EXPENSE') entry.pnl = money(entry.pnl - amount);
    entries.set(line.entryId, entry);
  }
  const openingReceivable = roll.balances.find((row) => row.key === 'interestReceivable')?.opening ?? 0;
  const amortizing = amortizationWindows((view.activity.amortization || []).filter((row) => row.positionId === view.position.id), view.from, view.to);
  type ActivityRow =
    | { type: 'accrual'; date: string; through: string; days: number; face: number; rate: string; dayCount: string; accrued: number; pik: number; note: string | null; receivableAfter: number | null; overdue?: boolean }
    | { type: 'amortization'; date: string; through: string; days: number; face: number; method: string; yieldPct: number | null; carryingStart: number; carryingEnd: number; amount: number; note: string | null; receivableAfter: number | null }
    | { type: 'entry'; entryId: string; date: string; description: string; adjusts: string | null; status: string; cash: number; cost: number; amortization: number; receivable: number; pnl: number; fx: number; currency: string | null; cashLocal: number | null; flow: FlowSource | null; receivableAfter: number | null };
  const order = { entry: 0, accrual: 1, amortization: 2 } as const;
  const rows: ActivityRow[] = [
    ...[...entries.values()].map((entry) => ({ type: 'entry' as const, entryId: entry.entryId, date: entry.date, description: entry.description, adjusts: entry.adjusts, status: entry.status, cash: entry.cash, cost: entry.cost, amortization: entry.amortization, receivable: entry.receivable, pnl: entry.pnl, fx: entry.fx, currency: entry.currency, cashLocal: entry.cashLocal, flow: entry.flow, receivableAfter: null })),
    ...windows.map((window) => ({ type: 'accrual' as const, date: window.startsOn, through: dayBefore(window.endsOn), days: window.days, face: window.face, rate: window.rate, dayCount: window.dayCount, accrued: window.cash, pik: window.pik, note: window.note, receivableAfter: null, ...((window as { overdue?: boolean }).overdue ? { overdue: true } : {}) })),
    ...amortizing.map((window) => ({ type: 'amortization' as const, ...window, receivableAfter: null })),
  ].sort((a, b) => a.date.localeCompare(b.date) || order[a.type] - order[b.type]);
  const accrues = Boolean(receivableAccount);
  let running = openingReceivable;
  for (const row of rows) {
    running = money(running + (row.type === 'accrual' ? row.accrued : row.type === 'entry' ? row.receivable : 0));
    row.receivableAfter = accrues ? running : null;
  }
  // Each payment the period touches: what accrued for it, what was received, and the difference.
  const payments = (view.activity.trueUps || [])
    .filter((item) => item.positionId === view.position.id && item.bookId === view.bookId && item.payDate >= view.from && item.from <= view.to)
    .map((item) => ({
      from: item.from, through: dayBefore(item.paymentEnd), payDate: item.payDate, accrued: item.accrued, received: item.received,
      writtenOff: item.writtenOff ?? 0, reversed: item.reversed ?? 0,
      difference: item.difference, status: TRUE_UP_LABELS[item.status] || item.status, receivedOn: item.receivedOn, note: item.note || null,
    }));
  const activity = {
    position: view.position.name,
    period: { from: view.from, to: view.to },
    payments,
    owedBack: money(payments.filter((item) => item.status === TRUE_UP_LABELS.OWED_BACK).reduce((sum, item) => sum + item.difference, 0)),
    stillOwed: money(-payments.filter((item) => item.status === TRUE_UP_LABELS.SHORT || item.status === TRUE_UP_LABELS.UNPAID).reduce((sum, item) => sum + item.difference, 0)),
    openingReceivable: accrues ? openingReceivable : null,
    closingReceivable: accrues ? closing(roll, 'interestReceivable') : null,
    accrued: money(windows.reduce((sum, window) => sum + window.cash, 0)),
    pikAccrued: money(windows.reduce((sum, window) => sum + window.pik, 0)),
    amortized: money(amortizing.reduce((sum, window) => sum + window.amount, 0)),
    fxGain: money([...entries.values()].reduce((sum, entry) => sum + entry.fx, 0)),
    rows: rows.slice(0, 400),
    rowsLeftOut: Math.max(0, rows.length - 400),
  };

  const basisRow = (view.setup.bases || []).find((basis) => basis.code === view.basis) || { code: view.basis, kind: (view.basis === 'CASH' ? 'CASH' : 'OTHER') as 'CASH' | 'OTHER' };
  const methods = policiesInForce(view.setup.policies || [], basisRow, { bookId: view.bookId, positionId: view.position.id, date: view.to })
    .filter((item) => item.applies && item.key !== 'TRADE_RECOGNITION' && item.key !== 'VALUATION')
    .map((item) => ({ policy: item.policy, choice: item.choice, description: item.description, setFor: item.scope, from: item.validFrom }));
  const ownLots = view.activity.lots.filter((lot) => lot.positionId === view.position.id);
  const ownAmortization = (view.activity.amortization || []).filter((row) => row.positionId === view.position.id);
  const lotCurrencies = [...new Set(ownLots.map((lot) => lot.currency).filter((code): code is string => Boolean(code)))].sort();
  // Lots in more than one currency do not add up: their totals are left out.
  const oneCurrency = lotCurrencies.length <= 1;
  const lotTotal = (pick: (lot: (typeof ownLots)[number]) => number) => (oneCurrency ? money(ownLots.reduce((sum, lot) => sum + pick(lot), 0)) : null);
  const ownReliefs = view.activity.reliefs.filter((relief) => relief.positionId === view.position.id);
  const lots = {
    position: view.position.name,
    asOf: view.to,
    currencies: lotCurrencies,
    methods,
    lots: ownLots.map((lot) => ({
      ...lotRow(lot, view.activity.reliefs, view.to),
      relieved: view.activity.reliefs.filter((relief) => relief.lotId === lot.id && relief.positionId === lot.positionId).map(reliefRow),
      accruedInPeriod: money(segments.filter((segment) => segment.lotId === lot.id).reduce((sum, segment) => sum + segmentInside(segment, view.from, view.to).cash + segmentInside(segment, view.from, view.to).pik, 0)),
      amortizedInPeriod: money(ownAmortization.filter((row) => row.lotId === lot.id).reduce((sum, row) => sum + amortizationInside(row, view.from, view.to), 0)),
      segments: segments.filter((segment) => segment.lotId === lot.id && daysInside(segment.startsOn, segment.endsOn, view.from, view.to) > 0).map((segment) => {
        const inside = segmentInside(segment, view.from, view.to);
        return { from: segment.startsOn, through: dayBefore(segment.endsOn), days: segment.days, face: Number(segment.face), rate: rateText(segment), dayCount: dayCountLabel(segment.dayCount), accrued: Number(segment.cash), inPeriod: inside.cash };
      }),
    })),
    totals: {
      face: lotTotal((lot) => Number(lot.face)),
      cost: lotTotal((lot) => Number(lot.cost)),
      amortized: lotTotal((lot) => Number(lot.amortized || 0)),
      amortizedCost: lotTotal((lot) => Number(lot.cost) + Number(lot.amortized || 0)),
      realizedGain: oneCurrency ? money(ownReliefs.reduce((sum, relief) => sum + Number(relief.gain), 0)) : null,
      realizedFx: money(ownReliefs.reduce((sum, relief) => sum + Number(relief.fxGain || 0), 0)),
    },
  };

  // Commitment: the undrawn stretches inside the period, the one in force at the end day, and the fee.
  const committed = (view.activity.commitments || []).filter((row) => row.positionId === view.position.id).sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  const inPeriod = committed.filter((row) => daysInside(row.startsOn, row.endsOn, view.from, view.to) > 0);
  const atEnd = committed.filter((row) => row.startsOn <= view.to).pop() || null;
  const feeInside = (row: CommitmentRow) => {
    const days = daysInside(row.startsOn, row.endsOn, view.from, view.to);
    return days === row.days ? Number(row.fee) : money(Number(row.fee) * (row.days ? days / row.days : 0));
  };
  const undrawnOnFile = onFile('UNFUNDED_COMMITMENT_AMOUNT');
  const commitment = {
    position: view.position.name,
    period: { from: view.from, to: view.to },
    kept: committed.length > 0,
    revolving: atEnd ? Boolean(atEnd.revolving) : null,
    atEnd: atEnd
      ? {
        asOf: view.to, commitment: Number(atEnd.commitment), drawn: Number(atEnd.funded), undrawn: Number(atEnd.undrawn),
        feeRatePct: percent(atEnd.feeRate == null ? null : Number(atEnd.feeRate)), dayCount: dayCountLabel(atEnd.dayCount), term: atEnd.termLabel || null, note: atEnd.note,
      }
      : null,
    undrawnOnFile,
    difference: atEnd && undrawnOnFile != null ? money(Number(atEnd.undrawn) - undrawnOnFile) : null,
    feeAccrued: money(inPeriod.reduce((sum, row) => sum + feeInside(row), 0)),
    feeReceivable: accounts.feeReceivable ? closing(roll, 'feeReceivable') : null,
    stretches: inPeriod.map((row) => ({
      from: row.startsOn < view.from ? view.from : row.startsOn,
      through: dayBefore(row.endsOn > nextDay(view.to) ? nextDay(view.to) : row.endsOn),
      days: daysInside(row.startsOn, row.endsOn, view.from, view.to),
      commitment: Number(row.commitment), drawn: Number(row.funded), undrawn: Number(row.undrawn),
      feeRatePct: percent(row.feeRate == null ? null : Number(row.feeRate)), dayCount: dayCountLabel(row.dayCount),
      fee: feeInside(row), term: row.termLabel || null, note: row.note,
    })),
  };

  const own = (row: { bookId: string; positionId: string | null }) => row.bookId === view.bookId && row.positionId === view.position.id;
  const ledger = ledgerTabs({
    from: view.from, to: view.to, accounts: view.setup.accounts,
    broughtForward: broughtForwardOf(view.activity.broughtForward, own),
    lines: view.activity.lines.filter(own).map(asLedgerLine),
    named: (id) => (id === view.position.id ? view.position.name : id),
    accrualKind: "Daily accrual, the position's lines",
    flows,
  }, options.account);

  const lastAccrual = [...activity.rows].reverse().find((row) => row.type === 'accrual') as Extract<(typeof activity.rows)[number], { type: 'accrual' }> | undefined;
  const overview = positionOverviewData({
    position: view.position.name,
    book: view.bookName,
    basis: view.basis,
    from: view.from,
    to: view.to,
    roll,
    current: terms.current ? { rate: terms.current.rate, allInRatePct: terms.current.allInRatePct, pikRatePct: terms.current.pikRatePct, dayCount: terms.current.dayCount, term: terms.current.term, source: terms.current.source, accruing: terms.current.accruing, note: terms.current.note } : null,
    facility: view.security?.name || null,
    lastAccrual: lastAccrual && !lastAccrual.overdue ? { date: lastAccrual.date, through: lastAccrual.through, days: lastAccrual.days, accrued: lastAccrual.accrued, pik: lastAccrual.pik, face: lastAccrual.face } : null,
    payments: activity.payments,
    stillOwed: activity.stillOwed,
    owedBack: activity.owedBack,
    entries: activity.rows.filter((row): row is Extract<(typeof activity.rows)[number], { type: 'entry' }> => row.type === 'entry').map((row) => ({ entryId: row.entryId, date: row.date, description: row.description, status: row.status === 'POSTED' ? 'Posted' : 'Computed', cash: row.cash, cost: row.cost, pnl: row.pnl })),
    accounts: (ledger.trialBalance.accounts || []).map((row) => ({ account: row.account, name: row.name, heading: row.heading, opening: row.opening, closing: row.closing })),
    onFile: comparisons,
  });

  return { overview, build, terms, commitment, activity, pnl: ledger.pnl, trialBalance: ledger.trialBalance, journal: ledger.journal, lots };
}

/** A contract's rate as one line: the base rate and its fixing plus the spread, or the fixed rate, and any PIK. */
export function contractRateText(attributes: Record<string, string | null>): string {
  const value = (code: string) => String(attributes[code] ?? '').trim();
  const number = (code: string) => (value(code) === '' || !Number.isFinite(Number(value(code))) ? null : Number(value(code)));
  const fixed = number('CONTRACT_FIXED_RATE');
  const spread = number('CONTRACT_SPREAD_BPS');
  const fixing = number('CONTRACT_BASE_RATE_FIXING');
  const pik = number('CONTRACT_PIK_RATE');
  const floor = number('CONTRACT_FLOOR_RATE');
  const base = value('CONTRACT_BASE_RATE');
  const parts: string[] = [];
  if (value('CONTRACT_RATE_TYPE').toUpperCase() === 'FIXED' || (fixed != null && !base)) parts.push(fixed == null ? 'Fixed, no rate on file' : `${fixed}% fixed`);
  else parts.push(`${base || 'Index'}${fixing != null ? ` (${fixing}%)` : ''}${spread != null ? ` + ${spread} bps` : ''}${floor ? `, ${floor}% floor` : ''}`);
  if (pik) parts.push(`${pik}% PIK`);
  return parts.join(', ');
}

/** The contract attributes the facility's Accrual terms tab shows and edits, in order. */
export const CONTRACT_FIELDS = [
  { code: 'CONTRACT_LABEL', label: 'Label', kind: 'text' },
  { code: 'CONTRACT_KIND', label: 'Kind', kind: 'list' },
  { code: 'CONTRACT_EFFECTIVE_DATE', label: 'Effective', kind: 'date' },
  { code: 'CONTRACT_END_DATE', label: 'Ends', kind: 'date' },
  { code: 'CONTRACT_CURRENCY', label: 'Currency', kind: 'text' },
  { code: 'CONTRACT_RATE_TYPE', label: 'Rate type', kind: 'list' },
  { code: 'CONTRACT_BASE_RATE', label: 'Base rate', kind: 'list' },
  { code: 'CONTRACT_BASE_RATE_FIXING', label: 'Fixing (%)', kind: 'number' },
  { code: 'CONTRACT_SPREAD_BPS', label: 'Spread (bps)', kind: 'number' },
  { code: 'CONTRACT_FIXED_RATE', label: 'Fixed rate (%)', kind: 'number' },
  { code: 'CONTRACT_FLOOR_RATE', label: 'Floor (%)', kind: 'number' },
  { code: 'CONTRACT_PIK_RATE', label: 'PIK rate (%)', kind: 'number' },
  { code: 'CONTRACT_PIK_ELECTION', label: 'PIK election', kind: 'list' },
  { code: 'CONTRACT_UNFUNDED_RATE', label: 'Unfunded rate (%)', kind: 'number' },
  { code: 'CONTRACT_EXIT_FEE_RATE', label: 'Exit fee (%)', kind: 'number' },
  { code: 'CONTRACT_DAY_COUNT', label: 'Day count', kind: 'list' },
  { code: 'CONTRACT_RESET_FREQUENCY', label: 'Resets', kind: 'list' },
  { code: 'CONTRACT_PAYMENT_FREQUENCY', label: 'Frequency', kind: 'list' },
  { code: 'CONTRACT_ROLL_DAY', label: 'Roll day', kind: 'number' },
  { code: 'CONTRACT_INTEREST_PAYMENT_DAY', label: 'Interest day', kind: 'number' },
  { code: 'CONTRACT_PAYMENT_DATE', label: 'Pays on', kind: 'date' },
  { code: 'CONTRACT_PRINCIPAL_FREQUENCY', label: 'Principal every', kind: 'list' },
  { code: 'CONTRACT_PRINCIPAL_PAYMENT_DAY', label: 'Principal day', kind: 'number' },
  { code: 'CONTRACT_RESET_METHOD', label: 'Rate set', kind: 'list' },
  { code: 'CONTRACT_LOOKBACK_DAYS', label: 'Lookback (days)', kind: 'number' },
  { code: 'CONTRACT_LOOKBACK_DAY_TYPE', label: 'Lookback counts', kind: 'list' },
  { code: 'CONTRACT_AMOUNT', label: 'Amount', kind: 'number' },
  { code: 'CONTRACT_ADJUSTMENT_REASON', label: 'Adjustment for', kind: 'list' },
  { code: 'CONTRACT_ADJUSTMENT_APPLIES_TO', label: 'Adjustment on', kind: 'list' },
  { code: 'CONTRACT_ADJUSTMENT_PAYS', label: 'Adjustment paid', kind: 'list' },
  { code: 'CONTRACT_AMORTIZATION_METHOD', label: 'Principal method', kind: 'list' },
  { code: 'CONTRACT_AMORTIZATION_RATE', label: 'Amortization (% a year)', kind: 'number' },
  { code: 'CONTRACT_PREPAYMENT_APPLICATION', label: 'Prepayments', kind: 'list' },
] as const;

/** The fields only a rate adjustment contract uses, and those it does not. */
export const ADJUSTMENT_ONLY_FIELDS: readonly string[] = ['CONTRACT_ADJUSTMENT_REASON', 'CONTRACT_ADJUSTMENT_APPLIES_TO', 'CONTRACT_ADJUSTMENT_PAYS'];
export const NOT_ON_ADJUSTMENT_FIELDS: readonly string[] = [
  'CONTRACT_RATE_TYPE', 'CONTRACT_BASE_RATE', 'CONTRACT_BASE_RATE_FIXING', 'CONTRACT_FIXED_RATE', 'CONTRACT_FLOOR_RATE', 'CONTRACT_PIK_RATE', 'CONTRACT_UNFUNDED_RATE',
  'CONTRACT_EXIT_FEE_RATE', 'CONTRACT_DAY_COUNT', 'CONTRACT_RESET_FREQUENCY', 'CONTRACT_PAYMENT_FREQUENCY', 'CONTRACT_ROLL_DAY', 'CONTRACT_INTEREST_PAYMENT_DAY',
  'CONTRACT_PAYMENT_DATE', 'CONTRACT_PRINCIPAL_FREQUENCY', 'CONTRACT_PRINCIPAL_PAYMENT_DAY', 'CONTRACT_RESET_METHOD', 'CONTRACT_LOOKBACK_DAYS',
  'CONTRACT_LOOKBACK_DAY_TYPE', 'CONTRACT_AMOUNT', 'CONTRACT_AMORTIZATION_METHOD', 'CONTRACT_AMORTIZATION_RATE', 'CONTRACT_PREPAYMENT_APPLICATION',
];

const PRINCIPAL_METHOD_LABELS: Record<string, string> = {
  SCHEDULE: 'Fixed schedule', PCT_ORIGINAL: 'Percent of original', PCT_OUTSTANDING: 'Percent of outstanding', LEVEL_PAYMENT: 'Level payment', BULLET: 'Bullet',
};
const PREPAYMENT_LABELS: Record<string, string> = { INVERSE_ORDER: 'Inverse order of maturity', DIRECT_ORDER: 'Direct order of maturity', PRO_RATA: 'Pro rata' };
const ADJUSTMENT_REASONS: Record<string, string> = { DEFAULT: 'Default interest', COVENANT: 'Covenant step-up', GRID: 'Pricing grid step', OTHER: 'Rate adjustment' };

const FACE_CAUSE_LABELS: Record<string, string> = {
  PURCHASE: 'Bought', PAYDOWN: 'Paydown', SALE: 'Sale', PIK: 'PIK capitalized', TRANSFER_IN: 'Transfer in', TRANSFER_OUT: 'Transfer out', FEE: 'Fee',
};

/** Every facility tab's published entry, or every tab with data null while it loads. */
export function facilityTabs(view: AccountingFacilityView | null, options: LedgerTabOptions = {}) {
  if (!view) {
    return Object.fromEntries(FACILITY_TAB_KEYS.map((key) => [key, { ...FACILITY_TAB_INFO[key], data: null }])) as Record<FacilityTabKey, { label: string; purpose: string; howToRead: string; data: null }>;
  }
  const rolls = positionRolls(view.rollforward, view.setup.accounts, view.setup.accountMap);
  const rollOf = (holder: { bookId: string; positionId: string }) => rolls.find((roll) => roll.bookId === holder.bookId && roll.positionId === holder.positionId) || null;
  const total = totalRoll(rolls.filter((roll) => view.holders.some((holder) => holder.bookId === roll.bookId && holder.positionId === roll.positionId)));
  const totalPar = closing(total, 'par');
  const move = (roll: Pick<PositionRoll, 'balances'> | null, key: BalanceKey, column: MoveColumn) => roll?.balances.find((row) => row.key === key)?.moves[column] ?? 0;
  const latestRate = (holder: { bookId: string; positionId: string }) => {
    const own = view.segments.filter((segment) => segment.bookId === holder.bookId && segment.positionId === holder.positionId && segment.startsOn <= view.to).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];
    return own ? rateText(own) : null;
  };
  const latestAllIn = (holder: { bookId: string; positionId: string }) => {
    const own = view.segments.filter((segment) => segment.bookId === holder.bookId && segment.positionId === holder.positionId && segment.startsOn <= view.to).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];
    return own && own.allInRate != null ? percent(Number(own.allInRate)) : null;
  };

  const byContract = new Map<string, { contract: string; contractId: string | null; source: string | null; from: string; to: string; rate: string; accrued: number; pik: number }>();
  for (const segment of view.segments) {
    const inside = segmentInside(segment, view.from, view.to);
    if (!inside.days) continue;
    const key = `${segment.contractId || ''}|${segment.termLabel}|${rateText(segment)}`;
    const start = segment.startsOn < view.from ? view.from : segment.startsOn;
    const last = dayBefore(segment.endsOn > nextDay(view.to) ? nextDay(view.to) : segment.endsOn);
    const held = byContract.get(key) || { contract: segment.termLabel || 'Terms', contractId: segment.contractId, source: segment.termsFrom ? TERMS_FROM_LABELS[segment.termsFrom] : null, from: start, to: last, rate: rateText(segment), accrued: 0, pik: 0 };
    if (start < held.from) held.from = start;
    if (last > held.to) held.to = last;
    held.accrued = money(held.accrued + inside.cash);
    held.pik = money(held.pik + inside.pik);
    byContract.set(key, held);
  }

  const accruals = {
    facility: view.security.name,
    period: { from: view.from, to: view.to },
    accrued: move(total, 'interestReceivable', 'accrued'),
    pikAccrued: move(total, 'pikReceivable', 'accrued'),
    received: -move(total, 'interestReceivable', 'received'),
    receivable: closing(total, 'interestReceivable'),
    par: totalPar,
    byHolder: view.holders.map((holder) => {
      const roll = rollOf(holder);
      const par = roll ? closing(roll, 'par') : 0;
      return {
        book: holder.bookName, position: holder.positionName, positionId: holder.positionId, bookId: holder.bookId,
        par, sharePct: totalPar ? Math.round((par / totalPar) * 10000) / 100 : null,
        rate: latestRate(holder),
        accrued: move(roll, 'interestReceivable', 'accrued'), pikAccrued: move(roll, 'pikReceivable', 'accrued'),
        received: -move(roll, 'interestReceivable', 'received'),
        receivable: roll ? closing(roll, 'interestReceivable') : 0,
      };
    }),
    byContract: [...byContract.values()].sort((a, b) => a.from.localeCompare(b.from)),
  };

  // A cancelled contract (one a rollback took back) is read by no accrual, so it is not listed with the live ones.
  const contracts = view.contracts
    .filter((contract) => String(contract.attributes.CONTRACT_STATUS ?? '').trim().toUpperCase() !== 'CANCELLED')
    .sort((a, b) => String(a.attributes.CONTRACT_EFFECTIVE_DATE || '').localeCompare(String(b.attributes.CONTRACT_EFFECTIVE_DATE || '')))
    .map((contract) => ({ id: contract.id, name: contract.name, ...Object.fromEntries(CONTRACT_FIELDS.map((field) => [field.code, contract.attributes[field.code] ?? null])) }));
  const split = view.split || null;
  // Rate adjustments on file: added for their days without a new interest period.
  const attr = (contract: { attributes: Record<string, string | null> }, code: string) => String(contract.attributes[code] ?? '').trim();
  const adjustments = view.contracts
    .filter((contract) => attr(contract, 'CONTRACT_KIND').toUpperCase() === 'ADJUSTMENT' && attr(contract, 'CONTRACT_STATUS').toUpperCase() !== 'CANCELLED')
    .map((contract) => {
      const election = attr(contract, 'CONTRACT_PIK_ELECTION').toUpperCase();
      const overdue = attr(contract, 'CONTRACT_ADJUSTMENT_APPLIES_TO').toUpperCase() === 'OVERDUE';
      return {
        id: contract.id, name: contract.name, reason: ADJUSTMENT_REASONS[attr(contract, 'CONTRACT_ADJUSTMENT_REASON').toUpperCase()] || 'Rate adjustment',
        from: attr(contract, 'CONTRACT_EFFECTIVE_DATE').slice(0, 10) || null, to: attr(contract, 'CONTRACT_END_DATE').slice(0, 10) || null,
        addedBps: attr(contract, 'CONTRACT_SPREAD_BPS') === '' ? null : Number(attr(contract, 'CONTRACT_SPREAD_BPS')),
        on: overdue ? 'Interest overdue' : 'All principal',
        paidAs: !overdue && (election === 'FULL' || election === 'MANDATORY') ? 'In kind' : 'Cash',
        paid: attr(contract, 'CONTRACT_ADJUSTMENT_PAYS').toUpperCase() === 'ON_DEMAND' ? 'On demand' : 'With the period',
      };
    })
    .sort((a, b) => String(a.from).localeCompare(String(b.from)));
  // The principal method: the latest contract that states one (the projection reads the same).
  const dated = [...view.contracts].filter((contract) => attr(contract, 'CONTRACT_KIND').toUpperCase() !== 'ADJUSTMENT')
    .sort((a, b) => attr(a, 'CONTRACT_EFFECTIVE_DATE').localeCompare(attr(b, 'CONTRACT_EFFECTIVE_DATE')));
  const methodContract = [...dated].reverse().find((contract) => attr(contract, 'CONTRACT_AMORTIZATION_METHOD')) || null;
  const prepaymentContract = [...dated].reverse().find((contract) => attr(contract, 'CONTRACT_PREPAYMENT_APPLICATION')) || null;
  const methodCode = methodContract ? attr(methodContract, 'CONTRACT_AMORTIZATION_METHOD').toUpperCase() : '';
  const prepaymentCode = prepaymentContract ? attr(prepaymentContract, 'CONTRACT_PREPAYMENT_APPLICATION').toUpperCase() : '';
  const principal = {
    method: methodCode ? PRINCIPAL_METHOD_LABELS[methodCode] || methodCode : null,
    methodFrom: methodContract ? { id: methodContract.id, name: methodContract.name } : null,
    ratePctAYear: methodContract && attr(methodContract, 'CONTRACT_AMORTIZATION_RATE') !== '' ? Number(attr(methodContract, 'CONTRACT_AMORTIZATION_RATE')) : null,
    prepayments: prepaymentCode ? PREPAYMENT_LABELS[prepaymentCode] || prepaymentCode : PREPAYMENT_LABELS.INVERSE_ORDER,
    prepaymentsFrom: prepaymentContract ? { id: prepaymentContract.id, name: prepaymentContract.name } : null,
    note: methodCode ? null : "No principal method on a contract: the security's amortization schedule, else the deal's amortization, else a bullet at maturity.",
  };
  // Discount and premium amortization for the facility on each basis that amortizes: the policy in force and where it is set.
  const discount = (view.bases || []).filter((basis) => basis.kind !== 'CASH').map((basis) => {
    const inForce = policiesInForce(view.policies || [], { code: basis.code, kind: basis.kind as 'GAAP' }, { bookId: null, positionId: null, securityId: view.security.id, date: view.to })
      .filter((item) => item.key === 'AMORTIZATION_METHOD' || item.key === 'AMORTIZATION_RECAST');
    const of = (key: string) => inForce.find((item) => item.key === key);
    return {
      basis: basis.code, basisLabel: basis.label,
      method: of('AMORTIZATION_METHOD')?.choice || null, methodValue: of('AMORTIZATION_METHOD')?.value || null, methodSetFor: of('AMORTIZATION_METHOD')?.scope || null,
      recast: of('AMORTIZATION_RECAST')?.choice || null, recastValue: of('AMORTIZATION_RECAST')?.value || null, recastSetFor: of('AMORTIZATION_RECAST')?.scope || null,
    };
  });
  const terms = {
    facility: view.security.name,
    // A bond's coupon schedule (dated date, first and penultimate coupon, end-of-month rule) and its settlement cycle.
    coupons: view.coupons || null,
    contracts,
    adjustments,
    principal,
    discount,
    // The split of a unitranche under the agreement among lenders, and which piece each holder holds.
    split: split ? {
      firstOutSharePct: Math.round(split.firstOutShare * 1e6) / 1e4,
      lastOutSharePct: Math.round((1 - split.firstOutShare) * 1e6) / 1e4,
      firstOutSpreadBps: split.firstOutSpread == null ? null : Math.round(split.firstOutSpread * 1e6) / 1e2,
      firstOutFixedRatePct: split.firstOutFixedRate == null ? null : Math.round(split.firstOutFixedRate * 1e8) / 1e6,
      triggerDate: split.triggerDate,
      principal: split.triggerDate ? `Pro rata until ${split.triggerDate}, then first-out first` : 'Pro rata',
    } : null,
    // Without contracts, what each holder accrues on and where it came from.
    holdersAccrueOn: view.holders.map((holder) => {
      const own = view.segments.filter((segment) => segment.bookId === holder.bookId && segment.positionId === holder.positionId).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];
      return {
        book: holder.bookName, position: holder.positionName,
        rate: own ? rateText(own) : null, source: own?.termsFrom ? TERMS_FROM_LABELS[own.termsFrom] : null,
        coupon: view.onFile[holder.positionId]?.POSITION_COUPON?.value ?? null,
        piece: (() => { const piece = aalPieceOf(view.onFile[holder.positionId]?.POSITION_AAL_PIECE?.value); return piece ? PIECE_LABELS[piece] : null; })(),
        accruing: Boolean(own && own.allInRate != null && !own.note),
        note: own?.note || null,
      };
    }),
  };

  const assetKeys: BalanceKey[] = ['par', 'amortizedCost', 'interestReceivable', 'pikReceivable', 'unrealized', 'fairValue'];
  const holders = view.holders.map((holder) => {
    const roll = rollOf(holder);
    const files = view.onFile[holder.positionId] || {};
    const ours = Object.fromEntries(assetKeys.map((key) => [key, roll ? closing(roll, key) : 0])) as Record<BalanceKey, number>;
    const compare = (key: BalanceKey, code: string) => {
      const theirs = num(files[code]);
      return { ours: ours[key], onFile: theirs, attribute: code, difference: theirs == null ? null : money(ours[key] - theirs) };
    };
    return {
      book: holder.bookName, position: holder.positionName, positionId: holder.positionId, bookId: holder.bookId,
      assets: ours,
      compared: {
        par: compare('par', 'FUNDED_PAR_AMOUNT'),
        interestReceivable: compare('interestReceivable', 'ACCRUED_CASH_INTEREST_AMOUNT'),
        fairValue: compare('fairValue', 'MARKET_VALUE'),
      },
      unfundedCommitment: num(files.UNFUNDED_COMMITMENT_AMOUNT),
    };
  });
  const liabilities: Array<{ kind: string; book: string; position: string; positionId: string; amount: number | null; note: string }> = [];
  for (const holder of holders) {
    if (holder.unfundedCommitment && holder.unfundedCommitment > 0) {
      liabilities.push({ kind: 'Unfunded commitment', book: holder.book, position: holder.position, positionId: holder.positionId, amount: holder.unfundedCommitment, note: 'Committed and not yet drawn, as on file.' });
    }
    if (holder.assets.interestReceivable < 0) {
      liabilities.push({ kind: 'Interest received ahead of accrual', book: holder.book, position: holder.position, positionId: holder.positionId, amount: -holder.assets.interestReceivable, note: 'More interest was received than has accrued on the terms on file. Check the terms or the payment.' });
    }
    if (holder.assets.pikReceivable < 0) {
      liabilities.push({ kind: 'PIK capitalized ahead of accrual', book: holder.book, position: holder.position, positionId: holder.positionId, amount: -holder.assets.pikReceivable, note: 'More PIK was capitalized than has accrued: the terms on file carry no PIK rate, or too low a one. Set the PIK rate on the contract.' });
    }
    const difference = holder.compared.interestReceivable.difference;
    if (difference != null && Math.abs(difference) >= 1) {
      liabilities.push({ kind: 'Accrued interest differs from on file', book: holder.book, position: holder.position, positionId: holder.positionId, amount: difference, note: 'Ours less the accrued interest on file at the end day.' });
    }
  }
  for (const item of terms.holdersAccrueOn) {
    if (item.accruing) continue;
    const holder = view.holders.find((row) => row.positionName === item.position && row.bookName === item.book)!;
    liabilities.push({ kind: 'Accruing nothing', book: item.book, position: item.position, positionId: holder.positionId, amount: null, note: item.note || 'No terms on file.' });
  }
  const balances = {
    facility: view.security.name,
    asOf: view.to,
    holders,
    totals: Object.fromEntries(assetKeys.map((key) => [key, closing(total, key)])) as Record<BalanceKey, number>,
    totalUnfunded: money(holders.reduce((sum, holder) => sum + (holder.unfundedCommitment || 0), 0)),
    openItems: liabilities,
    labels: BALANCE_LABELS,
  };

  // The book's ledger tabs over the holders' lines: each holder named by its position and book.
  const holderKey = (bookId: string, positionId: string | null) => `${bookId}|${positionId}`;
  const isHolder = new Set(view.holders.map((holder) => holderKey(holder.bookId, holder.positionId)));
  const holderOf = (row: { bookId: string; positionId: string | null }) => isHolder.has(holderKey(row.bookId, row.positionId));
  const holderName = new Map(view.holders.map((holder) => [holder.positionId, `${holder.positionName} (${holder.bookName})`]));
  const named = (id: string | null) => (id ? holderName.get(id) || id : null);
  const positionNames = Object.fromEntries(view.holders.map((holder) => [holder.positionId, { code: holder.positionId, name: `${holder.positionName} (${holder.bookName})` }]));
  const read = view.ledger || null;
  const ledger = read
    ? ledgerTabs({
        from: view.from, to: view.to, accounts: view.setup.accounts,
        broughtForward: broughtForwardOf(read.broughtForward, holderOf),
        lines: [...read.lines.filter(holderOf).map(asLedgerLine), ...(read.accrualDays || []).filter((row) => view.holders.some((holder) => holder.bookId === row.bookId)).map(accrualDayLine)]
          .sort((a, b) => a.accountingDate.localeCompare(b.accountingDate)),
        named,
        accrualKind: view.holders.length > 5 ? 'Daily accrual, all holders' : "Daily accrual, the holders' lines",
      }, options.account)
    : null;
  const anyHolder = view.holders[0];
  const rollforward = rollforwardData({
    // The facility's roll-forward was read for its holders' positions only.
    rollforward: view.rollforward,
    setup: view.setup as Setup, from: view.from, to: view.to, basis: view.basis, positions: positionNames,
  });
  const transactions = view.transactions && anyHolder
    ? transactionsData({ transactions: view.transactions, setup: { ...(view.setup as Setup), eventTypes: view.eventTypes || [] }, basis: view.basis, bookId: anyHolder.bookId, from: view.from, to: view.to, positions: positionNames })
    : null;
  const basisRow = (view.bases || []).find((basis) => basis.code === view.basis) || { code: view.basis, kind: 'OTHER' };
  const lots = read
    ? lotsTabData({
        from: view.from, to: view.to,
        lots: read.lots.filter(holderOf).map(asLot),
        reliefs: read.reliefs.filter(holderOf).map(asRelief),
        named,
        methods: policiesInForce(view.policies || [], basisRow as { code: string; kind: 'GAAP' | 'CASH' | 'TAX' | 'STAT' | 'OTHER' }, { bookId: view.holders.length === 1 ? anyHolder.bookId : null, positionId: null, securityId: view.security.id, date: view.to }),
      })
    : null;

  const kindOf = (contract: { attributes: Record<string, string | null> }) => attr(contract, 'CONTRACT_KIND').toUpperCase();
  const overview = facilityOverviewData({
    facility: view.security.name,
    basis: view.basis,
    from: view.from,
    to: view.to,
    total,
    holders: view.holders.map((holder) => ({
      book: holder.bookName, bookId: holder.bookId, position: holder.positionName, positionId: holder.positionId,
      roll: rollOf(holder), rate: latestRate(holder), allInRatePct: latestAllIn(holder), unfunded: num(view.onFile[holder.positionId]?.UNFUNDED_COMMITMENT_AMOUNT),
    })),
    contracts: view.contracts
      .filter((contract) => attr(contract, 'CONTRACT_STATUS').toUpperCase() !== 'CANCELLED' && !['UNFUNDED', 'LETTER_OF_CREDIT'].includes(kindOf(contract)))
      .map((contract) => ({
        id: contract.id,
        name: attr(contract, 'CONTRACT_LABEL') || contract.name,
        kind: kindOf(contract),
        from: attr(contract, 'CONTRACT_EFFECTIVE_DATE').slice(0, 10) || null,
        to: attr(contract, 'CONTRACT_END_DATE').slice(0, 10) || null,
        rate: contractRateText(contract.attributes),
        amount: attr(contract, 'CONTRACT_AMOUNT') === '' || !Number.isFinite(Number(attr(contract, 'CONTRACT_AMOUNT'))) ? null : Number(attr(contract, 'CONTRACT_AMOUNT')),
      })),
    transactions: (transactions?.transactions || []).map((row) => ({ entryId: row.entryId, date: row.date, type: row.type, positionId: row.positionId, face: row.face, cash: row.cash, pnl: row.pnl })),
    accrued: accruals.accrued,
    pikAccrued: accruals.pikAccrued,
    received: accruals.received,
    receivable: accruals.receivable,
  });

  // The six tabs' stories, from the same figures (facility-stories.ts).
  const holderLines = read ? read.lines.filter(holderOf) : [];
  const incomeAccounts = new Set(view.setup.accounts.filter((account) => account.type === 'INCOME' || account.type === 'EXPENSE').map((account) => account.code));
  const receivableAccount = anyHolder ? balanceAccounts(view.setup as Setup, view.basis, anyHolder.bookId).interestReceivable : undefined;
  const stories = facilityStories({
    view,
    total,
    holders: view.holders.map((holder) => ({ holder, roll: rollOf(holder) })),
    rateOf: latestRate,
    contractRateText,
    ledger: ledger ? {
      pnlDays: ledger.pnl.days,
      trialBalance: ledger.trialBalance,
      entries: { count: ledger.journal.entryCount, posted: ledger.journal.posted, computed: ledger.journal.computed },
    } : null,
    transactions,
    policies: policiesInForce(view.policies || [], basisRow as { code: string; kind: 'GAAP' | 'CASH' | 'TAX' | 'STAT' | 'OTHER' }, { bookId: view.holders.length === 1 ? anyHolder.bookId : null, positionId: null, securityId: view.security.id, date: view.to }),
    accounts: anyHolder ? balanceAccounts(view.setup as Setup, view.basis, anyHolder.bookId) : {},
    unpostedPnl: money(-holderLines.filter((line) => line.status !== 'POSTED' && incomeAccounts.has(line.account)).reduce((acc, line) => acc + Number(line.amount), 0)),
    receivablePosted: read && receivableAccount
      ? money(broughtForwardOf(read.broughtForward, holderOf).filter((row) => row.account === receivableAccount).reduce((acc, row) => acc + row.amount, 0)
        + holderLines.filter((line) => line.status === 'POSTED' && line.account === receivableAccount).reduce((acc, line) => acc + Number(line.amount), 0))
      : null,
  });

  // The facility as a whole and what we hold of it (facility-global.ts): the Global tab and the Overview's first line.
  const inForceId = stories.overview.terms.inForce?.id || null;
  const inForceRow = inForceId ? view.contracts.find((contract) => contract.id === inForceId) : undefined;
  const amountText = inForceRow ? attr(inForceRow, 'CONTRACT_AMOUNT') : '';
  const global = facilityGlobal({
    facility: view.security.name,
    securityId: view.security.id,
    from: view.from,
    to: view.to,
    holders: view.holders.map((holder) => ({
      book: holder.bookName, bookId: holder.bookId, position: holder.positionName, positionId: holder.positionId,
      par: (() => { const roll = rollOf(holder); return roll ? closing(roll, 'par') : 0; })(), unfunded: num(view.onFile[holder.positionId]?.UNFUNDED_COMMITMENT_AMOUNT),
    })),
    contract: inForceRow && stories.overview.terms.inForce ? { id: inForceRow.id, name: stories.overview.terms.inForce.name, amount: amountText === '' || !Number.isFinite(Number(amountText)) ? null : Number(amountText) } : null,
    onFile: view.global ?? null,
    // Our face moves by day: the engine's own, read with the holders' lines (else the par history the Positions tab lists).
    parMoves: view.ledger?.faceMoves
      ? view.ledger.faceMoves
        .filter((item) => view.holders.some((holder) => holder.bookId === item.bookId && holder.positionId === item.positionId) && item.cause !== 'OPENING')
        .map((item) => ({ date: item.date, face: Number(item.face), what: FACE_CAUSE_LABELS[item.cause] || item.cause }))
      : stories.positions.parHistory.rows.map((row) => ({ date: row.date, face: row.face, what: row.what })),
  });
  // Positions: par from the whole facility down to each of our books and the share held outside.
  const parMove = (roll: PositionRoll | null, column: MoveColumn) => roll?.balances.find((row) => row.key === 'par')?.moves[column] ?? 0;
  const parRoll = parFromGlobalToHeld(global, view.holders.map((holder) => {
    const roll = rollOf(holder);
    const faces = (view.rollforward.faceMoves || []).filter((item) => item.bookId === holder.bookId && item.positionId === holder.positionId);
    const faceOf = (cause: string) => money(faces.filter((item) => item.cause === cause).reduce((acc, item) => acc + Number(item.face), 0));
    return {
      book: holder.bookName, bookId: holder.bookId, position: holder.positionName, positionId: holder.positionId,
      opening: roll?.balances.find((row) => row.key === 'par')?.opening ?? 0,
      broughtIn: parMove(roll, 'broughtIn'),
      purchases: faceOf('PURCHASE'),
      pik: faceOf('PIK'),
      paydowns: parMove(roll, 'relieved'),
      other: parMove(roll, 'other'),
      closing: roll ? closing(roll, 'par') : 0,
    };
  }));
  // Schedule: the principal to come on our holders' par, and what prepayments did to it.
  const held = (item: { bookId: string; positionId: string }) => view.holders.some((holder) => holder.bookId === item.bookId && holder.positionId === item.positionId);
  const ourMoves = (view.ledger?.faceMoves || []).filter(held);
  const schedule = principalSchedule({
    name: view.security.name, asOf: view.to, terms: view.principalTerms ?? null,
    par: totalPar,
    moves: ourMoves.map((move) => ({ date: move.date, face: Number(move.face), cause: move.cause })),
    firstHeld: ourMoves.map((move) => String(move.date).slice(0, 10)).sort()[0] || null,
    unfunded: view.holders.reduce((sum, holder) => sum + (num(view.onFile[holder.positionId]?.UNFUNDED_COMMITMENT_AMOUNT) || 0), 0),
    indexRate: latestIndexRate(view.segments, view.to),
    whatIf: options.whatIf ?? null,
  });
  const allocation = {
    source: global.source,
    contract: global.contract?.name ?? null,
    role: global.role?.label ?? null,
    weAreAgent: global.weAreAgent,
    measures: global.measures,
    valuesFrom: global.valuesFrom,
    holders: global.holders,
    outside: global.outside,
  };
  const globalHeld = {
    source: global.source,
    outstanding: global.measures.outstanding,
    commitment: global.measures.commitment,
    ourPar: global.measures.ourPar,
    ourSharePct: global.measures.ourSharePct,
    outside: global.measures.outside,
    outsideSharePct: global.measures.outsideSharePct,
    role: global.role?.label ?? null,
    weAreAgent: global.weAreAgent,
    books: new Set(view.holders.map((holder) => holder.bookId)).size,
    contract: global.contract?.name ?? null,
  };

  return {
    overview: {
      ...FACILITY_TAB_INFO.overview,
      data: { ...stories.overview, issues: [...stories.overview.issues, ...global.issues], globalHeld, global: { ...overview.economics, globalAmount: global.measures.outstanding, ourSharePct: global.measures.ourSharePct }, contractInForce: overview.contract, nextRoll: overview.nextRoll, allInRatePct: overview.allInRatePct, keyActivity: overview.keyActivity, activityByType: overview.activityByType, activityLeftOut: overview.activityLeftOut, pnlByCause: overview.pnl },
    },
    global: { ...FACILITY_TAB_INFO.global, data: global },
    accruals: { ...FACILITY_TAB_INFO.accruals, data: { ...stories.accruals, byContract: accruals.byContract, terms } },
    schedule: { ...FACILITY_TAB_INFO.schedule, data: schedule },
    positions: { ...FACILITY_TAB_INFO.positions, data: { ...stories.positions, allocation, parRoll, holders: balances.holders, openItems: balances.openItems, totalUnfunded: balances.totalUnfunded, fairValueRoll: rollforward } },
    activity: { ...FACILITY_TAB_INFO.activity, data: transactions ? { ...stories.activity, reliefs: transactions.reliefs, transactionsLeftOut: transactions.transactionsLeftOut } : null },
    pnl: { ...FACILITY_TAB_INFO.pnl, data: ledger ? stories.pnl : null },
    ledger: { ...FACILITY_TAB_INFO.ledger, data: ledger ? { ...stories.ledger, journal: ledger.journal, trialBalance: ledger.trialBalance, lots } : null },
  };
}
