/**
 * A bond's coupon schedule, from the security's own dates (docs/CASHFLOW_ENGINE.md, "Coupon
 * schedules"): the regular coupon dates worked back from maturity (or from the penultimate coupon,
 * when the last period is odd), the first coupon, and the dated date interest accrues from. An odd
 * first or last period is its own period, and Actual/Actual ICMA measures it against the regular
 * periods it would have had (its quasi-coupon dates). Pure.
 *
 * - Regular dates step back from the anchor (the penultimate coupon, else maturity) by the coupon
 *   frequency. With the end-of-month rule and an anchor on a month end, every regular date is a month end.
 * - The first coupon, when given, is the first date; a dated date before it makes the first period
 *   short or long. With no first coupon, the regular dates run back past the dated date (or the day the
 *   schedule is needed from).
 * - Dates are unadjusted: interest accrues to them, and is paid on them moved onto a business day.
 */

import { addMonths, daysInMonth, FREQUENCY_MONTHS, type Frequency } from './dates';

export interface CouponSchedule {
  /** The day interest starts accruing (the dated date), when the security gives one. */
  datedDate: string | null;
  firstCoupon: string | null;
  penultimateCoupon: string | null;
  /** The end-of-month rule is on, and the anchor is a month end. */
  endOfMonth: boolean;
  frequency: Frequency;
  maturity: string;
  /** Coupon dates in order, unadjusted, ending with maturity. The first may be the start of the first period (a regular date on or before `from`). */
  dates: string[];
}

export interface CouponPeriod {
  start: string;
  /** Excluded: the coupon date. */
  end: string;
  /** The regular coupon dates spanning the period, for Actual/Actual ICMA: [start, end] for a regular period. */
  quasi: string[];
  /** Shorter or longer than a regular period. */
  odd: boolean;
}

const isMonthEnd = (date: string) => Number(date.slice(8, 10)) === daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7)));

/**
 * The coupon dates from the dated date (or `from`, the first day they are needed for) to maturity.
 * Null when the frequency has no regular step and no dated date says where the one period starts.
 */
export function couponSchedule(input: {
  maturity: string;
  frequency: Frequency;
  datedDate?: string | null;
  firstCoupon?: string | null;
  penultimateCoupon?: string | null;
  endOfMonth?: boolean | null;
  /** The first day the schedule is needed for: regular dates run back to the coupon on or before it. */
  from: string;
}): CouponSchedule | null {
  const { maturity, frequency } = input;
  const dated = input.datedDate && input.datedDate < maturity ? input.datedDate : null;
  const first = input.firstCoupon && input.firstCoupon <= maturity && (!dated || input.firstCoupon > dated) ? input.firstCoupon : null;
  const penultimate = input.penultimateCoupon && input.penultimateCoupon < maturity && (!first || input.penultimateCoupon >= first) ? input.penultimateCoupon : null;
  const step = FREQUENCY_MONTHS[frequency];
  const anchor = penultimate || maturity;
  const endOfMonth = Boolean(input.endOfMonth) && isMonthEnd(anchor);
  const base = { datedDate: dated, firstCoupon: first, penultimateCoupon: penultimate, endOfMonth, frequency, maturity };
  if (!step) {
    const start = dated || (input.from < maturity ? input.from : null);
    return start ? { ...base, dates: [start, maturity] } : null;
  }
  // The earliest date the schedule needs: the first coupon, else the dated date, else `from`.
  const floor = first || dated || input.from;
  const back: string[] = [];
  for (let k = 0; k < 2400; k += 1) {
    const date = k === 0 ? anchor : addMonths(anchor, -k * step, null, endOfMonth);
    if (first && date < first) break;
    back.unshift(date);
    if (date <= floor) break;
  }
  if (first && back[0] !== first) back.unshift(first);
  const dates = penultimate ? [...back, maturity] : back;
  // The dated date starts the first period: before the first coupon, or inside the first regular period.
  if (dated && dates[0] > dated) dates.unshift(dated);
  else if (dated && dates[0] < dated) dates[0] = dated;
  // With a first coupon and no dated date, the first period is taken as regular: it starts a step before.
  if (first && !dated && dates[0] === first) dates.unshift(addMonths(first, -step, null, endOfMonth));
  return { ...base, dates };
}

/** The regular coupon dates spanning [start, end): stepping back from the end, or forward from the start for an odd last period. */
export function quasiCoupons(schedule: CouponSchedule, start: string, end: string): string[] {
  const step = FREQUENCY_MONTHS[schedule.frequency];
  if (!step) return [start, end];
  const out: string[] = [];
  if (schedule.penultimateCoupon && start >= schedule.penultimateCoupon && end === schedule.maturity) {
    // The odd last period: regular periods forward from the penultimate coupon.
    out.push(start);
    for (let k = 1; k < 2400 && out[out.length - 1] < end; k += 1) out.push(addMonths(start, k * step, null, schedule.endOfMonth));
    return out;
  }
  out.push(end);
  for (let k = 1; k < 2400 && out[0] > start; k += 1) out.unshift(addMonths(end, -k * step, null, schedule.endOfMonth));
  return out;
}

/** The coupon periods of the schedule, each with its quasi-coupon dates. */
export function couponPeriods(schedule: CouponSchedule): CouponPeriod[] {
  const out: CouponPeriod[] = [];
  for (let index = 0; index < schedule.dates.length - 1; index += 1) {
    const start = schedule.dates[index];
    const end = schedule.dates[index + 1];
    const quasi = quasiCoupons(schedule, start, end);
    out.push({ start, end, quasi, odd: quasi.length !== 2 || quasi[0] !== start || quasi[1] !== end });
  }
  return out;
}

/** The coupon period a day falls in: the last coupon on or before it to the next. Null outside the schedule. */
export function couponPeriodOn(schedule: CouponSchedule, date: string): CouponPeriod | null {
  return couponPeriods(schedule).find((period) => period.start <= date && date < period.end) || null;
}

/** The schedule in words, for the Accrual terms tab. */
export function describeCoupons(schedule: CouponSchedule): string {
  const step = FREQUENCY_MONTHS[schedule.frequency];
  const every = !step ? 'one coupon at maturity' : `${schedule.frequency.toLowerCase().replace('_', '-')} coupons`;
  const parts = [`Interest periods: the bond's ${every}, worked back from ${schedule.penultimateCoupon ? `the penultimate coupon ${schedule.penultimateCoupon} (an odd last period to maturity ${schedule.maturity})` : `maturity ${schedule.maturity}`}${schedule.endOfMonth ? ', each on a month end' : ''}.`];
  if (schedule.firstCoupon) parts.push(`The first coupon is ${schedule.firstCoupon}${schedule.datedDate ? `, accruing from the dated date ${schedule.datedDate}` : ''}.`);
  else if (schedule.datedDate) parts.push(`Interest accrues from the dated date ${schedule.datedDate}.`);
  parts.push('Interest accrues to each coupon date unadjusted and is paid on it moved onto a business day; an odd period is measured against its regular periods on Actual/Actual ICMA.');
  return parts.join(' ');
}
