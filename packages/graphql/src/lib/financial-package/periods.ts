/**
 * What a column heading says about the figures under it: the date they end on,
 * how many months they cover, and whether they are actual, budget or forecast,
 * or a change between two other columns.
 *
 * Headings are read the way finance packages write them: "Q3 2026", "3Q26",
 * "Q3'26", "Three months ended September 30, 2026", "Sep 30, 2026", "9/30/2026",
 * "YTD 2026", "Nine months ended", "LTM Q3 2026", "TTM", "FY 2025", "FY 2026E",
 * "Q4 2026F", "Budget", "Underwritten", "Fav / (unfav)", "Change", "% chg". Words around the
 * table ("Three months ended September 30") fill in what the heading leaves out.
 *
 * Pure.
 */

import { findDate } from '../import-intake/interpret';

export type PeriodMeasure = 'QUARTER' | 'POINT' | 'YTD' | 'LTM' | 'YEAR' | 'MONTH' | 'UNKNOWN';
/** UNDERWRITTEN is our own case for the borrower, from the underwriting model, not the borrower's plan. */
export type PeriodBasis = 'ACTUAL' | 'BUDGET' | 'FORECAST' | 'UNDERWRITTEN';

export interface ColumnPeriod {
  label: string;
  /** The last day the figures cover, or the date of a balance. Null when the heading gives none. */
  end: string | null;
  months: number | null;
  measure: PeriodMeasure;
  basis: PeriodBasis;
  /** A change, a variance or a growth rate between two other columns. */
  change: boolean;
}

export interface PeriodOptions {
  /** Month the fiscal year ends, 1 to 12. December when not given. */
  fiscalYearEndMonth?: number;
}

const WORD_MONTHS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, six: 6, nine: 9, twelve: 12 };
const MONTH_NUMBER: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function monthEnd(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function fullYear(text: string): number {
  const value = Number(text);
  return text.length <= 2 ? 2000 + value : value;
}

/** The last day of fiscal quarter n of a fiscal year. */
export function fiscalQuarterEnd(quarter: number, fiscalYear: number, fiscalYearEndMonth = 12): string {
  // Quarter 4 ends in the fiscal year-end month; each earlier quarter three months before.
  const monthsBefore = (4 - quarter) * 3;
  let month = fiscalYearEndMonth - monthsBefore;
  let year = fiscalYear;
  while (month <= 0) {
    month += 12;
    year -= 1;
  }
  return monthEnd(year, month);
}

const CHANGE = /\b(fav|unfav|variance|var\.?|change|chg|growth|vs\.?|versus|y\/y|yoy|q\/q|qoq|diff(erence)?|inc(rease)?\s*\/?\s*\(?dec(rease)?\)?|better|worse)\b|^%$|^%\s|\s%$|\bpct\b/i;
const BUDGET = /\b(budget|bud|plan|planned|target)\b/i;
const FORECAST = /\b(forecast|fcst|fc|projected|projection|outlook|estimate|est|reforecast|rf)\b|\b(19|20)\d{2}\s?[fe]\b|\bq[1-4]\s*['’]?\s*\d{2,4}\s?[fe]\b|\b[1-4]q\s*['’]?\d{2,4}\s?[fe]\b|\bfy\s*['’]?\d{2,4}\s?[fe]\b/i;
const ACTUAL = /\b(actual|act|reported)\b/i;
const UNDERWRITTEN = /\b(underwrit(ten|ing)|uw|ic case|lender case|base case)\b/i;
const LTM = /\b(ltm|ttm|l12m|last\s+twelve\s+months|trailing\s+twelve\s+months|trailing\s+four\s+quarters|four\s+(fiscal\s+)?quarters|test\s+period)\b/i;
const YTD = /\b(ytd|year\s+to\s+date|fytd)\b/i;
const QUARTER_FORM = /\bq([1-4])\s*['’]?\s*(?:fy\s*)?(\d{4}|\d{2})[ef]?\b|\b([1-4])q\s*['’]?\s*(\d{4}|\d{2})[ef]?\b|\b(\d{4})\s*q([1-4])\b/i;
/** "Third quarter 2026", "second quarter of fiscal 2025". */
const ORDINAL_QUARTER = /\b(first|second|third|fourth|1st|2nd|3rd|4th)\s+(?:fiscal\s+)?quarter\s+(?:of\s+)?(?:fiscal\s+|fy\s*)?(\d{4})\b/i;
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4 };
const FISCAL_YEAR =/\bfy\s*['’]?(\d{4}|\d{2})[ef]?\b|\bfiscal(?:\s+year)?\s+(\d{4})[ef]?\b/i;
const MONTHS_ENDED = /\b(one|two|three|four|six|nine|twelve|\d{1,2})\s+months?\s+(ended|ending|to)\b/i;
const QUARTER_ENDED = /\b(quarter|three\s+months)\s+(ended|ending)\b/i;
const YEAR_ENDED = /\b(year|fiscal\s+year|twelve\s+months)\s+(ended|ending)\b/i;
const HALF = /\b(h([12])|([12])h|first\s+half|second\s+half)\b/i;
const MONTH_YEAR = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:[\s\-'’]+(\d{4})|\s?[\-'’]\s?(\d{2}))\b/i;
const EXPLICIT_DATE = /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\b[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}[\s-][a-z]{3,9}[\s-]\d{2,4}\b/i;
const MONTH_DAY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})\b(?!,?\s*\d{4})/i;
const BARE_YEAR = /^\s*((19|20)\d{2})\s*[a-z]?\s*$/i;

function monthsFromWords(text: string): number | null {
  const match = text.match(MONTHS_ENDED);
  if (!match) return null;
  return WORD_MONTHS[match[1].toLowerCase()] ?? Number(match[1]);
}

/** The month and day a context line names without a year, such as "Three months ended September 30". */
function contextMonthDay(context: string): { month: number; day: number } | null {
  const match = context.match(MONTH_DAY);
  if (!match) return null;
  const month = MONTH_NUMBER[match[1].toLowerCase().replace(/\.$/, '')];
  return month ? { month, day: Number(match[2]) } : null;
}

/** What a column heading says, with the words around the table to fill in what it leaves out. */
export function readColumnPeriod(label: string, context: string[] = [], options: PeriodOptions = {}): ColumnPeriod {
  const fye = options.fiscalYearEndMonth || 12;
  // A two-digit year ("9/30/26") is read as this century, so the date readers see "9/30/2026".
  const text = label.replace(/\s+/g, ' ').trim().replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2})\b/g, (_, month, day, year) => `${month}/${day}/20${year}`);
  const around = context.join(' · ');
  const period: ColumnPeriod = { label: text, end: null, months: null, measure: 'UNKNOWN', basis: 'ACTUAL', change: false };
  if (!text) return period;

  period.change = CHANGE.test(text);
  if (UNDERWRITTEN.test(text)) period.basis = 'UNDERWRITTEN';
  else if (BUDGET.test(text)) period.basis = 'BUDGET';
  else if (FORECAST.test(text)) period.basis = 'FORECAST';
  else if (!ACTUAL.test(text) && /\b(forecast|outlook|projected)\b/i.test(around) && /\b(19|20)\d{2}\s?f\b|\bf\b/i.test(text)) period.basis = 'FORECAST';

  const ordinal = text.match(ORDINAL_QUARTER);
  const quarter = text.match(QUARTER_FORM) || (ordinal ? (['', String(ORDINALS[ordinal[1].toLowerCase()]), ordinal[2]] as unknown as RegExpMatchArray) : null);
  const fiscal = text.match(FISCAL_YEAR);
  // A year alone ("YTD 2026") is not a date: findDate would read it as the year end.
  const dated = EXPLICIT_DATE.test(text) ? findDate(text) : null;
  const ltm = LTM.test(text);
  const ytd = YTD.test(text);
  const spanMonths = monthsFromWords(text) ?? monthsFromWords(around);

  if (quarter) {
    const number = Number(quarter[1] || quarter[3] || quarter[6]);
    const year = fullYear(quarter[2] || quarter[4] || quarter[5]);
    period.end = fiscalQuarterEnd(number, year, fye);
  } else if (dated && !BARE_YEAR.test(text) && !/^\s*(fy|fiscal)/i.test(text)) {
    period.end = dated;
  } else if (MONTH_YEAR.test(text)) {
    const match = text.match(MONTH_YEAR)!;
    period.end = monthEnd(fullYear(match[2] || match[3]), MONTH_NUMBER[match[1].toLowerCase()] || 12);
  }

  if (ltm) {
    period.measure = 'LTM';
    period.months = 12;
    if (!period.end) {
      const fromContext = EXPLICIT_DATE.test(around) ? findDate(around) : null;
      if (fromContext) period.end = fromContext;
    }
    return period;
  }
  if (ytd) {
    period.measure = 'YTD';
    period.months = spanMonths && spanMonths < 12 ? spanMonths : null;
    if (!period.end) {
      const year = text.match(/(19|20)\d{2}/);
      const monthDay = contextMonthDay(around);
      if (year && monthDay) period.end = `${year[0]}-${String(monthDay.month).padStart(2, '0')}-${String(monthDay.day).padStart(2, '0')}`;
    }
    if (period.end && !period.months) {
      const endMonth = Number(period.end.slice(5, 7));
      period.months = ((endMonth - fye + 11) % 12) + 1;
    }
    return period;
  }
  if (quarter) {
    period.measure = 'QUARTER';
    period.months = 3;
    return period;
  }
  const half = text.match(HALF);
  if (half && !period.end) {
    const second = /2|second/i.test(half[0]);
    const year = text.match(/(19|20)\d{2}/);
    if (year) period.end = fiscalQuarterEnd(second ? 4 : 2, Number(year[0]), fye);
    period.measure = 'YTD';
    period.months = second ? 12 : 6;
    if (second) period.measure = 'YEAR';
    return period;
  }
  if (fiscal || BARE_YEAR.test(text) || /\b(19|20)\d{2}\s?[ef]\b/i.test(text)) {
    const year = fiscal ? fullYear(fiscal[1] || fiscal[2]) : Number((text.match(/(19|20)\d{2}/) || ['0'])[0]);
    // A bare year under "Three months ended September 30" is that quarter, not the year.
    const monthDay = contextMonthDay(around);
    if (!fiscal && monthDay && spanMonths && spanMonths < 12) {
      period.end = `${year}-${String(monthDay.month).padStart(2, '0')}-${String(monthDay.day).padStart(2, '0')}`;
      period.months = spanMonths;
      period.measure = spanMonths === 3 ? 'QUARTER' : 'YTD';
      return period;
    }
    if (!fiscal && monthDay && !spanMonths && /\b(as (of|at)|at)\b/i.test(around)) {
      period.end = `${year}-${String(monthDay.month).padStart(2, '0')}-${String(monthDay.day).padStart(2, '0')}`;
      period.measure = 'POINT';
      return period;
    }
    if (year) period.end = monthEnd(year, fye);
    period.measure = 'YEAR';
    period.months = 12;
    return period;
  }
  if (period.end) {
    const months = monthsFromWords(text) ?? (QUARTER_ENDED.test(text) ? 3 : YEAR_ENDED.test(text) ? 12 : null);
    const contextMonths = months ?? (QUARTER_ENDED.test(around) ? 3 : YEAR_ENDED.test(around) ? 12 : spanMonths);
    if (contextMonths) {
      period.months = contextMonths;
      period.measure = contextMonths === 3 ? 'QUARTER' : contextMonths === 12 ? 'YEAR' : contextMonths === 1 ? 'MONTH' : 'YTD';
    } else if (MONTH_YEAR.test(text) && !/\d{1,2},?\s+\d{4}/.test(text) && !/\d\/\d/.test(text)) {
      period.months = 1;
      period.measure = 'MONTH';
    } else {
      period.measure = 'POINT';
    }
  }
  return period;
}

/** Whether a period ends on the last day of a quarter. */
export function isQuarterEnd(iso: string): boolean {
  const month = Number(iso.slice(5, 7));
  const year = Number(iso.slice(0, 4));
  return month % 3 === 0 && iso === monthEnd(year, month);
}

/** The quarter end a date falls in or on: 2026-09-28 is 2026-09-30. */
export function quarterEndOf(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  return monthEnd(year, Math.ceil(month / 3) * 3);
}

/** The quarter end n quarters before (negative) or after a quarter end. */
export function shiftQuarter(iso: string, count: number): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const index = year * 12 + (month - 1) + count * 3;
  return monthEnd(Math.floor(index / 12), (index % 12) + 1);
}
