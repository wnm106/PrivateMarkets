/**
 * The date engine: accrual periods, business-day adjustment and day-count fractions.
 * Dates are ISO days (YYYY-MM-DD) in UTC. Every kernel shares these functions.
 */

export type DayCount =
  | 'ACT_360' | 'ACT_365F' | 'ACT_365L' | 'ACT_365_25'
  | 'ACT_ACT_ISDA' | 'ACT_ACT_ICMA' | 'ACT_ACT_AFB'
  | 'THIRTY_360' | 'THIRTY_E_360' | 'THIRTY_E_360_ISDA'
  | 'BUS_252';

export type Frequency = 'MONTHLY' | 'QUARTERLY' | 'SEMI_ANNUAL' | 'ANNUAL' | 'AT_MATURITY';

export type BusinessDay = 'FOLLOWING' | 'MODIFIED_FOLLOWING' | 'PRECEDING' | 'MODIFIED_PRECEDING' | 'UNADJUSTED';

export type Stub = 'NONE' | 'SHORT_INITIAL' | 'LONG_INITIAL' | 'SHORT_FINAL' | 'LONG_FINAL';

export const DAY_COUNTS: DayCount[] = [
  'ACT_360', 'ACT_365F', 'ACT_365L', 'ACT_365_25', 'ACT_ACT_ISDA', 'ACT_ACT_ICMA', 'ACT_ACT_AFB',
  'THIRTY_360', 'THIRTY_E_360', 'THIRTY_E_360_ISDA', 'BUS_252',
];
export const FREQUENCIES: Frequency[] = ['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL', 'AT_MATURITY'];
export const BUSINESS_DAYS: BusinessDay[] = ['FOLLOWING', 'MODIFIED_FOLLOWING', 'PRECEDING', 'MODIFIED_PRECEDING', 'UNADJUSTED'];
export const STUBS: Stub[] = ['NONE', 'SHORT_INITIAL', 'LONG_INITIAL', 'SHORT_FINAL', 'LONG_FINAL'];

/** Months between regular payment dates. At maturity has no regular step. */
export const FREQUENCY_MONTHS: Record<Frequency, number | null> = {
  MONTHLY: 1,
  QUARTERLY: 3,
  SEMI_ANNUAL: 6,
  ANNUAL: 12,
  AT_MATURITY: null,
};

const DAY_MS = 86_400_000;

function parts(iso: string): [number, number, number] {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return [year || 1970, month || 1, day || 1];
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Days since 1970-01-01. */
export function dayNumber(date: string): number {
  const [year, month, day] = parts(date);
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function fromDayNumber(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, count: number): string {
  return fromDayNumber(dayNumber(date) + count);
}

export function daysBetween(start: string, end: string): number {
  return dayNumber(end) - dayNumber(start);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * The same day count months later, on the roll day when given, held to the month's last day. With
 * endOfMonth, the month's last day (a bond's end-of-month rule, from a coupon on a month end).
 */
export function addMonths(date: string, count: number, rollDay?: number | null, endOfMonth = false): string {
  const [year, month, day] = parts(date);
  const index = year * 12 + (month - 1) + count;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  if (endOfMonth) return iso(nextYear, nextMonth, daysInMonth(nextYear, nextMonth));
  const target = rollDay && rollDay > 0 ? rollDay : day;
  return iso(nextYear, nextMonth, Math.min(target, daysInMonth(nextYear, nextMonth)));
}

export function monthEnd(date: string): string {
  const [year, month] = parts(date);
  return iso(year, month, daysInMonth(year, month));
}

export function monthKey(date: string): string {
  return date.slice(0, 7);
}

export function monthLabel(date: string): string {
  const [year, month] = parts(date);
  const name = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} ${String(year).slice(2)}`;
}

/** Weekends only. Holiday calendars are not loaded yet; the terms resolver says so. */
export function isBusinessDay(date: string): boolean {
  const weekday = new Date(dayNumber(date) * DAY_MS).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

/** Move a date onto a business day by the convention. */
export function adjust(date: string, convention: BusinessDay): string {
  if (convention === 'UNADJUSTED' || isBusinessDay(date)) return date;
  const step = (from: string, by: number) => {
    let cursor = from;
    for (let guard = 0; guard < 10 && !isBusinessDay(cursor); guard += 1) cursor = addDays(cursor, by);
    return cursor;
  };
  if (convention === 'FOLLOWING') return step(date, 1);
  if (convention === 'PRECEDING') return step(date, -1);
  if (convention === 'MODIFIED_FOLLOWING') {
    const next = step(date, 1);
    return monthKey(next) === monthKey(date) ? next : step(date, -1);
  }
  const previous = step(date, -1);
  return monthKey(previous) === monthKey(date) ? previous : step(date, 1);
}

/** The accrual period a slice sits in, for day counts that need it (Actual/Actual ICMA). */
export interface PeriodContext {
  periodStart: string;
  periodEnd: string;
  perYear: number;
  /**
   * The regular (notional) coupon dates that span the period, in order, for Actual/Actual ICMA on an
   * odd period: a short or long first coupon is measured against the regular periods it would have had,
   * each part over its own regular period. Absent, the period is taken as regular.
   */
  quasi?: readonly string[];
}

function thirty(start: string, end: string, rule: 'US' | 'E' | 'E_ISDA'): number {
  let [y1, m1, d1] = parts(start);
  let [y2, m2, d2] = parts(end);
  if (rule === 'US') {
    if (d1 === 31) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
  } else if (rule === 'E') {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    if (d1 === daysInMonth(y1, m1)) d1 = 30;
    if (d2 === daysInMonth(y2, m2) && m2 !== 2) d2 = 30;
  }
  return 360 * (y2 - y1) + 30 * (m2 - m1) + (d2 - d1);
}

function businessDaysBetween(start: string, end: string): number {
  let count = 0;
  for (let day = dayNumber(start); day < dayNumber(end); day += 1) {
    const weekday = new Date(day * DAY_MS).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  return count;
}

/** The year fraction from start (included) to end (excluded) under the day count. */
export function yearFraction(start: string, end: string, dayCount: DayCount, context?: PeriodContext): number {
  const days = daysBetween(start, end);
  if (days <= 0) return 0;
  switch (dayCount) {
    case 'ACT_360': return days / 360;
    case 'ACT_365F': return days / 365;
    case 'ACT_365_25': return days / 365.25;
    case 'ACT_365L': return days / (isLeapYear(parts(end)[0]) ? 366 : 365);
    case 'THIRTY_360': return thirty(start, end, 'US') / 360;
    case 'THIRTY_E_360': return thirty(start, end, 'E') / 360;
    case 'THIRTY_E_360_ISDA': return thirty(start, end, 'E_ISDA') / 360;
    case 'BUS_252': return businessDaysBetween(start, end) / 252;
    case 'ACT_ACT_ICMA': {
      if (!context || context.perYear <= 0) return days / 365;
      if (context.quasi && context.quasi.length >= 2) {
        // Each part of the span over the regular period it falls in.
        let total = 0;
        for (let index = 0; index < context.quasi.length - 1; index += 1) {
          const from = context.quasi[index];
          const to = context.quasi[index + 1];
          const length = daysBetween(from, to);
          const inside = daysBetween(start > from ? start : from, end < to ? end : to);
          if (length > 0 && inside > 0) total += inside / (length * context.perYear);
        }
        return total;
      }
      const periodDays = daysBetween(context.periodStart, context.periodEnd);
      return periodDays > 0 ? days / (periodDays * context.perYear) : 0;
    }
    case 'ACT_ACT_ISDA':
    case 'ACT_ACT_AFB':
    default: {
      // Split at each year end: days in a leap year count over 366.
      let total = 0;
      let cursor = start;
      while (cursor < end) {
        const year = parts(cursor)[0];
        const yearEnd = iso(year + 1, 1, 1);
        const stop = yearEnd < end ? yearEnd : end;
        total += daysBetween(cursor, stop) / (isLeapYear(year) ? 366 : 365);
        cursor = stop;
      }
      return total;
    }
  }
}

export interface AccrualPeriod {
  /** Accrual start, included. */
  start: string;
  /** Accrual end, excluded. */
  end: string;
  /** When the period's interest is paid: the end, moved onto a business day. */
  payDate: string;
  /** Shorter or longer than a regular period. */
  stub: boolean;
}

/**
 * Accrual periods from start to maturity. Regular dates step by the frequency from the start
 * (a final stub) or back from maturity (an initial stub). Accrual dates are adjusted when asked.
 */
export function accrualPeriods(input: {
  start: string;
  maturity: string;
  frequency: Frequency;
  stub?: Stub;
  rollDay?: number | null;
  businessDay?: BusinessDay;
  adjustAccrual?: boolean;
}): AccrualPeriod[] {
  const { start, maturity } = input;
  if (!start || !maturity || maturity <= start) return [];
  const step = FREQUENCY_MONTHS[input.frequency];
  const businessDay = input.businessDay ?? 'MODIFIED_FOLLOWING';
  const stub = input.stub ?? 'SHORT_FINAL';
  const dates: string[] = [start];
  if (step) {
    if (stub === 'SHORT_INITIAL' || stub === 'LONG_INITIAL') {
      const back: string[] = [];
      for (let k = 1; k < 2400; k += 1) {
        const date = addMonths(maturity, -k * step, input.rollDay);
        if (date <= start) break;
        back.unshift(date);
      }
      if (stub === 'LONG_INITIAL' && back.length > 0 && daysBetween(start, back[0]) < 28 * step) back.shift();
      dates.push(...back);
    } else {
      for (let k = 1; k < 2400; k += 1) {
        const date = addMonths(start, k * step, input.rollDay);
        if (date >= maturity) break;
        dates.push(date);
      }
      if (stub === 'LONG_FINAL' && dates.length > 1 && daysBetween(dates[dates.length - 1], maturity) < 28 * step) dates.pop();
    }
  }
  dates.push(maturity);
  const regularDays = step ? step * 30.4 : 0;
  const periods: AccrualPeriod[] = [];
  for (let index = 0; index < dates.length - 1; index += 1) {
    const rawStart = dates[index];
    const rawEnd = dates[index + 1];
    const periodStart = input.adjustAccrual && index > 0 ? adjust(rawStart, businessDay) : rawStart;
    const periodEnd = input.adjustAccrual && index < dates.length - 2 ? adjust(rawEnd, businessDay) : rawEnd;
    periods.push({
      start: periodStart,
      end: periodEnd,
      payDate: adjust(rawEnd, businessDay),
      stub: Boolean(step) && Math.abs(daysBetween(rawStart, rawEnd) - regularDays) > 4,
    });
  }
  return periods;
}

/**
 * First days of the months that start strictly inside a span. Accrual ends are excluded, so a
 * slice ending on the 1st covers every day of the month before it.
 */
export function monthStartsBetween(start: string, end: string): string[] {
  const out: string[] = [];
  let cursor = addDays(monthEnd(start), 1);
  while (cursor < end) {
    out.push(cursor);
    cursor = addDays(monthEnd(cursor), 1);
  }
  return out;
}
