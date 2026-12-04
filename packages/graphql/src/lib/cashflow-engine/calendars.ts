/**
 * Holiday calendars for the rate indexes: the days an index publishes, which a lookback counts back over
 * and a compounded rate weights by. Built from each calendar's rules, so no year needs loading:
 * - US_GOVT: U.S. Government Securities Business Days (SIFMA's recommended full closes), for SOFR.
 * - UK: England and Wales bank holidays, for SONIA.
 * - TARGET: the euro area's TARGET2 closing days, for ESTR and EURIBOR.
 * - WEEKENDS: every weekday counts, for an index whose calendar is not built yet.
 * One-off closures (a coronation, a state funeral, a moved May holiday) are not in the rules.
 */

import { addDays, dayNumber } from './dates';

export type CalendarCode = 'US_GOVT' | 'UK' | 'TARGET' | 'WEEKENDS';

export const CALENDAR_LABELS: Record<CalendarCode, string> = {
  US_GOVT: 'U.S. Government Securities Business Days',
  UK: 'London banking days',
  TARGET: 'TARGET2 days',
  WEEKENDS: 'weekdays (no holiday calendar)',
};

const pad = (value: number) => String(value).padStart(2, '0');
const iso = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;
const weekday = (date: string) => new Date(dayNumber(date) * 86_400_000).getUTCDay();

/** Easter Sunday in the Gregorian calendar (the anonymous algorithm). */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

/** The nth weekday (0 Sunday to 6 Saturday) of a month; n of -1 is the last. */
function nthWeekday(year: number, month: number, day: number, n: number): string {
  if (n > 0) {
    const first = iso(year, month, 1);
    const offset = (day - weekday(first) + 7) % 7;
    return addDays(first, offset + (n - 1) * 7);
  }
  const last = addDays(iso(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1), -1);
  return addDays(last, -((weekday(last) - day + 7) % 7));
}

/** A fixed holiday moved off a weekend: Saturday to Friday, Sunday to Monday. */
const nearestWeekday = (date: string) => (weekday(date) === 6 ? addDays(date, -1) : weekday(date) === 0 ? addDays(date, 1) : date);

function usGovt(year: number): string[] {
  const newYear = iso(year, 1, 1);
  return [
    // A New Year's Day on Saturday is not observed on the Friday before.
    weekday(newYear) === 0 ? addDays(newYear, 1) : newYear,
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    addDays(easter(year), -2),
    nthWeekday(year, 5, 1, -1),
    ...(year >= 2022 ? [nearestWeekday(iso(year, 6, 19))] : []),
    nearestWeekday(iso(year, 7, 4)),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 10, 1, 2),
    nearestWeekday(iso(year, 11, 11)),
    nthWeekday(year, 11, 4, 4),
    nearestWeekday(iso(year, 12, 25)),
  ];
}

function uk(year: number): string[] {
  const newYear = iso(year, 1, 1);
  const christmas = iso(year, 12, 25);
  // Christmas and Boxing Day falling on a weekend move to the next weekdays, in turn.
  const christmasDay = weekday(christmas);
  const christmasOff = christmasDay === 6 ? [iso(year, 12, 27), iso(year, 12, 28)]
    : christmasDay === 0 ? [iso(year, 12, 26), iso(year, 12, 27)]
      : christmasDay === 5 ? [christmas, iso(year, 12, 28)]
        : [christmas, iso(year, 12, 26)];
  return [
    weekday(newYear) === 6 ? addDays(newYear, 2) : weekday(newYear) === 0 ? addDays(newYear, 1) : newYear,
    addDays(easter(year), -2),
    addDays(easter(year), 1),
    nthWeekday(year, 5, 1, 1),
    nthWeekday(year, 5, 1, -1),
    nthWeekday(year, 8, 1, -1),
    ...christmasOff,
  ];
}

function target(year: number): string[] {
  return [iso(year, 1, 1), addDays(easter(year), -2), addDays(easter(year), 1), iso(year, 5, 1), iso(year, 12, 25), iso(year, 12, 26)];
}

const cache = new Map<string, Set<string>>();

function holidays(calendar: CalendarCode, year: number): Set<string> {
  const key = `${calendar}:${year}`;
  let held = cache.get(key);
  if (!held) {
    held = new Set(calendar === 'US_GOVT' ? usGovt(year) : calendar === 'UK' ? uk(year) : calendar === 'TARGET' ? target(year) : []);
    cache.set(key, held);
  }
  return held;
}

/** A day the calendar is open: a weekday that is not one of its holidays. */
export function isOpen(date: string, calendar: CalendarCode): boolean {
  const day = weekday(date);
  if (day === 0 || day === 6) return false;
  return !holidays(calendar, Number(date.slice(0, 4))).has(date);
}

/** The open day on or before a date. */
export function openOnOrBefore(date: string, calendar: CalendarCode): string {
  let cursor = date;
  for (let guard = 0; guard < 15 && !isOpen(cursor, calendar); guard += 1) cursor = addDays(cursor, -1);
  return cursor;
}

/** Count open days back (negative) or forward from a date, as a lookback or a payment delay counts them. */
export function addOpenDays(date: string, count: number, calendar: CalendarCode): string {
  let cursor = date;
  let left = Math.abs(count);
  const step = count < 0 ? -1 : 1;
  for (let guard = 0; left > 0 && guard < 10_000; guard += 1) {
    cursor = addDays(cursor, step);
    if (isOpen(cursor, calendar)) left -= 1;
  }
  return cursor;
}
