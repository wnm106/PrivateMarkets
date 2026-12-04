/**
 * Locked days and prior-day adjustments. A locked day's journals never change.
 * When a recompute gives a locked day different figures, the difference is
 * booked in the first open day as a prior-day adjustment naming the day it
 * belongs to. Pure.
 */

import { cents, money } from './money';
import type { JournalEntry, JournalLine } from './types';

/** A line already posted (in a locked day), as the store reads it back. */
export interface PostedLine {
  accountingDate: string;
  adjustsDate: string | null;
  account: string;
  role: string;
  positionId: string | null;
  cause: string;
  amount: number;
}

export function nextDay(date: string): string {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

export function dayBefore(date: string): string {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** The day a line counts for: the day it adjusts, or its own. As Of and a period read lines by it. */
export function belongsTo(line: { accountingDate: string; adjustsDate: string | null }): string {
  return line.adjustsDate || line.accountingDate;
}

const keyOf = (day: string, line: { account: string; positionId: string | null; cause: string }) =>
  `${day}|${line.account}|${line.positionId || ''}|${line.cause}`;

export interface LockSplit {
  /** Computed entries in open days: these replace the open days' journals. */
  open: JournalEntry[];
  /** Differences for locked days, booked on the first open day. */
  adjustments: JournalEntry[];
}

/**
 * Split a run's entries at the last locked day. `posted` holds every line in
 * locked days, adjustments included.
 */
export function splitAtLock(
  computed: readonly JournalEntry[],
  posted: readonly PostedLine[],
  lockedThrough: string | null,
  bookId: string,
  basis: string,
): LockSplit {
  if (!lockedThrough) return { open: [...computed], adjustments: [] };
  const firstOpen = nextDay(lockedThrough);
  const open = computed.filter((entry) => entry.accountingDate > lockedThrough);

  const want = new Map<string, { line: Pick<JournalLine, 'account' | 'role' | 'positionId' | 'cause'>; cents: number; day: string }>();
  const add = (day: string, line: Pick<JournalLine, 'account' | 'role' | 'positionId' | 'cause'>, amount: number) => {
    const key = keyOf(day, line);
    const held = want.get(key) || { line, cents: 0, day };
    held.cents += amount;
    want.set(key, held);
  };
  for (const entry of computed) {
    if (entry.accountingDate > lockedThrough) continue;
    for (const line of entry.lines) add(entry.accountingDate, line, cents(line.amount));
  }
  for (const line of posted) {
    const day = belongsTo(line);
    if (day > lockedThrough) continue;
    add(day, line, -cents(line.amount));
  }

  const byDay = new Map<string, JournalLine[]>();
  for (const { line, cents: diff, day } of want.values()) {
    if (diff === 0) continue;
    const lines = byDay.get(day) || [];
    lines.push({ account: line.account, role: line.role, positionId: line.positionId, lotId: null, cause: line.cause, amount: money(diff / 100) });
    byDay.set(day, lines);
  }
  const adjustments: JournalEntry[] = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, lines]) => ({
      key: `adjusts:${day}`,
      bookId,
      basis,
      accountingDate: firstOpen,
      adjustsDate: day,
      kind: 'PRIOR_DAY',
      eventId: null,
      description: `Prior-day adjustment for ${day}`,
      lines: lines.sort((a, b) => a.account.localeCompare(b.account) || (a.positionId || '').localeCompare(b.positionId || '')),
    }));
  return { open, adjustments };
}
