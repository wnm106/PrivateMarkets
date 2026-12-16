/** Formatting shared by the page and what it tells the assistant. Server-safe. */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtDay(day: string | null | undefined): string {
  if (!day) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m) return day;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

export function fmtCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

export function fmtPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)}%`;
}

export function fmtSigned(value: number): string {
  return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0';
}

/** "12 days", "1 day", "today". */
export function fmtDays(days: number | null | undefined): string {
  if (days == null) return '—';
  if (days <= 0) return 'today';
  return days === 1 ? '1 day' : `${fmtCount(days)} days`;
}

/** The day part of an ISO date or timestamp. */
export const dayOf = (value: string | null | undefined): string => String(value || '').slice(0, 10);

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const KIND_LABEL: Record<string, string> = { EMAIL: 'Email', MEETING: 'Meeting', CALL: 'Call', NOTE: 'Note', TASK: 'Task' };
export const STATUS_LABEL: Record<string, string> = { CURRENT: 'Current', DUE: 'Due soon', STALE: 'Stale', NEVER: 'Never contacted', UNSCORED: 'Not scored' };
export const PARTY_LABEL: Record<string, string> = { FROM: 'From', TO: 'To', CC: 'Cc', BCC: 'Bcc', ATTENDEE: 'Attendee', ORGANIZER: 'Organizer', TAGGED: 'Tagged' };

export const label = (code: string | null | undefined, fallback = '—') =>
  (code ? code.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : fallback);
