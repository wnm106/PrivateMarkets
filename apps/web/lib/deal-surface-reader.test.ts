import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readableSurfaceIndex } from '@tapestrai/graphql/src/lib/surface-reader';
import { DEAL_TAB_INFO, readDealTabs } from './deal-surface-reader';
import type { Run } from './deal-tabs/common';

const preview = {
  dealName: 'Project Alder', description: null, stage: 'ALLOCATION', strategy: 'DIRECT_LENDING',
  borrower: 'Alder Co', borrowerId: null, sponsor: null, sponsorId: null, pricing: 'S+575', oid: '98', leverage: '4.0x / 5.0x',
  maturity: '2031-06-30', closeDate: '2026-12-15',
  facilitySize: 100_000_000, targetHold: 40_000_000, allocated: 30_000_000, unallocated: 10_000_000,
  tranches: [{ id: 't1', name: 'Term Loan', label: 'Term Loan', size: 100_000_000, holdPct: 40, targetAmount: 40_000_000, allocated: 30_000_000, unfunded: false, instrumentType: 'LOAN', pricing: 'S+575' }],
  rows: [{
    fundId: 'f1', fundName: 'Fund I', parentFundId: null, level: 'PORTFOLIO', availableCapital: 50_000_000, nav: 200_000_000, total: 30_000_000,
    cells: [{ trancheId: 't1', eligible: true, amount: 30_000_000, systemAmount: 30_000_000, capReason: null, overridden: false }],
  }],
  adjustments: [], capacities: [], errors: [],
};

const memo = {
  dealId: 'd1', clientId: 'c1', issuerId: 'i1', memoStatus: 'CIRCULATED', team: 'Credit', icDate: '2026-12-01', sector: 'Software',
  baseRate: 4.3, holdYears: 4, expectedMoic: 1.4, blendedIrr: 11.2, recommendation: 'Approve',
  points: [], capitalItems: [], periods: [], approvals: [{ id: 'a1', member: 'Chair', role: 'CHAIR', decision: 'APPROVED', decidedOn: '2026-12-01', sortOrder: 1 }],
  openItems: [], trancheYields: [], errors: [],
};

/** Answers the board's preview and the memo; every other query fails, as a tab whose data is missing would. */
function fakeRun(seen: string[]): Run {
  return async <T,>(query: string) => {
    const name = /query\s+(\w+)/.exec(query)?.[1] || /mutation\s+(\w+)/.exec(query)?.[1] || 'unknown';
    seen.push(name);
    if (query.includes('previewAllocation(')) return { data: { previewAllocation: preview } as T };
    if (query.includes('icMemo(')) return { data: { icMemo: memo } as T };
    return { error: { message: `${name} is not answered in this test` } };
  };
}

describe('deal surface reader', () => {
  it('describes the deal page among the surfaces read_surface can read', () => {
    assert.match(readableSurfaceIndex(), /^Deal page: .*capital \(Allocation\)/m);
    for (const key of ['capital', 'memo', 'closing', 'syndicate', 'compliance']) assert.ok(key in DEAL_TAB_INFO, key);
  });

  it('reads the open tabs with the page builders, stage and hold included', async () => {
    const seen: string[] = [];
    const tabs = await readDealTabs(fakeRun(seen), 'd1', { open: new Set(['capital', 'memo', 'closing']), requested: null, asOfDate: '2026-11-29' });
    assert.deepEqual(Object.keys(tabs).sort(), ['capital', 'closing', 'memo']);

    const capital = tabs.capital.data as { deal: Record<string, unknown>; portfolios: Array<{ portfolio: string; total: number }> };
    assert.equal(tabs.capital.label, 'Allocation');
    assert.deepEqual(capital.deal, {
      stage: 'ALLOCATION', strategy: 'DIRECT_LENDING', closeDate: '2026-12-15',
      facilitySize: 100_000_000, targetHold: 40_000_000, allocated: 30_000_000, unallocated: 10_000_000,
    });
    assert.deepEqual(capital.portfolios.map((row) => [row.portfolio, row.total]), [['Fund I', 30_000_000]]);

    const ic = tabs.memo.data as { status: string; approvals: Array<{ decision: string }> };
    assert.equal(ic.status, 'CIRCULATED');
    assert.deepEqual(ic.approvals.map((row) => row.decision), ['APPROVED']);

    // A tab whose load fails says so instead of failing the whole read.
    assert.match(String((tabs.closing.data as { note: string }).note), /could not be read/);
    // The preview is read once for every tab.
    assert.equal(seen.filter((name) => name === 'PreviewAllocation').length, 1);
  });

  it('reads only the tabs asked for', async () => {
    const tabs = await readDealTabs(fakeRun([]), 'd1', { open: new Set(['capital', 'memo', 'closing']), requested: new Set(['memo']) });
    assert.deepEqual(Object.keys(tabs), ['memo']);
  });
});
