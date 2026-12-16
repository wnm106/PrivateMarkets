import { describe, expect, it } from 'vitest';
import { xirr } from './calc-engine';
import { accountLeg, groupBook, pool, positionLeg, standardWindows, windowStart, type BookAccount, type BookPosition } from './performance';
import { resolveWindows } from './performance-store';

describe('pool', () => {
  it('matches the formula for one position over its life', () => {
    const flows = [{ date: '2024-01-01', amount: -100 }, { date: '2024-07-01', amount: 5 }, { date: '2025-01-01', amount: 5 }];
    const m = pool([positionLeg(flows, { start: null, end: '2025-12-31' }, null, 104)]);
    expect(m.paidIn).toBe(100);
    expect(m.distributed).toBe(10);
    expect(m.closing).toBe(104);
    expect(m.moic).toBeCloseTo(1.14, 10);
    expect(m.dpi).toBeCloseTo(0.1, 10);
    expect(m.rvpi).toBeCloseTo(1.04, 10);
    expect(m.gain).toBe(14);
    expect(m.irr).toBe(xirr(['2024-01-01', '2024-07-01', '2025-01-01', '2025-12-31'], [-100, 5, 5, 104]));
  });

  it('opens a window with the market value on the start day and leaves out flows on that day', () => {
    const flows = [{ date: '2024-01-01', amount: -100 }, { date: '2024-12-31', amount: 7 }, { date: '2025-06-30', amount: 4 }];
    const leg = positionLeg(flows, { start: '2024-12-31', end: '2025-12-31' }, 101, 102);
    expect(leg.open).toEqual({ date: '2024-12-31', value: 101 });
    expect(leg.flows).toEqual([{ date: '2025-06-30', amount: 4 }]);
    const m = pool([leg]);
    expect(m.paidIn).toBe(101);
    expect(m.moic).toBeCloseTo(106 / 101, 10);
  });

  it('pools legs rather than averaging their returns', () => {
    const a = positionLeg([{ date: '2024-01-01', amount: -100 }], { start: null, end: '2025-01-01' }, null, 120);
    const b = positionLeg([{ date: '2024-01-01', amount: -300 }], { start: null, end: '2025-01-01' }, null, 300);
    const m = pool([a, b]);
    expect(m.moic).toBeCloseTo(420 / 400, 10);
    expect(m.legs).toBe(2);
  });

  it('gives no figures for an empty pool', () => {
    expect(pool([]).moic).toBeNull();
    expect(pool([{ flows: [] }]).legs).toBe(0);
  });
});

describe('accountLeg', () => {
  const statements = [
    { periodEnd: '2024-06-30', contributions: 10, distributions: 0, closing: 10.2 },
    { periodEnd: '2024-09-30', contributions: 5, distributions: 1, closing: 14.6 },
    { periodEnd: '2024-12-31', contributions: 0, distributions: 2, closing: 13.1 },
  ];
  it('dates contributions and distributions at the period end and closes on the last statement', () => {
    const leg = accountLeg(statements, { start: null, end: '2025-01-15' });
    expect(leg.open).toBeNull();
    expect(leg.close).toEqual({ date: '2024-12-31', value: 13.1 });
    const m = pool([leg]);
    expect(m.paidIn).toBe(15);
    expect(m.distributed).toBe(3);
    expect(m.moic).toBeCloseTo(16.1 / 15, 10);
  });
  it('opens a window with the closing balance of the last statement before it', () => {
    const leg = accountLeg(statements, { start: '2024-09-30', end: '2025-01-15' });
    expect(leg.open).toEqual({ date: '2024-09-30', value: 14.6 });
    expect(leg.flows).toEqual([{ date: '2024-12-31', amount: 2 }]);
  });
  it('has nothing to measure when no statement falls inside the window', () => {
    expect(accountLeg(statements, { start: '2024-12-31', end: '2025-02-01' })).toEqual({ flows: [] });
  });
  it('opens with the earliest statement\'s opening balance when the history before it is not on file', () => {
    // One statement on file, mid-life: counting only its contributions as paid in would read the whole NAV as gain.
    const only = [{ recordId: 's9', periodEnd: '2026-09-30', opening: 25.9, contributions: 2.5, distributions: 0.8, closing: 28.3, contributedItd: 30 }];
    const leg = accountLeg(only, { start: null, end: '2026-12-15' });
    expect(leg.open).toEqual({ date: '2026-06-30', value: 25.9, recordId: 's9' });
    const m = pool([leg]);
    expect(m.paidIn).toBeCloseTo(28.4, 10);
    expect(m.moic).toBeCloseTo(29.1 / 28.4, 10);
    expect(m.irr).not.toBeNull();
    // A window that starts inside the statement's quarter opens on its own start.
    expect(accountLeg(only, { start: '2026-07-31', end: '2026-12-15' }).open?.date).toBe('2026-07-31');
  });
  it('keeps the earliest statement\'s zero opening: the account starts there', () => {
    const leg = accountLeg([{ periodEnd: '2024-06-30', opening: 0, contributions: 10, distributions: 0, closing: 10.2 }], { start: null, end: '2025-01-15' });
    expect(leg.open).toBeNull();
  });
  it('uses the prior statement, not an opening balance, once an earlier statement is on file', () => {
    const two = [{ periodEnd: '2026-06-30', opening: 20, contributions: 5, distributions: 0, closing: 25.9 }, { periodEnd: '2026-09-30', opening: 25.9, contributions: 2.5, distributions: 0, closing: 28.3 }];
    expect(accountLeg(two, { start: '2026-06-30', end: '2026-12-15' }).open).toEqual({ date: '2026-06-30', value: 25.9 });
    expect(accountLeg(two, { start: null, end: '2026-12-15' }).open).toEqual({ date: '2026-03-31', value: 20 });
  });
});

describe('windows', () => {
  it('starts each window on the day before the period, as the formula does', () => {
    expect(windowStart('YTD', '2026-11-27')).toBe('2025-12-31');
    expect(windowStart('QTD', '2026-11-27')).toBe('2026-09-30');
    expect(windowStart('MTD', '2026-11-27')).toBe('2026-10-31');
    expect(windowStart('LTM', '2026-11-27')).toBe('2025-11-27');
    expect(standardWindows('2026-11-27').map((w) => w.key)).toEqual(['ITD', 'LTM', 'YTD', 'QTD']);
  });
  it('never lets a window end after the As Of date', () => {
    const [w] = resolveWindows([{ key: 'X', startDate: '2025-01-01', endDate: '2027-01-01' }], '2026-11-27');
    expect(w.end).toBe('2026-11-27');
    expect(w.start).toBe('2025-01-01');
  });
});

describe('groupBook', () => {
  const positions: BookPosition[] = [
    { id: 'p1', fundId: 'f1', dealId: 'd1', sector: 'Healthcare', flows: [{ date: '2024-01-01', amount: -100 }], values: { '2025-12-31': 110 } },
    { id: 'p2', fundId: 'f2', dealId: 'd1', sector: 'Healthcare', flows: [{ date: '2024-01-01', amount: -50 }], values: { '2025-12-31': 60 } },
    { id: 'p3', fundId: 'f2', dealId: null, sector: null, flows: [{ date: '2024-01-01', amount: -10 }], values: { '2025-12-31': 9 } },
  ];
  const accounts: BookAccount[] = [
    { id: 'i1|f1', investorId: 'i1', fundId: 'f1', statements: [{ periodEnd: '2024-03-31', contributions: 20, distributions: 0, closing: 21 }] },
  ];
  const window = { key: 'ITD', label: 'Inception to date', start: null, end: '2025-12-31' };
  const familyOf = (id: string) => (id === 'f1' || id === 'f2' ? 'fam' : id);

  it('pools a deal across funds and splits it by fund', () => {
    const { groups } = groupBook({ positions, accounts, familyOf, window });
    const deal = groups.find((g) => g.dimension === 'DEAL' && g.key === 'd1')!;
    expect(deal.gross!.moic).toBeCloseTo(170 / 150, 10);
    expect(groups.filter((g) => g.dimension === 'DEAL_FUND').map((g) => g.key).sort()).toEqual(['d1|f1', 'd1|f2']);
  });

  it('pools a tranche across the funds that hold it, under its deal', () => {
    const onTranches = positions.map((p) => (p.dealId ? { ...p, trancheId: p.id === 'p1' ? 't1' : 't2' } : p));
    const extra: BookPosition = { id: 'p4', fundId: 'f1', dealId: 'd1', trancheId: 't2', sector: 'Healthcare', flows: [{ date: '2024-01-01', amount: -50 }], values: { '2025-12-31': 40 } };
    const { groups } = groupBook({ positions: [...onTranches, extra], accounts, familyOf, window });
    const t2 = groups.find((g) => g.dimension === 'TRANCHE' && g.key === 't2')!;
    expect(t2.parentKey).toBe('DEAL|d1');
    expect(t2.positionIds.sort()).toEqual(['p2', 'p4']);
    expect(t2.gross!.moic).toBeCloseTo(100 / 100, 10);
    const shares = groups.filter((g) => g.dimension === 'TRANCHE_FUND').map((g) => `${g.key}>${g.parentKey}`).sort();
    expect(shares).toEqual(['t1|f1>TRANCHE|t1', 't2|f1>TRANCHE|t2', 't2|f2>TRANCHE|t2']);
  });

  it('splits each sector into its deals and their tranches', () => {
    const mixed: BookPosition[] = [
      { ...positions[0], trancheId: 't1' },
      { ...positions[1], trancheId: 't2', sector: 'Software' },
      positions[2],
    ];
    const { groups } = groupBook({ positions: mixed, accounts, familyOf, window });
    const deals = groups.filter((g) => g.dimension === 'SECTOR_DEAL').map((g) => `${g.key}>${g.parentKey}:${g.positionIds.join(',')}`).sort();
    expect(deals).toEqual(['Healthcare|d1>SECTOR|Healthcare:p1', 'Software|d1>SECTOR|Software:p2']);
    const tranches = groups.filter((g) => g.dimension === 'SECTOR_TRANCHE').map((g) => `${g.key}>${g.parentKey}`).sort();
    expect(tranches).toEqual(['Healthcare|t1>SECTOR_DEAL|Healthcare|d1', 'Software|t2>SECTOR_DEAL|Software|d1']);
    expect(groups.find((g) => g.dimension === 'SECTOR_DEAL' && g.key === 'Healthcare|d1')!.gross!.moic).toBeCloseTo(110 / 100, 10);
    expect(groups.find((g) => g.dimension === 'SECTOR_DEAL' && g.key === 'Healthcare|d1')!.entityId).toBe('d1');
  });

  it('rolls vehicles into their family, gross and net', () => {
    const { groups } = groupBook({ positions, accounts, familyOf, window });
    const family = groups.find((g) => g.dimension === 'FAMILY')!;
    expect(family.positionIds.sort()).toEqual(['p1', 'p2', 'p3']);
    expect(family.net!.moic).toBeCloseTo(21 / 20, 10);
    expect(groups.find((g) => g.dimension === 'SECTOR' && g.key === 'Unclassified')!.positionIds).toEqual(['p3']);
  });

  it('measures gross to the last statement when net stops before the window end', () => {
    const withMarks = positions.map((p) => ({ ...p, values: { ...p.values, '2024-03-31': p.id === 'p1' ? 103 : p.id === 'p2' ? 51 : 10 } }));
    const { groups, total } = groupBook({ positions: withMarks, accounts, familyOf, window });
    const f1 = groups.find((g) => g.dimension === 'FUND' && g.key === 'f1')!;
    expect(f1.netEndDate).toBe('2024-03-31');
    expect(f1.grossAtNetEnd!.closing).toBe(103);
    expect(f1.grossAtNetEnd!.irr).toBe(xirr(['2024-01-01', '2024-03-31'], [-100, 103]));
    expect(f1.gross!.closing).toBe(110);
    // No accounts, no net date.
    const f2 = groups.find((g) => g.dimension === 'FUND' && g.key === 'f2')!;
    expect(f2.netEndDate).toBeNull();
    expect(f2.grossAtNetEnd).toBeNull();
    expect(total.netEndDate).toBe('2024-03-31');
    expect(total.grossAtNetEnd!.closing).toBe(164);
  });

  it('leaves gross at the statement date unmeasured when a value on that day was not read', () => {
    const { groups } = groupBook({ positions, accounts, familyOf, window });
    const f1 = groups.find((g) => g.dimension === 'FUND' && g.key === 'f1')!;
    expect(f1.netEndDate).toBe('2024-03-31');
    expect(f1.grossAtNetEnd).toBeNull();
  });

  it('has no net date when net runs to the window end', () => {
    const atEnd: BookAccount[] = [{ ...accounts[0], statements: [...accounts[0].statements, { periodEnd: '2025-12-31', contributions: 0, distributions: 0, closing: 22 }] }];
    const { groups } = groupBook({ positions, accounts: atEnd, familyOf, window });
    const f1 = groups.find((g) => g.dimension === 'FUND' && g.key === 'f1')!;
    expect(f1.netEndDate).toBeNull();
    expect(f1.grossAtNetEnd).toBeNull();
  });

  it('applies include and exclude filters, and leaves net out under a deal or sector filter', () => {
    const bySector = groupBook({ positions, accounts, familyOf, window, filter: { excludeSectors: ['Healthcare'] } });
    expect(bySector.total.positionIds).toEqual(['p3']);
    expect(bySector.total.net).toBeNull();
    const byFund = groupBook({ positions, accounts, familyOf, window, filter: { includeFundIds: ['f1'] } });
    expect(byFund.total.positionIds).toEqual(['p1']);
    expect(byFund.total.net!.legs).toBe(1);
    const byDeal = groupBook({ positions, accounts, familyOf, window, filter: { includeDealIds: ['d1'], excludeFundIds: ['f2'] } });
    expect(byDeal.total.positionIds).toEqual(['p1']);
  });
});

describe('the cash flows behind a return', () => {
  const positions: BookPosition[] = [
    { id: 'p1', fundId: 'f1', dealId: 'd1', sector: null, flows: [{ date: '2024-01-01', amount: -100, recordId: 'c1' }, { date: '2024-07-01', amount: 5, recordId: 'c2' }], values: { '2024-06-30': 101, '2025-12-31': 110 } },
    { id: 'p2', fundId: 'f1', dealId: 'd1', sector: null, flows: [{ date: '2024-03-01', amount: -50, recordId: 'c3' }], values: { '2024-06-30': 52, '2025-12-31': 60 } },
    // A value with nothing put in is not measured, so it lists no flows.
    { id: 'p3', fundId: 'f1', dealId: 'd1', sector: null, flows: [], values: { '2025-12-31': 5000 } },
  ];
  const accounts: BookAccount[] = [
    { id: 'i1|f1', investorId: 'i1', fundId: 'f1', statements: [
      { recordId: 's1', periodEnd: '2024-03-31', contributions: 20, distributions: 0, closing: 21 },
      { recordId: 's2', periodEnd: '2024-09-30', contributions: 5, distributions: 2, closing: 26 },
    ] },
  ];

  for (const start of [null, '2024-06-30']) {
    it(`are the whole list its IRR solves, ${start ? 'over a window' : 'since inception'}`, () => {
      const { total, legs } = groupBook({ positions, accounts, familyOf: (id) => id, window: { key: 'W', label: 'W', start, end: '2025-12-31' } });
      for (const [basis, metrics] of [['GROSS', total.gross!], ['NET', total.net!]] as const) {
        const flows = legs.filter((leg) => leg.basis === basis).flatMap((leg) => leg.flows).sort((a, b) => a.date.localeCompare(b.date));
        expect(flows[0].amount).toBeLessThan(0);
        expect(xirr(flows.map((f) => f.date), flows.map((f) => f.amount))).toBeCloseTo(metrics.irr!, 8);
        expect(flows.reduce((sum, f) => sum + f.amount, 0)).toBeCloseTo(metrics.gain, 8);
      }
    });
  }

  it('name the record each amount is read from', () => {
    const { legs } = groupBook({ positions, accounts, familyOf: (id) => id, window: { key: 'ITD', label: 'ITD', start: null, end: '2025-12-31' } });
    expect(legs.map((leg) => leg.id).sort()).toEqual(['i1|f1', 'p1', 'p2']);
    expect(legs.find((leg) => leg.id === 'p1')!.flows.map((f) => [f.kind, f.recordId])).toEqual([['FLOW', 'c1'], ['FLOW', 'c2'], ['CLOSING', null]]);
    expect(legs.find((leg) => leg.id === 'i1|f1')!.flows.map((f) => [f.amount, f.recordId])).toEqual([[-20, 's1'], [-5, 's2'], [2, 's2'], [26, 's2']]);
  });
});

describe('legs with nothing put in', () => {
  it('leaves out a value with no money in, and counts it', () => {
    const funded = positionLeg([{ date: '2024-01-01', amount: -100 }], { start: null, end: '2025-01-01' }, null, 110);
    const free = positionLeg([], { start: null, end: '2025-01-01' }, null, 5000);
    const m = pool([funded, free]);
    expect(m.moic).toBeCloseTo(1.1, 10);
    expect(m.legs).toBe(1);
    expect(m.excluded).toBe(1);
  });
  it('keeps a windowed leg that opened with a value', () => {
    const leg = positionLeg([], { start: '2024-12-31', end: '2025-06-30' }, 100, 103);
    expect(pool([leg]).moic).toBeCloseTo(1.03, 10);
  });
});
