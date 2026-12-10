import { describe, expect, it } from 'vitest';
import { carryAccrual, preferredPosition, runWaterfall, standardTiers } from './waterfall';

const terms = { carryRate: 0.2, preferredRate: 0.08, compounding: 'SIMPLE' as const, catchUpShare: 1 };

describe('runWaterfall', () => {
  it('pays capital, the preferred return, a full catch-up and the split', () => {
    const run = runWaterfall(1500, { capital: 1000, preferred: 80, carryRate: 0.2 }, standardTiers(terms));
    expect(run.tiers.map((tier) => Math.round(tier.total * 100) / 100)).toEqual([1000, 80, 20, 400]);
    // After a full catch-up the receiver holds 20% of all profit.
    expect(run.gp).toBeCloseTo(100, 6);
    expect(run.lp).toBeCloseTo(1400, 6);
    expect(run.left).toBe(0);
  });
  it('stops in the tier the amount runs out in', () => {
    const run = runWaterfall(1050, { capital: 1000, preferred: 80, carryRate: 0.2 }, standardTiers(terms));
    expect(run.tiers.map((tier) => tier.total)).toEqual([1000, 50, 0, 0]);
    expect(run.gp).toBe(0);
  });
  it('runs a partial catch-up and no catch-up', () => {
    const half = runWaterfall(2000, { capital: 1000, preferred: 80, carryRate: 0.2 }, standardTiers({ ...terms, catchUpShare: 0.5 }));
    // X with 0.5 X = 0.2 (80 + X): X = 53.33.
    expect(half.tiers[2].total).toBeCloseTo(53.3333, 3);
    expect(half.gp).toBeCloseTo(0.2 * 1000, 6);
    const none = runWaterfall(2000, { capital: 1000, preferred: 80, carryRate: 0.2 }, standardTiers({ ...terms, catchUpShare: 0 }));
    expect(none.tiers[2].total).toBe(0);
    expect(none.gp).toBeCloseTo(0.2 * 920, 6);
  });
  it('takes a further hurdle as one more tier', () => {
    const run = runWaterfall(700, { capital: 0, preferred: 0, carryRate: 0.2 }, [
      { key: 'first', label: 'First split', kind: 'SPLIT', gpShare: 0.2, upTo: 500 },
      { key: 'second', label: 'Above the second hurdle', kind: 'SPLIT', gpShare: 0.3 },
    ]);
    expect(run.gp).toBeCloseTo(100 + 60, 6);
  });
});

describe('preferredPosition', () => {
  it('accrues simply on capital for the days it was in', () => {
    const position = preferredPosition([{ date: '2026-01-01', amount: 1000 }], terms, '2027-01-01');
    expect(position).toMatchObject({ capital: 1000, preferred: 80 });
  });
  it('compounds, and pays the preferred return before capital', () => {
    const compound = preferredPosition([{ date: '2025-01-01', amount: 1000 }], { ...terms, compounding: 'COMPOUND' }, '2027-01-01');
    expect(compound.preferred).toBeCloseTo(1000 * (1.08 ** 2 - 1), 1);
    const paid = preferredPosition([{ date: '2026-01-01', amount: 1000 }, { date: '2027-01-01', amount: -280 }], terms, '2027-01-01');
    expect(paid).toMatchObject({ capital: 800, preferred: 0 });
  });
});

describe('carryAccrual', () => {
  it('is what a liquidation today would give, less what was paid', () => {
    const accrual = carryAccrual({ netAssets: 1500, flows: [{ date: '2026-01-01', amount: 1000 }], terms, asOf: '2027-01-01' });
    expect(accrual).toMatchObject({ unreturnedCapital: 1000, preferredOutstanding: 80, earned: 100, accrued: 100, clawback: 0, toOwners: 1400 });
    const back = carryAccrual({ netAssets: 1050, flows: [{ date: '2026-01-01', amount: 1000 }], terms, asOf: '2027-01-01', carryPaid: 30 });
    expect(back).toMatchObject({ earned: 0, accrued: -30, clawback: 30 });
  });
});
