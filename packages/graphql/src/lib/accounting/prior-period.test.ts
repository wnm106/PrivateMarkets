import { describe, expect, it } from 'vitest';
import { priorPeriodStory, type PriorPeriodRead } from './prior-period';
import type { AccountingPeriods } from './period-close';

const cert = (pnl: number) => ({ id: 'c', version: 1, knowledgeAt: '2026-10-04T15:00:00Z', certifiedAt: '2026-10-04T15:00:00Z', certifiedByName: 'Bea', figures: { pnl: { label: 'P&L for the month', value: pnl } } });
const periods: AccountingPeriods = {
  startsOn: '2026-08-01', approvalRequired: false, periodsLeftOut: 0,
  periods: [
    { periodEnd: '2026-10-31', status: 'OPEN', locked: false, history: [], certification: null },
    { periodEnd: '2026-09-30', status: 'CLOSED', locked: true, history: [], certification: cert(400) },
    { periodEnd: '2026-08-31', status: 'CLOSED', locked: true, history: [], certification: cert(250) },
  ],
};
const read: PriorPeriodRead = {
  entryCount: 4,
  schedule: [
    { correctsMonth: '2026-10-31', bookedMonth: '2026-11-30', afterClose: false, entries: 1, pnl: 5, netAssets: 5 },
    { correctsMonth: '2026-09-30', bookedMonth: '2026-11-30', afterClose: true, entries: 1, pnl: -30.5, netAssets: -30.5 },
    { correctsMonth: '2026-09-30', bookedMonth: '2026-10-31', afterClose: true, entries: 1, pnl: 12, netAssets: 12 },
    { correctsMonth: '2026-08-31', bookedMonth: '2026-09-30', afterClose: false, entries: 1, pnl: 7, netAssets: 7 },
  ],
  entries: [{ entryId: 'e1', bookedOn: '2026-11-03', corrects: '2026-09-28', description: '', status: 'COMPUTED', recordedAt: '2026-11-03T09:00:00Z', afterClose: true, pnl: -30.5, netAssets: -30.5 }],
};

describe('priorPeriodStory', () => {
  it('is null with nothing read', () => {
    expect(priorPeriodStory(null, periods)).toBeNull();
  });

  it('restates a closed month by what was recorded after its close', () => {
    const story = priorPeriodStory(read, periods)!;
    const sep = story.months.find((row) => row.month === '2026-09-30')!;
    expect(sep).toMatchObject({ label: 'September 2026', status: 'Closed', pnlAsClosed: 400, adjustedAfterClose: -18.5, entriesAfterClose: 2, pnlAsKnownNow: 381.5, bookedIn: ['November 2026', 'October 2026'] });
    expect(story.totals).toEqual({ entries: 4, monthsCorrected: 3, closedMonthsRestated: 1, pnlAfterClose: -18.5, entriesAfterClose: 2 });
  });

  it('keeps an adjustment recorded before the close out of the restatement', () => {
    const aug = priorPeriodStory(read, periods)!.months.find((row) => row.month === '2026-08-31')!;
    expect(aug).toMatchObject({ pnlAsClosed: 250, adjustedAfterClose: 0, pnlAsKnownNow: 250, adjustedBeforeClose: 7 });
    expect(priorPeriodStory(read, periods)!.schedule.find((row) => row.correctsMonth === '2026-08-31')!.timingLabel).toBe('Before the close');
  });

  it('says a corrected month is not closed, and gives it no restated figure', () => {
    const story = priorPeriodStory(read, periods)!;
    expect(story.months[0]).toMatchObject({ month: '2026-10-31', status: 'Open', pnlAsClosed: null, pnlAsKnownNow: null, adjustedBeforeClose: 5 });
    expect(story.schedule[0].timingLabel).toBe('Month not closed');
  });

  it('lists the entries and counts those left out', () => {
    const story = priorPeriodStory(read, periods)!;
    expect(story.entries[0]).toMatchObject({ description: 'Prior-day adjustment', status: 'Computed', timingLabel: 'After the close', pnl: -30.5 });
    expect(story.entriesLeftOut).toBe(3);
  });
});
