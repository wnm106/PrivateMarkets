import { describe, expect, it } from 'vitest';
import { parsePricing } from './cashflow-engine';
import { expectedIncome, impliedIndexes, incomeOff, printedAllIn, type IncomePosition } from './income-check';

const none = { par: [], coupon: [], adminCoupon: [], security: [], nonAccrual: [] };
const position = (overrides: Partial<IncomePosition>): IncomePosition => ({
  id: 'p', name: 'Position', openingPar: 30_000_000, closingPar: 30_000_000, parFrom: 'BOOK', coupon: null, adminCoupon: null,
  nonAccrual: false, security: null, contracts: [], sources: none, ...overrides,
});
const reported = (cash: number | null, pik: number | null = null) => ({ cash, pik, cashSources: [], pikSources: [] });

describe('pricing shorthand', () => {
  it('reads S and L as SOFR and LIBOR, and a spread with a percent sign in percent', () => {
    expect(parsePricing('S+575')).toMatchObject({ index: 'SOFR', spread: 0.0575 });
    expect(parsePricing('S + 6.25%, 10.35%')).toMatchObject({ index: 'SOFR', spread: 0.0625 });
    expect(parsePricing('L + 550 (2.00% PIK)')).toMatchObject({ index: 'LIBOR', spread: 0.055, pik: 0.02 });
    expect(parsePricing('SOFR + 575, 1.00% floor')).toEqual({ index: 'SOFR', spread: 0.0575, fixed: null, pik: null, floor: 0.01 });
    expect(parsePricing('12.5% fixed')).toMatchObject({ index: null, fixed: 0.125 });
  });

  it('implies the index from the schedule: all-in less spread, the median', () => {
    expect(printedAllIn('S + 6.25%, 10.35%')).toBeCloseTo(0.1035, 10);
    expect(printedAllIn('12.50%')).toBeNull();
    expect(impliedIndexes(['S + 6.25%, 10.35%', 'S + 5.75%, 9.85%', 'S + 5.00%, 9.20%', 'E + 5.00%, 7.10%', '12.50%', null])).toEqual(new Map([
      ['SOFR', { rate: 0.041, from: 3 }],
      ['EURIBOR', { rate: 0.021, from: 1 }],
    ]));
    expect(impliedIndexes(['13.00%']).size).toBe(0);
    expect(parsePricing('SN + 5.00%, 8.95%')).toMatchObject({ index: 'SONIA', spread: 0.05 });
  });
});

describe('expectedIncome', () => {
  it('accrues a fixed coupon on 30/360 and a floating one on the implied index on Actual/360', () => {
    const check = expectedIncome({
      previous: '2026-06-30', periodEnd: '2026-09-30', curves: [], tolerancePct: 5,
      reported: reported(1_300_000),
      positions: [
        position({ id: 'fixed', name: 'Sable', coupon: '12.5% fixed' }),
        position({ id: 'float', name: 'Quillon', coupon: 'S+625', adminCoupon: 'S + 6.25%, 10.35%' }),
      ],
    });
    const fixed = check.rows.find((row) => row.id === 'fixed')!;
    const floating = check.rows.find((row) => row.id === 'float')!;
    expect(fixed).toMatchObject({ kind: 'FIXED', rate: 0.125, dayCount: 'THIRTY_360', termsFrom: 'BOOK' });
    expect(fixed.expectedCash).toBeCloseTo(30_000_000 * 0.125 * 0.25, 2);
    expect(floating).toMatchObject({ kind: 'FLOATING', indexFrom: 'IMPLIED', dayCount: 'ACT_360' });
    expect(floating.rate).toBeCloseTo(0.1035, 6);
    expect(floating.expectedCash).toBeCloseTo(30_000_000 * 0.1035 * (92 / 360), 0);
    expect(check.impliedIndex).toEqual([{ index: 'SOFR', rate: 0.041, from: 1 }]);
    expect(check.expectedCash).toBeCloseTo((fixed.expectedCash ?? 0) + (floating.expectedCash ?? 0), 2);
    expect(check.assumptions.some((line) => /implies/.test(line))).toBe(true);
  });

  it('uses the average of opening and closing par, so a position repaid in the period counts for half', () => {
    const check = expectedIncome({
      previous: '2026-06-30', periodEnd: '2026-09-30', curves: [], tolerancePct: 5, reported: reported(null),
      positions: [position({ id: 'repaid', coupon: '12.0% fixed', openingPar: 28_900_000, closingPar: null }), position({ id: 'held', coupon: '12.0% fixed' })],
    });
    expect(check.rows.find((row) => row.id === 'repaid')!.averagePar).toBe(14_450_000);
  });

  it('uses the one date there is when the fund has no par at all at the other, and says so', () => {
    const check = expectedIncome({
      previous: '2025-12-31', periodEnd: '2026-06-30', curves: [], tolerancePct: 5, reported: reported(null),
      positions: [position({ coupon: '12.0% fixed', openingPar: null, closingPar: 20_000_000 })],
    });
    expect(check.rows[0].averagePar).toBe(20_000_000);
    expect(check.assumptions.some((line) => line.includes('No par is on file at 2025-12-31'))).toBe(true);
  });

  it('earns nothing on non-accrual, and lists a floating position with no index level instead of guessing', () => {
    const check = expectedIncome({
      previous: '2026-06-30', periodEnd: '2026-09-30', curves: [], tolerancePct: 5, reported: reported(500_000),
      positions: [
        position({ id: 'na', coupon: '12.0% fixed', nonAccrual: true }),
        position({ id: 'noindex', coupon: 'S+500' }),
        position({ id: 'nopar', coupon: '12.0% fixed', openingPar: null, closingPar: null }),
      ],
    });
    expect(check.rows.find((row) => row.id === 'na')).toMatchObject({ expectedCash: 0, note: 'On non-accrual: earns nothing.' });
    expect(check.rows.find((row) => row.id === 'noindex')).toMatchObject({ expectedCash: null, indexFrom: 'NONE' });
    expect(check.rows.find((row) => row.id === 'nopar')).toMatchObject({ expectedCash: null, note: 'No par on file at either date.' });
    expect(check.incomplete).toBe(2);
    expect(check.notInterestBearing).toBe(0);
  });

  it('gives a floating position the level implied for its own index, and counts no equity', () => {
    const check = expectedIncome({
      previous: '2026-06-30', periodEnd: '2026-09-30', curves: [], tolerancePct: 5, reported: reported(null),
      positions: [
        position({ id: 'usd', adminCoupon: 'S + 6.25%, 10.35%' }),
        position({ id: 'eur', adminCoupon: 'E + 5.00%, 7.10%' }),
        position({ id: 'gbp', adminCoupon: 'SN + 5.00%' }),
        position({ id: 'equity', name: 'Common Stocks' }),
      ],
    });
    expect(check.rows.find((row) => row.id === 'usd')!.rate).toBeCloseTo(0.1035, 6);
    expect(check.rows.find((row) => row.id === 'eur')!.rate).toBeCloseTo(0.071, 6);
    // No SONIA line prints an all-in rate, so no SONIA level: listed, not given SOFR's.
    expect(check.rows.find((row) => row.id === 'gbp')).toMatchObject({ indexFrom: 'NONE', expectedCash: null });
    expect(check.rows.find((row) => row.id === 'equity')!.note).toContain('not interest-bearing');
    expect(check).toMatchObject({ incomplete: 1, notInterestBearing: 1 });
    expect(check.impliedIndex.map((level) => level.index).sort()).toEqual(['EURIBOR', 'SOFR']);
  });

  it('accrues the PIK part of a coupon apart from its cash part', () => {
    const check = expectedIncome({
      previous: '2026-06-30', periodEnd: '2026-09-30', curves: [], tolerancePct: 5, reported: reported(null, 150_000),
      positions: [position({ coupon: '11.0% cash + 2.0% PIK' })],
    });
    expect(check.rows[0].expectedPik).toBeCloseTo(30_000_000 * 0.02 * 0.25, 2);
    expect(check.pikDifference).toBeCloseTo(0, 2);
  });

  it('flags a difference beyond the tolerance and above the dollar floor', () => {
    expect(incomeOff(600_000, 5.1, 5)).toBe(true);
    expect(incomeOff(600_000, 4.9, 5)).toBe(false);
    expect(incomeOff(4_000, 50, 5)).toBe(false);
    expect(incomeOff(null, null, 5)).toBe(false);
  });
});
