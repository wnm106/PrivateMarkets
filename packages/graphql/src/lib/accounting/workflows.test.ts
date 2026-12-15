import { describe, expect, it } from 'vitest';
import { planGlobalActivity, planPaydown, planRestructure, planRoll, planTransfer, rollCandidates, type ContractOnFile, type Holding } from './workflows';

const holding = (bookId: string, positionId: string, face: number, extra: Partial<Holding> = {}): Holding => ({
  bookId, bookName: `Fund ${bookId}`, bookCode: bookId, positionId, positionName: `Position ${positionId}`,
  securityId: 'S1', securityName: 'Term Loan B', securityCode: 'TLB', currency: 'USD', face,
  bases: [
    { basis: 'GAAP', face, cost: face * 0.98, amortization: face * 0.01, unrealized: face * 0.005, interestReceivable: face * 0.02 },
    { basis: 'CASH', face, cost: face * 0.98, amortization: 0, unrealized: 0, interestReceivable: 0 },
  ],
  ...extra,
});

describe('global paydown', () => {
  const holdings = [holding('A', 'P1', 300), holding('B', 'P2', 100), holding('C', 'P3', 200)];

  it('splits the paydown by face over the global outstanding, to the cent', () => {
    const plan = planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 100.01, globalOutstanding: 1000 }, holdings, { name: 'TLB', outstandingOnFile: null });
    expect(plan.blocking).toEqual([]);
    // The platform holds 600 of 1,000: 60.01 of the paydown, by face 3:1:2.
    expect(plan.flows.map((flow) => flow.amount)).toEqual([30.01, 10, 20]);
    expect(plan.flows.every((flow) => flow.type === 'PAYDOWN' && flow.face === flow.amount)).toBe(true);
    expect(plan.legs.map((leg) => leg.sharePct)).toEqual([30, 10, 20]);
    expect(plan.bookIds).toEqual(['A', 'B', 'C']);
  });

  it('reads the global outstanding on file when none is given, and the platform when none is on file', () => {
    expect(planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 60 }, holdings, { name: 'TLB', outstandingOnFile: 1200 }).params.globalOutstanding).toBe(1200);
    const platform = planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 60 }, holdings, { name: 'TLB', outstandingOnFile: null });
    expect(platform.params.globalOutstanding).toBe(600);
    expect(platform.flows.map((flow) => flow.amount)).toEqual([30, 10, 20]);
    expect(platform.warnings.join(' ')).toMatch(/platform/);
  });

  it('previews the gain on each basis against what the paid face carries', () => {
    const plan = planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 60 }, holdings, { name: 'TLB', outstandingOnFile: null });
    const gaap = plan.effects.find((effect) => effect.leg === 'paydown:P1' && effect.basis === 'GAAP')!;
    // 30 of 300 face: cost 29.40, amortization 0.30, so a gain of 0.30 at par.
    expect(gaap).toMatchObject({ face: -30, cost: -29.4, amortization: -0.3, proceeds: 30, gain: 0.3 });
  });

  it('refuses a global outstanding below what the platform holds, or a paydown above it', () => {
    expect(planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 10, globalOutstanding: 500 }, holdings, { name: 'TLB', outstandingOnFile: null }).blocking[0]).toMatch(/less than the platform/);
    expect(planPaydown({ securityId: 'S1', date: '2026-12-01', amount: 2000, globalOutstanding: 1000 }, holdings, { name: 'TLB', outstandingOnFile: null }).blocking[0]).toMatch(/more than the global/);
  });
});

describe('global activity', () => {
  const holdings = [holding('A', 'P1', 300), holding('B', 'P2', 100), holding('C', 'P3', 200)];
  const facility = { name: 'TLB', outstandingOnFile: 1000 };

  it('splits an interest payment by face over the global outstanding and sets it against what is accrued', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST', amount: 20 }, holdings, facility);
    expect(plan.blocking).toEqual([]);
    expect(plan.kind).toBe('GLOBAL_PAYDOWN');
    expect(plan.params.activity).toBe('INTEREST');
    // The platform holds 600 of 1,000: 12 of the 20, by face 3:1:2. Interest moves no face.
    expect(plan.flows.map((flow) => [flow.type, flow.amount, flow.face])).toEqual([['INTEREST', 6, null], ['INTEREST', 2, null], ['INTEREST', 4, null]]);
    const gaap = plan.effects.find((effect) => effect.leg === 'interest:P1' && effect.basis === 'GAAP')!;
    expect(gaap).toMatchObject({ proceeds: 6, face: 0, cost: 0, gain: 0, receivableBefore: 6 });
    expect(plan.title).toBe('Interest payment of 20.00 on TLB');
  });

  it('books interest paid from the commitment as loan-funded interest: new face at par, no cash', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST', paidFrom: 'COMMITMENT' }, holdings, facility);
    expect(plan.blocking).toEqual([]);
    expect(plan.flows.map((flow) => [flow.type, flow.amount, flow.face])).toEqual([['LOAN_FUNDED_INTEREST', 6, 6], ['LOAN_FUNDED_INTEREST', 2, 2], ['LOAN_FUNDED_INTEREST', 4, 4]]);
    expect(plan.effects.find((effect) => effect.leg === 'interest:P1' && effect.basis === 'GAAP')).toMatchObject({ face: 6, cost: 6, proceeds: 0, receivableBefore: 6 });
    expect(plan.params.paidFrom).toBe('COMMITMENT');
    expect(plan.title).toBe('Loan-funded interest of 12.00 on TLB');
    expect(plan.warnings.some((line) => /never goes past its commitment/.test(line))).toBe(true);
  });

  it('takes what each fund has accrued when no interest amount is given', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST' }, holdings, facility);
    expect(plan.blocking).toEqual([]);
    expect(plan.flows.map((flow) => flow.amount)).toEqual([6, 2, 4]);
    expect(plan.params).toMatchObject({ amount: 12, amountFrom: 'ACCRUED' });
    const none = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST' }, holdings.map((row) => ({ ...row, bases: row.bases.map((basis) => ({ ...basis, interestReceivable: 0 })) })), facility);
    expect(none.blocking[0]).toMatch(/No interest is accrued/);
  });

  it('says when interest received is more or less than accrued', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST', amount: 10, globalOutstanding: 600 }, holdings, facility);
    // 5, 1.67 and 3.33 against 6, 2 and 4 accrued.
    expect(plan.warnings.filter((line) => /less than/.test(line))).toHaveLength(3);
  });

  it('books a draw as new face at its price, in each fund by face', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'DRAW', amount: 100, price: 99 }, holdings, facility);
    expect(plan.blocking).toEqual([]);
    expect(plan.flows.map((flow) => [flow.type, flow.face, flow.amount])).toEqual([['DRAW', 30, 29.7], ['DRAW', 10, 9.9], ['DRAW', 20, 19.8]]);
    expect(plan.effects.find((effect) => effect.leg === 'draw:P1' && effect.basis === 'CASH')).toMatchObject({ face: 30, cost: 29.7, proceeds: 0 });
    // A draw is not capped by the outstanding: it adds to it.
    expect(planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'DRAW', amount: 5000 }, holdings, facility).blocking).toEqual([]);
  });

  it('books one holder alone at its own amount', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'FEE', amount: 50, positionId: 'P2', feeType: 'COMMITMENT_FEE' }, holdings, facility);
    expect(plan.blocking).toEqual([]);
    expect(plan.flows).toHaveLength(1);
    expect(plan.flows[0]).toMatchObject({ type: 'COMMITMENT_FEE', amount: 50, bookId: 'B', face: null });
    expect(plan.bookIds).toEqual(['B']);
  });

  it('takes a holder amount set by hand in place of its share', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'DRAW', amount: 100, amounts: { P2: 40 } }, holdings, facility);
    expect(plan.flows.map((flow) => flow.face)).toEqual([30, 40, 20]);
    expect(plan.warnings.join(' ')).toMatch(/set by hand/);
  });
});

describe('contract roll', () => {
  const contract = (id: string, attributes: Record<string, string>, extra: Partial<ContractOnFile> = {}): ContractOnFile => ({
    id, name: `Contract ${id}`, securityId: 'S1', securityName: 'Term Loan B', maturityDate: '2029-06-30', bookIds: ['A', 'B'], attributes, ...extra,
  });
  const due = contract('C1', {
    CONTRACT_SEQUENCE: '4', CONTRACT_STATUS: 'ACTIVE', CONTRACT_EFFECTIVE_DATE: '2026-09-30', CONTRACT_END_DATE: '2026-12-31',
    CONTRACT_RATE_TYPE: 'FLOATING', CONTRACT_BASE_RATE: 'SOFR_3M', CONTRACT_BASE_RATE_FIXING: '4.31', CONTRACT_SPREAD_BPS: '575',
    CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_RESET_FREQUENCY: 'QUARTERLY', CONTRACT_PAYMENT_DATE: '2026-12-31', CONTRACT_FLOOR_RATE: '1',
  });
  const fixed = contract('C2', { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '9', CONTRACT_END_DATE: '2026-12-31' }, { securityId: 'S2' });
  const rolled = contract('C3', { CONTRACT_STATUS: 'ROLLED', CONTRACT_BASE_RATE: 'SOFR_3M', CONTRACT_END_DATE: '2026-09-30' });

  it('lists live floating contracts ending in the window with no successor', () => {
    const candidates = rollCandidates([due, fixed, rolled], { from: '2026-12-01', to: '2027-01-15' });
    expect(candidates.map((row) => row.contractId)).toEqual(['C1']);
    expect(candidates[0]).toMatchObject({ endDate: '2026-12-31', resetMonths: 3, nextEnd: '2027-03-31' });
    const followed = contract('C4', { CONTRACT_BASE_RATE: 'SOFR_3M', CONTRACT_EFFECTIVE_DATE: '2026-12-31', CONTRACT_END_DATE: '2027-03-31' });
    expect(rollCandidates([due, followed], { from: '2026-12-01', to: '2027-01-15' })).toEqual([]);
  });

  it('rolls to the next period keeping every term but the fixing, and marks the old one rolled', () => {
    const candidates = rollCandidates([due], { from: '2026-12-01', to: '2027-01-15' });
    const plan = planRoll({ rolls: [{ contractId: 'C1' }] }, candidates, [due], '2026-12-04');
    expect(plan.blocking).toEqual([]);
    const next = plan.contracts[0];
    expect(next.attributes).toMatchObject({
      CONTRACT_EFFECTIVE_DATE: '2026-12-31', CONTRACT_END_DATE: '2027-03-31', CONTRACT_STATUS: 'ACTIVE', CONTRACT_SEQUENCE: '5',
      CONTRACT_SPREAD_BPS: '575', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_FLOOR_RATE: '1', CONTRACT_PAYMENT_DATE: '2027-03-31',
    });
    expect(next.attributes.CONTRACT_BASE_RATE_FIXING).toBeUndefined();
    expect(plan.changes).toEqual([{ entityId: 'C1', entityName: 'Contract C1', attributeCode: 'CONTRACT_STATUS', before: 'ACTIVE', after: 'ROLLED', validFrom: '2026-12-31' }]);
    expect(plan.warnings.join(' ')).toMatch(/curve/);
    expect(plan.bookIds).toEqual(['A', 'B']);
  });

  it('takes a fixing and changed terms into the new version', () => {
    const candidates = rollCandidates([due], { from: '2026-12-01', to: '2027-01-15' });
    const plan = planRoll({ rolls: [{ contractId: 'C1', fixing: 4.05, changes: { CONTRACT_SPREAD_BPS: '550', CONTRACT_STATUS: 'CANCELLED' } }] }, candidates, [due], '2026-12-04');
    expect(plan.contracts[0].attributes).toMatchObject({ CONTRACT_BASE_RATE_FIXING: '4.05', CONTRACT_SPREAD_BPS: '550', CONTRACT_STATUS: 'ACTIVE' });
    expect(plan.legs[0].what).toBe('Rolled with changes');
  });

  it('names the funds on its leg, and drops the old label when the terms change', () => {
    const labelled = contract('C1', { ...due.attributes, CONTRACT_LABEL: 'SOFR + 5.75%' });
    const candidates = rollCandidates([labelled], { from: '2026-12-01', to: '2027-01-15' });
    const names = new Map([['A', 'Fund A'], ['B', 'Fund B']]);
    const same = planRoll({ rolls: [{ contractId: 'C1' }] }, candidates, [labelled], '2026-12-04', names);
    expect(same.legs[0].bookName).toBe('Fund A, Fund B');
    expect(same.contracts[0].attributes.CONTRACT_LABEL).toBe('SOFR + 5.75%');
    const changed = planRoll({ rolls: [{ contractId: 'C1', changes: { CONTRACT_SPREAD_BPS: '700' } }] }, candidates, [labelled], '2026-12-04', names);
    expect(changed.contracts[0].attributes.CONTRACT_LABEL).toBeUndefined();
  });
});

describe('cross transfer', () => {
  const from = [holding('A', 'P1', 100), holding('A', 'P9', 50, { securityId: 'S9', securityName: 'Other', securityCode: 'OTH' })];

  it('carries each position out and into the fund, at a new position when it holds none', () => {
    const plan = planTransfer({ fromBookId: 'A', toBookId: 'B', date: '2026-12-01', items: [{ positionId: 'P1', face: 40 }] }, from, {
      bookId: 'B', bookName: 'Fund B', bookCode: 'FB', positions: new Map(),
    });
    expect(plan.blocking).toEqual([]);
    expect(plan.positions).toEqual([{ key: 'position:B:S1', code: 'POS-FB-TLB', name: 'Fund B: Term Loan B', bookId: 'B', security: { id: 'S1' } }]);
    const [out, into] = plan.flows;
    expect(out).toMatchObject({ type: 'TRANSFER_OUT', face: 40, bookId: 'A', accruedInterest: 0.8, carryFrom: null });
    expect(into).toMatchObject({ type: 'TRANSFER_IN', face: 40, bookId: 'B', carryFrom: out.key, carryShare: 1, position: { key: 'position:B:S1' } });
    const gaapIn = plan.effects.find((effect) => effect.leg === into.key && effect.basis === 'GAAP')!;
    expect(gaapIn).toMatchObject({ face: 40, cost: 39.2, amortization: 0.4, unrealized: 0.2, accruedInterest: 0.8, gain: 0 });
  });

  it('uses the position the fund already holds, and refuses more face than is held', () => {
    const plan = planTransfer({ fromBookId: 'A', toBookId: 'B', date: '2026-12-01', items: [{ positionId: 'P1' }] }, from, {
      bookId: 'B', bookName: 'Fund B', bookCode: 'FB', positions: new Map([['S1', { id: 'PB', name: 'B TLB' }]]),
    });
    expect(plan.positions).toEqual([]);
    expect(plan.flows[1].position).toEqual({ id: 'PB' });
    expect(planTransfer({ fromBookId: 'A', toBookId: 'B', date: '2026-12-01', items: [{ positionId: 'P1', face: 101 }] }, from, {
      bookId: 'B', bookName: 'Fund B', bookCode: 'FB', positions: new Map(),
    }).blocking[0]).toMatch(/more than/);
  });
});

describe('restructuring', () => {
  const holdings = [holding('A', 'P1', 300), holding('B', 'P2', 100)];
  const context = {
    security: { id: 'S1', name: 'Term Loan B', code: 'TLB' },
    securityAttributes: { CURRENCY: 'USD', MATURITY_DATE: '2028-06-30', SPREAD_BPS: '575' },
    contract: { id: 'C1', attributes: { CONTRACT_BASE_RATE: 'SOFR_3M', CONTRACT_SPREAD_BPS: '575', CONTRACT_SEQUENCE: '3', CONTRACT_EFFECTIVE_DATE: '2026-01-01' } },
    positions: new Map(),
    securityNames: new Map(),
  };

  it('carries over into new tranches by new face, with shares adding to one', () => {
    const plan = planRestructure({
      securityId: 'S1', date: '2026-12-01', method: 'CARRYOVER', carryAccrued: true,
      tranches: [{ key: 't1', face: 240, spreadBps: 500 }, { key: 't2', face: 120, name: 'TLB PIK', spreadBps: 900 }],
    }, holdings, context, '2026-12-04');
    expect(plan.blocking).toEqual([]);
    expect(plan.securities.map((row) => ({ code: row.code, name: row.name, spread: row.attributes.SPREAD_BPS }))).toEqual([
      { code: 'TLB-T1', name: 'Term Loan B tranche 1', spread: '500' },
      { code: 'TLB-T2', name: 'TLB PIK', spread: '900' },
    ]);
    expect(plan.contracts.map((row) => row.attributes.CONTRACT_SPREAD_BPS)).toEqual(['500', '900']);
    const ins = plan.flows.filter((flow) => flow.type === 'RESTRUCTURE_IN' && flow.bookId === 'A');
    expect(ins.map((flow) => ({ face: flow.face, share: flow.carryShare, from: flow.carryFrom }))).toEqual([
      { face: 180, share: 0.66666667, from: 'out:P1' },
      { face: 90, share: 0.33333333, from: 'out:P1' },
    ]);
    // Accrued interest of 6 (2% of 300) goes with the tranches by share.
    expect(ins.map((flow) => flow.accruedInterest)).toEqual([4, 2]);
    expect(plan.positions).toHaveLength(4);
  });

  it('at fair value sells at what the tranches are worth and realizes the difference', () => {
    const plan = planRestructure({
      securityId: 'S1', date: '2026-12-01', method: 'FAIR_VALUE',
      tranches: [{ key: 't1', face: 200, price: 95 }, { key: 't2', face: 100, price: 40 }],
    }, holdings, context, '2026-12-04');
    expect(plan.blocking).toEqual([]);
    const sale = plan.flows.find((flow) => flow.key === 'out:P1')!;
    const buys = plan.flows.filter((flow) => flow.type === 'EXCHANGE_PURCHASE' && flow.bookId === 'A');
    expect(buys.map((flow) => flow.amount)).toEqual([142.5, 30]);
    expect(sale).toMatchObject({ type: 'EXCHANGE_SALE', face: 300, amount: 172.5 });
    // Cost 294 plus amortization 3 carried; sold for 172.50: a loss of 124.50.
    expect(plan.effects.find((effect) => effect.leg === 'out:P1' && effect.basis === 'GAAP')!.gain).toBe(-124.5);
  });

  it('needs a price for each tranche at fair value', () => {
    const plan = planRestructure({ securityId: 'S1', date: '2026-12-01', method: 'FAIR_VALUE', tranches: [{ key: 't1', face: 200 }] }, holdings, context, '2026-12-04');
    expect(plan.blocking[0]).toMatch(/price/);
  });
});
