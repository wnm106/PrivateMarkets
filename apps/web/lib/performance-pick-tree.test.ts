import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Book, Group } from '@surfaces/performance/src/lib/data';
import { dealTree, emptyPick, filterTree, fundTree, pickOf, tickedOf, treeValues } from '@surfaces/performance/src/lib/pick-tree';

const group = (dimension: Group['dimension'], key: string): Group => ({ dimension, key, label: key, entityId: key, parentKey: null, gross: null, net: null, positionIds: [], accountIds: [] });
const fund = (id: string, name: string, familyId: string) => ({ id, code: id, name, familyId, isFamily: id === familyId, vintage: null, strategy: null, reportedNetIrr: null, reportedGrossIrr: null, nav: null });

const book = {
  asOfDate: '2026-12-07',
  windows: [{ key: 'ITD', label: 'ITD', startDate: null, endDate: '2026-12-07', netExcluded: false, total: group('TOTAL', 'TOTAL'),
    groups: [group('FAMILY', 'F1'), group('FUND', 'F1a'), group('FUND', 'F1b'), group('FAMILY', 'S'), group('FUND', 'S')] }],
  funds: [fund('F1', 'Cascade Credit', 'F1'), fund('F1a', 'Cascade Credit II', 'F1'), fund('F1b', 'Cascade Credit I', 'F1'), fund('S', 'Harbor Senior', 'S'), fund('X', 'Unmeasured', 'X')],
  deals: [{ id: 'd1', name: 'Osprey', sector: 'Software' }, { id: 'd2', name: 'Alder', sector: 'Software' }, { id: 'd3', name: 'Birch', sector: null }],
  sectors: ['Software'],
} as unknown as Book;

describe('Explore picker trees', () => {
  it('puts vehicles under their family, a fund with no vehicles on its own, and skips unmeasured funds', () => {
    const tree = fundTree(book);
    assert.deepEqual(tree.map((n) => [n.label, n.value, n.children.map((c) => c.label)]), [
      ['Cascade Credit', null, ['Cascade Credit I', 'Cascade Credit II']],
      ['Harbor Senior', 'S', []],
    ]);
    assert.deepEqual(treeValues(tree).sort(), ['F1a', 'F1b', 'S']);
  });

  it('puts deals under their industry', () => {
    assert.deepEqual(dealTree(book).map((n) => [n.label, n.children.map((c) => c.value)]), [['No industry', ['d3']], ['Software', ['d2', 'd1']]]);
  });

  it('turns ticks into the shorter of only and all except', () => {
    const all = ['a', 'b', 'c', 'd'];
    assert.deepEqual(pickOf(new Set(all), all), { mode: 'all', values: [] });
    assert.deepEqual(pickOf(new Set(['a']), all), { mode: 'only', values: ['a'] });
    assert.deepEqual(pickOf(new Set(['a', 'b', 'c']), all), { mode: 'except', values: ['d'] });
    assert.deepEqual(pickOf(new Set(), all), { mode: 'only', values: [] });
    assert.deepEqual([...tickedOf({ mode: 'except', values: ['d'] }, all)], ['a', 'b', 'c']);
    assert.equal(emptyPick({ funds: { mode: 'all', values: [] }, deals: { mode: 'only', values: [] }, sectors: { mode: 'all', values: [] } }), 'deals');
  });

  it('search keeps matching rows and the headings above them', () => {
    const shown = filterTree(fundTree(book), 'ii');
    assert.deepEqual(shown.map((n) => [n.label, n.children.map((c) => c.label)]), [['Cascade Credit', ['Cascade Credit II']]]);
    assert.deepEqual(filterTree(fundTree(book), 'cascade')[0].children.length, 2);
  });
});
