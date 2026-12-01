import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOOK, loadFinancials, type Node } from './financials';
import type { Run } from './common';

const register = [
  { attributeCode: 'STATEMENT_END', attributeName: 'Period end', dataType: 'DATE', displaySection: 'Period', displayGroup: 1, isVisible: true, derivationFormula: null, derivationDependencies: [], displayFormat: null, validationRules: { statementLine: { rollup: 'NONE', placement: 'period' } } },
  { attributeCode: 'STATEMENT_REVENUE', attributeName: 'Revenue', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 1, isVisible: true, derivationFormula: null, derivationDependencies: [], displayFormat: null, validationRules: { statementLine: { rollup: 'SUM', placement: 'grid' } } },
];

const node = (id: string, end: string, revenue: number, link: string, basis?: string): Node => ({
  id,
  entityName: id,
  attributes: { STATEMENT_END: end, STATEMENT_REVENUE: revenue, ...(basis ? { STATEMENT_PLAN_BASIS: basis } : {}) },
  childRelationships: [{ childEntityId: 'borrower', relationshipCode: link }],
});

function runWith(periods: Node[], plans: Node[]): Run {
  return (async (query: string) => {
    if (query === BOOK) return { data: { periods: { edges: periods.map((one) => ({ node: one })) }, plans: { edges: plans.map((one) => ({ node: one })) }, attributeRegister: register, attributeSections: [], domainTemplates: [] } };
    return { data: { effectiveTemplates: [] } };
  }) as Run;
}

describe('the Financials tab', () => {
  it('shows the reported quarters, then the forecast for the quarters after the last one reported', async () => {
    const loaded = await loadFinancials(runWith(
      [node('rep-jun', '2026-06-30', 44, 'STATEMENT_ISSUER'), node('rep-sep', '2026-09-30', 46, 'STATEMENT_ISSUER')],
      [
        node('fc-sep', '2026-09-30', 45, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
        node('fc-dec', '2026-12-30', 47, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
        node('fc-mar', '2027-03-30', 48, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
        node('bud-dec', '2026-12-30', 50, 'STATEMENT_PLAN_ISSUER', 'BUDGET'),
      ],
    ), { borrowerId: 'borrower', asOfDate: '2026-12-01' });
    assert.ok(loaded && 'value' in loaded);
    // The reported quarter wins over its forecast, and a budget is not a projection.
    assert.deepEqual(loaded.value.periods.map((period) => period.entityId), ['rep-jun', 'rep-sep', 'fc-dec', 'fc-mar']);
  });
});
