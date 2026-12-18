import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { paneTabs } from '@tapestrai/graphql/src/lib/pane-summary';
import { DEAL_PANE } from './pane';

/** A deal read the way read_surface returns it (Project Brightwater's figures on Dec 16). */
const tabs = {
  narrative: { label: 'Narrative', data: { reports: [] } },
  compliance: { label: 'Compliance', data: { scope: ['A'], proForma: true, nothingSaved: false, entityType: 'Fund', asOfDate: '2026-12-16', testsTotal: 131,
    entities: [{ entity: 'A', tests: 131, hardBreaches: 0, warnings: 2, notScored: 0 }], tests: [] } },
  memo: { label: 'IC memo', data: { section: 'recommendation', status: 'DRAFT', team: 'S. Okafor', icDate: '2027-02-24', recommendation: 'Approve', baseRate: 4.3, holdYears: 3, expectedMoic: 1.3, blendedIrr: 10.1,
    approvals: [{ member: 'A', decision: 'APPROVED' }, { member: 'B', decision: 'PENDING' }], openItems: [{ title: 'x', status: 'OPEN' }, { title: 'y', status: 'DONE' }] } },
  capStructure: { label: 'Capital structure', data: { borrower: 'Brightwater Health', period: '2026-09-30', projected: false, basis: 'drawn', valueBase: 'enterprise value',
    enterpriseValue: 582_800_000, valuationBasis: '10.2x LTM EBITDA', ltmEbitda: 58_091_000, totalDebt: 290_000_000,
    leverage: [{ label: 'First lien', debt: 250_000_000, turns: 4.3 }, { label: 'Total debt', debt: 290_000_000, turns: 4.99 }, { label: 'Net of cash', debt: 270_000_000, turns: 4.65 }] } },
  capital: { label: 'Allocation', data: { deal: { stage: 'DILIGENCE', strategy: 'DIRECT_LENDING', closeDate: '2026-12-19', facilitySize: 250_000_000, targetHold: 125_000_000, allocated: 125_000_000, unallocated: 0 },
    booking: { confirmed: false } } },
};

describe('deal pane summary', () => {
  it('shows Allocation, Capital structure, IC memo and Compliance first, with the picked figures', () => {
    const pane = paneTabs(tabs, DEAL_PANE);
    assert.deepEqual(pane.map((tab) => tab.label), ['Allocation', 'Capital structure', 'IC memo', 'Compliance']);
    const facts = Object.fromEntries(pane.map((tab) => [tab.label, Object.fromEntries(tab.facts.map((fact) => [fact.label, fact.value]))]));
    assert.deepEqual(facts.Allocation, {
      Stage: 'DILIGENCE', 'Close date': '2026-12-19', 'Facility size': 250_000_000, 'Target hold': 125_000_000, Allocated: 125_000_000, Unallocated: 0,
      Strategy: 'DIRECT_LENDING', 'Booked into funds': false,
    });
    assert.deepEqual([facts['Capital structure']['Total leverage'], facts['Capital structure']['Net leverage'], facts['Capital structure']['LTM EBITDA']], [4.99, 4.65, 58_091_000]);
    assert.deepEqual([facts['IC memo'].Approvals, facts['IC memo']['Open items'], facts['IC memo']['Hold period'], facts['IC memo']['Blended IRR']], ['1 of 2 approved', 1, '3 years', 10.1]);
    assert.deepEqual([facts.Compliance.Status, facts.Compliance.Tests, facts.Compliance['Funds tested']], ['2 warnings', 131, 1]);
  });

  it('moves the next tab up when the rules do not render one', () => {
    const { memo: _memo, ...rest } = tabs;
    const pane = paneTabs({ ...rest, performance: { label: 'Performance', data: { grossIrr: 0.12 } } }, DEAL_PANE);
    assert.deepEqual(pane.slice(0, 4).map((tab) => tab.label), ['Allocation', 'Capital structure', 'Compliance', 'Performance']);
  });
});
