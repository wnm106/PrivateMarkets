import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readPositionsTab } from './positions-tab-reader';

const view = {
  id: 'v1', domainCode: 'POSITION', viewName: 'All positions by fund', description: null,
  columns: [
    { field: 'entity_name', label: 'Position' },
    { field: 'fund.entity_name', label: 'Fund' },
    { field: 'POSITION_PRODUCT_TYPE', label: 'Product type' },
    { field: 'MARKET_VALUE', label: 'Fair value' },
  ],
  lookups: [{ alias: 'fund', direction: 'DOWN' as const, relationshipCode: 'POSITION_FUND', domainCode: 'FUND', label: 'Fund' }],
  sort: [],
  filterId: null,
  facets: [{ field: 'POSITION_PRODUCT_TYPE', label: 'Product type' }],
  kpis: [{ label: 'Positions', aggregate: 'count' as const }, { label: 'Fair value', field: 'MARKET_VALUE', aggregate: 'sum' as const, format: 'money' as const }],
  highlights: [],
  detail: [{ title: 'Position detail', kind: 'dashboard' as const, dashboardFamily: 'POSITION_DETAIL' }],
  rowGroup: ['fund.entity_name'],
  displayOrder: 0,
};

const rawRows = [
  { entity_id: 'p1', entity_code: 'P1', entity_name: 'Alpha Loan', 'fund.entity_id': 'f1', 'fund.entity_name': 'Fund I', POSITION_PRODUCT_TYPE: 'DIRECT_LENDING', MARKET_VALUE: 12000000 },
  { entity_id: 'p2', entity_code: 'P2', entity_name: 'Harbor Tower', 'fund.entity_id': 'f1', 'fund.entity_name': 'Fund I', POSITION_PRODUCT_TYPE: 'REAL_ESTATE', MARKET_VALUE: 8000000 },
  { entity_id: 'p3', entity_code: 'P3', entity_name: 'Beta Loan', 'fund.entity_id': 'f2', 'fund.entity_name': 'Fund II', POSITION_PRODUCT_TYPE: 'DIRECT_LENDING', MARKET_VALUE: 5000000 },
];

function fakeRunner() {
  return async <T,>(query: string, variables?: Record<string, unknown>) => {
    if (query.includes('entityViews')) return { data: { entityViews: [view] } as T };
    if (query.includes('populationFilters')) return { data: { populationFilters: [] } as T };
    if (query.includes('attributeRegister')) {
      return {
        data: {
          attributeRegister: [
            { attributeCode: 'MARKET_VALUE', attributeName: 'Fair Value', dataType: 'CURRENCY' },
            { attributeCode: 'POSITION_PRODUCT_TYPE', attributeName: 'Product Type', dataType: 'REFERENCE_LIST' },
          ],
        } as T,
      };
    }
    if (query.includes('gridQuery')) {
      assert.ok(variables?.input);
      return { data: { gridQuery: { total: rawRows.length, matched: rawRows.length, rows: rawRows } } as T };
    }
    return { data: undefined };
  };
}

describe('All positions tab reader', () => {
  it('builds the grouped position view story, filter tree and KPIs from the saved view and grid', async () => {
    const tab = await readPositionsTab(fakeRunner(), {});
    const data = tab.data as Record<string, any>;
    assert.equal(tab.label, 'All positions');
    assert.equal(data.open, 'All positions by fund');
    assert.deepEqual(data.rowGroups, ['Fund']);
    assert.deepEqual(data.filterTree[0].selected.sort(), ['DIRECT_LENDING', 'REAL_ESTATE']);
    assert.equal(data.filterTree[0].allSelected, true);
    assert.equal(data.matched, 3);
    assert.equal(data.records, 3);
    assert.equal(data.kpis[0].shown, '3');
    assert.match(data.kpis[1].shown, /25,000,000/);
    assert.equal(data.rows[0].Fund, 'Fund I');
    assert.equal(data.rowDetail[0].dashboardFamily, 'POSITION_DETAIL');
  });

  it('says so when the saved view is not set up', async () => {
    const tab = await readPositionsTab(async () => ({ data: { entityViews: [] } as never }), {});
    assert.match(String((tab.data as Record<string, unknown>).note), /All positions by fund/);
  });
});
