import { describe, expect, it } from 'vitest';
import { unitsDealt, capitalEventRefusal, capitalStory, ownersLedger, shareCapitalEvent, type CapitalEventRead, type CapitalRead } from './capital';

const event = (key: string, kind: CapitalEventRead['kind'], date: string, lines: Array<[string, number]>, detail: CapitalEventRead['detail'] = {}): CapitalEventRead => ({
  key, version: 1, kind, date, amount: lines.reduce((sum, [, amount]) => sum + amount, 0), lines: lines.map(([interest, amount]) => ({ interest, amount })), detail, posts: true, status: 'ACTIVE', recordedAt: `${date}T10:00:00Z`,
});
const interest = (code: string, ownerName: string, classCode: string, more: Partial<CapitalRead['interests'][number]> = {}): CapitalRead['interests'][number] => ({
  code, ownerId: null, ownerName, ownerKind: 'INVESTOR', classCode, feeOverride: false, feeRate: null, excused: [], admittedOn: '2026-01-15', note: null, status: 'ACTIVE', ...more,
});

function fixture(): CapitalRead {
  return {
    from: '2026-06-01', to: '2026-06-30', canManage: true, keptBy: 'OURS',
    classes: [
      { code: 'A', name: 'Class A', measure: 'CAPITAL', feeRate: 0.02, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' },
      { code: 'GP', name: 'General partner', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'NONE', investments: null, status: 'ACTIVE' },
    ],
    interests: [
      interest('LP1', 'Pension One', 'A'),
      interest('LP2', 'Offshore Feeder', 'A', { ownerKind: 'FEEDER', feeOverride: true, feeRate: 0.015 }),
      interest('GP1', 'The GP', 'GP', { ownerKind: 'GENERAL_PARTNER' }),
    ],
    events: [
      event('c1', 'COMMITMENT', '2026-01-15', [['LP1', 60_000_000], ['LP2', 38_000_000], ['GP1', 2_000_000]]),
      event('k1', 'CALL', '2026-02-01', [['LP1', 6_000_000], ['LP2', 3_800_000], ['GP1', 200_000]], { purpose: 'Investment' }),
      event('r1', 'RECEIPT', '2026-02-10', [['LP1', 6_000_000], ['LP2', 3_800_000]]),
      event('d1', 'DISTRIBUTION', '2026-05-20', [['LP1', 600_000], ['LP2', 380_000], ['GP1', 20_000]], { recallable: true, character: 'Return of capital' }),
      event('p1', 'PAYMENT', '2026-05-25', [['LP1', 600_000]]),
      event('x1', 'CALL', '2026-03-01', [['LP1', 50_000]], { outsideCommitment: true }),
      { ...event('z1', 'CALL', '2026-04-01', [['LP1', 999]]), status: 'CANCELLED' },
    ],
    ledger: [
      { role: 'CALL_RECEIVABLE', account: '1400', balance: 250_000 },
      { role: 'CONTRIBUTED_CAPITAL', account: '3100', balance: -10_050_000 },
      { role: 'CAPITAL_DISTRIBUTIONS', account: '3200', balance: 1_000_000 },
      { role: 'DISTRIBUTION_PAYABLE', account: '2400', balance: -400_000 },
      { role: 'MANAGEMENT_FEE_EXPENSE', account: '5200', balance: 0 },
    ],
    figures: { openingNetAssets: 9_000_000, closingNetAssets: 9_100_000, capital: 0, lockedThrough: null, result: [{ account: '4000', name: 'Interest income', type: 'INCOME', amount: 100_000 }] },
  };
}

describe('ownersLedger', () => {
  it('builds each owner from the live events only', () => {
    const ledger = ownersLedger(fixture().events);
    expect(ledger.get('LP1')).toMatchObject({ commitment: 60_000_000, called: 6_050_000, calledOutside: 50_000, received: 6_000_000, distributed: 600_000, recallable: 600_000, paid: 600_000 });
  });
  it('moves every balance on a transfer', () => {
    const ledger = ownersLedger([...fixture().events, event('t1', 'TRANSFER', '2026-06-10', [], { from: 'LP2', to: 'LP1', fraction: 0.5 })]);
    expect(ledger.get('LP2')).toMatchObject({ commitment: 19_000_000, called: 1_900_000, distributed: 190_000 });
    expect(ledger.get('LP1')!.commitment).toBe(79_000_000);
    const all = [...ledger.values()];
    expect(all.reduce((sum, row) => sum + row.commitment, 0)).toBe(100_000_000);
  });
});

describe('capitalStory', () => {
  const story = capitalStory(fixture())!;
  it('works out unfunded, receivable and payable', () => {
    const lp1 = story.interests.find((row) => row.code === 'LP1')!;
    // 60m committed, 6m called inside commitment, 600k recallable handed back.
    expect(lp1.unfunded).toBe(54_600_000);
    expect(lp1.receivable).toBe(50_000);
    expect(lp1.payable).toBe(0);
    expect(story.totals).toMatchObject({ commitment: 100_000_000, called: 10_050_000, receivable: 250_000, distributed: 1_000_000, payable: 400_000, calledPercent: 10 });
  });
  it('agrees to the ledger', () => {
    expect(story.ties.map((row) => row.agrees)).toEqual([true, true, true, true]);
    expect(story.flags).toEqual([]);
  });
  it('charges the fee to those who bear it, at their own rates', () => {
    const fee = (code: string) => story.interests.find((row) => row.code === code)!.periodFee;
    expect(fee('LP1')).toBeCloseTo(60_000_000 * 0.02 * 30 / 365, 2);
    expect(fee('LP2')).toBeCloseTo(38_000_000 * 0.015 * 30 / 365, 2);
    expect(fee('GP1')).toBe(0);
    expect(story.totals.periodResult).toBe(100_000);
    expect(story.allocation.exact).toBe(true);
  });
  it('flags a ledger that disagrees', () => {
    const read = fixture();
    read.ledger[0].balance = 200_000;
    expect(capitalStory(read)!.flags[0]).toContain('Capital contributions receivable');
  });
  it('says the events book nothing when capital is not kept', () => {
    const read = fixture();
    read.keptBy = 'OFF';
    read.ledger = read.ledger.map((row) => ({ ...row, balance: 0 }));
    const off = capitalStory(read)!;
    expect(off.keeper).toContain('book nothing');
    expect(off.flags).toEqual([]);
  });
});

describe('shareCapitalEvent', () => {
  const story = capitalStory(fixture())!;
  it('shares by commitment to the cent', () => {
    const call = shareCapitalEvent('CALL', 1_000_000.01, story);
    expect(call.total).toBe(1_000_000.01);
    expect(call.lines.find((line) => line.interest === 'LP1')!.amount).toBeCloseTo(600_000.01, 2);
    expect(call.short).toBe(0);
  });
  it('keeps to the classes named and caps a call at unfunded', () => {
    expect(shareCapitalEvent('DISTRIBUTION', 100, story, { classCodes: ['GP'] }).lines).toEqual([{ interest: 'GP1', owner: 'The GP', amount: 100 }]);
    const over = shareCapitalEvent('CALL', 200_000_000, story);
    expect(over.short).toBeGreaterThan(0);
    expect(over.lines.find((line) => line.interest === 'LP1')!.amount).toBe(54_600_000);
  });
});

describe('capitalEventRefusal', () => {
  const story = capitalStory(fixture())!;
  it('refuses what the records cannot bear', () => {
    expect(capitalEventRefusal('CALL', [{ interest: 'GP1', amount: 5_000_000 }], story)).toContain('left to call');
    expect(capitalEventRefusal('CALL', [{ interest: 'GP1', amount: 5_000_000 }], story, { outsideCommitment: true })).toBeNull();
    expect(capitalEventRefusal('RECEIPT', [{ interest: 'LP1', amount: 60_000 }], story)).toContain('owes');
    expect(capitalEventRefusal('PAYMENT', [{ interest: 'LP2', amount: 380_000 }], story)).toBeNull();
    expect(capitalEventRefusal('COMMITMENT', [{ interest: 'LP1', amount: -59_000_000 }], story)).toContain('already been called');
    expect(capitalEventRefusal('TRANSFER', [], story, { from: 'LP1', to: 'LP1', fraction: 1 })).toContain('different');
    expect(capitalEventRefusal('CALL', [{ interest: 'NOPE', amount: 1 }], story)).toContain('no interest');
  });
});

describe('unit classes', () => {
  const read = (): CapitalRead => {
    const base = fixture();
    base.classes.push({ code: 'U', name: 'Class U units', measure: 'UNITS', feeRate: null, feeBase: 'CAPITAL', carry: 'NONE', investments: null, status: 'ACTIVE' });
    base.interests.push(interest('U1', 'Unit Holder', 'U'));
    base.events.push(event('s1', 'CALL', '2026-03-01', [['U1', 100_000]], { outsideCommitment: true, unitPrice: 100, units: { U1: 1000 } }));
    base.events.push(event('s2', 'DISTRIBUTION', '2026-05-01', [['U1', 26_250]], { unitPrice: 105, units: { U1: 250 } }));
    return base;
  };
  it('issues units on a call and redeems them on a distribution', () => {
    const story = capitalStory(read())!;
    expect(story.interests.find((row) => row.code === 'U1')).toMatchObject({ measure: 'UNITS', units: 750, called: 100_000, distributed: 26_250 });
    expect(story.classes.find((row) => row.code === 'U')!.units).toBe(750);
    expect(story.interests.find((row) => row.code === 'LP1')).toMatchObject({ measure: 'CAPITAL', units: 0 });
  });
  it('works the units out from the price, for unit classes only', () => {
    const story = capitalStory(read())!;
    expect(unitsDealt([{ interest: 'U1', amount: 1000 }, { interest: 'LP1', amount: 1000 }], story, 3)).toEqual({ U1: 333.333333 });
    expect(unitsDealt([{ interest: 'LP1', amount: 1000 }], story, 3)).toBeNull();
    expect(unitsDealt([{ interest: 'U1', amount: 1000 }], story, 0)).toBeNull();
  });
  it('refuses a subscription with no price, units for a capital class and a redemption past the holding', () => {
    const story = capitalStory(read())!;
    expect(capitalEventRefusal('CALL', [{ interest: 'U1', amount: 500 }], story, { outsideCommitment: true })).toMatch(/price a unit/);
    expect(capitalEventRefusal('CALL', [{ interest: 'U1', amount: 500 }], story, { outsideCommitment: true, units: { U1: 5 } })).toBeNull();
    expect(capitalEventRefusal('DISTRIBUTION', [{ interest: 'LP1', amount: 500 }], story, { units: { LP1: 5 } })).toMatch(/not in a class measured by units/);
    expect(capitalEventRefusal('DISTRIBUTION', [{ interest: 'U1', amount: 500 }], story, { units: { U1: 751 } })).toMatch(/holds 750 units/);
    expect(capitalEventRefusal('DISTRIBUTION', [{ interest: 'U1', amount: 500 }], story, {})).toBeNull();
  });
  it('moves units with a transfer', () => {
    const base = read();
    base.interests.push(interest('U2', 'Second Holder', 'U'));
    const ledger = ownersLedger([...base.events, event('t9', 'TRANSFER', '2026-06-10', [], { from: 'U1', to: 'U2', fraction: 0.4 })]);
    expect(ledger.get('U1')!.units).toBe(450);
    expect(ledger.get('U2')!.units).toBe(300);
  });
});
