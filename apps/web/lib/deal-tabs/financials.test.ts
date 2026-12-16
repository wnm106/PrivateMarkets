import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOOK, financialsTab, financialsView, loadFinancials, type Node } from './financials';
import type { Run } from './common';

const register = [
  { attributeCode: 'STATEMENT_END', attributeName: 'Period end', dataType: 'DATE', displaySection: 'Period', displayGroup: 1, isVisible: true, derivationFormula: null, derivationDependencies: [], displayFormat: null, validationRules: { statementLine: { rollup: 'NONE', placement: 'period' } } },
  { attributeCode: 'STATEMENT_REVENUE', attributeName: 'Revenue', dataType: 'CURRENCY', displaySection: 'Income statement', displayGroup: 1, isVisible: true, derivationFormula: null, derivationDependencies: [], displayFormat: null, validationRules: { statementLine: { rollup: 'SUM', placement: 'grid' } } },
];

const node = (id: string, end: string, revenue: number, link: string, basis?: string): Node => ({
  id,
  entityName: id,
  attributes: { STATEMENT_END: end, STATEMENT_REVENUE: revenue, ...(basis ? { STATEMENT_BASIS: basis } : {}) },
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

  it('lays the periods out latest first, the twelve months then the latest actual quarter, with the forecast off until asked for', async () => {
    const quarters = ['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'];
    const loaded = await loadFinancials(runWith(
      quarters.map((end, index) => node(`rep-${index}`, end, 40 + index, 'STATEMENT_ISSUER')),
      [
        node('fc-dec', '2026-12-31', 45, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
        node('fc-mar', '2027-03-31', 46, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
      ],
    ), { borrowerId: 'borrower', asOfDate: '2026-12-01' });
    assert.ok(loaded && 'value' in loaded);
    const base = { ...loaded.value, asOfDate: '2026-12-01', section: 'all' } as const;

    const off = financialsView({ ...base, grain: 'quarter' });
    assert.deepEqual(off.columns.map((column) => column.key), ['ltm', '2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31']);
    assert.ok(off.columns.every((column) => !column.forecastStart));
    assert.equal(off.forecastOnFile, true);

    // On, the forecast runs back in time into the twelve months, which keeps the latest actual quarter on its right.
    const on = financialsView({ ...base, grain: 'quarter', forecast: true });
    assert.deepEqual(on.columns.map((column) => column.key), ['2027-03-31', '2026-12-31', 'ltm', '2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31']);
    assert.deepEqual(on.columns.filter((column) => column.forecastStart).map((column) => column.key), ['ltm']);

    const months = financialsView({ ...base, grain: 'month' });
    assert.deepEqual(months.columns.slice(0, 4).map((column) => column.key), ['ltm', '2026-09-30', '2026-08-30', '2026-07-30']);
    assert.ok(months.columns.every((column) => column.actual));

    // The assistant reads the same order, and the forecast whether or not it is on.
    const data = financialsTab({ view: off, loading: false, grain: 'quarter', layoutName: null }).data as { columns: Array<{ label: string }>; forecast: Array<{ end: string }>; forecastShown: boolean };
    assert.deepEqual(data.columns.map((column) => column.label).slice(0, 2), ['LTM', off.columns[1].label]);
    assert.deepEqual(data.forecast.map((column) => column.end), ['2026-12-31', '2027-03-31']);
    assert.equal(data.forecastShown, false);
  });
});

describe('the underwritten case on the Financials tab', () => {
  it('keeps the case apart from the forecast and sets each reported quarter and the twelve months against it', async () => {
    const quarters = ['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'];
    const loaded = await loadFinancials(runWith(
      quarters.map((end, index) => node(`rep-${index}`, end, 40 + index, 'STATEMENT_ISSUER')),
      [
        ...quarters.map((end, index) => ({ ...node(`uw-${index}`, end, 42 + index, 'STATEMENT_PLAN_ISSUER', 'UNDERWRITTEN'), attributes: { STATEMENT_END: end, STATEMENT_REVENUE: 42 + index, STATEMENT_BASIS: 'UNDERWRITTEN', STATEMENT_CASE_DATE: '2025-11-14' } })),
        node('uw-next', '2026-12-31', 47, 'STATEMENT_PLAN_ISSUER', 'UNDERWRITTEN'),
        node('fc-next', '2026-12-31', 45, 'STATEMENT_PLAN_ISSUER', 'FORECAST'),
      ],
    ), { borrowerId: 'borrower', asOfDate: '2026-12-01' });
    assert.ok(loaded && 'value' in loaded);
    // The forecast still follows the reports; the case is kept apart.
    assert.deepEqual(loaded.value.periods.map((period) => period.entityId), ['rep-0', 'rep-1', 'rep-2', 'rep-3', 'fc-next']);
    assert.deepEqual(loaded.value.underwritten.map((period) => period.entityId), ['uw-0', 'uw-1', 'uw-2', 'uw-3', 'uw-next']);
    assert.equal(loaded.value.caseDate, '2025-11-14');

    const view = financialsView({ ...loaded.value, asOfDate: '2026-12-01', grain: 'quarter', section: 'all', show: 'against' });
    // The twelve months first, then each reported quarter the case covers from the latest back; the case's later quarter has nothing to compare.
    assert.deepEqual(view.columns.map((column) => column.key), ['ltm', ...[...quarters].reverse()]);
    const ltm = view.columns[0];
    assert.equal(ltm.actualValues?.STATEMENT_REVENUE, 40 + 41 + 42 + 43);
    assert.equal(ltm.caseValues?.STATEMENT_REVENUE, 42 + 43 + 44 + 45);
    assert.equal(ltm.values.STATEMENT_REVENUE, -8);
    assert.equal(ltm.caseEntityId, 'uw-3');

    const statement = financialsView({ ...loaded.value, asOfDate: '2026-12-01', grain: 'statement', section: 'all', show: 'against' });
    assert.deepEqual(statement.columns.map((column) => column.label), ['Actual', 'Underwritten', 'Variance', 'Variance %']);

    const tab = financialsTab({ view: financialsView({ ...loaded.value, asOfDate: '2026-12-01', grain: 'quarter', section: 'all' }), loading: false, grain: 'quarter', layoutName: null });
    const data = tab.data as { underwritten: { caseDate: string } | null; againstUnderwriting: Array<{ label: string; lines: Record<string, { variance: number; variancePercent: number }> }> };
    // The assistant reads the case and the comparison whichever view is open.
    assert.equal(data.underwritten?.caseDate, '2025-11-14');
    assert.equal(data.againstUnderwriting[0].label, 'LTM');
    assert.equal(data.againstUnderwriting[0].lines.Revenue.variance, -8);
    assert.ok(Math.abs(data.againstUnderwriting[0].lines.Revenue.variancePercent - (-8 / 174)) < 1e-9);
  });
});
