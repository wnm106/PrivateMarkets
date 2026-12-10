import { describe, expect, it } from 'vitest';
import { allocatePeriod, daysInclusive, share, timeWeightedCapital, type FundClassTerms, type FundInterest } from './allocate';

describe('share', () => {
  it('adds to the amount exactly, with odd cents to the largest remainders', () => {
    const out = share(100, [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }, { id: 'c', weight: 1 }]);
    expect([...out.values()].reduce((sum, value) => sum + Math.round(value * 100), 0)).toBe(10_000);
    expect([...out.entries()]).toEqual([['a', 33.34], ['b', 33.33], ['c', 33.33]]);
  });
  it('shares a loss the same way and gives nothing to a zero weight', () => {
    const out = share(-0.05, [{ id: 'a', weight: 2 }, { id: 'b', weight: 1 }, { id: 'c', weight: 0 }]);
    expect([...out.entries()]).toEqual([['a', -0.03], ['b', -0.02], ['c', 0]]);
    expect([...share(10, []).values()]).toEqual([]);
    expect([...share(10, [{ id: 'a', weight: 0 }]).values()]).toEqual([0]);
  });
});

describe('timeWeightedCapital', () => {
  it('weights each contribution and distribution for the days it was in', () => {
    expect(daysInclusive('2026-01-01', '2026-01-31')).toBe(31);
    // 100 all month, 310 more from the 22nd (10 days): 100 + 310 * 10/31 = 200.
    expect(timeWeightedCapital(100, [{ date: '2026-01-22', amount: 310 }], '2026-01-01', '2026-01-31')).toBeCloseTo(200, 9);
    expect(timeWeightedCapital(100, [{ date: '2026-02-01', amount: 999 }], '2026-01-01', '2026-01-31')).toBe(100);
  });
});

describe('allocatePeriod', () => {
  const classes: FundClassTerms[] = [
    { id: 'A', name: 'Class A', key: 'COMMITMENT', feeRate: 0.02, feeBase: 'COMMITMENT', investments: null },
    { id: 'GP', name: 'GP commitment', key: 'COMMITMENT', feeRate: null, feeBase: 'COMMITMENT', investments: null },
    { id: 'T', name: 'Co-invest tracking', key: 'COMMITMENT', feeRate: null, feeBase: 'COMMITMENT', investments: ['DEAL-9'] },
  ];
  const interests: FundInterest[] = [
    { id: 'i1', owner: 'Onshore feeder', classId: 'A', commitment: 60_000_000, openingCapital: 30_000_000 },
    { id: 'i2', owner: 'Offshore feeder', classId: 'A', commitment: 30_000_000, openingCapital: 15_000_000, excused: ['DEAL-7'] },
    { id: 'i3', owner: 'Seed investor', classId: 'A', commitment: 9_000_000, openingCapital: 4_500_000, feeRate: 0.01 },
    { id: 'i4', owner: 'General partner', classId: 'GP', commitment: 1_000_000, openingCapital: 500_000 },
    { id: 'i5', owner: 'Co-investor', classId: 'T', commitment: 5_000_000, openingCapital: 5_000_000 },
  ];
  const out = allocatePeriod({
    from: '2026-01-01', to: '2026-03-31', entityKey: 'COMMITMENT', classes, interests,
    items: [
      { cause: 'INTEREST_INCOME', amount: 1_000_000.01 },
      { cause: 'UNREALIZED', amount: -250_000, investmentId: 'DEAL-7' },
      { cause: 'REALIZED_GAIN', amount: 300_000, investmentId: 'DEAL-9' },
    ],
  });
  const line = (id: string, cause: string) => out.interests.find((row) => row.interestId === id)!.lines.find((row) => row.cause === cause)?.amount;

  it('charges the fee only to those who bear it, at their own rate', () => {
    // 90 days of a 365-day year.
    expect(line('i1', 'MANAGEMENT_FEE')).toBe(-295_890.41);
    expect(line('i3', 'MANAGEMENT_FEE')).toBe(-22_191.78);
    expect(line('i4', 'MANAGEMENT_FEE')).toBeUndefined();
    expect(line('i5', 'MANAGEMENT_FEE')).toBeUndefined();
    expect(out.fees.map((row) => row.interestId)).toEqual(['i1', 'i2', 'i3']);
  });

  it('shares each class of income to the cent among those who take part', () => {
    expect(out.exact).toBe(true);
    expect(out.problems).toEqual([]);
    // Fund-wide income: the tracking class takes none of it.
    expect(line('i5', 'INTEREST_INCOME')).toBeUndefined();
    expect(['i1', 'i2', 'i3', 'i4'].reduce((sum, id) => sum + Math.round(line(id, 'INTEREST_INCOME')! * 100), 0)).toBe(100_000_001);
    // DEAL-7: the excused feeder is left out, and the others take its share.
    expect(line('i2', 'UNREALIZED')).toBeUndefined();
    expect(line('i1', 'UNREALIZED')).toBe(-214_285.71);
    // DEAL-9: the tracking class takes part beside the main classes.
    expect(line('i5', 'REALIZED_GAIN')).toBe(14_285.71);
    expect(out.proof.map((row) => [row.cause, row.amount, row.allocated])).toEqual([['INTEREST_INCOME', 1_000_000.01, 1_000_000.01], ['UNREALIZED', -250_000, -250_000], ['REALIZED_GAIN', 300_000, 300_000]]);
    expect(out.totals.toOwners).toBe(Math.round((out.totals.allocated - out.totals.fees) * 100) / 100);
  });

  it('names what nobody takes part in and an interest in a class the fund lacks', () => {
    const bad = allocatePeriod({ from: '2026-01-01', to: '2026-01-31', entityKey: 'CAPITAL', classes: [classes[2]], interests: [interests[4], { ...interests[0], classId: 'ZZ' }], items: [{ cause: 'INTEREST_INCOME', amount: 10 }] });
    expect(bad.exact).toBe(false);
    expect(bad.problems).toHaveLength(2);
  });

  it('shares by capital weighted for the days it was in', () => {
    const cap = allocatePeriod({
      from: '2026-01-01', to: '2026-01-31', entityKey: 'CAPITAL', classes: [classes[1]],
      interests: [{ id: 'x', owner: 'X', classId: 'GP', commitment: 0, openingCapital: 100 }, { id: 'y', owner: 'Y', classId: 'GP', commitment: 0, openingCapital: 0, capitalFlows: [{ date: '2026-01-22', amount: 310 }] }],
      items: [{ cause: 'INTEREST_INCOME', amount: 200 }],
    });
    expect(cap.interests.map((row) => row.total)).toEqual([100, 100]);
  });
});
