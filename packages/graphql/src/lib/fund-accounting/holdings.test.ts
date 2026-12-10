import { describe, expect, it } from 'vitest';
import { pickup, structureStory, type InvesteeFigures, type StructureRead } from './holdings';

const figures: InvesteeFigures = {
  openingNetAssets: 10_000_000, closingNetAssets: 11_300_000, capital: 1_000_000, lockedThrough: '2026-11-30',
  result: [{ account: '4000', name: 'Interest income', type: 'INCOME', amount: 400_000.33 }, { account: '4600', name: 'Net change in unrealized appreciation', type: 'INCOME', amount: -50_000 }, { account: '5200', name: 'Management fees', type: 'EXPENSE', amount: -50_000.33 }],
};
const sum = (lines: Array<{ amount: number }>) => Math.round(lines.reduce((total, line) => total + line.amount, 0) * 100) + 0;

describe('pickup', () => {
  it('equity pickup: one line for the share of the net result, on top of capital', () => {
    const out = pickup({ method: 'EQUITY_PICKUP', share: 0.25, figures, carryingBefore: 2_500_000, capital: 250_000 });
    expect(out.income).toBe(75_000);
    expect(out.lines).toEqual([{ role: 'AFFILIATE_INVESTMENT', label: 'Investment in the entity', amount: 325_000 }, { role: 'EQUITY_IN_EARNINGS', label: 'Equity in earnings', amount: -75_000 }, { role: 'AFFILIATE_CAPITAL', label: 'Capital put in less taken out', amount: -250_000 }]);
    expect(out.carryingAfter).toBe(2_825_000);
    expect(out.balances).toBe(true);
  });

  it('pass-through: each class kept apart on its own account', () => {
    const out = pickup({ method: 'PASS_THROUGH', share: 0.25, figures, carryingBefore: 2_500_000, capital: 250_000 });
    expect(out.lines.map((line) => [line.role, line.amount])).toEqual([['AFFILIATE_INVESTMENT', 325_000], ['4000', -100_000.08], ['4600', 12_500], ['5200', 12_500.08], ['AFFILIATE_CAPITAL', -250_000]]);
    expect(sum(out.lines)).toBe(0);
    expect(out.income).toBe(75_000);
  });

  it('fair value: the stake follows net assets, and capital is not a gain', () => {
    const out = pickup({ method: 'FAIR_VALUE', share: 0.25, figures, carryingBefore: 2_500_000, capital: 250_000 });
    expect(out.carryingAfter).toBe(2_825_000);
    expect(out.income).toBe(75_000);
    expect(out.lines.map((line) => line.role)).toEqual(['AFFILIATE_INVESTMENT', 'AFFILIATE_UNREALIZED', 'AFFILIATE_CAPITAL']);
    // A first pickup with nothing carried: the whole stake comes on, the part not paid in as change in value.
    const first = pickup({ method: 'FAIR_VALUE', share: 1, figures, carryingBefore: 0, capital: 1_000_000 });
    expect(first.carryingAfter).toBe(11_300_000);
    expect(first.income).toBe(10_300_000);
    expect(first.balances).toBe(true);
  });

  it('cost: only capital moves, and nothing books without it', () => {
    expect(pickup({ method: 'COST', share: 0.25, figures, carryingBefore: 100, capital: 50 }).lines.map((line) => [line.role, line.amount])).toEqual([['AFFILIATE_INVESTMENT', 50], ['AFFILIATE_CAPITAL', -50]]);
    expect(pickup({ method: 'COST', share: 0.25, figures, carryingBefore: 100, capital: 0 }).lines).toEqual([]);
  });
});

describe('structureStory', () => {
  const read: StructureRead = {
    from: '2026-11-01', to: '2026-11-30', canManage: true, investmentAccount: '1250',
    holds: [
      { investeeId: 'm', investee: 'Master Fund', method: 'PASS_THROUGH', share: 0.25, startsOn: '2026-01-01', note: null, canSee: true, keptHere: true, figures, carrying: 2_500_000, carryingBefore: 2_500_000, pickups: [] },
      { investeeId: 'b', investee: 'Blocker', method: 'EQUITY_PICKUP', share: 1, startsOn: '2026-01-01', note: null, canSee: true, keptHere: true, figures: { ...figures, lockedThrough: '2026-10-31' }, carrying: 0, carryingBefore: 0, pickups: [] },
      { investeeId: 'j', investee: 'Joint venture', method: 'EQUITY_PICKUP', share: 0.5, startsOn: '2026-01-01', note: null, canSee: true, keptHere: true, figures, carrying: 37_500, carryingBefore: 0, pickups: [{ periodEnd: '2026-11-30', from: '2026-11-01', method: 'EQUITY_PICKUP', amount: 650_000, version: 1, bookedAt: '2026-12-02T10:00:00Z' }] },
    ],
    heldBy: [{ holderId: 'f', holder: 'Offshore feeder', method: 'FAIR_VALUE', share: 0.4, startsOn: '2026-01-01' }, { holderId: 'g', holder: 'Onshore feeder', method: 'PASS_THROUGH', share: 0.35, startsOn: '2026-01-01' }],
    entities: [{ id: 'x', name: 'Other fund' }],
  };
  it('works out each pickup and says what a booking waits on', () => {
    const story = structureStory(read)!;
    expect(story.holds.map((row) => [row.investee, row.canBook, row.waitingOn && row.waitingOn.slice(0, 12)])).toEqual([['Master Fund', true, null], ['Blocker', false, 'Lock Blocker'], ['Joint venture', true, null]]);
    expect(story.holds[0].assumedCapital).toBe(250_000);
    expect(story.holds[2].booked?.version).toBe(1);
    // Only what is not booked yet is left to pick up.
    expect(story.totals).toEqual({ entitiesHeld: 3, carrying: 2_537_500, toPickUp: 375_000, waiting: 1 });
    expect(story.heldByOthers).toBe(75);
    expect(structureStory(null)).toBeNull();
  });
});
