import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RECORD_COUNT, isSummaryView, viewColumnKey, viewGridRequest, withoutLookup, type EntityViewDraft } from './entity-views';
import {
  applyDrills,
  drillField,
  drillSummary,
  figureView,
  recordsBehind,
  summaryColumnInfo,
  summaryRows,
  toRecords,
  toSummary,
  type ViewDrill,
} from './view-summary';

const summary: EntityViewDraft = {
  id: 'v1',
  domainCode: 'ISSUER',
  viewName: 'Par by rating',
  lookups: [{ alias: 'r1', direction: 'DOWN', domainCode: 'SECURITY', label: 'Security' }],
  columns: [
    { field: 'r1.RATING', group: true },
    { field: 'CURRENCY', group: true },
    { field: 'r1.PAR', aggregate: 'sum', label: 'Total par' },
    { field: 'r1.PRICE', aggregate: 'min' },
    { field: 'r1.PRICE', aggregate: 'max' },
  ],
  sort: [{ field: 'r1.PAR|sum', dir: 'desc' }, { field: RECORD_COUNT, dir: 'asc' }],
};

describe('summary views', () => {
  it('is a summary when a column groups or totals', () => {
    assert.equal(isSummaryView(summary), true);
    assert.equal(isSummaryView({ columns: [{ field: 'entity_name' }] }), false);
    assert.equal(viewColumnKey({ field: 'r1.PRICE', source: 'WSO', aggregate: 'max' }), 'r1.PRICE@WSO|max');
  });

  it('asks the grid for groups and totals, counting each record once', () => {
    const request = viewGridRequest(summary, { asOfDate: '2026-11-30' });
    assert.deepEqual(request.groupBy, ['r1.RATING', 'CURRENCY']);
    assert.deepEqual(request.metrics, [
      { alias: 'r1.PAR|sum', field: 'r1.PAR', agg: 'sum' },
      { alias: 'r1.PRICE|min', field: 'r1.PRICE', agg: 'min' },
      { alias: 'r1.PRICE|max', field: 'r1.PRICE', agg: 'max' },
    ]);
    assert.deepEqual(request.columns, []);
    assert.equal(request.flat, true);
    assert.equal(request.recordTotals, true);
    assert.deepEqual(request.sort, [{ field: 'r1.PAR|sum', dir: 'desc' }, { field: '_count', dir: 'asc' }]);
  });

  it('keys rows by their group values', () => {
    const [row] = summaryRows([{ 'r1.RATING': 'B', CURRENCY: null, 'r1.PAR|sum': 200, _count: 2, _keys: ['B', null] }], summary);
    assert.equal(row.__key, '["B",null]');
    assert.equal(row['r1.PAR|sum'], 200);
    assert.equal(row[RECORD_COUNT], 2);
  });

  it('gives each column a group or the total its attribute names', () => {
    const view: EntityViewDraft = {
      ...summary,
      columns: [{ field: 'entity_name' }, { field: 'SECTOR' }, { field: 'PRICE' }, { field: 'PAR' }, { field: 'MATURITY' }],
      sort: [{ field: 'PAR', dir: 'desc' }, { field: 'entity_code', dir: 'asc' }],
    };
    const attrs: Record<string, any> = {
      SECTOR: { dataType: 'STRING' },
      PRICE: { dataType: 'NUMBER', aggregationType: 'WEIGHTED_AVG', weightAttributeCode: 'PAR' },
      PAR: { dataType: 'CURRENCY' },
      MATURITY: { dataType: 'DATE' },
    };
    const next = toSummary(view, (column) => summaryColumnInfo(attrs[column.field]));
    assert.deepEqual(next.columns, [
      { field: 'entity_name', aggregate: 'count_distinct' },
      { field: 'SECTOR', group: true },
      { field: 'PRICE', aggregate: 'weighted_avg' },
      { field: 'PAR', aggregate: 'sum' },
      { field: 'MATURITY', group: true },
    ]);
    // An ordering follows its column; one on a field that is no longer a column goes.
    assert.deepEqual(next.sort, [{ field: 'PAR|sum', dir: 'desc' }]);
  });

  it('turns back into a list with each attribute once', () => {
    const list = toRecords(summary);
    assert.deepEqual(list.columns, [{ field: 'r1.RATING' }, { field: 'CURRENCY' }, { field: 'r1.PAR' }, { field: 'r1.PRICE' }]);
    assert.deepEqual(list.sort, [{ field: 'r1.PAR', dir: 'desc' }]);
    assert.equal(recordsBehind(summary).columns[0].field, 'entity_name');
  });

  it('keeps the record count ordering when a related entity is removed', () => {
    assert.deepEqual(withoutLookup(summary, 'r1').sort, [{ field: RECORD_COUNT, dir: 'asc' }]);
  });

  it('reads one attribute behind a figure', () => {
    const view = figureView(summary, summary.columns[2]);
    assert.deepEqual(view.columns, [{ field: 'entity_name' }, { field: 'r1.PAR' }]);
    assert.equal(isSummaryView(view), false);
  });
});

describe('opening summary rows', () => {
  const drill: ViewDrill = {
    from: 'Par by rating',
    fields: [drillField(summary, summary.columns[0], 'Rating'), drillField(summary, summary.columns[1], 'Currency')],
    keys: [['B', 'USD'], [null, 'EUR']],
    rows: ['B · USD', '(blank) · EUR'],
    populationConditions: [{ attributeCode: 'STATUS', operator: 'equals', value: 'ACTIVE' }],
  };

  it('describes a group field by the way to it, not the view’s own lookup names', () => {
    assert.deepEqual(drill.fields[0], { path: [{ direction: 'DOWN', domainCode: 'SECURITY', label: 'Security' }], code: 'RATING', label: 'Rating' });
    assert.deepEqual(drill.fields[1].path, []);
  });

  it('filters a view that reaches the same related entity under another name', () => {
    const target = {
      domainCode: 'ISSUER',
      lookups: [{ alias: 'sec', direction: 'UP' as const, domainCode: 'SECURITY' }],
      columns: [{ field: 'sec.PAR' }],
      sort: [],
    };
    const request = applyDrills(viewGridRequest(target, {}), [drill]);
    assert.deepEqual(request.keyFilters, [{ fields: ['sec.RATING', 'CURRENCY'], keys: drill.keys }]);
    assert.equal(request.lookups.length, 1);
    assert.deepEqual(request.alsoPopulations, [drill.populationConditions]);
  });

  it('adds the related entity for the filter when the view does not reach it', () => {
    const target = { domainCode: 'ISSUER', lookups: [], columns: [{ field: 'entity_name' }], sort: [] };
    const request = applyDrills(viewGridRequest(target, {}), [drill]);
    assert.deepEqual(request.lookups, [{ alias: 'r1', direction: 'BOTH', domainCode: 'SECURITY', label: 'Security', each: true }]);
    assert.deepEqual(request.keyFilters![0].fields, ['r1.RATING', 'CURRENCY']);
    assert.equal(request.columns.includes('r1.entity_id'), false);
  });

  it('applies every opening, and a population already in use once', () => {
    const target = { domainCode: 'ISSUER', lookups: [], columns: [{ field: 'entity_name' }], sort: [] };
    const second: ViewDrill = { ...drill, fields: [{ path: [], code: 'SECTOR', source: 'WSO', label: 'Sector' }], keys: [['Software']], rows: ['Software'] };
    const request = applyDrills(viewGridRequest(target, {}, 100, drill.populationConditions), [drill, second]);
    assert.deepEqual(request.keyFilters!.map((filter) => filter.fields), [['r1.RATING', 'CURRENCY'], ['SECTOR@WSO']]);
    assert.equal('alsoPopulations' in request, false);
    assert.equal(request.lookups.length, 1);
  });

  it('keeps a parent apart from a child of the same type', () => {
    const view = {
      domainCode: 'FUND',
      lookups: [{ alias: 'p', direction: 'UP' as const, domainCode: 'FUND' }],
      columns: [{ field: 'p.entity_name', group: true }],
      sort: [],
    };
    const byParent: ViewDrill = { from: 'By parent', fields: [drillField(view, view.columns[0], 'Parent')], keys: [['Master']], rows: ['Master'], populationConditions: [] };
    const children = { domainCode: 'FUND', lookups: [{ alias: 'c', direction: 'DOWN' as const, domainCode: 'FUND' }], columns: [{ field: 'c.entity_name' }], sort: [] };
    const request = applyDrills(viewGridRequest(children, {}), [byParent]);
    assert.deepEqual(request.lookups.map((lookup) => `${lookup.alias}:${lookup.direction}`), ['c:DOWN', 'r1:UP']);
  });

  it('leaves a request alone when nothing was opened', () => {
    const request = viewGridRequest(summary, {});
    assert.equal(applyDrills(request, []), request);
  });

  it('names the chosen rows briefly', () => {
    assert.equal(drillSummary({ ...drill, rows: ['a', 'b', 'c', 'd', 'e'] }), 'a; b; c; and 2 more');
    assert.equal(drillSummary({ ...drill, rows: [] }), 'every record');
  });
});
