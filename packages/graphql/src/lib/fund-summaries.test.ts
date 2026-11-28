import { describe, expect, it } from 'vitest';
import { dryPowder, facilityAvailable, liveBook } from './fund-surface';
import { totalFigures, type FundSummaryFigures } from './fund-summaries';

const fund = (over: Partial<FundSummaryFigures>): FundSummaryFigures => ({
  funds: 1, nav: null, marketValue: 0, positions: 0, cash: null, commitments: null, called: 0, uncalled: null,
  calledPct: null, facilityAvailability: null, dryPowder: 0, breaches: 0, warnings: 0, testsScored: 0, ...over,
});

describe('fund list figures', () => {
  it('counts live positions only', () => {
    const book = liveBook([
      { fairValue: 10, hypothetical: false }, { fairValue: 0, hypothetical: false }, { fairValue: 5, hypothetical: true },
    ]);
    expect(book.count).toBe(1);
    expect(book.fairValue).toBe(10);
  });

  it('caps facility availability by the borrowing base', () => {
    expect(facilityAvailable(100, 80, 30)).toBe(50);
  });

  it('adds cash, uncalled and facility, ignoring negatives', () => {
    expect(dryPowder({ cash: 5, uncalled: 20, facilityAvailability: -3 })).toBe(25);
    expect(dryPowder({ cash: null, uncalled: null, facilityAvailability: null })).toBe(0);
  });

  it('totals called only over funds with commitments', () => {
    const total = totalFigures([
      fund({ commitments: 100, called: 40, uncalled: 60, nav: 50 }),
      fund({ called: 99, cash: 7 }),
    ]);
    expect(total.funds).toBe(2);
    expect(total.called).toBe(40);
    expect(total.calledPct).toBe(40);
    expect(total.cash).toBe(7);
    expect(total.nav).toBe(50);
    expect(total.facilityAvailability).toBeNull();
  });
});
