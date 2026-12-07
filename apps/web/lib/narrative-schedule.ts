/**
 * When a scheduled narrative runs, and the As Of date it is written for. Pure, so the Narrative tab,
 * the worker and the tests share it. A schedule is stored as a cron (ops.job_schedules); the tab
 * offers a few plain choices and turns each into one.
 */

/** today: the day the job runs. month_end and quarter_end: the last that has ended that day. */
export type ScheduledAsOf = 'today' | 'month_end' | 'quarter_end';

export const AS_OF_LABEL: Record<ScheduledAsOf, string> = {
  today: 'The day it runs',
  month_end: 'Last month end',
  quarter_end: 'Last quarter end',
};

/**
 * The As Of date a scheduled run is written for. "quarter_end" and "month_end" are the last that has
 * ended on that day, so a quarterly review is not written for a quarter still in progress. A
 * YYYY-MM-DD date is used as given; anything else is the day it runs.
 */
export function scheduledAsOf(rule: unknown, now: Date = new Date()): string {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const text = typeof rule === 'string' ? rule.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (text === 'month_end') return iso(new Date(Date.UTC(y, m, 0)));
  if (text === 'quarter_end') return iso(new Date(Date.UTC(y, m - (m % 3), 0)));
  return iso(now);
}

export type Frequency = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'quarterly';

export const FREQUENCY_LABEL: Record<Frequency, string> = {
  daily: 'Every day',
  weekdays: 'Every weekday',
  weekly: 'Every week',
  monthly: 'Every month',
  quarterly: 'Every quarter',
};

/** The As Of date that fits each frequency, offered first. */
export const DEFAULT_AS_OF: Record<Frequency, ScheduledAsOf> = {
  daily: 'today',
  weekdays: 'today',
  weekly: 'today',
  monthly: 'month_end',
  quarterly: 'quarter_end',
};

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface ScheduleChoice {
  frequency: Frequency;
  /** 0 to 23, in the schedule's time zone. */
  hour: number;
  /** 0 (Sunday) to 6, for weekly. */
  weekday?: number;
  /** 1 to 28, for monthly and quarterly: the day of the month it runs. */
  day?: number;
}

const clamp = (n: unknown, lo: number, hi: number, fallback: number) => {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
};

/** The cron for a choice: minute hour day-of-month month day-of-week. */
export function cronFor(choice: ScheduleChoice): string {
  const hour = clamp(choice.hour, 0, 23, 7);
  const day = clamp(choice.day, 1, 28, 5);
  switch (choice.frequency) {
    case 'daily': return `0 ${hour} * * *`;
    case 'weekdays': return `0 ${hour} * * 1-5`;
    case 'weekly': return `0 ${hour} * * ${clamp(choice.weekday, 0, 6, 1)}`;
    case 'monthly': return `0 ${hour} ${day} * *`;
    case 'quarterly': return `0 ${hour} ${day} 1,4,7,10 *`;
  }
}

/** A cron this tab made, read back as a choice; null for one made elsewhere (the Jobs page). */
export function choiceOf(cron: string): ScheduleChoice | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] !== '0' || !/^\d{1,2}$/.test(parts[1])) return null;
  const hour = Number(parts[1]);
  const [, , dom, month, dow] = parts;
  if (dom === '*' && month === '*' && dow === '*') return { frequency: 'daily', hour };
  if (dom === '*' && month === '*' && dow === '1-5') return { frequency: 'weekdays', hour };
  if (dom === '*' && month === '*' && /^[0-6]$/.test(dow)) return { frequency: 'weekly', hour, weekday: Number(dow) };
  if (/^\d{1,2}$/.test(dom) && dow === '*' && month === '*') return { frequency: 'monthly', hour, day: Number(dom) };
  if (/^\d{1,2}$/.test(dom) && dow === '*' && month === '1,4,7,10') return { frequency: 'quarterly', hour, day: Number(dom) };
  return null;
}

const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** "Every quarter on the 5th at 07:00 America/New_York, as of the last quarter end". */
export function describeSchedule(cron: string, timezone: string, asOf: string): string {
  const choice = choiceOf(cron);
  const asOfText = AS_OF_LABEL[asOf as ScheduledAsOf]?.toLowerCase() ?? asOf;
  const as = asOf === 'today' ? 'as of the day it runs' : `as of the ${asOfText.replace(/^last /, 'last ')}`;
  if (!choice) return `On the cron ${cron} (${timezone}), ${as}`;
  const at = `at ${hourText(choice.hour)} ${timezone}`;
  switch (choice.frequency) {
    case 'daily': return `Every day ${at}, ${as}`;
    case 'weekdays': return `Every weekday ${at}, ${as}`;
    case 'weekly': return `Every ${WEEKDAYS[choice.weekday ?? 1]} ${at}, ${as}`;
    case 'monthly': return `Every month on the ${ordinal(choice.day ?? 1)} ${at}, ${as}`;
    case 'quarterly': return `Every quarter (Jan, Apr, Jul, Oct) on the ${ordinal(choice.day ?? 1)} ${at}, ${as}`;
  }
}
