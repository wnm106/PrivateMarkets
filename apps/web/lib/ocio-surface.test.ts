import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Commitment, Deal, Fund, OcioData, Taxonomy } from '@surfaces/ocio/src/lib/types';
import { emptyMatrix } from '@surfaces/ocio/src/lib/types';
import { actualMap, bandStatus, buildTrees, childSums, effUsd, measureStatus } from '@surfaces/ocio/src/lib/tree';
import { pacingOf, yearTarget } from '@surfaces/ocio/src/lib/pacing';
import { profileFor, runAllocation } from '@surfaces/ocio/src/lib/sharing';
import { readingsOf, rulesFromSnapshot, type SnapshotLine } from '@surfaces/ocio/src/lib/compliance';
import { standingsForFund } from './capacity-view';
import { knowledgeArg, shapeData, targetChanges } from '@surfaces/ocio/src/lib/data';
import { summarize } from '@surfaces/ocio/src/lib/summary';
import { buildClientTabs, buildPipelineTabs } from '@surfaces/ocio/src/lib/publish';
import { attestState, standingOf } from '@surfaces/ocio/src/lib/eligibility';
import { bookLines } from '@surfaces/ocio/src/lib/data';
import { cannotApprove, cannotCancel, directionOf, positionCode } from '@surfaces/ocio/src/lib/trades';
import { dealViews, pendingLines } from '@surfaces/ocio/src/lib/pipeline';

const tax: Taxonomy = {
  strategy: [
    { code: 'PE', label: 'Private Equity', parent: null, level: 1 },
    { code: 'BUYOUT', label: 'Buyout', parent: 'PE', level: 2 },
    { code: 'VC', label: 'Venture Capital', parent: 'PE', level: 2 },
  ],
  structure: [
    { code: 'PRIMARY', label: 'Primary', parent: null, level: 1 },
    { code: 'SECONDARY', label: 'Secondary', parent: null, level: 1 },
  ],
  region: [{ code: 'NA', label: 'North America', parent: null, level: 1 }],
  labels: { PE: 'Private Equity', BUYOUT: 'Buyout', VC: 'Venture Capital', PRIMARY: 'Primary', SECONDARY: 'Secondary', NA: 'North America' },
};
const trees = buildTrees(tax);

function fund(id: string, over: Partial<Fund> = {}): Fund {
  return {
    id, code: id, name: id, kind: 'sleeve', parentId: 'client', programUsd: 1_000_000_000, programN: 20, basis: 'PROGRAM',
    annual: 200_000_000, start: '2024-01-01', end: '2029-01-01', overrides: {}, matrix: emptyMatrix(), targets: {}, currency: 'USD', eligible: true, ...over,
  };
}

function commitment(id: string, sleeveId: string, amount: number, date: string, st = 'BUYOUT'): Commitment {
  return {
    id, code: id, name: id, sleeveId, amount, date, currency: 'USD', allocationYear: `${date.slice(0, 4)} Allocation`, followOn: false,
    contractual: 'Cleared', esg: 'Compliant', strategyReview: 'Pass', securityId: `s-${id}`, asset: id, manager: 'M',
    tags: { cat: 'PRIMARY', ac: 'PE', st, sub: null, rg: 'NA', ty: null, det: null },
    investmentType: 'Primary Fund', market: 'US', country: 'None', geo: 'US', sector: 'Industrials', fundSize: null, firstTime: false,
    relationship: 'Third Party', listed: false, fof: false, vintage: date.slice(0, 4),
    securityCode: `SEC-${id}`, holdingId: id, trade: null, isNew: true,
  };
}

describe('OCIO target math', () => {
  it('builds the strategy tree as category, asset class and strategy', () => {
    assert.deepEqual(trees.roots.strategy.children.map((n) => n.key), ['PRIMARY', 'SECONDARY']);
    assert.ok(trees.nodes.strategy['PRIMARY/PE/BUYOUT']);
    assert.ok(trees.nodes.region['NA/PE']);
  });

  it('reads a percent target against the level above on the parent basis', () => {
    const f = fund('a', { basis: 'PARENT_LEVEL' });
    f.matrix.strategy['PRIMARY'] = { usd: 600_000_000 };
    f.matrix.strategy['PRIMARY/PE'] = { pct: 50 };
    assert.equal(effUsd(f, 'strategy', trees.nodes.strategy['PRIMARY/PE']), 300_000_000);
    assert.equal(effUsd(fund('b', { matrix: { ...emptyMatrix(), strategy: { 'PRIMARY/PE': { pct: 50 } } } }), 'strategy', trees.nodes.strategy['PRIMARY/PE']), 500_000_000);
  });

  it('judges a band below its min, in range and above its max', () => {
    assert.equal(bandStatus(5, 10, 20, 30).cls, 'below');
    assert.equal(bandStatus(15, 10, 20, 30).cls, 'in');
    assert.equal(bandStatus(20, 10, 20, 30).cls, 'at');
    assert.equal(bandStatus(31, 10, 20, 30).cls, 'above');
    assert.equal(bandStatus(5, null, null, null).cls, 'none');
  });

  it('measures actuals at every level a commitment counts toward', () => {
    const f = fund('a');
    f.matrix.strategy['PRIMARY'] = { usdMax: 100_000_000 };
    const A = actualMap([commitment('c1', 'a', 80_000_000, '2025-01-01'), commitment('c2', 'a', 40_000_000, '2025-02-01', 'VC')], 'strategy');
    assert.equal(A['PRIMARY'].usd, 120_000_000);
    assert.equal(A['PRIMARY/PE/VC'].n, 1);
    assert.equal(measureStatus(f, 'strategy', trees.nodes.strategy['PRIMARY'], A, 'usd').st.cls, 'above');
  });

  it('compares the next level’s targets with the row', () => {
    const f = fund('a');
    f.matrix.strategy['PRIMARY'] = { usd: 400_000_000 };
    f.matrix.strategy['PRIMARY/PE'] = { usd: 300_000_000 };
    const [s] = childSums(f, 'strategy', trees.nodes.strategy['PRIMARY']);
    assert.equal(s.sym, '$');
    assert.equal(s.tone, 'under');
  });

});

describe('OCIO targets are records, one attribute per value', () => {
  const empty = { edges: [] };
  const target = (id: string, hierarchy: string, level: string, values: Record<string, unknown>) => ({
    node: {
      id, entityCode: id, entityName: `Sleeve · ${hierarchy} · ${level}`,
      attributes: { OCIO_TARGET_HIERARCHY: hierarchy, OCIO_TARGET_LEVEL: level, ...values },
      childRelationships: [{ childEntityId: 'f1', relationshipCode: 'OCIO_TARGET_FUND' }],
    },
  });

  it('reads each minimum, target and maximum from its own attribute on the level’s record', () => {
    const data = shapeData({
      funds: { edges: [{ node: { id: 'f1', entityCode: 'F1', entityName: 'Sleeve', attributes: { OCIO_TARGET_PERCENT_BASIS: 'PROGRAM', FUND_TOTAL_COMMITMENTS: '1000' }, parentRelationships: [] } }] },
      targets: { edges: [
        target('t1', 'STRATEGY', 'PRIMARY/PE', { OCIO_TARGET_USD_MIN: '5', OCIO_TARGET_PCT: { value: '40', value_numeric: 40 } }),
        target('t2', 'PROGRAM', 'TOTAL', { OCIO_TARGET_COUNT_MAX: '30' }),
        target('t3', 'YEAR', '2027', { OCIO_TARGET_USD: '150000000' }),
        target('t4', 'REGION', 'NA', {}),
        target('t5', 'UNKNOWN', 'X', { OCIO_TARGET_USD: '1' }),
      ] },
      positions: empty, securities: empty, deals: empty, tranches: empty, plans: empty,
      strategyList: null, structureList: null, regionList: null, stageList: null,
    } as Parameters<typeof shapeData>[0]);
    const [f] = data.funds;
    assert.deepEqual(f.matrix.strategy, { 'PRIMARY/PE': { usdMin: 5, pct: 40 } });
    assert.deepEqual(f.matrix.program, { nMax: 30 });
    assert.deepEqual(f.overrides, { 2027: 150_000_000 });
    // A level whose record holds no value yet is not a target, but its record is known so the next edit reuses it.
    assert.deepEqual(f.matrix.region, {});
    assert.equal(f.targets['region|NA'].id, 't4');
    assert.equal(f.targets['strategy|PRIMARY/PE'].id, 't1');
    assert.equal(f.targets['program|'].id, 't2');
    assert.equal(f.targets['year|2027'].id, 't3');
  });

  it('a fund belongs to the surface when it has a percent basis, not a stored document', () => {
    const data = shapeData({
      funds: { edges: [{ node: { id: 'x', entityCode: 'X', entityName: 'Not OCIO', attributes: { FUND_TOTAL_COMMITMENTS: '1' }, parentRelationships: [] } }] },
      targets: empty, positions: empty, securities: empty, deals: empty, tranches: empty, plans: empty,
      strategyList: null, structureList: null, regionList: null, stageList: null,
    } as Parameters<typeof shapeData>[0]);
    assert.equal(data.funds.length, 0);
  });

  it('saves only the values that changed', () => {
    const before = fund('a', { overrides: { 2026: 100 } });
    before.matrix.program = { usdMin: 1 };
    before.matrix.strategy['PRIMARY'] = { usd: 400, pct: 40 };
    before.matrix.strategy['PRIMARY/PE'] = { n: 3 };
    const after = structuredClone(before);
    after.matrix.strategy['PRIMARY'] = { usd: 500, pct: 40 };
    delete after.matrix.strategy['PRIMARY/PE'];
    after.matrix.region['NA'] = { pctMax: 70 };
    after.overrides = { 2027: 150 };
    assert.deepEqual(targetChanges(before, after), [
      { scope: 'strategy', level: 'PRIMARY', field: 'usd', value: 500 },
      { scope: 'strategy', level: 'PRIMARY/PE', field: 'n', value: null },
      { scope: 'region', level: 'NA', field: 'pctMax', value: 70 },
      { scope: 'year', level: '2026', field: 'usd', value: null },
      { scope: 'year', level: '2027', field: 'usd', value: 150 },
    ]);
    assert.deepEqual(targetChanges(before, before), []);
  });
});

describe('OCIO pacing', () => {
  it('prorates the first year and honours a year override', () => {
    const asOf = new Date(2026, 5, 30);
    const f = fund('a', { start: '2024-07-01', overrides: { 2025: 150_000_000 } });
    assert.ok(Math.abs(yearTarget(f, 2024, asOf) - 100_546_448) < 50_000);
    assert.equal(yearTarget(f, 2025, asOf), 150_000_000);
    assert.equal(yearTarget(f, 2026, asOf), 200_000_000);
  });

  it('ignores commitments after the As Of date', () => {
    const asOf = new Date(2026, 0, 31);
    const p = pacingOf(fund('a'), [commitment('c1', 'a', 10_000_000, '2026-01-10'), commitment('c2', 'a', 10_000_000, '2026-03-01')], asOf);
    assert.equal(p.count, 1);
    assert.equal(p.current?.deployed, 10_000_000);
  });
});

describe('OCIO sharing ratios', () => {
  const deal: Deal = {
    ...commitment('d', 'none', 0, '2026-12-01'), id: 'deal', code: 'D', name: 'Deal', stage: 'ALLOCATION', close: '2026-12-01', description: null, size: 1e9,
    tranches: [{ id: 't1', name: 'Commitment', hold: 30_000_000, size: 1e9, rank: 1 }], plans: [],
  } as Deal;
  const asOf = new Date(2026, 10, 1);

  it('splits the hold by annual need and fills a capped sleeve to its capacity first', () => {
    const a = fund('a');
    const b = fund('b');
    a.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 300_000_000 };
    b.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 100_000_000 };
    const all = { funds: [a, b], commitments: [] as Commitment[] };
    const pa = profileFor(a, deal, all.funds, all.commitments, trees, asOf, false);
    const pb = profileFor(b, deal, all.funds, all.commitments, trees, asOf, false);
    const open = runAllocation(deal, [{ fund: a, profile: pa, engineCap: null, bindingRule: null, headroom: null }, { fund: b, profile: pb, engineCap: null, bindingRule: null, headroom: null }], {});
    assert.equal(Math.round(open.rows[0].ratio * 100), 75);
    assert.equal(Math.round(open.allocated), 30_000_000);
    const capped = runAllocation(deal, [{ fund: a, profile: pa, engineCap: 5_000_000, bindingRule: 'LIMIT', headroom: null }, { fund: b, profile: pb, engineCap: null, bindingRule: null, headroom: null }], {});
    assert.equal(Math.round(capped.rows[0].total), 5_000_000);
    assert.equal(Math.round(capped.rows[1].total), 25_000_000);
    assert.equal(capped.rows[0].binding, 'LIMIT');
  });

  describe('two-level allocation', () => {
    // Clients c1 (sleeves a, b) and c2 (sleeve x). Paces 3 : 1 : 2.
    const setup = (caps: Record<string, number | null> = {}, excluded: string[] = []) => {
      const a = fund('a', { parentId: 'c1' });
      const b = fund('b', { parentId: 'c1' });
      const x = fund('x', { parentId: 'c2' });
      a.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 300_000_000 };
      b.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 100_000_000 };
      x.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 200_000_000 };
      const funds = [a, b, x];
      return funds.map((f) => ({
        fund: f,
        profile: profileFor(f, deal, funds, [], trees, asOf, excluded.includes(f.id) || excluded.includes(f.parentId || '')),
        engineCap: caps[f.id] ?? null,
        bindingRule: caps[f.id] != null ? 'LIMIT' : null,
        headroom: null,
      }));
    };
    const total = (r: ReturnType<typeof runAllocation>, id: string) => Math.round(r.rows.find((row) => row.fund.id === id)!.total);
    const client = (r: ReturnType<typeof runAllocation>, id: string) => Math.round(r.parents.find((p) => p.id === id)!.total);

    it('allocates to clients by their sleeves’ pace, then to the sleeves', () => {
      const r = runAllocation(deal, setup(), {});
      assert.equal(client(r, 'c1'), 20_000_000);
      assert.equal(client(r, 'c2'), 10_000_000);
      assert.equal(total(r, 'a'), 15_000_000);
      assert.equal(total(r, 'b'), 5_000_000);
    });

    it('gives a capped sleeve’s remainder to its sibling first, then to other clients once the client is full', () => {
      const sibling = runAllocation(deal, setup({ a: 10_000_000 }), {});
      assert.equal(total(sibling, 'a'), 10_000_000);
      assert.equal(total(sibling, 'b'), 10_000_000);
      assert.equal(total(sibling, 'x'), 10_000_000);
      const full = runAllocation(deal, setup({ a: 5_000_000, b: 5_000_000 }), {});
      assert.equal(client(full, 'c1'), 10_000_000);
      assert.equal(total(full, 'x'), 20_000_000);
      assert.equal(Math.round(full.allocated), 30_000_000);
    });

    it('locks a typed sleeve without locking its client: the client keeps its share and its other sleeves take the rest', () => {
      const r = runAllocation(deal, setup(), { b: { 0: 12_000_000 } });
      assert.equal(total(r, 'b'), 12_000_000);
      assert.equal(client(r, 'c1'), 20_000_000);
      assert.equal(total(r, 'a'), 8_000_000);
      assert.equal(total(r, 'x'), 10_000_000);
      // Typed above the client's whole share: the client is held at it and the excess comes off c2.
      const over = runAllocation(deal, setup(), { b: { 0: 25_000_000 } });
      assert.equal(client(over, 'c1'), 25_000_000);
      assert.equal(total(over, 'a'), 0);
      assert.equal(total(over, 'x'), 5_000_000);
    });

    it('keeps a typed client amount, takes it off the hold and reallocates the other clients', () => {
      const top = runAllocation(deal, setup(), { c2: { 0: 3_000_000 } });
      assert.equal(total(top, 'x'), 3_000_000);
      assert.equal(client(top, 'c1'), 27_000_000);
    });

    it('ignores an excluded client and its sleeves completely, including what was typed for them', () => {
      const r = runAllocation(deal, setup({}, ['c1']), { a: { 0: 5_000_000 } });
      assert.equal(total(r, 'a'), 0);
      assert.equal(total(r, 'x'), 30_000_000);
    });
  });

  it('leaves out a sleeve with no target for the profile', () => {
    const p = profileFor(fund('c'), deal, [fund('c')], [], trees, asOf, false);
    assert.equal(p.eligible, false);
    assert.equal(p.reason, 'No target for this profile');
  });
});

describe('OCIO compliance results', () => {
  const line = (over: Partial<SnapshotLine>): SnapshotLine => ({
    ruleCode: 'R', ruleName: 'Rule', groupByValue: null, limitDirection: 'MAX', numeratorValue: null, denominatorValue: null,
    computedValue: 1, softLimitValue: null, hardLimitValue: 10, status: 'PASS', resultUnit: 'PERCENTAGE', ...over,
  });

  it('ranks the worst group and marks a near-limit pass as watch', () => {
    const [r] = rulesFromSnapshot([line({ groupByValue: 'A', computedValue: 9.5 }), line({ groupByValue: 'B', computedValue: 2 })], new Map());
    assert.equal(r.status, 'watch');
    assert.equal(r.worst, 'A');
  });

  it('reads an open attestation as pending, not a breach', () => {
    const meta = new Map([['R', { ruleCode: 'R', ruleName: 'ESG', description: null, category: 'OTHER', attestation: true, dimension: null }]]);
    const [r] = rulesFromSnapshot([line({ status: 'SOFT_BREACH', softLimitValue: 0, hardLimitValue: null, computedValue: 1, resultUnit: 'COUNT' })], meta);
    assert.equal(r.status, 'pending');
  });
});

describe('OCIO knowledge date', () => {
  it('reads a past day as the end of that day and today as now', () => {
    assert.equal(knowledgeArg('2020-01-31'), '2020-01-31T23:59:59.999Z');
    assert.equal(knowledgeArg(new Date().toISOString().slice(0, 10)), null);
    assert.equal(knowledgeArg('2020-01-31T10:00'), '2020-01-31T10:00');
    assert.equal(knowledgeArg(''), null);
  });
});

describe('OCIO tabs for the assistant', () => {
  // Client Management's tabs; Commitment Pipeline publishes the one Pipeline tab.
  const keys = ['strategy', 'region', 'structure', 'pacing', 'commitments', 'compliance'];

  it('publishes every tab of both surfaces with null data before anything loads', () => {
    const tabs = buildClientTabs({ open: null, summaries: [], data: null, trees: null, asOf: new Date(), complianceLoaded: false, pending: [] });
    assert.deepEqual(Object.keys(tabs).sort(), [...keys].sort());
    for (const k of keys) {
      assert.equal(tabs[k as keyof typeof tabs].data, null);
      assert.ok(tabs[k as keyof typeof tabs].label && tabs[k as keyof typeof tabs].purpose);
    }
    const pipeline = buildPipelineTabs({ data: null, asOf: new Date(), openDeal: null });
    assert.deepEqual(Object.keys(pipeline), ['pipeline']);
    assert.equal(pipeline.pipeline.data, null);
    assert.ok(pipeline.pipeline.label && pipeline.pipeline.purpose);
  });

  it('fills every tab once loaded, and compliance only once it is scored', () => {
    const client = fund('client', { kind: 'client', parentId: null });
    const a = fund('a');
    a.matrix.strategy['PRIMARY'] = { usd: 500_000_000 };
    const data: OcioData = { funds: [client, a], holdings: [], commitments: [commitment('c1', 'a', 50_000_000, '2025-03-01')], deals: [], taxonomy: tax, stages: [] };
    const asOf = new Date(2026, 5, 30);
    const summaries = data.funds.map((f) => summarize(f, data, trees, asOf, null));
    const tabs = buildClientTabs({ open: summaries[1], summaries, data, trees, asOf, complianceLoaded: false, pending: [] });
    for (const k of keys.filter((x) => x !== 'compliance')) assert.ok(tabs[k as keyof typeof tabs].data, k);
    assert.equal(tabs.compliance.data, null);
    assert.equal((tabs.strategy.data as { targetsAssigned: number }).targetsAssigned, 1);
  });
});

describe('OCIO deal standing and attestations', () => {
  const deal = (plans: Deal['plans'] = []): Deal => ({
    ...commitment('d', 'none', 0, '2026-12-01'), id: 'deal', code: 'D', name: 'Deal', stage: 'ALLOCATION', close: '2026-12-01', description: null, size: 1e9,
    tranches: [{ id: 't1', name: 'Commitment', hold: 30_000_000, size: 1e9, rank: 1 }], plans,
  } as Deal);
  const plan = (over: Partial<Deal['plans'][number]> = {}): Deal['plans'][number] => ({
    id: 'p1', name: 'Deal · a', fundId: 'a', dealId: 'deal', amount: 10_000_000, ratio: 50, status: 'DRAFT', contractual: null, esg: null, strategyReview: null,
    tradeDate: null, direction: null, positionId: null, ...over,
  });
  const asOf = new Date(2026, 10, 1);
  const targeted = () => { const a = fund('a'); a.matrix.strategy['PRIMARY/PE/BUYOUT'] = { usd: 300_000_000 }; return a; };
  const profile = (f: Fund) => profileFor(f, deal(), [f], [], trees, asOf, false);
  const none = { contractual: null, esg: null, strategyReview: null };

  it('reads each attestation as cleared, pending, not taken or failed', () => {
    assert.equal(attestState('contractual', 'Cleared'), 'ok');
    assert.equal(attestState('strategyReview', 'N/A'), 'ok');
    assert.equal(attestState('esg', 'Pending'), 'pending');
    assert.equal(attestState('esg', null), 'missing');
    assert.equal(attestState('contractual', 'Restricted'), 'fail');
  });

  it('puts a sleeve with no target for the profile out of mandate', () => {
    const r = standingOf({ allocationEligible: true, profile: profile(fund('a')), quote: undefined, headroom: null, attest: none });
    assert.equal(r.standing, 'out');
    assert.deepEqual(r.reasons, ['No target for this profile']);
  });

  it('keeps a sleeve with pending attestations eligible and lists them as awaiting', () => {
    const r = standingOf({ allocationEligible: true, profile: profile(targeted()), quote: { capacity: 5e6, bindingRule: 'R', bindingGroup: null, error: null, lines: [] }, headroom: null, attest: { ...none, contractual: 'Cleared', esg: 'Pending' } });
    assert.equal(r.standing, 'eligible');
    assert.deepEqual(r.awaiting, ['ESG questionnaire', 'Investment strategy questionnaire']);
  });

  it('constrains a sleeve the engine gives no capacity, or whose attestation failed', () => {
    const noRoom = standingOf({ allocationEligible: true, profile: profile(targeted()), quote: { capacity: 0, bindingRule: 'ISSUER_CAP', bindingGroup: null, error: null, lines: [] }, headroom: null, attest: none });
    assert.equal(noRoom.standing, 'constrained');
    assert.match(noRoom.reasons[0], /ISSUER_CAP/);
    const failed = standingOf({ allocationEligible: true, profile: profile(targeted()), quote: undefined, headroom: null, attest: { ...none, esg: 'Non-compliant' } });
    assert.equal(failed.standing, 'constrained');
    assert.deepEqual(failed.failed, ['ESG questionnaire']);
  });

  it('lists unfunded plans as pending commitments and flags a live deal with an open attestation', () => {
    const data: OcioData = { funds: [fund('a')], holdings: [], commitments: [], deals: [deal([plan(), plan({ id: 'p2', fundId: 'b' }), plan({ id: 'p3', status: 'FUNDED' })])], taxonomy: tax, stages: [] };
    const lines = pendingLines(data, new Set(['a']));
    assert.deepEqual(lines.map((l) => l.id), ['p1']);
    assert.equal(lines[0].amount, 10_000_000);
    assert.equal(lines[0].pending?.deal.id, 'deal');
    const [v] = dealViews(data, asOf);
    assert.equal(v.openAttestations, 2);
    assert.equal(v.needsAttention, true);
  });

  it('publishes pending commitments and the open deal’s standings', () => {
    const a = targeted();
    const data: OcioData = { funds: [fund('client', { kind: 'client', parentId: null }), a], holdings: [], commitments: [], deals: [deal([plan({ esg: 'Pending' })])], taxonomy: tax, stages: [] };
    const summaries = data.funds.map((f) => summarize(f, data, trees, asOf, null));
    const pending = pendingLines(data, new Set(['a']));
    const openDeal = { deal: 'Deal', standings: { eligible: 1, out: 0, constrained: 0 }, awaitingAttestation: 1, allocated: 30_000_000, hold: 30_000_000, sleeves: [{ sleeve: 'a', client: 'client', standing: 'Eligible', why: [], awaiting: ['ESG questionnaire'], attestations: { 'ESG questionnaire': 'Pending' }, annualPace: 12_500_000, sharingRatio: 1, capacity: null, capacityBasis: null, allocation: 30_000_000, plan: 'DRAFT', previousPlan: null }] };
    const tabs = buildClientTabs({ open: summaries[1], summaries, data, trees, asOf, complianceLoaded: false, pending });
    const c = tabs.commitments.data as { pendingCount: number; pending: Array<{ attestations: Record<string, string> }> };
    assert.equal(c.pendingCount, 1);
    assert.equal(c.pending[0].attestations.ESG, 'Pending');
    assert.equal(c.pending[0].attestations.Contractual, 'not taken');
    const p = buildPipelineTabs({ data, asOf, openDeal }).pipeline.data as { openDeal: { standings: { eligible: number; awaitingAttestation: number }; sleeves: Array<{ annualPace: string; sharingRatio: string; capacity: string }> } };
    assert.equal(p.openDeal.standings.eligible, 1);
    assert.equal(p.openDeal.standings.awaitingAttestation, 1);
    assert.equal(p.openDeal.sleeves[0].sharingRatio, '100%');
    assert.equal(p.openDeal.sleeves[0].capacity, 'Nothing caps it');
    assert.match(p.openDeal.sleeves[0].annualPace, /12\.5M/);
  });

  it('reads a sleeve’s engine lines the way the deal page reads its capacity', () => {
    const quote = {
      capacity: 8_500_000, bindingRule: 'ISSUER', bindingGroup: 'Acme', error: null,
      lines: [
        { ruleCode: 'ISSUER', ruleName: 'Single-issuer share', groupByValue: 'Acme', limitDirection: 'MAX' as const, impact: 'worsens', capacityPar: 8_500_000, limitValue: 5, baseNumerator: 0, baseDenominator: 170_000_000, denominatorSlope: 0, hardLimitValue: 5, softLimitValue: 4, resultUnit: 'PERCENTAGE' },
        { ruleCode: 'OPEN', ruleName: 'No limit', groupByValue: '__ALL__', limitDirection: 'MAX' as const, impact: 'unbounded', capacityPar: null, limitValue: null, baseNumerator: null, baseDenominator: null, denominatorSlope: null, hardLimitValue: null, softLimitValue: null, resultUnit: null },
      ],
    };
    const readings = readingsOf('a', quote, ['t1', 't2'], null);
    assert.equal(readings.length, 1, 'a line with no room is left out');
    assert.deepEqual(readings[0].trancheIds, ['t1', 't2']);
    const rows = [{ fundId: 'a', fundName: 'A', parentFundId: 'client', cells: [{ trancheId: 't1', amount: 5_000_000 }, { trancheId: 't2', amount: 1_830_000 }] }];
    const [item] = standingsForFund('a', readings, rows);
    assert.equal(item.used, 6_830_000);
    assert.ok(Math.abs((item.proForma ?? 0) - 6_830_000 / 170_000_000 * 100) < 1e-9);
    assert.equal(item.label, 'Over soft limit');
  });
});

describe('OCIO trades on positions', () => {
  const plan = (over: Partial<Deal['plans'][number]>): Deal['plans'][number] => ({
    id: 'p', name: 'Deal · a', fundId: 'a', dealId: 'deal', amount: 0, ratio: null, status: 'ISSUED', contractual: 'Cleared', esg: 'Compliant', strategyReview: 'Pass',
    tradeDate: '2026-06-01', direction: 'Increase', positionId: 'h1', ...over,
  });

  it('splits a holding into its own amount and its trades, which add up to it', () => {
    const holding = commitment('h1', 'a', 15_000_000, '2024-01-10');
    const lines = bookLines([holding], [plan({ id: 'up', amount: 5_000_000 })], '2026-11-01');
    assert.deepEqual(lines.map((l) => [l.id, l.amount, l.date, l.isNew]), [['up', 5_000_000, '2026-06-01', false], ['h1', 10_000_000, '2024-01-10', true]]);
    assert.equal(lines.reduce((s, l) => s + l.amount, 0), 15_000_000);
  });

  it('leaves out withdrawn, cancelled and future trades, and counts a sold holding as no investment', () => {
    const holding = commitment('h1', 'a', 0, '2024-01-10');
    const lines = bookLines([holding], [
      plan({ id: 'buy', amount: 10_000_000, direction: 'Buy', tradeDate: '2024-01-10' }),
      plan({ id: 'sale', amount: -10_000_000, direction: 'Sale', tradeDate: '2026-05-01' }),
      plan({ id: 'gone', amount: 3_000_000, status: 'CANCELLED' }),
      plan({ id: 'later', amount: 7_000_000, tradeDate: '2027-01-01' }),
    ], '2026-11-01');
    assert.deepEqual(lines.map((l) => l.id).sort(), ['buy', 'sale']);
    const a = actualMap(lines, 'strategy');
    assert.equal(a['PRIMARY'].usd, 0);
    assert.equal(a['PRIMARY'].n, 0);
    const p = pacingOf(fund('a'), lines, new Date(2026, 10, 1));
    assert.equal(p.count, 1);
    assert.equal(p.rows.find((r) => r.year === 2026)?.deployed, -10_000_000);
  });

  it('names the trade by what it does to the holding', () => {
    assert.equal(directionOf(0, 10), 'Buy');
    assert.equal(directionOf(20, 5), 'Increase');
    assert.equal(directionOf(20, -5), 'Decrease');
    assert.equal(directionOf(20, -20), 'Sale');
    assert.equal(positionCode({ code: 'ocio-ctr-pe' }, 'ocio-sec-h1'), 'OCIO-POS-OCIO-CTR-PE-OCIO-SEC-H1');
  });

  it('approves only a draft with an amount and every attestation cleared', () => {
    assert.equal(cannotApprove(plan({ status: 'DRAFT', amount: 1 })), null);
    assert.match(cannotApprove(plan({ status: 'DRAFT', amount: 1, esg: 'Pending' }))!, /ESG/);
    assert.match(cannotApprove(plan({ status: 'DRAFT', amount: 0 }))!, /Stage an amount/);
    assert.match(cannotApprove(plan({ status: 'APPROVED', amount: 1 }))!, /draft/);
  });

  it('cancels only an unbooked trade that no later trade on the position follows', () => {
    const first = plan({ id: 'first', tradeDate: '2026-01-01' });
    const second = plan({ id: 'second', tradeDate: '2026-02-01' });
    assert.match(cannotCancel(first, [first, second])!, /later trade/);
    assert.equal(cannotCancel(second, [first, second]), null);
    assert.match(cannotCancel(plan({ status: 'FUNDED' }), [])!, /sale or decrease/);
    assert.match(cannotCancel(plan({ status: 'DRAFT' }), [])!, /traded/);
  });

  it('keeps a cancelled deal out of attention and counts withdrawn plans as nothing staged', () => {
    const d = {
      ...commitment('d', 'none', 0, '2026-12-01'), id: 'deal', code: 'D', name: 'Deal', stage: 'CANCELLED', close: '2026-12-01', description: null, size: 1e9,
      tranches: [{ id: 't1', name: 'Commitment', hold: 30_000_000, size: 1e9, rank: 1 }],
      plans: [plan({ id: 'w', status: 'WITHDRAWN', amount: 10_000_000, positionId: null }), plan({ id: 't', status: 'ISSUED', amount: 5_000_000 })],
    } as Deal;
    const [v] = dealViews({ funds: [], holdings: [], commitments: [], deals: [d], taxonomy: tax, stages: [] }, new Date(2026, 10, 1));
    assert.equal(v.cancelled, true);
    assert.equal(v.staged, 5_000_000);
    assert.equal(v.needsAttention, false);
  });
});
