/**
 * Accrued interest on a bond trade (docs/INVESTMENT_ACCOUNTING.md, "Bond coupon schedules and accrued
 * interest"): a purchase between coupons pays the seller the interest accrued from the last coupon to
 * the settle date, and a sale receives it. It is a receivable bought or sold, not cost and not income:
 * the buyer accrues from the settle date, so the next coupon clears what was paid plus what it accrued.
 * Pure.
 *
 * - Worked out on the bond's coupon period the settle date falls in, at the period's rate (the coupon,
 *   or a floating rate set for the period), on its day count measured from the period's start, the way
 *   the daily accrual measures it.
 * - The settle date is the trade's own, else the security's settlement cycle in business days after the
 *   trade date (weekends only, as the rest of the engine), else the trade date.
 */

import { addOpenDays, buildRate, couponPeriodOn, describeCoupons, yearFraction, type DayCount, type MarketData, type TermRecord } from '../cashflow-engine';
import { periodOn, positionAccrualTerms, termsIn, type PositionAccrualTerms } from './accruals';
import { money } from './money';

export interface TradedInterest {
  amount: number;
  /** The coupon period's start: interest is accrued from it. */
  from: string;
  /** The settle date: interest is accrued to it (excluded). */
  to: string;
  /** The annual cash rate the period accrues at, as a decimal. */
  rate: number;
  dayCount: DayCount;
}

/**
 * The interest accrued on `face` from the last coupon to `settle` (excluded). Null when the position has
 * no coupon schedule, the day is outside it, or a floating period has no rate on file.
 */
export function accruedInterestAt(terms: PositionAccrualTerms | null | undefined, market: MarketData, face: number, settle: string, currency?: string | null): TradedInterest | null {
  if (!terms?.coupons || face <= 0) return null;
  const period = periodOn(terms, settle);
  if (!period) return null;
  const term = termsIn(terms, currency).find((item) => item.from <= settle && settle < item.to) || null;
  if (!term) return null;
  const built = buildRate(term.leg, market, { start: period.start, end: period.end });
  if (built.kind !== 'FIXED' && built.indexFrom === 'NONE') return null;
  const dayCount: DayCount = term.leg.dayCount || terms.dayCount;
  const fraction = yearFraction(period.start, settle, dayCount, { periodStart: period.start, periodEnd: period.end, perYear: period.perYear, ...(period.quasi ? { quasi: period.quasi } : {}) });
  return { amount: money(face * built.allIn * fraction), from: period.start, to: settle, rate: built.allIn, dayCount };
}

/** The settle date of a trade with none of its own: the settlement cycle's business days after the trade date. */
export function settleAfter(tradeDate: string, settlementDays: number | null | undefined): string {
  return settlementDays && settlementDays > 0 ? addOpenDays(tradeDate, settlementDays, 'WEEKENDS') : tradeDate;
}

/** A security's coupon schedule as the facility's Accrual terms tab shows it. */
export interface BondCoupons {
  /** As on file; null when blank. */
  datedDate: string | null;
  firstCoupon: string | null;
  penultimateCoupon: string | null;
  /** The end-of-month rule as on file, and whether it applies (the anchor is a month end). */
  endOfMonthOnFile: boolean | null;
  endOfMonth: boolean;
  frequency: string;
  maturity: string;
  /** Business days after the trade a trade settles when it gives no settle date; null settles on the trade date. */
  settlementDays: number | null;
  /** The coupon period the day is in. */
  lastCoupon: string | null;
  nextCoupon: string | null;
  /** The next coupon dates after the day, up to four, unadjusted. */
  coming: string[];
  /** The schedule in words. */
  basis: string;
}

const FREQUENCY_WORDS: Record<string, string> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', SEMI_ANNUAL: 'Semi-annual', ANNUAL: 'Annual', AT_MATURITY: 'At maturity' };

/**
 * The coupon schedule of a security that states one (a dated date, first or penultimate coupon), from the
 * day `asOf`, read by the same terms resolver the accrual uses. Null for a security without one.
 */
export function bondCouponsOf(security: TermRecord | null | undefined, asOf: string): BondCoupons | null {
  if (!security) return null;
  const terms = positionAccrualTerms({ positionId: security.id, name: security.name || security.id, startDate: asOf, coupon: null, security, contracts: [], nonAccrual: false });
  const schedule = terms.coupons;
  if (!schedule) return null;
  const raw = String(security.attributes.COUPON_END_OF_MONTH ?? '').trim().toLowerCase();
  const period = couponPeriodOn(schedule, asOf);
  return {
    datedDate: schedule.datedDate,
    firstCoupon: schedule.firstCoupon,
    penultimateCoupon: schedule.penultimateCoupon,
    endOfMonthOnFile: ['true', 'yes', '1'].includes(raw) ? true : ['false', 'no', '0'].includes(raw) ? false : null,
    endOfMonth: schedule.endOfMonth,
    frequency: FREQUENCY_WORDS[schedule.frequency] || schedule.frequency,
    maturity: schedule.maturity,
    settlementDays: terms.settlementDays ?? null,
    lastCoupon: period?.start ?? null,
    nextCoupon: period?.end ?? null,
    coming: schedule.dates.filter((date) => date > asOf).slice(0, 4),
    basis: describeCoupons(schedule),
  };
}
