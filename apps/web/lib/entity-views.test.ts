import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VIEW_ROW_KEY, VIEW_ROW_RECORDS, nextLookupAlias, viewCellOwner, viewGridField, viewGridRequest, viewRows, withoutLookup } from './entity-views';
import { numericValue, recordAggFuncs } from './grid-aggregation';

const view = {
  domainCode: 'POSITION',
  lookups: [
    { alias: 'r1', direction: 'UP' as const, domainCode: 'SECURITY', label: 'Security' },
    { alias: 'r2', direction: 'UP' as const, domainCode: 'ISSUER', from: 'r1', label: 'Issuer' },
  ],
  columns: [
    { field: 'entity_name' },
    { field: 'MARKET_VALUE' },
    { field: 'r1.PRICE', source: 'BLOOMBERG' },
    { field: 'r1.PRICE', source: 'GOLDEN' },
    { field: 'r2.RATING' },
  ],
  sort: [{ field: 'r1.PRICE@BLOOMBERG', dir: 'desc' as const }],
};

describe('entity views', () => {
  it('reads golden unless a column names a source', () => {
    assert.equal(viewGridField({ field: 'PRICE' }), 'PRICE');
    assert.equal(viewGridField({ field: 'PRICE', source: 'GOLDEN' }), 'PRICE');
    assert.equal(viewGridField({ field: 'r1.PRICE', source: 'WSO' }), 'r1.PRICE@WSO');
  });

  it('asks the grid for a row for every related record, linked either way round', () => {
    const request = viewGridRequest(view, { asOfDate: '2026-11-21', knowledgeDate: '2026-11-22' });
    assert.deepEqual(request.columns, [
      'MARKET_VALUE', 'r1.PRICE@BLOOMBERG', 'r1.PRICE', 'r2.RATING',
      'r1.entity_id', 'r1.entity_name', 'r2.entity_id', 'r2.entity_name',
    ]);
    assert.deepEqual(request.lookups.map((l) => `${l.alias}:${l.direction}:${l.each}`), ['r1:BOTH:true', 'r2:BOTH:true']);
    assert.equal(request.asOfDate, '2026-11-21');
    assert.deepEqual(request.sort, [{ field: 'r1.PRICE@BLOOMBERG', dir: 'desc' }]);
  });

  it('keeps the direction of a lookup back to the same type', () => {
    const request = viewGridRequest({
      domainCode: 'FUND',
      lookups: [{ alias: 'p', direction: 'UP', domainCode: 'FUND' }],
      columns: [{ field: 'p.entity_name' }],
      sort: [],
    }, {});
    assert.equal(request.lookups[0].direction, 'UP');
    assert.deepEqual(request.columns, ['p.entity_name', 'p.entity_id']);
  });

  it('gives each related record of a record its own row', () => {
    const rows = viewRows([
      { entity_id: 'p1', 'r1.entity_id': 's1', 'r1.entity_name': 'Sec One', 'r1.PRICE': 100 },
      { entity_id: 'p1', 'r1.entity_id': 's2', 'r1.entity_name': 'Sec Two', 'r1.PRICE': 101 },
    ], view);
    assert.notEqual(rows[0][VIEW_ROW_KEY], rows[1][VIEW_ROW_KEY]);
    assert.equal(rows[0]['r2.RATING'], null);
  });

  it('notes the related record each value came from', () => {
    const [row] = viewRows([{
      entity_id: 'p1', 'r1.entity_id': 's1', 'r1.entity_name': 'Sec One', 'r1.PRICE': 100,
    }], view);
    const records = row[VIEW_ROW_RECORDS] as Record<string, { id: string; name: string }>;
    assert.deepEqual(records['r1.PRICE'], { id: 's1', name: 'Sec One' });
    assert.equal(records['r2.RATING'], undefined);
    assert.equal(viewCellOwner(row, 'r1.PRICE'), 's1');
    assert.equal(viewCellOwner(row, 'MARKET_VALUE'), 'p1');
  });

  it('totals a repeated record once', () => {
    const rows = viewRows([
      { entity_id: 'p1', MARKET_VALUE: 10, 'r1.entity_id': 's1', 'r1.PRICE': 100 },
      { entity_id: 'p1', MARKET_VALUE: 10, 'r1.entity_id': 's2', 'r1.PRICE': 50 },
      { entity_id: 'p2', MARKET_VALUE: 5, 'r1.entity_id': 's1', 'r1.PRICE': 100 },
    ], view);
    const funcs = recordAggFuncs(viewCellOwner, (data, field) => numericValue(data[field]));
    const group = { childrenAfterFilter: [{ group: true, childrenAfterFilter: rows.map((data) => ({ data })) }] };
    const of = (field: string) => ({ column: { getColId: () => field }, rowNode: group });
    assert.equal(funcs.sum(of('MARKET_VALUE')), 15);
    assert.equal(funcs.count(of('MARKET_VALUE')), 2);
    assert.equal(funcs.avg(of('r1.PRICE')), 75);
  });

  it('removes a related entity with what hangs off it', () => {
    const next = withoutLookup(view, 'r1');
    assert.deepEqual(next.lookups, []);
    assert.deepEqual(next.columns.map((c) => c.field), ['entity_name', 'MARKET_VALUE']);
    assert.deepEqual(next.sort, []);
    assert.equal(nextLookupAlias(view.lookups), 'r3');
  });
});

describe('related entities a view can reach', () => {
  const types = [
    { relationshipCode: 'POSITION_SECURITY', parentDomainCode: 'POSITION', childDomainCode: 'SECURITY' },
    { relationshipCode: 'SECURITY_POSITION', parentDomainCode: 'SECURITY', childDomainCode: 'POSITION' },
    { relationshipCode: 'POSITION_FUND', parentDomainCode: 'POSITION', childDomainCode: 'FUND' },
    { relationshipCode: 'OLD', parentDomainCode: 'POSITION', childDomainCode: 'DEAL', isActive: false },
  ];

  it('lists each related entity type once, by type', async () => {
    const { relatedEntities } = await import('./entity-views');
    assert.deepEqual(relatedEntities('POSITION', types, { SECURITY: 'Security' }), [
      { domainCode: 'FUND', label: 'Fund', direction: 'DOWN' },
      { domainCode: 'SECURITY', label: 'Security', direction: 'UP' },
    ]);
  });

  it('reuses a lookup for the same entity and drops unused ones', async () => {
    const { ensureLookup, pruneLookups } = await import('./entity-views');
    const start = { lookups: [] as any[], columns: [] as any[] };
    const first = ensureLookup(start, null, { domainCode: 'SECURITY', label: 'Security', direction: 'UP' });
    const again = ensureLookup(first.view, null, { domainCode: 'SECURITY', label: 'Security', direction: 'UP' });
    assert.equal(again.alias, first.alias);
    assert.equal(again.view.lookups.length, 1);
    assert.equal(again.view.lookups[0].relationshipCode, undefined);
    const chained = ensureLookup(again.view, first.alias, { domainCode: 'ISSUER', label: 'Issuer', direction: 'UP' });
    const used = pruneLookups({ ...chained.view, columns: [{ field: `${chained.alias}.RATING` }] });
    assert.deepEqual(used.lookups.map((l: any) => l.alias), [first.alias, chained.alias]);
    assert.deepEqual(pruneLookups({ ...chained.view, columns: [] }).lookups, []);
  });
});

describe('viewGridRequest presentation fields', () => {
  it('asks for fields conditions, highlights, KPIs and detail read', () => {
    const request = viewGridRequest({
      domainCode: 'POSITION',
      lookups: [{ alias: 'r1', direction: 'UP', domainCode: 'SECURITY', label: 'Security' }],
      columns: [{ field: 'entity_name' }, { field: 'FAIR_VALUE', when: [{ field: 'ASSET_CLASS', operator: 'equals', value: 'Credit' }] }],
      sort: [],
      facets: [{ field: 'STATUS' }],
      kpis: [{ label: 'Risk', field: 'FAIR_VALUE', aggregate: 'sum', where: [{ field: 'STATUS', operator: 'not_equals', value: 'Performing' }] }],
      highlights: [{ field: 'IRR', tone: 'negative', when: [{ field: 'IRR', operator: 'lt', value: 0 }] }],
      detail: [
        { title: 'Terms', kind: 'fields', fields: [{ field: 'r1.RATING' }], when: [{ field: 'ASSET_CLASS', operator: 'is_not_null' }] },
        { title: 'Dashboard', kind: 'dashboard', dashboardFamily: 'POSITION_DETAIL', subjectLookup: 'r1' },
      ],
      rowGroup: ['FAIR_VALUE'],
    }, {});
    for (const field of ['FAIR_VALUE', 'ASSET_CLASS', 'STATUS', 'IRR', 'r1.RATING', 'r1.entity_id']) {
      assert.equal(request.columns.includes(field), true, `${field} should be requested`);
    }
  });

  it('asks for the subject record of a dashboard detail section even when no column uses the lookup', () => {
    const request = viewGridRequest({
      domainCode: 'POSITION',
      lookups: [{ alias: 'fund', direction: 'DOWN', domainCode: 'FUND', label: 'Fund' }],
      columns: [{ field: 'entity_name' }],
      sort: [],
      detail: [{ title: 'Fund detail', kind: 'dashboard', dashboardFamily: 'FUND_DETAIL', subjectLookup: 'fund' }],
    }, {});
    assert.equal(request.columns.includes('fund.entity_id'), true);
  });

  it('adds KPI metrics to a summary request', () => {
    const request = viewGridRequest({
      domainCode: 'POSITION',
      lookups: [],
      columns: [{ field: 'ASSET_CLASS', group: true }, { field: 'FAIR_VALUE', aggregate: 'sum' }],
      sort: [],
      kpis: [
        { label: 'Positions', aggregate: 'count' },
        { label: 'Watchlist value', field: 'FAIR_VALUE', aggregate: 'sum' },
      ],
    }, {});
    assert.deepEqual(request.metrics, [
      { alias: 'FAIR_VALUE|sum', field: 'FAIR_VALUE', agg: 'sum' },
      { alias: '__kpi:0', field: 'entity_id', agg: 'count_distinct' },
      { alias: '__kpi:1', field: 'FAIR_VALUE', agg: 'sum' },
    ]);
  });
});

describe('viewGridRequest population filter', () => {
  const view = { domainCode: 'FUND', columns: [{ field: 'entity_name' }], lookups: [], sort: [] };
  it('leaves populationConditions out when there is no filter', () => {
    assert.equal('populationConditions' in viewGridRequest(view, {}), false);
  });
  it('sends the conditions it is given', () => {
    const rows = [{ attributeCode: 'STATUS', operator: 'equals', value: 'ACTIVE' }];
    assert.deepEqual(viewGridRequest(view, {}, 10000, rows).populationConditions, rows);
  });
});
