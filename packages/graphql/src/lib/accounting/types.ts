/**
 * The shapes the accounting engine works on. Pure data: the store loads them
 * from the accounting schema and the engine never reads the database itself.
 * See docs/INVESTMENT_ACCOUNTING.md.
 */

/** What an event does to a position. Each event type names one; posting rules turn its amounts into lines. */
export type EventEffect = 'BUY' | 'SELL' | 'PAYDOWN' | 'INCOME' | 'PIK' | 'MANUAL' | 'VALUE' | 'ACCRUED' | 'COMMITMENT_INCREASE' | 'COMMITMENT_DECREASE'
  | 'UPFRONT_FEE' | 'EXIT_FEE' | 'BORROWING' | 'INTEREST_BOUGHT' | 'INTEREST_SOLD' | 'CARRY_OUT' | 'CARRY_IN' | 'CASH_SETTLED'
  | 'RETURN_OF_CAPITAL' | 'COST_ADJUSTMENT' | 'SPLIT' | 'REVERSE_SPLIT' | 'WRITE_OFF' | 'DECLARED';

/**
 * VALUE is a mark: the position's fair value on a day, posted as the change in unrealized.
 * ACCRUED is interest accrued before accounting starts, brought in with the opening balance.
 * A cash basis takes neither: it has no accruals and no marks.
 * COMMITMENT_INCREASE and COMMITMENT_DECREASE change what the borrower may still draw. They post
 * nothing: an unfunded commitment is a memo balance, kept beside the books (accounting.commitment_segments).
 * UPFRONT_FEE is a fee received when a loan is made (OID, closing or origination fee). What a basis's rules
 * defer (DEFERRED_FEE_INCOME) goes into the cost of the position's lots, so it accretes over the life on
 * a basis that amortizes, and is realized when principal is repaid on one that does not (the standard
 * OID event type defers on Cash too); a basis that takes it as income leaves the lots alone.
 * EXIT_FEE is a fee paid when principal is repaid. On a basis that amortizes, lots accrete to face plus
 * the exit fee rate on file, and a same-day sale or paydown takes the fee into its proceeds; otherwise
 * its own rules post it.
 * BORROWING is a movement on a credit facility the book borrows on (a liability): its opening balance, a
 * draw, a repayment, or interest or a fee paid. The event's position is the facility. Its rules post the
 * amount; what they post to the borrowings role moves the balance that interest accrues on.
 * CARRY_OUT and CARRY_IN move a holding at its carrying value, with no gain: a transfer to another book or a
 * restructuring into new tranches. The out side relieves lots and keeps what each basis held in them (cost,
 * amortization, unrealized); the in side, which names the out event, opens lots with the same, from the
 * same trade dates. Each basis carries its own figures, so the books need no price.
 *
 * Equity (docs/INVESTMENT_ACCOUNTING.md, "Equity investments"). A lot's face is its shares; each close is a
 * purchase and so a lot of its own, and each share class is a security and so a position of its own.
 * RETURN_OF_CAPITAL is a distribution that is not income: every share takes the same amount, which comes
 * off its lot's cost, and what a lot receives beyond its cost is a realized gain. The shares do not move.
 * COST_ADJUSTMENT is a cost paid for the holding with no shares (deal costs, a price true-up): what the
 * basis's rules post to investment cost goes into the open lots' cost by shares, or the next lot opened.
 * SPLIT adds shares to the open lots and REVERSE_SPLIT takes them out, pro rata, with no change in cost;
 * they post nothing. A stock dividend is a split.
 * WRITE_OFF relieves lots as a sale does, for the amount received (usually nothing): all the shares held
 * when it names none.
 * DECLARED is income declared and not yet received (a dividend): it posts on a basis that accrues, and an
 * income event whose rules carry RECEIVABLE_SETTLED settles it before taking anything as new income.
 */
export const EVENT_EFFECTS: readonly EventEffect[] = ['BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE', 'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD', 'CARRY_OUT', 'CARRY_IN', 'CASH_SETTLED',
  'RETURN_OF_CAPITAL', 'COST_ADJUSTMENT', 'SPLIT', 'REVERSE_SPLIT', 'WRITE_OFF', 'DECLARED'];

export type CoverageMode = 'REPORTING_ONLY' | 'SHADOW' | 'BOOK_OF_RECORD';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';

export interface Basis {
  code: string;
  label: string;
  kind: 'GAAP' | 'CASH' | 'TAX' | 'STAT' | 'OTHER';
}

export interface EventType {
  code: string;
  label: string;
  level: 'GLOBAL' | 'POSITION';
  effect: EventEffect;
  /** The position cash flow types (CASHFLOW_TYPE) an event of this type is made from. */
  cashflowTypes: string[];
  /**
   * A trade in a bond carries the interest accrued since the last coupon to its settle date: bought on a
   * purchase, sold on a sale. Set on the purchase and sale types, not on draws or loan-funded interest.
   */
  accruedInterest?: boolean;
}

/** One choice a basis makes, for the client or narrowed to a book or a position. */
export interface PolicyRow {
  basis: string;
  key: string;
  value: string;
  bookId: string | null;
  positionId: string | null;
  /** The facility (security) the row is narrowed to: every position holding it. */
  securityId?: string | null;
  validFrom: string;
}

export interface AccountingEvent {
  id: string;
  typeCode: string;
  bookId: string;
  positionId: string;
  /** Trade date, or the date of the cash for a cash event. */
  effectiveDate: string;
  settleDate: string;
  /** Cash amount, always positive: paid for a buy, received for a sale, paydown or income. */
  amount: number;
  /** Face moved, when the source gives it. Without it a buy or sale is taken at par, and that is flagged. */
  face: number | null;
  currency: string;
  /** For a manual journal: its lines as roles and signed amounts (debit positive), each kept to one basis or (none) every basis, with a memo. */
  lines?: Array<{ role: string; amount: number; basis?: string | null; memo?: string | null; position?: string | null; subledger?: boolean | null }>;
  /** For a sale relieved by specific lots. */
  lotIds?: string[];
  /** The settle date came with the trade; without it a bond trade settles the security's settlement cycle after the trade date. */
  settleGiven?: boolean;
  /** Accrued interest bought or sold with the trade, as on the trade (CASHFLOW_ACCRUED_INTEREST). */
  accruedInterest?: number | null;
  /** A carry in: the carry out event it takes its lots from, and the share of them (1 when absent). */
  carryFrom?: string | null;
  carryShare?: number | null;
  /**
   * Proceeds of a sale not received with it: held in escrow or deferred (CASHFLOW_DEFERRED_PROCEEDS). On a
   * basis whose sale rules post DEFERRED_PROCEEDS they are a receivable and part of the gain; on one that
   * does not (Cash) they are a gain when they come in.
   */
  deferredProceeds?: number | null;
  /**
   * An approved cash rec pair (CASH_SETTLED): what the bank paid and what the cash flows in the pair expected,
   * each signed as cash into the book, the earliest of the flows' dates, and each flow's position and cash.
   */
  settlement?: CashSettlement | null;
  /** Roles this event posts to in place of the rules' own: a cash flow's Cash waits for the bank (docs/CASH_POSTING.md). */
  roleSwap?: Readonly<Record<string, string>> | null;
  source: { kind: string; id: string | null; label?: string | null };
}

export interface CashSettlement {
  bank: number;
  expected: number;
  earliestFlow: string;
  flows: Array<{ id: string; positionId: string; amount: number; date: string }>;
}

export interface PostingRule {
  eventType: string;
  /** Null applies to every basis. A basis's own row replaces the shared one for its event type. */
  basis: string | null;
  lineNo: number;
  role: string;
  side: 'DEBIT' | 'CREDIT';
  /**
   * Which of the event's amounts the line takes: COST, PROCEEDS, COST_RELIEVED, GAIN, INCOME and the rest
   * (AMOUNT_KEYS). PROCEEDS is the cash of a sale; DEFERRED_PROCEEDS what it left in escrow.
   * RECEIVABLE_SETTLED is what an income event settles of what was declared, INCOME_UNDECLARED the rest.
   */
  amountKey: string;
  cause: string;
}

export interface AccountMapRow {
  basis: string | null;
  bookId: string | null;
  role: string;
  account: string;
}

export interface Account {
  code: string;
  name: string;
  type: AccountType;
  parent: string | null;
  isControl: boolean;
  /** A heading in the chart that groups accounts and takes no postings itself. */
  isHeader?: boolean;
  /** The NAV chart line (a NAV_STATEMENT attribute code) the account reports on in the fund's statements. */
  statementLine?: string | null;
}

export interface JournalLine {
  account: string;
  role: string;
  /** Book currency; debit positive, credit negative. */
  amount: number;
  positionId: string | null;
  lotId: string | null;
  cause: string;
  /** The currency the line was worked out in; the book's when absent. */
  currency?: string;
  /** The amount in that currency. Zero on a line that is only FX (revaluation, realized FX). */
  localAmount?: number;
}

/** ACCRUAL is one day's accrual for the book, a line pair for each position that accrued. */
export type EntryKind = 'ENGINE' | 'MANUAL' | 'PRIOR_DAY' | 'ACCRUAL';

export interface JournalEntry {
  /** Stable within a run: the event id, or the adjusted day for a prior-day adjustment. */
  key: string;
  bookId: string;
  basis: string;
  accountingDate: string;
  /** For a prior-day adjustment, the day it belongs to. */
  adjustsDate: string | null;
  kind: EntryKind;
  eventId: string | null;
  description: string;
  lines: JournalLine[];
}

export interface Lot {
  id: string;
  positionId: string;
  /** The currency the lot's face, cost and amortization are in. */
  currency?: string;
  openedBy: string;
  tradeDate: string;
  originalFace: number;
  originalCost: number;
  face: number;
  cost: number;
  /**
   * Discount accreted (positive) or premium amortized (negative) and still held: amortized cost is
   * cost plus this. Zero on a basis that does not amortize.
   */
  amortized?: number;
  /**
   * How the lot amortizes, the day it amortizes to, the yield the effective interest method solved, and
   * what it amortizes to: face, plus any exit fee.
   */
  amortization?: { method: string; maturity: string | null; yield: number | null; redemption?: number | null } | null;
}

export interface LotRelief {
  lotId: string;
  positionId: string;
  eventId: string;
  date: string;
  face: number;
  cost: number;
  /** Accumulated amortization relieved with the face; the gain is proceeds less cost less this. */
  amortization?: number;
  proceeds: number;
  gain: number;
  /** The relief method the basis used, and the days the lot was held. */
  method?: string;
  holdingDays?: number;
  /** Realized FX on what was relieved, in book currency: its cost and amortization at today's rate less at the rates booked. */
  fxGain?: number;
}

/** Something the engine assumed or could not do, shown with the books and published to the assistant. */
export interface LedgerFlag {
  eventId: string | null;
  positionId: string | null;
  kind: 'FACE_ASSUMED_PAR' | 'NO_LOTS' | 'OVER_RELIEVED' | 'NO_POSTING_RULE' | 'NO_ACCOUNT' | 'UNBALANCED' | 'UNKNOWN_TYPE'
    | 'NO_RATE' | 'NO_TERMS' | 'MARKED_AT_ZERO' | 'NO_MATURITY' | 'PIK_BY_ENGINE' | 'PIK_DIFFERS' | 'PIK_NOT_SETTLED'
    | 'DRAW_OVER_COMMITMENT' | 'COMMITMENT_BELOW_FUNDED' | 'UNDRAWN_DIFFERS' | 'NO_FEE_RATE'
    | 'NO_FX_RATE' | 'FX_RATE_STALE' | 'FEE_DEFERRED'
    | 'BORROWING_NO_RATE' | 'BORROWING_NO_TERMS' | 'BORROWING_OVER_COMMITMENT' | 'BORROWING_BELOW_ZERO' | 'BORROWING_PAST_MATURITY'
    | 'ACCRUED_INTEREST_BY_ENGINE' | 'ACCRUED_INTEREST_DIFFERS' | 'CARRY_MISSING' | 'CARRY_OVER_SHARED' | 'BANK_WAIT_SPLIT'
    | 'COST_PENDING' | 'NO_SHARES';
  message: string;
}

/** Flags that leave an event unposted. The day lock refuses while the last run has any (accounting_lock_day keeps the same list). */
export const BLOCKING_FLAG_KINDS: readonly LedgerFlag['kind'][] = ['NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE', 'CARRY_MISSING', 'CARRY_OVER_SHARED'];

/**
 * What a carry out took out of one lot, on one basis: the face, and the cost, amortization and unrealized
 * that went with it, from the lot's own trade date. A carry in opens its lots from these.
 */
export interface Carry {
  eventId: string;
  positionId: string;
  lotId: string;
  currency?: string;
  tradeDate: string;
  face: number;
  cost: number;
  amortized: number;
  unrealized: number;
}

export type FaceMoveCause = 'OPENING' | 'PURCHASE' | 'SALE' | 'PAYDOWN' | 'PIK' | 'FEE' | 'TRANSFER_IN' | 'TRANSFER_OUT'
  | 'COST' | 'RETURN_OF_CAPITAL' | 'SPLIT' | 'REVERSE_SPLIT' | 'WRITE_OFF';
export const FACE_MOVE_CAUSES: readonly FaceMoveCause[] = ['OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK', 'FEE', 'TRANSFER_IN', 'TRANSFER_OUT',
  'COST', 'RETURN_OF_CAPITAL', 'SPLIT', 'REVERSE_SPLIT', 'WRITE_OFF'];

/** Every amount key a posting rule may name (the posting_rules amount_key check carries the same list). */
export const AMOUNT_KEYS = ['COST', 'PROCEEDS', 'COST_RELIEVED', 'GAIN', 'INCOME', 'UNREALIZED', 'UNREALIZED_REVERSAL', 'AMORTIZATION', 'AMORTIZATION_RELIEVED', 'AMOUNT',
  'BANK', 'EXPECTED', 'DIFFERENCE', 'DEFERRED_PROCEEDS', 'RECEIVABLE_SETTLED', 'INCOME_UNDECLARED'] as const;

/** Face moved into or out of a lot, by cause: what a position's par roll-forward adds up. */
export interface FaceMove {
  lotId: string;
  positionId: string;
  eventId: string;
  date: string;
  /** Positive in, negative out. */
  face: number;
  /** Cost that moved with the face: paid on a purchase, capitalized with PIK, relieved on a sale or paydown, taken off by an up-front fee. */
  cost?: number;
  /**
   * FEE, COST and RETURN_OF_CAPITAL move cost only: an up-front fee taken into the lot's cost, a cost
   * capitalized into it, a distribution taken off it. SPLIT and REVERSE_SPLIT move shares only.
   */
  cause: FaceMoveCause;
  /** The lot's currency. */
  currency?: string;
  /** A trade that settles after the day it is booked: the face accrues interest from (or stops on) this day. */
  accrualDate?: string;
}

/**
 * A stretch of days over which nothing changes for one lot: its face, its rate and its day count.
 * Accrued interest is the sum over segments of face x rate x day-count fraction. A segment runs
 * from `startsOn` up to, not including, `endsOn`, and never crosses a month end, an event or a
 * change of terms.
 */
export interface AccrualSegment {
  lotId: string;
  positionId: string;
  startsOn: string;
  endsOn: string;
  days: number;
  face: number;
  kind: 'FIXED' | 'FLOATING' | 'NONE';
  /** The index as fixed or read, before floor and cap; null for a fixed rate or none on file. */
  indexRate: number | null;
  indexFrom: 'CURVE' | 'FIXING' | 'FLAT' | 'NONE' | null;
  index: string | null;
  spread: number | null;
  floor: number | null;
  /** The cash rate after every step; null when no rate can be read, so nothing accrues. */
  allInRate: number | null;
  pikRate: number;
  dayCount: string;
  yearFraction: number;
  cash: number;
  pik: number;
  /** Where the terms came from: the facility's contract, the security, or the position's coupon. */
  termsFrom: 'CONTRACT' | 'SECURITY' | 'POSITION' | null;
  contractId: string | null;
  termLabel: string;
  /** Why nothing accrued, when nothing did. */
  note: string | null;
  /** When the interest of the segment's period is due, and the end of the payment period it is paid with; null outside a period. */
  payDate?: string | null;
  paymentEnd?: string | null;
  /**
   * What rate adjustments added, included in cash and pik: their rate, amounts, which kind (ALL on the
   * face; OVERDUE a segment of its own on interest overdue, its face the amount overdue), what of the cash
   * is owed only on demand, and in words.
   */
  adjustment?: SegmentAdjustment | null;
}

export interface SegmentAdjustment {
  rate: number;
  cash: number;
  pik: number;
  appliesTo: 'ALL' | 'OVERDUE';
  onDemand: number;
  label: string;
  contractIds: string[];
}

/**
 * A stretch of days over which one lot's discount or premium amortizes at one rate: from `startsOn`
 * up to, not including, `endsOn`, never crossing a month end or a change to the lot. Carrying is
 * amortized cost (cost plus amortization so far) at each end; `amount` is what amortized.
 */
export interface AmortizationSegment {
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
  /** The effective interest method's yield (continuous, a year of 365 days); null for straight line. */
  yield: number | null;
  /** The cash coupon the yield was solved with; null when none could be read. */
  couponRate: number | null;
  maturity: string;
  /** What amortized cost reaches at maturity: face, plus any exit fee. */
  redemption?: number | null;
  note: string | null;
}

/**
 * A stretch of days at one undrawn commitment and one unfunded fee rate, for a position. The undrawn
 * is the commitment less the face drawn; the fee is accrued on it on a basis that accrues.
 */
export interface CommitmentSegment {
  positionId: string;
  /** A revolver: what is repaid can be drawn again. */
  revolving: boolean;
  startsOn: string;
  /** Excluded. */
  endsOn: string;
  days: number;
  commitment: number;
  funded: number;
  undrawn: number;
  /** The unfunded fee rate a year; null when none is on file. */
  feeRate: number | null;
  dayCount: string;
  yearFraction: number;
  /** Fee accrued over the stretch; zero on a basis that does not accrue. */
  fee: number;
  contractId: string | null;
  termLabel: string;
  note: string | null;
}

/** A change to a position's commitment or what is drawn on it, and why. */
export interface CommitmentMove {
  positionId: string;
  eventId: string;
  date: string;
  /** Change in the commitment: positive up. */
  commitment: number;
  /** Change in the face drawn: positive up. */
  funded: number;
  cause: 'OPENING' | 'DRAW' | 'PURCHASE' | 'PIK' | 'REPAYMENT' | 'SALE' | 'INCREASE' | 'DECREASE';
}
