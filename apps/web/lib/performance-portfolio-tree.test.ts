import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupBook, type BookPosition } from '@tapestrai/graphql/src/lib/performance';
import type { Book, Group } from '@surfaces/performance/src/lib/data';
import { contextFor, dealSecurities, dealTree, sectorDealSecurities, securityName, vehicleDealSecurities } from '@surfaces/performance/src/lib/view';
import { buildTabs } from '@surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC } from '@surfaces/performance/src/lib/adhoc';

// Deal D1 has two tranches, T1 held by A1 and B, T2 held by A1 alone. B's issuer sits in another sector.
// P4 is on no deal.
const end = '2025-12-31';
const pos = (id: string, fundId: string, dealId: string | null, trancheId: string | null, sector: string, out: number, value: number): BookPosition =>
  ({ id, fundId, dealId, trancheId, sector, flows: [{ date: '2024-01-01', amount: -out }], values: { [end]: value } });
const positions = [
  pos('P1', 'A1', 'D1', 'T1', 'Software', 100, 120),
  pos('P2', 'A1', 'D1', 'T2', 'Software', 50, 45),
  pos('P3', 'B', 'D1', 'T1', 'Healthcare', 40, 48),
  pos('P4', 'A1', null, null, 'Software', 10, 11),
];
const names: Record<string, string> = { A1: 'Alpha Main', B: 'Beta Income', D1: 'Project One', T1: 'Project One: Term Loan', T2: 'Project One: Delayed Draw Term Loan', P1: 'P1', P2: 'P2', P3: 'P3', P4: 'Loose note' };
const solved = groupBook({ positions, accounts: [], familyOf: (id) => id, window: { key: 'ITD', label: 'Inception to date', start: null, end } });
const label = (g: Omit<Group, 'label'>) => ({ ...g, label: g.dimension === 'SECTOR' ? g.key : names[g.entityId ?? ''] ?? g.key }) as Group;
const book = {
  asOfDate: end, knowledgeDate: `${end}T23:59:59.999Z`, sectors: ['Software', 'Healthcare'], unmeasuredPositions: 0,
  windows: [{ key: 'ITD', label: 'Inception to date', startDate: null, endDate: end, netExcluded: false, total: label(solved.total), groups: solved.groups.map(label) }],
  funds: [
    { id: 'A1', code: 'A1', name: 'Alpha Main', familyId: 'A1', isFamily: false, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null },
    { id: 'B', code: 'B', name: 'Beta Income', familyId: 'B', isFamily: false, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null },
  ],
  positions: positions.map((p) => ({ id: p.id, name: names[p.id], fundId: p.fundId, dealId: p.dealId, trancheId: p.trancheId ?? null, securityId: null, issuerId: null, issuerName: null, sector: p.sector, sectorFrom: 'ISSUER' as const, flows: [], marks: [] })),
  deals: [{ id: 'D1', name: 'Project One', sector: null }],
  tranches: [{ id: 'T1', name: names.T1, dealId: 'D1' }, { id: 'T2', name: names.T2, dealId: 'D1' }],
  investors: [], accounts: [],
} as unknown as Book;
const ctx = contextFor(book, book.windows[0]);
const sum = (groups: Group[]) => groups.reduce((s, g) => s + (g.gross?.closing ?? 0), 0);

describe('Portfolio security drill-down', () => {
  it('reads a security under its deal without the deal name in front', () => {
    assert.equal(securityName('Project One: Term Loan', 'Project One'), 'Term Loan');
    assert.equal(securityName('Term Loan', 'Project One'), 'Term Loan');
  });

  it('Deal: each security pooled across every vehicle, adding up to the deal', () => {
    const [node] = dealTree(ctx);
    const rows = dealSecurities(ctx, node);
    assert.deepEqual(rows.map((r) => r.name), ['Term Loan', 'Delayed Draw Term Loan']);
    assert.equal(rows[0].group.dimension, 'TRANCHE');
    assert.deepEqual([...rows[0].group.positionIds].sort(), ['P1', 'P3']);
    assert.equal(sum(rows.map((r) => r.group)), node.deal.gross!.closing);
  });

  it('Fund: vehicle, then deal, then the securities that vehicle holds, and its loose positions', () => {
    const { deals, loose } = vehicleDealSecurities(ctx, 'A1');
    assert.equal(deals.length, 1);
    assert.equal(deals[0].group.dimension, 'DEAL_FUND');
    assert.deepEqual(deals[0].securities.map((s) => [s.name, s.group.dimension, s.group.gross!.closing]), [['Term Loan', 'TRANCHE_FUND', 120], ['Delayed Draw Term Loan', 'TRANCHE_FUND', 45]]);
    assert.deepEqual(loose.map((g) => g.key), ['P4']);
    assert.equal(vehicleDealSecurities(ctx, 'B').deals[0].securities[0].group.gross!.closing, 48);
  });

  it('Sector: sector, then the deal in that sector, then its securities there', () => {
    const software = sectorDealSecurities(ctx, 'Software');
    assert.equal(software.deals[0].group.dimension, 'SECTOR_DEAL');
    assert.equal(software.deals[0].group.gross!.closing, 165);
    assert.deepEqual(software.deals[0].securities.map((s) => [s.name, s.group.gross!.closing]), [['Term Loan', 120], ['Delayed Draw Term Loan', 45]]);
    assert.deepEqual(software.loose.map((g) => g.key), ['P4']);
    const health = sectorDealSecurities(ctx, 'Healthcare');
    assert.deepEqual(health.deals[0].securities.map((s) => [s.name, s.group.gross!.closing]), [['Term Loan', 48]]);
  });

  it('publishes all three trees to the assistant', () => {
    const tabs = buildTabs({ book, windowKey: 'ITD', adhoc: { book: null, spec: DEFAULT_SPEC, stale: false } });
    const data = tabs.portfolio.data as { deals: Array<{ securities: unknown[] }>; byFund: Array<{ deals: Array<{ securities: unknown[] }> }>; bySector: Array<{ sector: string; deals: unknown[] }> };
    assert.equal(data.deals[0].securities.length, 2);
    assert.equal(data.byFund.find((v) => v.deals.length)!.deals[0].securities.length, 2);
    assert.deepEqual(data.bySector.map((s) => s.sector).sort(), ['Healthcare', 'Software']);
  });
});
