/**
 * Interest periods: the stretches a rate is set once for and interest (or PIK) is paid or capitalized
 * at the end of. One layout for the projection and the ledger (docs/INVESTMENT_ACCOUNTING.md,
 * "Interest periods"), so a loan is projected and booked on the same dates.
 *
 * - Each rate term (a contract, or the security's terms) has a regular schedule at its frequency: its
 *   own frequency and roll day when the contract states them, else the facility's.
 * - Every term's start and end is a period boundary, so a contract is its own period.
 * - A schedule with a roll day steps on that day. With none it steps from the start (a projection,
 *   whose start is the loan's close) or falls on calendar period ends (the ledger, whose start is only
 *   the day its books begin): the last day of each quarter for quarterly.
 * - A period is as long as the rate is set for: the contract's reset frequency, else its payment
 *   frequency. Where it pays less often than it resets, several periods are paid together at the end of
 *   the payment period, each at its own rate, and PIK capitalizes then.
 * - Interest is paid on the payment period's end, or the contract's interest payment day after it, or
 *   its stated payment date. A payment delay pays the lookback's open days after the end.
 * - A bond whose security states its coupon dates (coupons.ts) has its periods on those dates instead,
 *   in the projection and the ledger alike: the first period starts on the coupon on or before the start
 *   (so a period the books open inside keeps its own start), and each carries its quasi-coupon dates for
 *   Actual/Actual ICMA.
 */

import { addOpenDays } from './calendars';
import { couponPeriods, describeCoupons, type CouponSchedule } from './coupons';
import { accrualPeriods, addDays, adjust, daysInMonth, FREQUENCY_MONTHS, type BusinessDay, type DayCount, type Frequency, type Stub } from './dates';
import { indexConvention } from './indexes';
import type { RateTerm } from './types';

export interface InterestPeriod {
  start: string;
  /** Excluded: the next period's first day. */
  end: string;
  /**
   * When its interest is due: the payment period's end moved onto a business day, or the contract's
   * interest payment day after it, or its stated payment date, or later by a payment delay.
   */
  payDate: string;
  /**
   * The end of the payment period its interest is paid with: its own end, or a later one when the rate
   * resets more often than interest is paid. PIK capitalizes on it.
   */
  paymentEnd: string;
  /** Payments a year at the period's frequency, for Actual/Actual ICMA. */
  perYear: number;
  /** The day count of the term the period is in. */
  dayCount: DayCount;
  /** Shorter or longer than a regular period of its frequency. */
  stub: boolean;
  /** A bond's coupon period: the regular coupon dates spanning it, for Actual/Actual ICMA on an odd period. */
  quasi?: string[];
}

export interface PeriodLayoutInput {
  startDate: string;
  maturityDate: string;
  frequency: Frequency;
  rollDay: number | null;
  businessDay: BusinessDay;
  stub: Stub;
  adjustAccrual: boolean;
  dayCount: DayCount;
  rateTerms: readonly RateTerm[];
  /** A bond's own coupon dates: its periods follow them. */
  couponSchedule?: CouponSchedule;
}

/**
 * The calendar period end on or before a day for a step in months: the last quarter end for quarterly,
 * the last June or December end for semi-annual.
 */
export function calendarEndOnOrBefore(day: string, step: number): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  let index = year * 12 + (month - 1);
  index -= ((index % 12) + 1) % step;
  for (let guard = 0; guard < 4; guard += 1) {
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
    if (end <= day) return end;
    index -= step;
  }
  return day;
}

/** One schedule's regular period ends after a start, up to an end, with their pay dates. */
function regularEnds(input: { start: string; end: string; frequency: Frequency; rollDay: number | null; stub: Stub; businessDay: BusinessDay; adjustAccrual: boolean; calendarEnds: boolean }): Map<string, string> {
  const step = FREQUENCY_MONTHS[input.frequency];
  const out = new Map<string, string>();
  if (!step || input.end <= input.start) return out;
  const anchored = !input.rollDay && input.calendarEnds;
  const periods = accrualPeriods({
    start: anchored ? calendarEndOnOrBefore(input.start, step) : input.start,
    maturity: input.end,
    frequency: input.frequency,
    stub: anchored ? 'SHORT_FINAL' : input.stub,
    rollDay: anchored ? 31 : input.rollDay,
    businessDay: input.businessDay,
    adjustAccrual: input.adjustAccrual,
  });
  for (const period of periods) if (period.end > input.start && period.end < input.end) out.set(period.end, period.payDate);
  return out;
}

/** The first day on or after a date that falls on a day of the month: the month's last day when it is shorter. */
export function dayOnOrAfter(date: string, dayOfMonth: number): string {
  let year = Number(date.slice(0, 4));
  let month = Number(date.slice(5, 7));
  for (let guard = 0; guard < 2; guard += 1) {
    const day = Math.min(dayOfMonth, daysInMonth(year, month));
    const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (candidate >= date) return candidate;
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return date;
}

const stepOf = (frequency: Frequency | null | undefined) => (frequency ? FREQUENCY_MONTHS[frequency] : null);

/** The interest periods from the start to maturity, and how they were laid out in words. */
export function interestPeriods(terms: PeriodLayoutInput, options: { calendarEnds: boolean }): { periods: InterestPeriod[]; basis: string } {
  const { startDate: start, maturityDate: maturity } = terms;
  if (!start || !maturity || maturity <= start) return { periods: [], basis: '' };
  if (terms.couponSchedule) return bondPeriods(terms, terms.couponSchedule);
  const schedule = (from: string, to: string, frequency: Frequency, rollDay: number | null) => regularEnds({
    start: from, end: to, frequency, rollDay, stub: terms.stub, businessDay: terms.businessDay, adjustAccrual: terms.adjustAccrual, calendarEnds: options.calendarEnds,
  });
  // A period is as long as the rate is set for: the reset frequency, else the payment frequency.
  const periodFrequency = (term: RateTerm) => term.leg.resetFrequency || term.leg.frequency || terms.frequency;
  const payFrequency = (term: RateTerm) => term.leg.frequency || terms.frequency;
  const facility = schedule(start, maturity, terms.frequency, terms.rollDay);
  const ends = new Map<string, string>();
  const rateTerms = terms.rateTerms.length ? terms.rateTerms : [];
  if (!rateTerms.length) for (const [day, pay] of facility) ends.set(day, pay);
  for (const term of rateTerms) {
    const own = term.leg.resetFrequency || term.leg.frequency || term.leg.rollDay;
    const regular = own ? schedule(term.from, term.to, periodFrequency(term), term.leg.rollDay ?? terms.rollDay) : facility;
    for (const [day, pay] of regular) if (day > term.from && day < term.to) ends.set(day, pay);
    for (const day of [term.from, term.to]) if (day > start && day < maturity && !ends.has(day)) ends.set(day, adjust(day, terms.businessDay));
  }
  // Where interest is paid less often than the rate resets, the payment period ends each reset period is paid at.
  const paymentEnds = new Map<RateTerm, string[]>();
  for (const term of rateTerms) {
    const reset = stepOf(periodFrequency(term));
    const pay = stepOf(payFrequency(term));
    if (!reset || (pay != null && pay <= reset)) continue;
    const payEnds = pay == null ? [] : [...schedule(term.from, term.to, payFrequency(term), term.leg.rollDay ?? terms.rollDay).keys()];
    paymentEnds.set(term, [...payEnds.filter((day) => day > term.from && day < term.to), term.to].sort());
  }
  const days = [start, ...[...ends.keys()].filter((day) => day > start && day < maturity).sort(), maturity];
  const periods: InterestPeriod[] = [];
  for (let index = 0; index < days.length - 1; index += 1) {
    const from = days[index];
    const to = days[index + 1];
    const term = rateTerms.find((item) => item.from <= from && from < item.to) || null;
    const frequency = term ? periodFrequency(term) : terms.frequency;
    const step = FREQUENCY_MONTHS[frequency];
    const grouped = term ? paymentEnds.get(term) : undefined;
    const paymentEnd = grouped ? (grouped.find((day) => day >= to) || to) : to;
    let payDate = ends.get(paymentEnd) || adjust(paymentEnd, terms.businessDay);
    if (term?.leg.paymentDate && paymentEnd === term.to && term.leg.paymentDate >= term.from) {
      // The contract states when its interest is paid.
      payDate = term.leg.paymentDate;
    } else if (term?.leg.interestPaymentDay) {
      payDate = adjust(dayOnOrAfter(paymentEnd, term.leg.interestPaymentDay), terms.businessDay);
    } else if (term?.leg.resetMethod === 'PAYMENT_DELAY' && term.leg.lookbackDays > 0) {
      payDate = term.leg.lookbackDayType === 'CALENDAR'
        ? addDays(payDate, term.leg.lookbackDays)
        : addOpenDays(payDate, term.leg.lookbackDays, indexConvention(term.leg.index)?.calendar || 'WEEKENDS');
    }
    const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
    periods.push({
      start: from, end: to, payDate, paymentEnd, perYear: step ? 12 / step : 1, dayCount: term?.leg.dayCount || terms.dayCount,
      stub: Boolean(step) && Math.abs(span - (step as number) * 30.4) > 4,
    });
  }
  const step = FREQUENCY_MONTHS[terms.frequency];
  const every = !step ? 'one period to maturity' : `${terms.frequency.toLowerCase().replace('_', '-')} periods`;
  const base = !step || terms.rollDay || !options.calendarEnds
    ? `Interest periods: ${every}${terms.rollDay ? ` on day ${terms.rollDay}` : ''}, cut at each contract's start and end; a contract's own reset frequency (else its payment frequency) or roll day applies within it.`
    : `Interest periods: ${every} ending on calendar period ends (no roll day on file), cut at each contract's start and end; a contract's own reset frequency (else its payment frequency) or roll day applies within it.`;
  const notes: string[] = [];
  if (paymentEnds.size) notes.push('Where a contract resets more often than it pays, each period has its own rate and the periods are paid together at the payment frequency; PIK capitalizes then.');
  if (rateTerms.some((term) => term.leg.interestPaymentDay)) notes.push('Interest is paid on the contract\'s interest payment day after each payment period ends.');
  if (rateTerms.some((term) => term.leg.paymentDate)) notes.push('A contract with an interest payment date on file pays its last period on that date.');
  return { periods, basis: [base, ...notes].join(' ') };
}

/**
 * A bond's interest periods: its coupon periods from the one the start falls in to maturity, each paid on
 * its coupon date moved onto a business day. A contract's start or end inside a coupon period cuts it
 * (a step-up), keeping the coupon period's quasi-coupon dates for each part.
 */
function bondPeriods(terms: PeriodLayoutInput, schedule: CouponSchedule): { periods: InterestPeriod[]; basis: string } {
  const { startDate: start, maturityDate: maturity } = terms;
  const step = FREQUENCY_MONTHS[schedule.frequency];
  const coupons = couponPeriods(schedule).filter((period) => period.end > start && period.start < maturity);
  const cuts = new Set<string>();
  for (const term of terms.rateTerms) for (const day of [term.from, term.to]) if (day > start && day < maturity) cuts.add(day);
  const periods: InterestPeriod[] = [];
  for (const coupon of coupons) {
    const end = coupon.end > maturity ? maturity : coupon.end;
    const payDate = adjust(end, terms.businessDay);
    // An adjusted accrual (a floating rate note) runs between coupon dates moved onto business days.
    const accrualStart = terms.adjustAccrual && coupon.start !== schedule.dates[0] ? adjust(coupon.start, terms.businessDay) : coupon.start;
    const accrualEnd = terms.adjustAccrual && end !== maturity ? adjust(end, terms.businessDay) : end;
    const days = [accrualStart, ...[...cuts].filter((day) => day > accrualStart && day < accrualEnd).sort(), accrualEnd];
    for (let index = 0; index < days.length - 1; index += 1) {
      const from = days[index];
      const to = days[index + 1];
      const at = from < start ? start : from;
      const term = terms.rateTerms.find((item) => item.from <= at && at < item.to) || null;
      periods.push({
        start: from, end: to, payDate, paymentEnd: accrualEnd, perYear: step ? 12 / step : 1, dayCount: term?.leg.dayCount || terms.dayCount,
        stub: coupon.odd || days.length > 2, quasi: coupon.quasi,
      });
    }
  }
  return { periods, basis: describeCoupons(schedule) };
}

export interface PrincipalDate {
  /** The day principal is due, unadjusted: the balance falls from it. */
  due: string;
  /** When it is paid: the due day moved onto a business day. */
  payDate: string;
}

/**
 * When scheduled principal (a share of the drawn amount) is due before maturity: each period end at the
 * principal frequency (else the payment frequency), moved to the principal payment day when one is set.
 * Maturity is left out: the rest is repaid then.
 */
export function principalDates(terms: PeriodLayoutInput & { principalFrequency?: Frequency | null; principalPaymentDay?: number | null }, options: { calendarEnds: boolean }): PrincipalDate[] {
  const { startDate: start, maturityDate: maturity } = terms;
  if (!start || !maturity || maturity <= start) return [];
  const frequency = terms.principalFrequency || terms.frequency;
  const ends = regularEnds({
    start, end: maturity, frequency, rollDay: terms.rollDay, stub: terms.stub, businessDay: terms.businessDay,
    adjustAccrual: terms.adjustAccrual, calendarEnds: options.calendarEnds,
  });
  const out: PrincipalDate[] = [];
  for (const [end, pay] of [...ends.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!terms.principalPaymentDay) { out.push({ due: end, payDate: pay }); continue; }
    const due = dayOnOrAfter(end, terms.principalPaymentDay);
    if (due < maturity) out.push({ due, payDate: adjust(due, terms.businessDay) });
  }
  return out;
}
