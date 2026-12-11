import { describe, expect, it } from 'vitest';
import { facilityGlobal, globalReadDays, type FacilityGlobalInput } from './facility-global';

const base = (over: Partial<FacilityGlobalInput> = {}): FacilityGlobalInput => ({
  facility: 'Bluewater Marine loan',
  securityId: 'sec-1',
  from: '2026-09-01',
  to: '2026-11-30',
  holders: [
    { book: 'Fund I', bookId: 'b1', position: 'Bluewater', positionId: 'p1', par: 40_000_000, unfunded: 2_000_000 },
    { book: 'Fund II', bookId: 'b2', position: 'Bluewater', positionId: 'p2', par: 20_000_000, unfunded: null },
  ],
  contract: { id: 'c1', name: 'Cash pay 13%', amount: 90_000_000 },
  onFile: {
    outstanding: { value: 100_000_000, from: '2026-01-01' },
    commitment: { value: 120_000_000, from: '2026-01-01' },
    role: { value: 'LENDER_AND_AGENT', from: '2026-01-01' },
    history: [
      { date: '2026-09-01', outstanding: 100_000_000, commitment: 120_000_000 },
      { date: '2026-11-30', outstanding: 100_000_000, commitment: 120_000_000 },
    ],
  },
  parMoves: [],
  ...over,
});

describe('facilityGlobal', () => {
  it('splits a 60/40 facility into our books and the share held outside', () => {
    const global = facilityGlobal(base());
    expect(global.source).toBe('ON_FILE');
    expect(global.measures).toMatchObject({ outstanding: 100_000_000, commitment: 120_000_000, undrawn: 20_000_000, ourPar: 60_000_000, outside: 40_000_000, ourSharePct: 60, outsideSharePct: 40, ourCommitment: 62_000_000 });
    expect(global.holders.map((row) => [row.book, row.sharePct, row.shareOfOursPct])).toEqual([['Fund I', 40, 66.67], ['Fund II', 20, 33.33]]);
    expect(global.outside).toMatchObject({ label: 'Other lenders (we are agent)', par: 40_000_000, sharePct: 40 });
    expect(global.role).toMatchObject({ code: 'LENDER_AND_AGENT', label: 'Lender and administrative agent' });
    expect(global.checks.every((check) => check.ok)).toBe(true);
    expect(global.issues).toEqual([]);
  });

  it('flags ours above the whole, and a contract Amount standing in for the outstanding', () => {
    const over = facilityGlobal(base({ onFile: { outstanding: { value: 50_000_000, from: '2026-01-01' }, commitment: null, role: null, history: [] } }));
    expect(over.checks.find((check) => check.key === 'oursWithinGlobal')?.ok).toBe(false);
    expect(over.issues.map((issue) => issue.key)).toContain('global:oursWithinGlobal');

    const fallback = facilityGlobal(base({ onFile: { outstanding: null, commitment: null, role: null, history: [] } }));
    expect(fallback.source).toBe('CONTRACT');
    expect(fallback.measures.outstanding).toBe(90_000_000);
    expect(fallback.issues.map((issue) => issue.key)).toEqual(['global:contract']);

    const none = facilityGlobal(base({ contract: null, onFile: { outstanding: null, commitment: null, role: null, history: [] } }));
    expect(none.source).toBe('NONE');
    expect(none.measures.ourSharePct).toBeNull();
    expect(none.issues.map((issue) => issue.key)).toEqual(['global:none']);
  });

  it('works our share back by day: a pro-rata paydown leaves the share where it was', () => {
    const global = facilityGlobal(base({
      holders: [{ book: 'Fund I', bookId: 'b1', position: 'Bluewater', positionId: 'p1', par: 54_000_000, unfunded: null }],
      onFile: {
        outstanding: { value: 90_000_000, from: '2026-10-15' },
        commitment: null,
        role: null,
        history: [
          { date: '2026-09-01', outstanding: 100_000_000, commitment: null },
          { date: '2026-09-30', outstanding: 100_000_000, commitment: null },
          { date: '2026-10-15', outstanding: 90_000_000, commitment: null },
          { date: '2026-10-31', outstanding: 90_000_000, commitment: null },
          { date: '2026-11-30', outstanding: 90_000_000, commitment: null },
        ],
      },
      parMoves: [{ date: '2026-10-15', face: -6_000_000, what: 'Paydown' }],
    }));
    const on = (date: string) => global.series.find((point) => point.date === date)!;
    expect(on('2026-09-30')).toMatchObject({ global: 100_000_000, ours: 60_000_000, sharePct: 60 });
    expect(on('2026-10-15')).toMatchObject({ global: 90_000_000, ours: 54_000_000, sharePct: 60, outside: 36_000_000 });
    expect(on('2026-10-15').what).toContain('Global down 10,000,000.00');
    expect(global.shareRange).toEqual({ low: 60, high: 60 });
  });
});

describe('globalReadDays', () => {
  it('reads the period ends, each month end inside and each day our face moved', () => {
    expect(globalReadDays('2026-09-01', '2026-11-30', ['2026-10-15', '2026-08-01'])).toEqual(['2026-09-01', '2026-09-30', '2026-10-15', '2026-10-31', '2026-11-30']);
  });
});
