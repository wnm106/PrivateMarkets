import { describe, expect, it } from 'vitest';
import { projectInstrument, resolveTerms, type InstrumentTerms, type MarketData, type PrincipalEvent, type RateLeg } from './index';

const leg: RateLeg = {
  kind: 'FIXED', fixedRate: 0.08, index: null, currency: 'USD', resetMethod: 'IN_ADVANCE', accrualMethod: 'SIMPLE',
  lookbackDays: 0, spread: 0, adjustment: 0, floor: null, floorAppliesTo: 'INDEX', cap: null, capAppliesTo: 'ALL_IN',
  rounding: 'NONE', decimals: null, pikRate: 0, fixing: null,
};
const terms = (over: Partial<InstrumentTerms> = {}): InstrumentTerms => ({
  instrumentId: 'tl', name: 'Term loan', currency: 'USD', startDate: '2026-01-01', maturityDate: '2028-01-01',
  commitment: 1_000_000, fundedAtStart: 1_000_000,
  rateTerms: [{ from: '2026-01-01', to: '2028-01-01', leg, contractId: null, label: 'Fixed' }],
  dayCount: 'THIRTY_360', frequency: 'QUARTERLY', businessDay: 'MODIFIED_FOLLOWING', stub: 'SHORT_FINAL', rollDay: null,
  adjustAccrual: false, unfundedFeeRate: 0, principal: [], amortization: { method: 'BULLET', quarterlyRate: 0 },
  sources: {}, assumptions: [], ...over,
});
const market: MarketData = { curves: [], flat: null };
const prepay: PrincipalEvent = { id: 'pp', label: 'Prepayment', date: '2026-05-15', amount: 200_000, kind: 'PREPAY', status: 'PROJECTED' };
const scheduled = (flows: ReturnType<typeof projectInstrument>['flows']) => flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED').map((flow) => Math.round(flow.amount * 100) / 100);
const repaid = (flows: ReturnType<typeof projectInstrument>['flows']) => flows.filter((flow) => ['PRINCIPAL_SCHEDULED', 'PRINCIPAL_PREPAY', 'BALLOON'].includes(flow.type)).reduce((sum, flow) => sum + flow.amount, 0);

describe('principal methods', () => {
  it('percent of original: 5% a year is 12,500 a quarter, and stays so after a prepayment in inverse order', () => {
    const projection = projectInstrument(terms({ amortization: { method: 'PERCENT', quarterlyRate: 0.0125 }, principal: [prepay] }), market);
    expect(scheduled(projection.flows)).toEqual(Array(7).fill(12_500));
    expect(repaid(projection.flows)).toBeCloseTo(1_000_000, 2);
  });

  it('pro rata recasts each installment to come by what the prepayment took off the balance', () => {
    const projection = projectInstrument(terms({ amortization: { method: 'PERCENT', quarterlyRate: 0.0125, prepayment: 'PRO_RATA' }, principal: [prepay] }), market);
    const amounts = scheduled(projection.flows);
    expect(amounts[0]).toBe(12_500);
    // The balance was 987,500 when 200,000 came off it.
    expect(amounts[1]).toBeCloseTo(12_500 * (787_500 / 987_500), 2);
    expect(projection.assumptions.join(' ')).toContain('pro rata');
  });

  it('direct order skips the next installments until the prepayment is used up', () => {
    const small = { ...prepay, amount: 30_000 };
    const projection = projectInstrument(terms({ amortization: { method: 'PERCENT', quarterlyRate: 0.0125, prepayment: 'DIRECT_ORDER' }, principal: [small] }), market);
    // 30,000 covers the next two installments and 5,000 of the third.
    expect(scheduled(projection.flows)).toEqual([12_500, 7_500, 12_500, 12_500, 12_500]);
  });

  it('percent of outstanding falls with the balance', () => {
    const projection = projectInstrument(terms({ amortization: { method: 'PCT_OUTSTANDING', quarterlyRate: 0.025 } }), market);
    const amounts = scheduled(projection.flows);
    expect(amounts[0]).toBe(25_000);
    expect(amounts[1]).toBeCloseTo(975_000 * 0.025, 2);
  });

  it('a level payment keeps interest and principal together the same each quarter', () => {
    const projection = projectInstrument(terms({ amortization: { method: 'LEVEL_PAYMENT', quarterlyRate: 0 } }), market);
    const interest = projection.flows.filter((flow) => flow.type === 'INTEREST_CASH').map((flow) => flow.amount);
    const principal = projection.flows.filter((flow) => ['PRINCIPAL_SCHEDULED', 'BALLOON'].includes(flow.type)).map((flow) => flow.amount);
    const payments = interest.map((amount, index) => amount + principal[index]);
    expect(payments).toHaveLength(8);
    for (const payment of payments) expect(payment).toBeCloseTo(payments[0], 2);
    expect(repaid(projection.flows)).toBeCloseTo(1_000_000, 2);
  });

  it('a contract states the method and outranks the deal', () => {
    const resolved = resolveTerms({
      instrumentId: 'x', name: 'x', startDate: '2026-01-01', schedule: [], deal: { id: 'd', name: 'd', attributes: { SERVICING_AMORTIZATION_PCT: '1' } },
      tranche: { id: 't', name: 't', attributes: { TRANCHE_SIZE: '100' } }, security: { id: 's', name: 's', attributes: { MATURITY_DATE: '2030-01-01' } },
      contracts: [{ id: 'c', name: 'c', attributes: { CONTRACT_FIXED_RATE: '8', CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_AMORTIZATION_METHOD: 'PCT_OUTSTANDING', CONTRACT_AMORTIZATION_RATE: '4', CONTRACT_PREPAYMENT_APPLICATION: 'PRO_RATA' } }],
    });
    expect(resolved.terms?.amortization).toEqual({ method: 'PCT_OUTSTANDING', quarterlyRate: 0.01, prepayment: 'PRO_RATA' });
    expect(resolved.terms?.sources.amortization.attributeCode).toBe('CONTRACT_AMORTIZATION_METHOD');
  });
});

describe('rate adjustments in a projection', () => {
  it('adds a step-up for its days without moving the period, and pays an on demand one at its end', () => {
    const base = projectInstrument(terms(), market);
    const adjusted = projectInstrument(terms({ adjustments: [
      { from: '2026-02-01', to: '2026-03-01', rate: 0.02, appliesTo: 'ALL', inKind: false, pays: 'WITH_PERIOD', reason: 'COVENANT', contractId: 'a', label: 'Covenant step-up' },
      { from: '2026-05-01', to: '2026-06-01', rate: 0.02, appliesTo: 'ALL', inKind: false, pays: 'ON_DEMAND', reason: 'DEFAULT', contractId: 'b', label: 'Default interest' },
    ] }), market);
    expect(adjusted.periods.map((period) => [period.start, period.end, period.payDate])).toEqual(base.periods.map((period) => [period.start, period.end, period.payDate]));
    expect(adjusted.periods[0].cashInterest - base.periods[0].cashInterest).toBeCloseTo(1_000_000 * 0.02 * 30 / 360, 2);
    expect(adjusted.periods[1].cashInterest).toBeCloseTo(base.periods[1].cashInterest, 2);
    const demand = adjusted.flows.find((flow) => flow.label === 'Default interest, paid on demand');
    expect(demand?.date).toBe('2026-06-01');
    expect(demand?.amount).toBeCloseTo(1_000_000 * 0.02 * 30 / 360, 2);
  });
});
