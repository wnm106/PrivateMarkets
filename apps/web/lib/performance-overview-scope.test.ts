import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Book, Group, Metrics } from '@surfaces/performance/src/lib/data';
import { contextFor } from '@surfaces/performance/src/lib/view';
import { resolveScope, scopeFundIds, scopeTree } from '@surfaces/performance/src/lib/scope';
import { overviewStory } from '@surfaces/performance/src/lib/stories';
import { buildTabs } from '@surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC } from '@surfaces/performance/src/lib/adhoc';

const m = (irr: number, gain: number, closing = 100): Metrics => ({ irr, moic: 1.1, dpi: 0.1, rvpi: 1, paidIn: 100, distributed: 10, opening: 0, closing, gain, legs: 1, excluded: 0 });
const group = (dimension: Group['dimension'], key: string, label: string, parentKey: string | null, gross: Metrics | null, net: Metrics | null = null): Group => ({ dimension, key, label, entityId: key.split('|').pop() ?? key, parentKey, gross, net, positionIds: [], accountIds: [] });
const fund = (id: string, name: string, familyId: string) => ({ id, code: id, name, familyId, isFamily: id === familyId, vintage: '2022', strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null });

// Two families: A (two vehicles) gains 30, B (one fund) gains 10. Firm gains 40.
const book = {
  asOfDate: '2026-12-13', knowledgeDate: '2026-12-13T23:59:59.999Z', sectors: [], unmeasuredPositions: 0,
  windows: [{
    key: 'ITD', label: 'Inception to date', startDate: null, endDate: '2026-12-13', netExcluded: false,
    total: group('TOTAL', 'TOTAL', 'Firm total', null, m(0.106, 40, 300)),
    groups: [
      group('FAMILY', 'A', 'Alpha Credit', null, m(0.11, 30, 200), m(0.09, 20)),
      group('FUND', 'A1', 'Alpha Main', 'FAMILY|A', m(0.12, 20)),
      group('FUND', 'A2', 'Alpha Feeder', 'FAMILY|A', m(0.10, 10)),
      group('FAMILY', 'B', 'Beta Income', null, m(0.08, 10)),
      group('FUND', 'B', 'Beta Income', 'FAMILY|B', m(0.08, 10)),
      group('DEAL', 'D1', 'Project One', null, m(0.12, 25)),
      group('DEAL', 'D2', 'Project Two', null, m(0.07, 15)),
      group('DEAL_FUND', 'D1|A1', 'Alpha Main', 'DEAL|D1', m(0.12, 18)),
      group('DEAL_FUND', 'D2|A2', 'Alpha Feeder', 'DEAL|D2', m(0.10, 12)),
      group('DEAL_FUND', 'D1|B', 'Beta Income', 'DEAL|D1', m(0.08, 7)),
      group('DEAL_FUND', 'D2|B', 'Beta Income', 'DEAL|D2', m(0.08, 3)),
    ],
  }],
  funds: [fund('A', 'Alpha Credit', 'A'), fund('A1', 'Alpha Main', 'A'), fund('A2', 'Alpha Feeder', 'A'), fund('B', 'Beta Income', 'B')],
  positions: [], deals: [{ id: 'D1', name: 'Project One', sector: null }, { id: 'D2', name: 'Project Two', sector: null }], tranches: [], investors: [], accounts: [],
} as unknown as Book;
const ctx = contextFor(book, book.windows[0]);
const noNet = { ctx: null, heldOut: [] };

describe('Performance Overview scope', () => {
  it('reads the scope from the URL value: family, vehicle, fund of one, or the firm', () => {
    assert.equal(resolveScope(ctx, null).level, 'firm');
    assert.equal(resolveScope(ctx, 'nope').level, 'firm');
    assert.deepEqual(resolveScope(ctx, 'A'), { level: 'family', key: 'A', familyId: 'A', vehicleId: null, name: 'Alpha Credit', noun: 'family' });
    assert.equal(resolveScope(ctx, 'A/A2').name, 'Alpha Credit: Alpha Feeder');
    assert.equal(resolveScope(ctx, 'B').level, 'fund');
    assert.deepEqual(scopeFundIds(book, resolveScope(ctx, 'A')), ['A', 'A1', 'A2']);
    assert.deepEqual(scopeFundIds(book, resolveScope(ctx, 'A/A2')), ['A2']);
    assert.deepEqual(scopeTree(ctx).map((n) => [n.label, n.vehicles.length]), [['Alpha Credit', 2], ['Beta Income', 0]]);
  });

  it('breaks the firm into families: ranges, not one return, and each family\'s share of gain with its largest deal', () => {
    const s = overviewStory(ctx, noNet);
    assert.deepEqual(s.grossRange, [0.08, 0.11]);
    assert.deepEqual(s.rows.map((r) => r.row.label), ['Alpha Credit', 'Beta Income']);
    assert.deepEqual(s.gain.byFamily.map((f) => [f.row.label, f.gain, f.share]), [['Alpha Credit', 30, 0.75], ['Beta Income', 10, 0.25]]);
    // Alpha's largest deal adds its vehicles' shares: Project One 18 of Alpha's 30.
    assert.deepEqual(s.gain.byFamily[0].topDeal, { dealId: 'D1', name: 'Project One', gain: 18, shareOfFamily: 0.6 });
    assert.equal(s.gain.gap, 0);
  });

  it('flags a firm gain the families do not add up to', () => {
    const off = { ...book, windows: [{ ...book.windows[0], total: group('TOTAL', 'TOTAL', 'Firm total', null, m(0.106, 55)) }] } as Book;
    assert.equal(overviewStory(contextFor(off, off.windows[0]), noNet).gain.gap, 15);
  });

  it('breaks a family into its vehicles', () => {
    const s = overviewStory(ctx, noNet, resolveScope(ctx, 'A'));
    assert.equal(s.grossRange, null);
    assert.deepEqual(s.rows.map((r) => r.row.label).sort(), ['Alpha Feeder', 'Alpha Main']);
    assert.deepEqual(s.gain.byFamily, []);
  });

  it('publishes the firm as families and a scoped Overview as its own figures', () => {
    const base = { book, windowKey: 'ITD', adhoc: { book, spec: DEFAULT_SPEC, stale: false } };
    const firm = buildTabs(base).overview.data as { scope: { level: string }; byFamily: { grossIrrRange: number[] }; whereTheGainCameFrom: { families: Array<{ family: string }> } };
    assert.equal(firm.scope.level, 'firm');
    assert.deepEqual(firm.byFamily.grossIrrRange, [0.08, 0.11]);
    assert.deepEqual(firm.whereTheGainCameFrom.families.map((f) => f.family), ['Alpha Credit', 'Beta Income']);
    assert.equal(buildTabs({ ...base, overview: { scope: 'A', book: null } }).overview.data, null);
    const fam = buildTabs({ ...base, overview: { scope: 'A', book } }).overview.data as { scope: { name: string }; family: { gross: { irr: number } } };
    assert.equal(fam.scope.name, 'Alpha Credit');
    assert.equal(fam.family.gross.irr, 0.106);
  });
});
