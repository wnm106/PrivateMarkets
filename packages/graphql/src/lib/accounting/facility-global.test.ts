import { describe, expect, it } from 'vitest';
import { facilityGlobal, globalReadDays, parFromGlobalToHeld, type FacilityGlobalInput, type HolderParRoll } from './facility-global';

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
  it('reads the day before the period, its ends, each month end inside and each day our face moved', () => {
    expect(globalReadDays('2026-09-01', '2026-11-30', ['2026-10-15', '2026-08-01'])).toEqual(['2026-08-31', '2026-09-01', '2026-09-30', '2026-10-15', '2026-10-31', '2026-11-30']);
  });
});

describe('parFromGlobalToHeld', () => {
  const holder = (over: Partial<HolderParRoll>): HolderParRoll => ({ book: 'Fund I', bookId: 'b1', position: 'Bluewater', positionId: 'p1', opening: 0, broughtIn: 0, purchases: 0, pik: 0, paydowns: 0, other: 0, closing: 0, ...over });
  const paydownGlobal = () => facilityGlobal(base({
    holders: [
      { book: 'Fund I', bookId: 'b1', position: 'Bluewater', positionId: 'p1', par: 36_000_000, unfunded: null },
      { book: 'Fund II', bookId: 'b2', position: 'Bluewater', positionId: 'p2', par: 18_000_000, unfunded: null },
    ],
    onFile: {
      outstanding: { value: 90_000_000, from: '2026-10-15' },
      commitment: null,
      role: null,
      history: [
        { date: '2026-08-31', outstanding: 100_000_000, commitment: null },
        { date: '2026-09-01', outstanding: 100_000_000, commitment: null },
        { date: '2026-11-30', outstanding: 90_000_000, commitment: null },
      ],
    },
  }));

  it('rolls the global outstanding, ours, each book and the share held outside, each on its own', () => {
    const roll = parFromGlobalToHeld(paydownGlobal(), [
      holder({ opening: 40_000_000, paydowns: -4_000_000, closing: 36_000_000 }),
      holder({ book: 'Fund II', bookId: 'b2', positionId: 'p2', opening: 20_000_000, paydowns: -2_000_000, closing: 18_000_000 }),
    ]);
    expect(roll.columns.map((col) => col.key)).toEqual(['global', 'ours', 'holder:b1:p1', 'holder:b2:p2', 'outside']);
    const row = (key: string) => roll.rows.find((item) => item.key === key)!.values;
    expect(row('opening')).toMatchObject({ global: 100_000_000, ours: 60_000_000, 'holder:b1:p1': 40_000_000, outside: 40_000_000 });
    expect(row('paydowns')).toMatchObject({ ours: -6_000_000, 'holder:b2:p2': -2_000_000 });
    // The global fell 10m; ours fell 6m of it, so the other lenders' share fell 4m.
    expect(row('globalChange')).toMatchObject({ global: -10_000_000, outside: -4_000_000 });
    expect(row('closing')).toMatchObject({ global: 90_000_000, ours: 54_000_000, outside: 36_000_000 });
    expect(roll.holds).toBe(true);
    expect(row('shareOpening')).toMatchObject({ ours: 60, outside: 40, global: 100 });
    expect(row('shareClosing')).toMatchObject({ ours: 60, 'holder:b1:p1': 40 });
  });

  it('names the one book in the Ours column, and rolls only our side when no global is on file', () => {
    const none = facilityGlobal(base({ contract: null, onFile: { outstanding: null, commitment: null, role: null, history: [] } }));
    const roll = parFromGlobalToHeld(none, [holder({ opening: 10, purchases: 5, closing: 15 })]);
    expect(roll.columns.map((col) => col.label)).toEqual(['Ours · Fund I']);
    expect(roll.rows.map((item) => item.key)).toEqual(['opening', 'purchases', 'pik', 'paydowns', 'closing', 'check']);
    expect(roll.rows.find((item) => item.key === 'closing')!.values).toMatchObject({ ours: 15 });
    expect(roll.openingKnown).toBe(false);
    expect(roll.holds).toBe(true);
  });

  it('flags a holder whose movements do not explain its par', () => {
    const roll = parFromGlobalToHeld(paydownGlobal(), [holder({ opening: 60_000_000, paydowns: -5_000_000, closing: 54_000_000 })]);
    expect(roll.holds).toBe(false);
    expect(roll.rows.find((item) => item.key === 'check')!.values.ours).toBe(-1_000_000);
  });
});
