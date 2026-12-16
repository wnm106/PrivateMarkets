import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupBook, type BookPosition } from '@tapestrai/graphql/src/lib/performance';
import type { Book, Group } from '@surfaces/performance/src/lib/data';
import { contextFor, dealSecurities, sectorDealSecurities, vehicleDealSecurities } from '@surfaces/performance/src/lib/view';
import { overviewStory, portfolioStory } from '@surfaces/performance/src/lib/stories';
import { buildTabs } from '@surfaces/performance/src/lib/publish';
import { resolveScope } from '@surfaces/performance/src/lib/scope';
import { DEFAULT_SPEC } from '@surfaces/performance/src/lib/adhoc';

// Two families. D1 is measured in A; its tranche T1b has a position in A with nothing put in.
// D2 (in B) sits on a tranche but had nothing put in: one position with a value only, one with nothing.
// D3 is measured in B. P5 in A has no industry.
const end = '2025-12-31';
const pos = (id: string, fundId: string, dealId: string | null, trancheId: string | null, sector: string | null, out: number, value: number): BookPosition =>
  ({ id, fundId, dealId, trancheId, sector, flows: out ? [{ date: '2024-01-01', amount: -out }] : [], values: value ? { [end]: value } : {} });
const positions = [
  pos('P1', 'A', 'D1', 'T1', 'Software', 100, 120),
  pos('P1b', 'A', 'D1', 'T1b', 'Software', 0, 0),
  pos('P2', 'B', 'D2', 'T2', null, 0, 30),
  pos('P2b', 'B', 'D2', 'T2', null, 0, 0),
  pos('P3', 'B', 'D3', 'T3', 'Healthcare', 50, 60),
  pos('P5', 'A', null, null, null, 10, 11),
];
const names: Record<string, string> = { A: 'Alpha Fund', B: 'Beta Fund', D1: 'Atlas Logistics', D2: 'Cordova Foods', D3: 'Project Linden', T1: 'Atlas Logistics: Term Loan', T1b: 'Atlas Logistics: Revolver', T2: 'Cordova Foods: Term Loan', T3: 'Project Linden: Term Loan' };
const label = (g: Omit<Group, 'label'>) => ({ ...g, label: g.dimension === 'SECTOR' ? g.key : names[g.entityId ?? ''] ?? g.key }) as Group;
const fund = (id: string) => ({ id, code: id, name: names[id], familyId: id, isFamily: false, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null });

function bookOf(fundIds: string[]): Book {
  const kept = positions.filter((p) => fundIds.includes(p.fundId));
  const solved = groupBook({ positions: kept, accounts: [], familyOf: (id) => id, window: { key: 'ITD', label: 'Inception to date', start: null, end } });
  return {
    asOfDate: end, knowledgeDate: `${end}T23:59:59.999Z`, sectors: [], unmeasuredPositions: 0,
    windows: [{ key: 'ITD', label: 'Inception to date', startDate: null, endDate: end, netExcluded: false, total: label(solved.total), groups: solved.groups.map(label) }],
    funds: fundIds.map(fund),
    positions: kept.map((p) => ({ id: p.id, name: p.id, fundId: p.fundId, dealId: p.dealId, trancheId: p.trancheId ?? null, securityId: null, issuerId: null, issuerName: p.dealId ? names[p.dealId] : null, sector: p.sector, sectorFrom: p.sector ? 'ISSUER' as const : null, flows: [], marks: [] })),
    deals: ['D1', 'D2', 'D3'].map((id) => ({ id, name: names[id], sector: null })),
    tranches: [['T1', 'D1'], ['T1b', 'D1'], ['T2', 'D2'], ['T3', 'D3']].map(([id, dealId]) => ({ id, name: names[id], dealId })),
    investors: [], accounts: [],
  } as unknown as Book;
}

const firm = bookOf(['A', 'B']);
const ctx = contextFor(firm, firm.windows[0]);

describe('Portfolio lists only what is measured', () => {
  it('leaves deals with nothing put in out of the rows, and lists them apart with why', () => {
    const s = portfolioStory(ctx);
    assert.deepEqual(s.deals.map((d) => d.deal.key), ['D1', 'D3']);
    assert.deepEqual(s.notMeasured, [{ dealId: 'D2', name: 'Cordova Foods', valueOnly: 1, empty: 1 }]);
    assert.deepEqual(s.sectors.map((g) => g.key).sort(), ['Healthcare', 'Software', 'Unclassified']);
  });

  it('counts only measured securities and measured positions with no industry', () => {
    const s = portfolioStory(ctx);
    assert.deepEqual(dealSecurities(ctx, s.deals.find((d) => d.deal.key === 'D1')!).map((r) => r.name), ['Term Loan']);
    assert.deepEqual(vehicleDealSecurities(ctx, 'B').deals.map((d) => d.dealId), ['D3']);
    assert.deepEqual(sectorDealSecurities(ctx, 'Unclassified').deals, []);
    // P2 and P2b have no industry but nothing measured; P5 is the only measured one.
    assert.equal(s.unmapped, 1);
  });

  it('measures over the pick and ties its total to Overview', () => {
    const where = resolveScope(ctx, 'B');
    const scoped = bookOf(['B']);
    const tabs = buildTabs({ book: firm, windowKey: 'ITD', adhoc: { book: null, spec: DEFAULT_SPEC, stale: false }, overview: { scope: 'B', book: scoped } });
    const data = tabs.portfolio.data as { scope: { name: string }; total: { value: number }; deals: Array<{ deal: string }>; notMeasured: { deals: Array<{ deal: string }> } };
    assert.equal(data.scope.name, where.name);
    assert.deepEqual(data.deals.map((d) => d.deal), ['Project Linden']);
    assert.deepEqual(data.notMeasured.deals.map((d) => d.deal), ['Cordova Foods']);
    const sctx = contextFor(scoped, scoped.windows[0]);
    assert.equal(data.total.value, overviewStory(sctx, { ctx: null, heldOut: [] }, where).total.gross!.closing);
    assert.equal(data.total.value, 60);
  });
});
