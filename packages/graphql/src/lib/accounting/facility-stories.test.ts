import { describe, expect, it } from 'vitest';
import { xirr } from './facility-stories';

describe('xirr', () => {
  it('finds the annual rate that discounts the flows to zero', () => {
    // 100 out, 110 back a year (365 days) later: 10%.
    expect(xirr([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 110 }])).toBeCloseTo(0.1, 6);
  });

  it('takes interim coupons into account', () => {
    // 100 out, 5 after half a year, 105 after a year: just over 10% a year.
    const rate = xirr([{ date: '2025-01-01', amount: -100 }, { date: '2025-07-02', amount: 5 }, { date: '2026-01-01', amount: 105 }])!;
    expect(rate).toBeGreaterThan(0.1);
    expect(rate).toBeLessThan(0.105);
  });

  it('answers null when the flows cannot have a rate', () => {
    expect(xirr([{ date: '2025-01-01', amount: -100 }])).toBeNull();
    expect(xirr([{ date: '2025-01-01', amount: 100 }, { date: '2026-01-01', amount: 110 }])).toBeNull();
  });
});
