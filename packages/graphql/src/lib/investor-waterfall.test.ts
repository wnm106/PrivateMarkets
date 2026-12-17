import { describe, expect, it } from 'vitest';
import type { CapitalEventRead, CapitalRead } from './fund-accounting/capital';
import type { FeesCarryRead } from './fund-accounting/fees';
import { fundRowFor, investorWaterfallStory } from './investor-waterfall';

let n = 0;
const event = (kind: CapitalEventRead['kind'], date: string, lines: Array<{ interest: string; amount: number }>, detail: Record<string, unknown> = {}): CapitalEventRead => ({
  key: `e${++n}`, version: 1, kind, date, amount: lines.reduce((sum, line) => sum + line.amount, 0), lines, detail, posts: false, status: 'ACTIVE', recordedAt: `2025-01-01T00:00:${String(n).padStart(2, '0')}Z`,
});
const interest = (code: string, ownerId: string | null, ownerName: string, classCode: string) => ({ code, ownerId, ownerName, ownerKind: 'INVESTOR', classCode, feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' });

const capital = (ownerOfA: string | null = 'inv-1'): CapitalRead => ({
  from: '2026-01-01', to: '2026-01-01', canManage: true, keptBy: 'OFF',
  classes: [
    { code: 'L', name: 'Limited partners', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' },
    { code: 'G', name: 'General partner', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'NONE', investments: null, status: 'ACTIVE' },
    { code: 'C', name: 'Carry', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'RECEIVES', investments: null, status: 'ACTIVE' },
  ],
  interests: [interest('A', ownerOfA, 'Investor A', 'L'), interest('B', 'inv-2', 'Investor B', 'L'), interest('GP', 'inv-gp', 'The GP', 'G'), interest('CY', null, 'Carry vehicle', 'C')],
  events: [
    event('COMMITMENT', '2025-01-01', [{ interest: 'A', amount: 600 }, { interest: 'B', amount: 300 }, { interest: 'GP', amount: 100 }]),
    event('CALL', '2025-01-01', [{ interest: 'A', amount: 300 }, { interest: 'B', amount: 150 }, { interest: 'GP', amount: 50 }], { purpose: 'Initial call' }),
  ],
  ledger: [],
  figures: { openingNetAssets: 500, closingNetAssets: 800, capital: 0, lockedThrough: null, result: [{ account: '4000', name: 'Interest income', type: 'INCOME', amount: 300 }] },
} as unknown as CapitalRead);
const fees = (withTerms = true): FeesCarryRead => ({
  from: '2026-01-01', to: '2026-01-01', canManage: true, feesKeptBy: 'OFF', carryKeptBy: 'OFF',
  terms: withTerms ? { carryRate: 0.2, preferredRate: 0.08, compounding: 'SIMPLE', catchUpShare: 1, note: null, setAt: '2025-01-01T00:00:00Z' } : null,
  accruals: [], ledger: [],
});
const fund = { id: 'f1', name: 'Fund One', code: 'F1', commitments: 1, basis: 'GAAP' };

describe('fundRowFor', () => {
  it('takes the investor\'s own rows from the fund\'s waterfall', () => {
    const row = fundRowFor('inv-1', fund, { capital: capital(), fees: fees(), allocations: null });
    expect(row.status).toBe('RUN');
    expect(row.owners.map((owner) => owner.code)).toEqual(['A']);
    expect(row.investor?.contributed).toBe(300);
    // What the investor would receive and the carry it bears add to its share of the liquidation.
    expect((row.investor!.toInvestor + row.investor!.carry)).toBeCloseTo(row.investor!.distributable, 2);
    expect(row.investor!.tiers.map((tier) => tier.key)).toEqual(row.owners[0].tiers.map((tier) => tier.key));
    expect(row.shareOfFundCarry).toBeGreaterThan(0);
    expect(row.shareOfFundCarry).toBeLessThan(1);
  });

  it('says why a fund is not run for the investor', () => {
    expect(fundRowFor('inv-9', fund, { capital: capital(), fees: fees(), allocations: null }).status).toBe('NOT_AN_OWNER');
    expect(fundRowFor('inv-gp', fund, { capital: capital(), fees: fees(), allocations: null }).status).toBe('PAYS_NO_CARRY');
    expect(fundRowFor('inv-1', fund, { capital: null, fees: null, allocations: null }).status).toBe('NO_OWNERS');
    const waiting = fundRowFor('inv-1', fund, { capital: capital(), fees: fees(false), allocations: null });
    expect(waiting.status).toBe('WAITING');
    expect(waiting.note).toContain('carry terms');
  });
});

describe('investorWaterfallStory', () => {
  it('adds up only the funds run, run funds first', () => {
    const run = fundRowFor('inv-1', fund, { capital: capital(), fees: fees(), allocations: null });
    const story = investorWaterfallStory('2026-01-01', 'inv-1', 'Investor A', [
      fundRowFor('inv-1', { ...fund, id: 'f0', name: 'Another fund' }, { capital: null, fees: null, allocations: null }),
      run,
    ]);
    expect(story.funds[0].fundId).toBe('f1');
    expect(story.totals).toMatchObject({ funds: 2, run: 1, contributed: 300 });
    expect(story.totals.toInvestor).toBe(run.investor!.toInvestor);
  });
});
