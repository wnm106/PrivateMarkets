import { describe, expect, it } from 'vitest';
import { projectDealTranches } from './cashflow-engine';
import { performanceTranches, projectPerformance } from './deal-performance';
import { DEAL_OUTPUTS, TRANCHE_OUTPUTS, performanceValues } from './deal-performance-store';

// The deal's servicing fields supply the index, undrawn fee and amortization; the engine projects each tranche.
const projections = projectDealTranches({
  closeDate: '2026-01-15',
  tranches: [
    { id: 'tranche-a', name: 'Term Loan', size: 100_000_000, holdPct: 0, pricing: 'SOFR + 550', unfunded: false, securityId: 'sec-a' },
    { id: 'tranche-b', name: 'DDTL', size: 20_000_000, holdPct: 0, pricing: 'SOFR + 550', unfunded: true, securityId: 'sec-b' },
  ],
  held: (id) => (id === 'tranche-a' ? 50_000_000 : 10_000_000),
  records: {
    deal: { id: 'deal-1', attributes: { SERVICING_INDEX_RATE: '4.30', SERVICING_UNDRAWN_FEE_PCT: '1.00', SERVICING_AMORTIZATION_PCT: '0.25' } },
    tranches: [],
    securities: [{ id: 'sec-a', attributes: { MATURITY_DATE: '2031-01-15' } }, { id: 'sec-b', attributes: { MATURITY_DATE: '2031-01-15' } }],
    contracts: [],
    schedule: [{ id: 'draw-1', parentId: 'sec-b', attributes: { AMORT_TYPE: 'DELAYED_DRAW', AMORT_DATE: '2026-09-15', AMORT_PRINCIPAL_AMOUNT: '10000000' } }],
    curves: [],
    forwardRates: [],
  },
});

const model = projectPerformance({
  closeDate: '2026-01-15',
  asOfDate: '2026-06-30',
  closed: false,
  holdYears: 3,
  oid: 0.98,
  mark: 1,
  seniorLeverage: 4.5,
  totalLeverage: 5.5,
  fees: { management: 0.0125, expenses: 0.0015, carry: 0.1, hurdle: 0.06 },
  tranches: performanceTranches(projections, { closeDate: '2026-01-15', asOfDate: '2026-06-30', closed: false, holdYears: 3 }),
});

describe('performanceValues', () => {
  it('projects a model for the fixture', () => {
    expect(model).not.toBeNull();
  });

  const values = performanceValues('deal-1', model!);
  const find = (entityId: string, code: string) => values.find((value) => value.entityId === entityId && value.code === code);

  it('stores rates in percent points and multiples as plain numbers', () => {
    expect(find('deal-1', 'DEAL_GROSS_IRR')?.numeric).toBeCloseTo((model!.grossIrr as number) * 100, 3);
    expect(find('deal-1', 'DEAL_GROSS_MOIC')?.numeric).toBeCloseTo(model!.grossMoic as number, 3);
    expect(find('deal-1', 'DEAL_GROSS_PROFIT')?.numeric).toBeCloseTo(model!.grossProfit, 1);
  });

  it('stores the end date as a date', () => {
    const end = find('deal-1', 'DEAL_PROJECTION_END_DATE');
    expect(end?.date).toBe(model!.endDate.slice(0, 10));
    expect(end?.numeric).toBeNull();
  });

  it('writes tranche outputs on the tranche, not the deal', () => {
    expect(find('tranche-a', 'TRANCHE_HELD_POSITION')?.numeric).toBe(50_000_000);
    expect(find('deal-1', 'TRANCHE_HELD_POSITION')).toBeUndefined();
    expect(find('deal-1', 'DEAL_HELD_POSITION')?.numeric).toBe(60_000_000);
  });

  it('keeps the bridge and the source lines consistent with profit', () => {
    const n = (code: string) => find('deal-1', code)?.numeric ?? 0;
    expect(n('DEAL_GROSS_PROFIT') + n('DEAL_MGMT_FEE_AMOUNT') + n('DEAL_FUND_EXPENSE_AMOUNT') + n('DEAL_INCENTIVE_FEE_AMOUNT')).toBeCloseTo(n('DEAL_NET_PROFIT'), 0);
    expect(n('DEAL_INCOME_CASH') + n('DEAL_INCOME_PIK') + n('DEAL_INCOME_OID') + n('DEAL_INCOME_MARK')).toBeCloseTo(n('DEAL_GROSS_PROFIT'), 0);
  });

  it('never emits a blank or non-finite value', () => {
    for (const value of values) {
      expect(value.text).not.toBe('');
      if (value.numeric != null) expect(Number.isFinite(value.numeric)).toBe(true);
    }
  });

  it('uses each attribute code once', () => {
    const codes = [...DEAL_OUTPUTS, ...TRANCHE_OUTPUTS].map((output) => output.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
