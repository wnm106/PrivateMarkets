import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { capStructureTab, capStructureView, type Loaded } from './capital-structure';
import type { PeInvestment } from '../../../../surfaces/security/src/lib/pe';

const loaded: Loaded = {
  projectedAfter: '2026-12-18',
  quarters: [],
  periods: [{
    structureId: 'cs1', structureName: 'Co capital structure', statementId: 'st1', end: '2026-09-30',
    enterpriseValue: 1_416_000_000, valuationBasis: '12x LTM EBITDA', ltmEbitda: 118_000_000, cash: 103_000_000, statementDebt: 710_800_000,
    tranches: [
      { id: 't1', name: 'Term Loan B', priority: 1, lien: '1st lien senior secured', isEquity: false, holder: 'Lenders', commitment: 460_000_000, outstanding: 450_800_000, coupon: 'SOFR + 475 bps', securityId: 'sec-tlb', kind: 'SENIOR_DEBT' },
      { id: 't2', name: 'Common Units', priority: 5, lien: 'Common equity', isEquity: true, holder: 'Our funds', commitment: 523_240_000, outstanding: 523_240_000, coupon: null, securityId: 'sec-com', kind: 'COMMON', units: 34_000_000, issuePrice: 10 },
    ],
  }],
};
const pe = {
  ok: true,
  ownership: { fdUnits: 34_000_000, ourFdPct: 79.9, byKind: [{ kind: 'FUND', label: 'Our funds', fdPct: 79.9, valueNow: 500_000_000, holders: 1 }] },
  classes: [{ id: 'sec-com', name: 'Common Units', kind: 'COMMON', fdPct: 70.5, valueNow: 523_240_000 }],
  holders: [{ id: 'p1', classId: 'sec-com', name: 'Fund V', fundName: 'Fund V', ours: true, kind: 'FUND', kindLabel: 'Our funds', units: 19_000_000, pctOfClass: 55.9, fdPct: 39.4, cost: 190_000_000, valueNow: 340_799_552, hypothetical: false }],
  valueNow: { date: '2026-12-18', enterpriseValue: 1_416_000_000, cash: 103_000_000, equityValue: 808_200_000, commonPerUnit: 18.02, toUs: 755_649_030, steps: [{ classId: 'sec-com', name: 'Common Units', kind: 'COMMON', kindLabel: 'Common equity', rank: 5, claim: null, paid: 523_240_000, shortfall: 0, perUnit: 18.02, converted: false, toUs: 340_799_552 }] },
} as unknown as PeInvestment;

describe('capital structure tab story', () => {
  it('defaults to the credit lens for debt and publishes the shared stack points', () => {
    const view = capStructureView(loaded, { basis: 'drawn', picked: null, asOfDate: '2026-12-18', tranches: [] });
    const tab = capStructureTab({ borrowerId: 'co1', borrowerName: 'Co', loading: false, loaded, basis: 'drawn', holds: {}, view });
    const data = tab.data as any;
    assert.equal(data.lens, 'credit');
    assert.equal(data.levels[0].leverageThrough, Number((450_800_000 / 118_000_000).toFixed(2)));
    assert.equal(data.levels[1].equity, true);
  });

  it('opens the equity lens with holders, FD, cost and value at the mark when the deal has PE data', () => {
    const view = capStructureView(loaded, { basis: 'drawn', picked: null, asOfDate: '2026-12-18', tranches: [] });
    const tab = capStructureTab({ borrowerId: 'co1', borrowerName: 'Co', loading: false, loaded, basis: 'drawn', holds: {}, view, pe });
    const data = tab.data as any;
    assert.equal(data.lens, 'equity');
    assert.equal(data.ourFdPct, 79.9);
    const common = data.levels[1].tranches[0];
    assert.equal(common.kind, 'COMMON');
    assert.equal(common.units, 34_000_000);
    assert.equal(common.fullyDilutedPct, 70.5);
    assert.equal(common.cost, 190_000_000);
    assert.equal(common.valueAtMark, 523_240_000);
    assert.equal(common.holders[0].holder, 'Fund V');
    assert.equal(data.ownershipByKind[0].kind, 'Our funds');
    assert.equal(data.waterfallNow.steps[0].paid, 523_240_000);
  });
});
