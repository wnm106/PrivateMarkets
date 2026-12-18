import { describe, expect, it } from 'vitest';
import { applyRowParameters, dashboardRuleTrace, factsFromAttributes, selectDashboardRule } from './dashboard-resolve';

const dashboards = [
  { dashboard_code: 'POSITION_FALLBACK', dashboard_name: 'Position detail', family_code: 'POSITION_DETAIL', applicability_rules: { logic: 'AND' as const, conditions: [] }, qualification_priority: 100 },
  { dashboard_code: 'POSITION_RE', dashboard_name: 'Real estate position', family_code: 'POSITION_DETAIL', applicability_rules: { logic: 'AND' as const, conditions: [{ attributeCode: 'POSITION_PRODUCT_TYPE', operator: 'equals' as const, value: 'REAL_ESTATE' }] }, qualification_priority: 10 },
  { dashboard_code: 'POSITION_DL', dashboard_name: 'Direct lending position', family_code: 'POSITION_DETAIL', applicability_rules: { logic: 'AND' as const, conditions: [{ attributeCode: 'POSITION_PRODUCT_TYPE', operator: 'equals' as const, value: 'DIRECT_LENDING' }] }, qualification_priority: 10 },
];

describe('dashboard applicability', () => {
  it('treats an empty rule as the family fallback', () => {
    expect(dashboardRuleTrace({ logic: 'AND', conditions: [] }, {})).toEqual({
      matched: true,
      trace: 'No applicability rule; available for every record as the family fallback.',
    });
  });

  it('picks the matching dashboard by the record facts and priority', () => {
    const re = selectDashboardRule(dashboards, { POSITION_PRODUCT_TYPE: 'REAL_ESTATE' });
    expect(re.selected?.dashboard_code).toBe('POSITION_RE');
    expect(re.candidates.find((candidate) => candidate.dashboardCode === 'POSITION_DL')?.status).toBe('NOT_QUALIFIED');
    expect(re.candidates.find((candidate) => candidate.dashboardCode === 'POSITION_RE')?.status).toBe('QUALIFIED');

    const fallback = selectDashboardRule(dashboards, { POSITION_PRODUCT_TYPE: 'OTHER' });
    expect(fallback.selected?.dashboard_code).toBe('POSITION_FALLBACK');
    expect(fallback.ruleTrace).toMatch(/family fallback/);
  });

  it('prefers a client-owned dashboard on a priority tie', () => {
    const rows = [
      { ...dashboards[2], dashboard_code: 'SHARED_DL', client_id: null },
      { ...dashboards[2], dashboard_code: 'CLIENT_DL', client_id: 'client-1' },
    ];
    expect(selectDashboardRule(rows, { POSITION_PRODUCT_TYPE: 'DIRECT_LENDING' }).selected?.dashboard_code).toBe('CLIENT_DL');
  });

  it('flattens attribute bags and binds row values into parameters', () => {
    expect(factsFromAttributes({
      POSITION_PRODUCT_TYPE: { value: 'REAL_ESTATE', value_numeric: null },
      MARKET_VALUE: { value: null, value_numeric: 1200000 },
      IS_FLOATING: { value: null, value_boolean: true },
      EMPTY: null,
    })).toEqual({ POSITION_PRODUCT_TYPE: 'REAL_ESTATE', MARKET_VALUE: 1200000, IS_FLOATING: true });
    const bound = applyRowParameters([
      { name: 'productType', type: 'text', default: 'ANY', attributeCode: 'POSITION_PRODUCT_TYPE' },
      { name: 'other', type: 'text', default: 'x' },
    ], { POSITION_PRODUCT_TYPE: 'REAL_ESTATE' });
    expect(bound.parameters).toEqual([
      { name: 'productType', type: 'text', default: 'REAL_ESTATE', attributeCode: 'POSITION_PRODUCT_TYPE', fromRecord: true },
      { name: 'other', type: 'text', default: 'x' },
    ]);
    expect(bound.bound).toEqual([{ name: 'productType', attributeCode: 'POSITION_PRODUCT_TYPE', value: 'REAL_ESTATE' }]);
  });
});
