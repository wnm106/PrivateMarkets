/** Shared shapes of the cashflow engine. Rates are decimals (0.0575), amounts in the instrument currency. */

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
  /** Interest paid in kind on top of the cash rate. */
  pikRate: number;
  /** A fixing already set for this stretch, used instead of the curve. */
  fixing: number | null;
}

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
  dayCount: DayCount;
  frequency: Frequency;
  businessDay: BusinessDay;
  stub: Stub;
  rollDay: number | null;
  adjustAccrual: boolean;
  /** Commitment fee on the undrawn amount. */
  unfundedFeeRate: number;
  principal: PrincipalEvent[];
  /** SCHEDULE repays the principal rows; PERCENT repays a share of drawn principal each quarter; BULLET at maturity. */
  amortization: { method: 'SCHEDULE' | 'PERCENT' | 'BULLET'; quarterlyRate: number };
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
