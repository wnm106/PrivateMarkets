import { describe, expect, it } from 'vitest';
import { contractsForList, contractWindow, nameRateMismatch, renameForRate, xirr } from './facility-stories';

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

describe('a contract name that states a rate', () => {
  it('is flagged when the rate it states is none of the contract\'s rates', () => {
    expect(nameRateMismatch('PIK pay 16%', 14, null)).toBe(16);
    expect(nameRateMismatch('PIK pay 16%', 14, 16)).toBeNull();
    expect(nameRateMismatch('Cash pay 13% from 2026-09-30', 13, null)).toBeNull();
  });

  it('is not flagged when it states no rate, or the contract has no fixed or PIK rate', () => {
    expect(nameRateMismatch('Q3 interest period', 14, null)).toBeNull();
    expect(nameRateMismatch('SOFR + 8.5%', null, null)).toBeNull();
  });

  it('follows a changed rate', () => {
    expect(renameForRate('PIK pay 16%', '16', '14')).toBe('PIK pay 14%');
    expect(renameForRate('PIK pay 16.00 %', '16', '14.5')).toBe('PIK pay 14.5 %');
    expect(renameForRate('PIK pay 16%', '16', '16')).toBe('PIK pay 16%');
    expect(renameForRate('Q3 period', '16', '14')).toBe('Q3 period');
    expect(renameForRate('Cash 13% / PIK 3%', '3', '4')).toBe('Cash 13% / PIK 4%');
    expect(renameForRate('PIK pay 16%', '', '14')).toBe('PIK pay 16%');
  });
});

describe('a long run of contracts', () => {
  // Five years of quarterly rolls: 19 ended, one in force, two that start later.
  const quarters = Array.from({ length: 22 }, (_, index) => ({
    id: `Q${index}`, from: `${2022 + Math.floor(index / 4)}-${String((index % 4) * 3 + 1).padStart(2, '0')}-01`,
    status: index < 19 ? 'Ended' : index === 19 ? 'In force' : 'Starts later',
  }));

  it('lists the one in force first, then those to come, then the latest ended', () => {
    const ids = contractsForList(quarters).map((span) => span.id);
    expect(ids.slice(0, 5)).toEqual(['Q19', 'Q20', 'Q21', 'Q18', 'Q17']);
    expect(ids[ids.length - 1]).toBe('Q0');
  });

  it('draws a window around the one in force on the timeline', () => {
    const window = contractWindow(quarters, 8);
    expect(window.shown.map((span) => span.id)).toEqual(['Q14', 'Q15', 'Q16', 'Q17', 'Q18', 'Q19', 'Q20', 'Q21']);
    expect(window).toMatchObject({ earlier: 14, later: 0 });
  });

  it('draws them all when they fit, and the latest when none is in force', () => {
    expect(contractWindow(quarters.slice(0, 5), 8)).toMatchObject({ earlier: 0, later: 0 });
    const ended = quarters.slice(0, 12).map((span) => ({ ...span, status: 'Ended' }));
    expect(contractWindow(ended, 8).shown.map((span) => span.id)[7]).toBe('Q11');
  });
});
