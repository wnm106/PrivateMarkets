import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Book } from '@surfaces/performance/src/lib/data';
import { defaultIncomeBasis, differsWhy, incomeStory, type IncomeData } from '@surfaces/performance/src/lib/income';
import { buildTabs, TABS } from '@surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC } from '@surfaces/performance/src/lib/adhoc';

const position = (id: string, fundId: string, dealId: string | null, sector: string | null = null) => ({ id, name: `Loan ${id}`, fundId, dealId, trancheId: null, securityId: null, issuerId: null, issuerName: null, sector, sectorFrom: sector ? 'ISSUER' : null, flows: [], marks: [] });
const book = {
  asOfDate: '2026-12-13', knowledgeDate: '2026-12-13T23:59:59.999Z', sectors: [], unmeasuredPositions: 0,
  windows: [{ key: 'ITD', label: 'Inception to date', startDate: null, endDate: '2026-12-13', netExcluded: false, total: { dimension: 'TOTAL', key: 'TOTAL', label: 'Firm', entityId: null, parentKey: null, gross: null, net: null, positionIds: [], accountIds: [] }, groups: [] }],
  funds: [{ id: 'F1', code: 'F1', name: 'Fund One', familyId: 'F1', isFamily: true, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null }, { id: 'F2', code: 'F2', name: 'Fund Two', familyId: 'F2', isFamily: true, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null }],
  positions: [position('P1', 'F1', 'D1', 'Aerospace'), position('P2', 'F1', 'D2'), position('P3', 'F2', 'D2')],
  deals: [{ id: 'D1', name: 'Osprey', sector: null }, { id: 'D2', name: 'Kestrel', sector: 'Healthcare' }], tranches: [], investors: [], accounts: [],
} as unknown as Book;

const live = (bookId: string) => ({ bookId, bookName: 'Fund One', status: 'LIVE' as const, startsOn: '2026-01-01', lastRunAt: '2026-12-13T10:00:00Z', lockedThrough: null, reason: null });
// Osprey: a $20,000 discount. GAAP accreted $12,000 of it so far; Cash realized $20,000 on a partial repayment... none yet, so no realized.
// Kestrel: repaid in full. GAAP accreted the whole $5,000; Cash realized it as gain on repayment.
const data: IncomeData = {
  from: null, to: '2026-12-13', knowledgeDate: null,
  lines: [],
  bases: [
    { code: 'CASH', label: 'Cash', kind: 'CASH', books: [live('F1')], positions: [
      { bookId: 'F1', positionId: 'P1', pnl: { interest: 80_000 }, total: 80_000 },
      { bookId: 'F1', positionId: 'P2', pnl: { interest: 10_000, realized: 5_000 }, total: 15_000 },
      { bookId: 'F1', positionId: null, pnl: { borrowing: -3_000 }, total: -3_000 },
    ] },
    { code: 'GAAP', label: 'GAAP', kind: 'GAAP', books: [live('F1')], positions: [
      { bookId: 'F1', positionId: 'P1', pnl: { interest: 82_000, amortization: 12_000, unrealized: -4_000 }, total: 90_000 },
      { bookId: 'F1', positionId: 'P2', pnl: { interest: 10_000, amortization: 5_000 }, total: 15_000 },
    ] },
  ],
};

describe('Performance Income by basis', () => {
  it('shows deals on GAAP by default and compares them with Cash', () => {
    assert.equal(defaultIncomeBasis(data), 'GAAP');
    const s = incomeStory(book, data, null);
    assert.equal(s.basis, 'GAAP');
    assert.equal(s.other, 'CASH');
  });

  it('adds each line by basis, and the difference is accretion and marks, not cash', () => {
    const s = incomeStory(book, data, null);
    const line = (key: string) => s.lines.find((l) => l.key === key)!;
    assert.deepEqual(line('amortization').byBasis, { CASH: 0, GAAP: 17_000 });
    assert.deepEqual(line('realized').byBasis, { CASH: 5_000, GAAP: 0 });
    assert.deepEqual(s.totals, { CASH: 95_000, GAAP: 105_000 });
    assert.equal(s.diff, 10_000);
    // A fully repaid loan books the same on both bases: accretion on GAAP equals the gain Cash realized.
    const kestrel = s.groups.find((d) => d.label === 'Kestrel')!;
    assert.equal(kestrel.diff, 0);
    const osprey = s.groups.find((d) => d.label === 'Osprey')!;
    assert.equal(osprey.diff, 10_000);
    assert.match(differsWhy(osprey, 'GAAP', 'Cash'), /GAAP accreted \$12,000 of discount/);
  });

  it('groups by deal, fund or sector, and every grouping adds to the same total', () => {
    const two: IncomeData = { ...data, bases: data.bases.map((b) => ({ ...b, positions: [...b.positions, { bookId: 'F2', positionId: 'P3', pnl: { interest: 1_000 }, total: 1_000 }] })) };
    const byDeal = incomeStory(book, two, null, 'deal');
    assert.equal(byDeal.groupBy, 'deal');
    assert.deepEqual(byDeal.groups.map((g) => [g.label, g.holdings.length, g.path]), [['Osprey', 1, '/deals/D1'], ['Kestrel', 2, '/deals/D2']]);
    const byFund = incomeStory(book, two, null, 'fund');
    assert.deepEqual(byFund.groups.map((g) => [g.label, g.totals.GAAP, g.path]), [['Fund One', 105_000, '/funds/F1/overview?view=fund'], ['Fund Two', 1_000, '/funds/F2/overview?view=fund']]);
    // Sector: the position's issuer industry first, else the deal's own sector.
    const bySector = incomeStory(book, two, null, 'sector');
    assert.deepEqual(bySector.groups.map((g) => [g.label, g.totals.GAAP]), [['Aerospace', 90_000], ['Healthcare', 16_000]]);
    for (const s of [byDeal, byFund, bySector]) assert.deepEqual(s.totals, { CASH: 96_000, GAAP: 106_000 });
  });

  it('leaves out ledger lines on no measured position, and counts them', () => {
    const s = incomeStory(book, data, 'CASH');
    assert.equal(s.basis, 'CASH');
    assert.equal(s.unmatchedCount, 1);
    assert.deepEqual(s.unmatched, { CASH: -3_000 });
    assert.equal(s.fundsWithBooks, 1);
    assert.equal(s.fundsMeasured, 2);
  });

  it('publishes the Income tab with the other tabs, null until it loads', () => {
    const base = { book, windowKey: 'ITD', adhoc: { book, spec: DEFAULT_SPEC, stale: false } };
    assert.ok(TABS.includes('income'));
    const before = buildTabs({ ...base, income: { data: null, basis: null } });
    assert.equal(before.income.data, null);
    const tabs = buildTabs({ ...base, income: { data, basis: null } });
    const income = tabs.income.data as { shownOn: string; groupedBy: string; total: Record<string, number>; rows: Array<{ deal: string; why?: string }> };
    assert.equal(income.shownOn, 'GAAP');
    assert.equal(income.groupedBy, 'deal');
    assert.deepEqual(income.total, { Cash: 95_000, GAAP: 105_000, difference: 10_000 });
    assert.deepEqual(income.rows.filter((r) => r.why).map((r) => r.deal), ['Osprey']);
    const bySector = buildTabs({ ...base, income: { data, basis: null, groupBy: 'sector' } }).income.data as { groupedBy: string; rows: Array<Record<string, unknown>> };
    assert.equal(bySector.groupedBy, 'sector');
    assert.equal(bySector.rows[0].sector, 'Aerospace');
    assert.ok(tabs.income.howToRead?.includes('accretes'));
  });
});
