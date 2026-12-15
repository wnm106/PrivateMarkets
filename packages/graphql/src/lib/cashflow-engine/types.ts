/** Shared shapes of the cashflow engine. Rates are decimals (0.0575), amounts in the instrument currency. */

import type { CouponSchedule } from './coupons';
import type { BusinessDay, DayCount, Frequency, Stub } from './dates';

/** Where a resolved term came from, so a projected figure can open its sources. */
export interface TermSource {
  /** CONTRACT, SECURITY, TRANCHE or DEAL record, or DEFAULT when nothing supplied it. */
  level: 'CONTRACT' | 'SECURITY' | 'TRANCHE' | 'DEAL' | 'CURVE' | 'DEFAULT';
  entityId: string | null;
  domainCode: string | null;
  attributeCode: string | null;
  /** What the screen calls it, such as "Spread (bps)" or "Tranche pricing". */
  label: string;
  /** The value as read, before it was turned into a rate or date. */
  raw: string | null;
}

export type ResetMethod =
  | 'IN_ADVANCE' | 'IN_ARREARS' | 'LOOKBACK' | 'OBSERVATION_SHIFT' | 'LOCKOUT' | 'PAYMENT_DELAY' | 'LAST_RESET' | 'NOT_APPLICABLE';

export type AccrualMethod = 'SIMPLE' | 'COMPOUNDED' | 'SIMPLE_AVERAGE';

export type Rounding = 'HALF_UP' | 'HALF_EVEN' | 'HALF_DOWN' | 'TRUNCATE' | 'NONE';

/** How one stretch of the instrument earns interest. */
export interface RateLeg {
  kind: 'FIXED' | 'FLOATING';
  fixedRate: number | null;
  /** The contract's index code, such as TERM_SOFR_3M. */
  index: string | null;
  currency: string;
  resetMethod: ResetMethod;
  accrualMethod: AccrualMethod;
  lookbackDays: number;
  /** Whether the lookback counts the index's open days (the default) or calendar days. */
  lookbackDayType?: 'BUSINESS' | 'CALENDAR';
  spread: number;
  /** Credit adjustment spread added to the index. */
  adjustment: number;
  floor: number | null;
  floorAppliesTo: 'INDEX' | 'ALL_IN';
  cap: number | null;
  capAppliesTo: 'INDEX' | 'ALL_IN';
  rounding: Rounding;
  /** Decimal places of the rate in percent, such as 5 for 4.31250%. */
  decimals: number | null;
  /**
   * Interest paid in kind. With no election (or Mandatory) it is paid on top of the cash rate; with
   * Partial it is the share of the stated rate paid in kind; with Full it is added to the stated rate
   * and all of it is paid in kind.
   */
  pikRate: number;
  /** The borrower's PIK election for the stretch: Cash, Partial, Full or Mandatory. Null means none on file. */
  pikElection?: PikElection | null;
  /**
   * The cash interest of the stretch is paid by a draw on the undrawn commitment (loan-funded interest):
   * it settles the interest due and adds principal, and never takes the loan past its commitment.
   */
  interestFromCommitment?: boolean;
  /** A fixing already set for this stretch, used instead of the curve. */
  fixing: number | null;
  /** The contract's own day count, payment frequency and roll day. Null means the facility's. */
  dayCount?: DayCount | null;
  frequency?: Frequency | null;
  rollDay?: number | null;
  /**
   * How often the rate resets: the length of an interest period, one rate each. Null means it resets
   * as often as interest is paid. A payment frequency longer than this pays several periods together.
   */
  resetFrequency?: Frequency | null;
  /** Day of the month interest is paid, on or after the payment period's end. Null pays on the end. */
  interestPaymentDay?: number | null;
  /** The contract's own stated interest payment date: its last period pays on it. */
  paymentDate?: string | null;
}

export type PikElection = 'CASH' | 'PARTIAL' | 'FULL' | 'MANDATORY';

/**
 * A rate added for a stretch of days without starting a new interest period: default interest, a
 * covenant step-up, or a pricing grid step (a step down is negative). The period's index fixing, pay
 * date and PIK date stay as they were; only the days from `from` up to `to` earn the extra rate. One
 * dated before a period already paid restates it.
 */
export interface RateAdjustment {
  from: string;
  /** Excluded: the cure, waiver or next grid date; maturity when none is on file. */
  to: string;
  /** Added to the all-in rate, as a decimal: 0.02 for 200 basis points. */
  rate: number;
  /** ALL accrues on the whole principal; OVERDUE only on interest past its pay date and not yet received. */
  appliesTo: 'ALL' | 'OVERDUE';
  /** Paid in kind: added to principal with the period's PIK instead of paid in cash. */
  inKind: boolean;
  /** WITH_PERIOD is paid with the period's interest; ON_DEMAND is owed when the lenders demand it (projected at its end). */
  pays: 'WITH_PERIOD' | 'ON_DEMAND';
  reason: 'DEFAULT' | 'COVENANT' | 'GRID' | 'OTHER';
  contractId: string | null;
  label: string;
}

/** How scheduled principal is worked out. PERCENT is a share of the original principal (funded plus drawn). */
export type AmortizationMethod = 'SCHEDULE' | 'PERCENT' | 'PCT_OUTSTANDING' | 'LEVEL_PAYMENT' | 'BULLET';

/**
 * Where a prepayment goes against the installments still to come. INVERSE_ORDER takes it off the last
 * (the installments stay as they were and the balloon shrinks); DIRECT_ORDER off the next ones due
 * (they are skipped until it is used up); PRO_RATA off every one in proportion (the schedule is recast).
 */
export type PrepaymentApplication = 'INVERSE_ORDER' | 'DIRECT_ORDER' | 'PRO_RATA';

/** Rate terms from one date to the next. The last stretch runs to maturity. */
export interface RateTerm {
  from: string;
  to: string;
  leg: RateLeg;
  contractId: string | null;
  label: string;
}

export type PrincipalKind = 'DRAW' | 'SCHEDULED' | 'BALLOON' | 'SWEEP' | 'PREPAY';

/** A principal amount on a date, at facility level. Draws add to the balance; the rest repay it. */
export interface PrincipalEvent {
  id: string | null;
  label: string;
  date: string;
  amount: number;
  kind: PrincipalKind;
  status: string;
}

export interface InstrumentTerms {
  instrumentId: string;
  name: string;
  currency: string;
  startDate: string;
  maturityDate: string;
  /** Facility size: funded plus unfunded. */
  commitment: number;
  fundedAtStart: number;
  rateTerms: RateTerm[];
  /**
   * Contracts in another currency than the facility's, running beside rateTerms (a multi-currency
   * revolver). Each term's leg names its currency. The books accrue a lot on the terms in its own
   * currency; projections use rateTerms only.
   */
  otherCurrencyTerms?: RateTerm[];
  dayCount: DayCount;
  frequency: Frequency;
  businessDay: BusinessDay;
  stub: Stub;
  rollDay: number | null;
  adjustAccrual: boolean;
  /** Commitment fee on the undrawn amount. */
  unfundedFeeRate: number;
  principal: PrincipalEvent[];
  /**
   * SCHEDULE repays the principal rows; PERCENT a share of the original principal each quarter;
   * PCT_OUTSTANDING a share of the balance each quarter; LEVEL_PAYMENT the principal part of a level
   * payment of interest and principal over the due dates left; BULLET all at maturity. `prepayment` says
   * where a prepayment goes against the installments to come (INVERSE_ORDER when absent).
   */
  amortization: { method: AmortizationMethod; quarterlyRate: number; prepayment?: PrepaymentApplication };
  /** Rates added for a stretch without a new interest period: default interest, covenant and grid steps. */
  adjustments?: RateAdjustment[];
  /** How often scheduled principal is due, when it is not with interest. Null means at the payment frequency. */
  principalFrequency?: Frequency | null;
  /** Day of the month scheduled principal is due, on or after each principal period's end. Null means the end. */
  principalPaymentDay?: number | null;
  /**
   * A bond's coupon dates, from the security's dated date, first and penultimate coupon and end-of-month
   * rule (coupons.ts). Its interest periods follow them. Absent for a loan.
   */
  couponSchedule?: CouponSchedule;
  /** Business days a trade settles after (the security's settlement cycle): accrued interest bought or sold runs to the settle date. */
  settlementDays?: number;
  /** Each term's source, by term name. */
  sources: Record<string, TermSource>;
  /** What the resolver had to assume, in words for the screen and the assistant. */
  assumptions: string[];
}

export interface CurvePoint {
  id: string | null;
  start: string;
  end: string | null;
  tenor: string;
  rate: number;
}

export interface Curve {
  id: string;
  name: string;
  /** The curve's index family, such as SOFR. */
  index: string;
  currency: string;
  asOf: string | null;
  points: CurvePoint[];
}

/** A flat index level used when no curve is loaded for the index. */
export interface FlatIndex {
  rate: number;
  source: TermSource;
}

export interface MarketData {
  curves: Curve[];
  flat: FlatIndex | null;
}
