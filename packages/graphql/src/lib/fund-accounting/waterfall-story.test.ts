import { describe, expect, it } from 'vitest';
import { capitalStory, type CapitalEventRead, type CapitalRead } from './capital';
import { preferredLedger } from './waterfall';
import { waterfallStory } from './waterfall-story';

let n = 0;
const event = (kind: CapitalEventRead['kind'], date: string, lines: Array<{ interest: string; amount: number }>, detail: CapitalEventRead['detail'] & Record<string, unknown> = {}): CapitalEventRead => ({
  key: `e${++n}`, version: 1, kind, date, amount: lines.reduce((sum, line) => sum + line.amount, 0), lines, detail, posts: false, status: 'ACTIVE', recordedAt: `2025-01-01T00:00:${String(n).padStart(2, '0')}Z`,
});
const interest = (code: string, ownerName: string, classCode: string) => ({ code, ownerId: null, ownerName, ownerKind: 'INVESTOR', classCode, feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' });

// Two closes: A and the general partner at the first, B at the second. The second close rebalances 350 called on
// commitments of 600, 300 and 100: A and the GP are paid back, B pays in.
const first = { closeKey: 'close:1', close: { number: 1, label: 'First close' } };
const second = { closeKey: 'close:2', close: { number: 2, label: 'Second close' } };
const read = (netAssets = 700): CapitalRead => ({
  from: '2026-01-01', to: '2026-01-01', canManage: true, keptBy: 'OFF',
  classes: [
    { code: 'L', name: 'Limited partners', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' },
    { code: 'G', name: 'General partner', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'NONE', investments: null, status: 'ACTIVE' },
    { code: 'C', name: 'Carry', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'RECEIVES', investments: null, status: 'ACTIVE' },
  ],
  interests: [interest('A', 'Investor A', 'L'), interest('B', 'Investor B', 'L'), interest('GP', 'The GP', 'G'), interest('CY', 'Carry vehicle', 'C')],
  events: [
    event('COMMITMENT', '2025-01-01', [{ interest: 'A', amount: 600 }, { interest: 'GP', amount: 100 }], first),
    event('CALL', '2025-01-01', [{ interest: 'A', amount: 300 }, { interest: 'GP', amount: 50 }], { ...first, purpose: 'Initial call' }),
    event('COMMITMENT', '2025-07-01', [{ interest: 'B', amount: 300 }], second),
    event('CALL', '2025-07-01', [{ interest: 'B', amount: 105 }], { ...second, purpose: 'Rebalancing' }),
    event('DISTRIBUTION', '2025-07-01', [{ interest: 'A', amount: 90 }, { interest: 'GP', amount: 15 }], { ...second, character: 'Return of capital', recallable: true }),
    event('EQUALISATION', '2025-07-01', [{ interest: 'B', amount: 4 }, { interest: 'A', amount: -4 }], second),
  ],
  ledger: [],
  figures: { openingNetAssets: 350, closingNetAssets: netAssets, capital: 0, lockedThrough: null, result: [{ account: '4000', name: 'Interest income', type: 'INCOME', amount: netAssets - 350 }] },
});
const terms = { carryRate: 0.2, preferredRate: 0.08, compounding: 'SIMPLE' as const, catchUpShare: 1, note: null };
const run = (data = read()) => waterfallStory({ read: data, story: capitalStory(data)!, to: '2026-01-01', terms, carryAccrued: 0 })!;

describe('waterfallStory', () => {
  it('lists the closes with what each admitted, paid in and paid back', () => {
    const story = run();
    expect(story.closes.map((row) => [row.number, row.label, row.date])).toEqual([[1, 'First close', '2025-01-01'], [2, 'Second close', '2025-07-01']]);
    expect(story.closes[1]).toMatchObject({ commitmentAfter: 1000, paysIn: 105, paidBack: 105, interest: 4 });
    expect(story.closes[1].admitted).toEqual([{ code: 'B', owner: 'Investor B', commitment: 300 }]);
  });

  it('starts each owner\'s preferred return on its own contribution days', () => {
    const story = run();
    const a = story.owners.find((row) => row.code === 'A')!;
    const b = story.owners.find((row) => row.code === 'B')!;
    // A: 300 for 181 days, then 210 for 184 days. B: 105 for 184 days, from the close it came in at.
    expect(a.preferredAccrued).toBeCloseTo(300 * 0.08 * (181 / 365) + 210 * 0.08 * (184 / 365), 1);
    expect(b.preferredAccrued).toBeCloseTo(105 * 0.08 * (184 / 365), 1);
    expect([a.closeNumber, b.closeNumber]).toEqual([1, 2]);
    expect(a.capital).toBe(210);
    expect(b.capital).toBe(105);
  });

  it('pays an earlier owner back at a close as capital only, leaving the preferred return owed', () => {
    const a = run().owners.find((row) => row.code === 'A')!;
    const back = a.steps.find((step) => step.what.startsWith('Rebalancing: paid back'))!;
    expect(back).toMatchObject({ amount: -90, toPreferred: 0, toCapital: 90, close: 2 });
    expect(back.preferred).toBeGreaterThan(0);
  });

  it('runs each owner through the tiers on its share of a liquidation, and the fund is those owners added up', () => {
    const story = run();
    // The paying owners put in 315 of the 350 called, so they hold 90% of the 700 of net assets, shared by capital.
    expect(story.fund.distributable).toBe(630);
    expect(story.owners.map((row) => row.distributable)).toEqual([420, 210]);
    const carry = story.owners.reduce((sum, row) => sum + row.carry, 0);
    expect(story.fund.earned).toBeCloseTo(carry, 2);
    expect(story.fund.toOwners).toBeCloseTo(630 - carry, 2);
    expect(story.fund.tiers.map((tier) => tier.key)).toEqual(['capital', 'pref', 'catchUp', 'split']);
    expect(story.fund.tiers.reduce((sum, tier) => sum + tier.total, 0)).toBeCloseTo(630, 2);
    // A full catch-up: each owner's carry is a fifth of its profit.
    for (const row of story.owners) expect(row.carry).toBeCloseTo(row.profit * 0.2, 1);
    expect(story.receivers).toEqual(['Carry vehicle']);
    expect(story.notPaying.map((row) => row.owner)).toEqual(['The GP']);
  });

  it('takes each owner\'s share from its capital account when the accounts are given', () => {
    const data = read();
    const story = capitalStory(data)!;
    const accounts = { accounts: [{ code: 'A', inception: { closing: 450, carry: -10 } }, { code: 'B', inception: { closing: 200, carry: 0 } }], tie: null } as never;
    const worked = waterfallStory({ read: data, story, to: '2026-01-01', terms, carryAccrued: 0, accounts })!;
    expect(worked.owners.map((row) => row.distributable)).toEqual([460, 200]);
    expect(worked.basis).toContain('capital account');
  });

  it('waits for terms and for an owner that pays carry', () => {
    const data = read();
    expect(waterfallStory({ read: data, story: capitalStory(data)!, to: '2026-01-01', terms: null })!.waitingOn).toContain('carry terms');
    const none = { ...data, classes: data.classes.map((row) => ({ ...row, carry: row.carry === 'PAYS' ? 'NONE' as const : row.carry })) };
    expect(run(none).waitingOn).toContain('pays carry');
  });
});

describe('preferredLedger', () => {
  it('is the position step by step and pays no preferred return on a capital-only return', () => {
    const ledger = preferredLedger([{ date: '2026-01-01', amount: 1000 }, { date: '2026-07-01', amount: -200, capitalOnly: true }], { preferredRate: 0.08, compounding: 'SIMPLE' }, '2027-01-01');
    expect(ledger.steps.map((step) => step.date)).toEqual(['2026-01-01', '2026-07-01', '2027-01-01']);
    expect(ledger.steps[1]).toMatchObject({ toPreferred: 0, toCapital: 200, capital: 800 });
    expect(ledger.steps[1].preferred).toBeGreaterThan(0);
    expect(ledger.capital).toBe(800);
    expect(ledger.accrued).toBeCloseTo(1000 * 0.08 * (181 / 365) + 800 * 0.08 * (184 / 365), 1);
  });
});
