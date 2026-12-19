import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyFacetFilter,
  columnSectionGroups,
  columnSetId,
  compareRowValues,
  computeKpis,
  conditionMatches,
  conditionsMatch,
  detailLookupPath,
  detailSectionsFor,
  facetIsFiltered,
  facetOptions,
  formatViewValue,
  highlightFor,
  kpiFormula,
  peersDetailRequest,
  relatedDetailRequest,
  viewColumnChoices,
  viewColumnSets,
  visibleColumns,
} from './view-experience';
import type { EntityViewDraft, ViewDetailSection, ViewHighlightRule, ViewKpi } from './entity-views';

const rows = [
  { entity_id: 'p1', entity_name: 'Alpha', ASSET_CLASS: 'Credit', STATUS: 'Performing', FAIR_VALUE: 42, COST: 40, IRR: 9.8, AS_OF: '2026-09-30' },
  { entity_id: 'p2', entity_name: 'Beta', ASSET_CLASS: 'Credit', STATUS: 'Watchlist', FAIR_VALUE: 10, COST: 12, IRR: -2.1, AS_OF: '2026-06-30' },
  { entity_id: 'p3', entity_name: 'Gamma', ASSET_CLASS: 'Real estate', STATUS: 'Performing', FAIR_VALUE: 30, COST: 28, IRR: 4.2, AS_OF: '2026-09-30' },
];

describe('view conditions', () => {
  it('matches values by operator', () => {
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'equals', value: 'Watchlist' }, 'watchlist'), true);
    assert.equal(conditionMatches({ field: 'IRR', operator: 'lt', value: 0 }, -2.1), true);
    assert.equal(conditionMatches({ field: 'IRR', operator: 'gte', value: 4.2 }, 4.2), true);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'in', value: ['Watchlist', 'Non-accrual'] }, 'Watchlist'), true);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'not_in', value: 'Performing, Watchlist' }, 'Performing'), false);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'contains', value: 'watch' }, 'Watchlist'), true);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'starts_with', value: 'non' }, 'Non-accrual'), true);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'is_null', value: '' }, null), true);
    assert.equal(conditionMatches({ field: 'STATUS', operator: 'is_not_null' }, 'Performing'), true);
  });

  it('joins conditions with AND and an empty list matches', () => {
    assert.equal(conditionsMatch([], rows[0]), true);
    assert.equal(conditionsMatch([
      { field: 'ASSET_CLASS', operator: 'equals', value: 'Credit' },
      { field: 'STATUS', operator: 'not_equals', value: 'Performing' },
    ], rows[1]), true);
    assert.equal(conditionsMatch([{ field: 'ASSET_CLASS', operator: 'equals', value: 'Credit' }], rows[2]), false);
  });
});

describe('conditional columns and column sets', () => {
  const view: EntityViewDraft = {
    domainCode: 'POSITION',
    viewName: 'Positions',
    lookups: [],
    sort: [],
    columns: [
      { field: 'entity_name' },
      { field: 'FAIR_VALUE' },
      { field: 'IRR', when: [{ field: 'ASSET_CLASS', operator: 'equals', value: 'Credit' }], set: 'Credit' },
      { field: 'AS_OF', when: [{ field: 'ASSET_CLASS', operator: 'equals', value: 'Real estate' }], set: 'Real estate' },
    ],
  };

  it('names core columns and conditional sets', () => {
    assert.equal(columnSetId(view.columns[0]), 'core');
    assert.equal(columnSetId(view.columns[2]), 'Credit');
    assert.deepEqual(viewColumnSets(view).map((set) => `${set.id}:${set.count}`), ['core:2', 'Credit:1', 'Real estate:1']);
    assert.deepEqual(viewColumnChoices(view).map((choice) => choice.id), ['auto', 'core', 'Credit', 'Real estate', 'all']);
  });

  it('auto switches on a set when the visible rows all belong to it, and stays on core when kinds are mixed', () => {
    const creditRows = rows.filter((row) => row.ASSET_CLASS === 'Credit');
    const realEstateRows = rows.filter((row) => row.ASSET_CLASS === 'Real estate');
    assert.deepEqual(visibleColumns(view, creditRows).map((column) => column.field), ['entity_name', 'FAIR_VALUE', 'IRR']);
    assert.deepEqual(visibleColumns(view, realEstateRows).map((column) => column.field), ['entity_name', 'FAIR_VALUE', 'AS_OF']);
    assert.deepEqual(visibleColumns(view, rows).map((column) => column.field), ['entity_name', 'FAIR_VALUE']);
    assert.deepEqual(visibleColumns(view, rows, 'Real estate').map((column) => column.field), ['entity_name', 'FAIR_VALUE', 'AS_OF']);
    assert.deepEqual(visibleColumns(view, creditRows, 'all').map((column) => column.field), ['entity_name', 'FAIR_VALUE', 'IRR', 'AS_OF']);
    assert.deepEqual(visibleColumns(view, []).map((column) => column.field), ['entity_name', 'FAIR_VALUE', 'IRR', 'AS_OF']);
  });

  it('keeps a conditional column whose field is not in the rows', () => {
    const noClass = rows.map(({ ASSET_CLASS: _, ...rest }) => rest);
    assert.equal(visibleColumns(view, noClass).length, 4);
  });

  it('lays columns out under their section headings, keeping a section together', () => {
    const columns = [
      { field: 'entity_name' },
      { field: 'COST', section: 'Position Details' },
      { field: 'SEC_NAME', section: 'Security Details' },
      { field: 'FAIR_VALUE', section: 'Position Details' },
      { field: 'IRR', section: 'Performance' },
      { field: 'STATUS' },
    ];
    assert.deepEqual(columnSectionGroups(columns), [
      { title: null, indices: [0] },
      { title: 'Position Details', indices: [1, 3] },
      { title: 'Security Details', indices: [2] },
      { title: 'Performance', indices: [4] },
      { title: null, indices: [5] },
    ]);
    assert.deepEqual(columnSectionGroups([{ section: undefined }, { section: undefined }]), [{ title: null, indices: [0, 1] }]);
  });
});

describe('filter tree and search', () => {
  const facets = [{ field: 'ASSET_CLASS' }, { field: 'STATUS' }];
  it('lists values with counts, sorted', () => {
    assert.deepEqual(facetOptions(facets[1], rows), [
      { value: 'Performing', count: 2 },
      { value: 'Watchlist', count: 1 },
    ]);
  });
  it('narrows rows by facet values', () => {
    assert.equal(applyFacetFilter(rows, facets, { ASSET_CLASS: ['Credit'], STATUS: ['Performing'] }).length, 1);
    assert.equal(applyFacetFilter(rows, facets, { ASSET_CLASS: ['Credit', 'Real estate'] }).length, 3);
    assert.equal(applyFacetFilter(rows, facets, {}).length, 3);
  });
  it('treats a cleared facet as every value and an explicit empty subset as none', () => {
    assert.equal(applyFacetFilter(rows, facets, { ASSET_CLASS: null, STATUS: undefined }).length, 3);
    assert.equal(applyFacetFilter(rows, facets, { ASSET_CLASS: [] }).length, 0);
    // Excluding one status selects every other status.
    assert.equal(applyFacetFilter(rows, facets, { STATUS: ['Watchlist'] }).length, 1);
    assert.equal(facetIsFiltered(null), false);
    assert.equal(facetIsFiltered([]), true);
  });
});

describe('cell highlight rules', () => {
  const rules: ViewHighlightRule[] = [
    { field: 'STATUS', tone: 'warning', badge: true, when: [{ field: 'STATUS', operator: 'equals', value: 'Watchlist' }] },
    { field: 'IRR', tone: 'negative', when: [{ field: 'IRR', operator: 'lt', value: 0 }] },
  ];
  it('picks the first matching rule for the cell', () => {
    assert.equal(highlightFor(rules, rows[1], 'STATUS')?.tone, 'warning');
    assert.equal(highlightFor(rules, rows[1], 'IRR')?.tone, 'negative');
    assert.equal(highlightFor(rules, rows[0], 'STATUS'), null);
    assert.equal(highlightFor(rules, null, 'STATUS'), null);
  });
});

describe('KPI cards', () => {
  const kpis: ViewKpi[] = [
    { label: 'Positions', aggregate: 'count' },
    { label: 'Fair value', field: 'FAIR_VALUE', aggregate: 'sum' },
    { label: 'Watchlist fair value', field: 'FAIR_VALUE', aggregate: 'sum', where: [{ field: 'STATUS', operator: 'not_equals', value: 'Performing' }] },
    { label: 'Average IRR', field: 'IRR', aggregate: 'avg' },
  ];
  it('computes each card over the rows it is given', () => {
    const computed = computeKpis(kpis, rows);
    assert.equal(computed[0].value, 3);
    assert.equal(computed[1].value, 82);
    assert.equal(computed[2].value, 10);
    assert.equal(Math.round(computed[3].value! * 100) / 100, 3.97);
  });
  it('counts a record with repeated related rows once', () => {
    const repeated = [
      { ...rows[0], 'r1.entity_id': 's1', 'r1.entity_name': 'Sec 1', 'r1.PAR': 10, __records: { 'r1.PAR': { id: 's1', name: 'Sec 1' } } },
      { ...rows[0], 'r1.entity_id': 's2', 'r1.entity_name': 'Sec 2', 'r1.PAR': 20, __records: { 'r1.PAR': { id: 's2', name: 'Sec 2' } } },
    ];
    const computed = computeKpis([
      { label: 'Positions', aggregate: 'count' },
      { label: 'Par', field: 'r1.PAR', aggregate: 'sum' },
    ], repeated);
    assert.equal(computed[0].value, 1);
    // Each related record's own par counts once; the base record's own value would count once.
    assert.equal(computed[1].value, 30);
    const own = computeKpis([
      { label: 'Positions', aggregate: 'count' },
      { label: 'Fair value', field: 'FAIR_VALUE', aggregate: 'sum' },
    ], repeated);
    assert.equal(own[0].value, 1);
    assert.equal(own[1].value, 42);
  });
  it('uses a summary total when one was read', () => {
    const computed = computeKpis([{ label: 'Fair value', field: 'FAIR_VALUE', aggregate: 'sum' }], [], { totals: { '__kpi:0': 82, _count: 3 } });
    assert.equal(computed[0].value, 82);
    assert.equal(computed[0].fromTotal, true);
    assert.equal(computed[0].matched, 3);
  });
  it('writes a formula and formats values', () => {
    assert.match(kpiFormula(kpis[2]), /by records where STATUS ≠ Performing/);
    assert.equal(formatViewValue(82, 'money'), '$82.00');
    assert.equal(formatViewValue(9.75, 'percent'), '9.8%');
    assert.equal(formatViewValue(1.5, 'multiple'), '1.5x');
    assert.equal(formatViewValue(null, 'money'), '—');
  });
});

describe('row detail sections', () => {
  const sections: ViewDetailSection[] = [
    { title: 'Terms', kind: 'fields', fields: [{ field: 'entity_name' }] },
    { title: 'Watchlist note', kind: 'fields', when: [{ field: 'STATUS', operator: 'equals', value: 'Watchlist' }], fields: [{ field: 'STATUS' }] },
    { title: 'Real estate', kind: 'compare', when: [{ field: 'ASSET_CLASS', operator: 'equals', value: 'Real estate' }], rows: [{ label: 'IRR', fromField: 'COST', toField: 'FAIR_VALUE', better: 'up' }] },
  ];
  it('shows a section only for the rows it applies to', () => {
    assert.deepEqual(detailSectionsFor(sections, rows[0]).map((section) => section.title), ['Terms']);
    assert.deepEqual(detailSectionsFor(sections, rows[1]).map((section) => section.title), ['Terms', 'Watchlist note']);
    assert.deepEqual(detailSectionsFor(sections, rows[2]).map((section) => section.title), ['Terms', 'Real estate']);
  });
  it('colours a variance by whether the move is good', () => {
    const up = compareRowValues({ A: 10, B: 12 }, { label: 'A', fromField: 'A', toField: 'B', better: 'up' });
    assert.equal(up.delta, 2);
    assert.equal(up.tone, 'positive');
    const down = compareRowValues({ A: 10, B: 8 }, { label: 'A', fromField: 'A', toField: 'B', better: 'down' });
    assert.equal(down.tone, 'positive');
    const none = compareRowValues({ A: 10, B: 8 }, { label: 'A', fromField: 'A', toField: 'B', better: 'none' });
    assert.equal(none.tone, null);
  });
  it('builds related and peer requests from view lookups', () => {
    const view = {
      domainCode: 'POSITION',
      lookups: [
        { alias: 'r1', direction: 'UP' as const, domainCode: 'SECURITY' },
        { alias: 'r2', direction: 'DOWN' as const, domainCode: 'PROPERTY', from: 'r1' },
      ],
    };
    assert.deepEqual(detailLookupPath(view, 'r2'), [
      { direction: 'UP', domainCode: 'SECURITY' },
      { direction: 'DOWN', domainCode: 'PROPERTY' },
    ]);
    const related = relatedDetailRequest(view, rows[0], {
      title: 'Properties', kind: 'related', lookup: 'r2', fields: [{ field: 'entity_name' }, { field: 'ADDRESS' }],
    }, { asOfDate: '2026-09-30' });
    assert.equal(related?.start, 'CONTEXT');
    assert.equal(related?.entityId, 'p1');
    assert.deepEqual(related?.columns, ['ADDRESS']);
    assert.deepEqual(related?.path, [
      { direction: 'UP', domainCode: 'SECURITY' },
      { direction: 'DOWN', domainCode: 'PROPERTY' },
    ]);
    const peers = peersDetailRequest(view, { ...rows[0], ISSUER: 'Harbor' }, {
      title: 'Other exposure', kind: 'peers', matchField: 'ISSUER', fields: [{ field: 'entity_name' }],
    }, {});
    assert.deepEqual(peers?.filters, [{ field: 'ISSUER', op: 'eq', value: 'Harbor' }]);
    assert.equal(peers?.limit, 100);
  });
});
