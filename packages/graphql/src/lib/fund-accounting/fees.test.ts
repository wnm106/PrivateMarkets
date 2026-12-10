import { describe, expect, it } from 'vitest';
import type { CapitalRead } from './capital';
import { feesAndCarryStory, type FeesCarryRead } from './fees';

const capital = (): CapitalRead => ({
  from: '2026-12-01', to: '2026-12-31', canManage: true, keptBy: 'OURS',
  classes: [
    { code: 'A', name: 'Class A', measure: 'CAPITAL', feeRate: 0.02, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' },
    { code: 'GP', name: 'General partner', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'NONE', investments: null, status: 'ACTIVE' },
  ],
  interests: [
    { code: 'LP1', ownerId: null, ownerName: 'Pension', ownerKind: 'INVESTOR', classCode: 'A', feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' },
    { code: 'GP1', ownerId: null, ownerName: 'The GP', ownerKind: 'GENERAL_PARTNER', classCode: 'GP', feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' },
  ],
  events: [
    { key: 'c', version: 1, kind: 'COMMITMENT', date: '2025-12-31', amount: 1000, lines: [{ interest: 'LP1', amount: 900 }, { interest: 'GP1', amount: 100 }], detail: {}, posts: false, status: 'ACTIVE', recordedAt: '2025-12-31T00:00:00Z' },
    { key: 'k', version: 1, kind: 'CALL', date: '2025-12-31', amount: 1000, lines: [{ interest: 'LP1', amount: 900 }, { interest: 'GP1', amount: 100 }], detail: {}, posts: true, status: 'ACTIVE', recordedAt: '2025-12-31T00:00:01Z' },
  ],
  ledger: [],
  figures: { openingNetAssets: 1400, closingNetAssets: 1500, capital: 0, lockedThrough: null, result: [{ account: '4000', name: 'Interest income', type: 'INCOME', amount: 100 }] },
});
const read = (more: Partial<FeesCarryRead> = {}): FeesCarryRead => ({
  from: '2026-12-01', to: '2026-12-31', canManage: true, feesKeptBy: 'OURS', carryKeptBy: 'OURS',
  terms: { carryRate: 0.2, preferredRate: 0.08, compounding: 'SIMPLE', catchUpShare: 1, note: null, setAt: '2026-01-01T00:00:00Z' },
  accruals: [], ledger: [], ...more,
});

describe('feesAndCarryStory', () => {
  it('charges the fee only to those who bear it', () => {
    const story = feesAndCarryStory(read(), capital())!;
    expect(story.fee.byTerms).toBeCloseTo(900 * 0.02 * 31 / 365, 2);
    expect(story.fee.exempt).toEqual(['The GP']);
    expect(story.fee.canBook).toBe(true);
  });
  it('accrues carry on the paying owners\' share of a liquidation at net assets', () => {
    const story = feesAndCarryStory(read(), capital())!;
    // 90% of 1,500 = 1,350 against 900 of capital and 72 of preferred return for a year: profit 450, carry 20% with a full catch-up.
    expect(story.carry.payingNetAssets).toBe(1350);
    expect(story.carry.worked).toMatchObject({ unreturnedCapital: 900, preferredOutstanding: 72, earned: 90 });
    expect(story.carry).toMatchObject({ change: 90, toBook: 90, canBook: true });
  });
  it('books only the change, and adds accrued carry back to net assets', () => {
    const story = feesAndCarryStory(read({
      accruals: [{ kind: 'CARRY', periodEnd: '2026-11-30', from: '2026-11-01', amount: 60, version: 1, bookedAt: '' }],
      ledger: [{ role: 'CARRY_PAYABLE', account: '2350', balance: -60, period: 0 }],
    }), { ...capital(), figures: { ...capital().figures!, closingNetAssets: 1440 } })!;
    expect(story.carry.netAssetsBeforeCarry).toBe(1500);
    expect(story.carry).toMatchObject({ accruedBefore: 60, change: 30, toBook: 30 });
  });
  it('works out and books nothing where the part is not kept here, and waits for terms', () => {
    const off = feesAndCarryStory(read({ feesKeptBy: 'OFF', carryKeptBy: 'ADMINISTRATOR', terms: null }), capital())!;
    expect(off.fee.canBook).toBe(false);
    expect(off.carry.canBook).toBe(false);
    expect(off.carry.waitingOn).toContain('carry terms');
  });
});
