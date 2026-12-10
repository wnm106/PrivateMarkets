/**
 * The prior-period adjustment schedule of a book: what has been booked against each month after
 * the fact, and what a closed month reads now against what it read when it was closed. Pure: built
 * from public.accounting_prior_period_adjustments and the months of public.accounting_periods
 * (supabase/migrations/20270110120000_accounting_prior_period_adjustments.sql).
 *
 * A prior-day adjustment is booked in the first open day and names the day it corrects. "After the
 * close" means it was recorded after the corrected month's close was certified, so it is not in the
 * figures certified then: as closed plus those adjustments is the month as known now.
 */
import { money } from './money';
import { monthLabel, PERIOD_STATUS_LABELS, type AccountingPeriods } from './period-close';

export interface PriorPeriodRead {
  schedule: Array<{ correctsMonth: string; bookedMonth: string; afterClose: boolean; entries: number; pnl: number; netAssets: number }>;
  entries: Array<{ entryId: string; bookedOn: string; corrects: string; description: string; status: string; recordedAt: string; afterClose: boolean; pnl: number; netAssets: number }>;
  entryCount: number;
}

export type AdjustmentTiming = 'AFTER_CLOSE' | 'BEFORE_CLOSE' | 'NOT_CLOSED';
export const ADJUSTMENT_TIMING_LABELS: Record<AdjustmentTiming, string> = { AFTER_CLOSE: 'After the close', BEFORE_CLOSE: 'Before the close', NOT_CLOSED: 'Month not closed' };

const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export function priorPeriodStory(read: PriorPeriodRead | null | undefined, periods: AccountingPeriods | null | undefined) {
  if (!read) return null;
  const period = new Map((periods?.periods || []).map((row) => [row.periodEnd, row]));
  const timing = (month: string, afterClose: boolean): AdjustmentTiming => (afterClose ? 'AFTER_CLOSE' : period.get(month)?.certification ? 'BEFORE_CLOSE' : 'NOT_CLOSED');

  const schedule = (read.schedule || []).map((row) => {
    const when = timing(row.correctsMonth, row.afterClose);
    return {
      correctsMonth: row.correctsMonth, corrects: monthLabel(row.correctsMonth), bookedMonth: row.bookedMonth, booked: monthLabel(row.bookedMonth),
      timing: when, timingLabel: ADJUSTMENT_TIMING_LABELS[when], entries: num(row.entries), pnl: money(num(row.pnl)), netAssets: money(num(row.netAssets)),
    };
  });

  const byMonth = new Map<string, typeof schedule>();
  for (const row of schedule) byMonth.set(row.correctsMonth, [...(byMonth.get(row.correctsMonth) || []), row]);
  const months = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, rows]) => {
    const closed = period.get(month) || null;
    const certified = closed?.certification?.figures?.pnl?.value;
    const asClosed = typeof certified === 'number' ? money(certified) : null;
    const sum = (when: AdjustmentTiming, key: 'pnl' | 'netAssets' | 'entries') => rows.filter((row) => row.timing === when).reduce((total, row) => total + row[key], 0);
    const after = money(sum('AFTER_CLOSE', 'pnl'));
    return {
      month, label: monthLabel(month),
      status: closed ? PERIOD_STATUS_LABELS[closed.status] : null,
      closedAt: closed?.certification?.knowledgeAt || null,
      /** The month's P&L certified at its close; null when the month is not closed (or closed before figures were kept). */
      pnlAsClosed: asClosed,
      /** Adjustments recorded after the close: what moved the month since it was reported. */
      adjustedAfterClose: after,
      entriesAfterClose: sum('AFTER_CLOSE', 'entries'),
      pnlAsKnownNow: asClosed == null ? null : money(asClosed + after),
      /** Adjustments recorded before the close (already in the certified figures), or against a month not closed. */
      adjustedBeforeClose: money(sum('BEFORE_CLOSE', 'pnl') + sum('NOT_CLOSED', 'pnl')),
      entriesBeforeClose: sum('BEFORE_CLOSE', 'entries') + sum('NOT_CLOSED', 'entries'),
      netAssetsMoved: money(rows.reduce((total, row) => total + row.netAssets, 0)),
      bookedIn: [...new Set(rows.map((row) => row.booked))],
    };
  });

  const entries = (read.entries || []).map((row) => {
    const month = `${row.corrects.slice(0, 7)}`;
    const end = [...period.keys()].find((key) => key.startsWith(month)) || '';
    const when = timing(end, row.afterClose);
    return { entryId: row.entryId, bookedOn: row.bookedOn, corrects: row.corrects, description: row.description || 'Prior-day adjustment', status: row.status === 'POSTED' ? 'Posted' : 'Computed', recordedAt: row.recordedAt, timing: when, timingLabel: ADJUSTMENT_TIMING_LABELS[when], pnl: money(num(row.pnl)), netAssets: money(num(row.netAssets)) };
  });

  const afterClose = schedule.filter((row) => row.timing === 'AFTER_CLOSE');
  return {
    totals: {
      entries: num(read.entryCount),
      monthsCorrected: months.length,
      closedMonthsRestated: months.filter((row) => row.entriesAfterClose > 0).length,
      pnlAfterClose: money(afterClose.reduce((total, row) => total + row.pnl, 0)),
      entriesAfterClose: afterClose.reduce((total, row) => total + row.entries, 0),
    },
    months,
    schedule,
    entries,
    entriesLeftOut: Math.max(0, num(read.entryCount) - entries.length),
  };
}

export type PriorPeriodStory = NonNullable<ReturnType<typeof priorPeriodStory>>;
