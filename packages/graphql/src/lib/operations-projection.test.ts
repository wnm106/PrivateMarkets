import { describe, expect, it } from 'vitest';
import { projectOperations, type ProjectionFacility, type ProjectionFund, type ProjectionInput, type ProjectionPosition } from './operations-projection';

const AS_OF = '2026-12-02';
const HORIZON = '2027-12-31';

const fund = (over: Partial<ProjectionFund> = {}): ProjectionFund => ({
  id: 'main', parentId: null, nav: 400e6, commitments: 500e6, feeRatePct: 1.25, feeBasis: null,
  feeStepDownDate: null, feeStepDownRatePct: null, feeStepDownBasis: null, expensePct: 0.2, ...over,
});
const position = (over: Partial<ProjectionPosition> = {}): ProjectionPosition => ({
  id: 'p1', fundId: 'main', securityId: null, par: 20e6, unfunded: null, cost: 20e6,
  coupon: 'S + 5.00%, 8.75%', maturity: '2027-06-30', nonAccrual: false, ...over,
});
const facility = (over: Partial<ProjectionFacility> = {}): ProjectionFacility => ({
  id: 'fac', fundId: 'main', commitment: 300e6, drawn: 240e6, benchmark: 'SOFR', spreadBps: 250, unusedFeeBps: 50, maturity: '2031-04-15', ...over,
});
const run = (over: Partial<ProjectionInput> = {}) => projectOperations({
  asOf: AS_OF, horizonEnd: HORIZON, funds: [fund()], positions: [position()], facilities: [],
  securities: new Map(), contracts: new Map(), curves: [], ...over,
});
const of = (result: ReturnType<typeof run>, kind: string) => result.flows.filter((f) => f.kind === kind);

describe('operations projection: positions', () => {
  it('projects interest at the coupon with the index implied from it, and the principal at maturity', () => {
    const result = run();
    expect(result.projectedFunds).toEqual(['main']);
    expect(result.indexes).toEqual([{ index: 'SOFR', rate: expect.closeTo(0.0375, 6), from: 1 }]);
    const interest = of(result, 'INTEREST');
    expect(interest.length).toBeGreaterThan(0);
    for (const flow of interest) {
      expect(flow.amount).toBeGreaterThan(0);
      expect(flow.date >= AS_OF && flow.date <= HORIZON).toBe(true);
      expect(flow.rate).toBeCloseTo(0.0875, 6);
    }
    const maturity = of(result, 'MATURITY');
    expect(maturity).toHaveLength(1);
    expect(maturity[0].date).toBe('2027-06-30');
    expect(maturity[0].amount).toBeCloseTo(20e6, 0);
    // Nothing after the position has matured.
    expect(result.flows.filter((f) => f.sourceId === 'p1' && f.date > '2027-06-30')).toHaveLength(0);
  });

  it('earns a commitment fee only on the unfunded part', () => {
    const result = run({ positions: [position({ par: 0, unfunded: 5e6, coupon: 'S + 5.00%, 8.75%' })] });
    expect(of(result, 'INTEREST')).toHaveLength(0);
    expect(of(result, 'MATURITY')).toHaveLength(0);
  });

  it('skips a position it cannot project and says why, and passes over one repaid in full', () => {
    const result = run({
      positions: [
        position({ id: 'na', nonAccrual: true }),
        position({ id: 'old', maturity: '2026-01-31' }),
        position({ id: 'bare', coupon: null }),
        position({ id: 'zero', par: 0, unfunded: 0 }),
      ],
    });
    expect(result.positions.projected).toBe(0);
    expect(result.projectedFunds).toEqual([]);
    expect(result.positions.skipped.map((s) => [s.id, s.reason])).toEqual([
      ['na', 'Non-accrual: no receipts assumed'],
      ['old', 'Past its maturity date and still on the book'],
      ['bare', 'No coupon or terms on file'],
    ]);
  });
});

describe('operations projection: facilities and fund costs', () => {
  it('pays interest on the drawn balance and the unused fee on the rest', () => {
    const result = run({ positions: [], facilities: [facility()] });
    const interest = of(result, 'FACILITY_INTEREST');
    const fees = of(result, 'FACILITY_FEE');
    expect(interest.length).toBeGreaterThan(0);
    expect(fees.length).toBeGreaterThan(0);
    expect(interest.every((f) => f.amount < 0 && f.balance === 240e6)).toBe(true);
    expect(fees.every((f) => f.amount < 0 && f.balance === 60e6 && f.rate === 0.005)).toBe(true);
    // A year's unused fee on 60m at 50bp is about 0.3m; the window is 13 months from mid-quarter.
    const annualFee = -fees.reduce((sum, f) => sum + f.amount, 0);
    expect(annualFee).toBeGreaterThan(0.25e6);
    expect(annualFee).toBeLessThan(0.45e6);
  });

  it('lists a facility with no spread instead of guessing it', () => {
    const result = run({ positions: [], facilities: [facility({ spreadBps: null })] });
    expect(result.gaps.noFacilitySpread).toEqual(['fac']);
    expect(of(result, 'FACILITY_INTEREST')).toHaveLength(0);
  });

  it('charges the management fee each quarter end on commitments, and expenses on NAV', () => {
    const result = run({ positions: [] });
    const fees = of(result, 'MANAGEMENT_FEE');
    expect(fees.map((f) => f.date)).toEqual(['2026-12-31', '2027-03-31', '2027-06-30', '2027-09-30', '2027-12-31']);
    expect(fees[0].amount).toBeCloseTo(-500e6 * 0.0125 / 4, 0);
    const expenses = of(result, 'FUND_EXPENSES');
    expect(expenses[0].amount).toBeCloseTo(-400e6 * 0.002 / 4, 0);
    expect(result.feeFunds).toEqual(['main']);
  });

  it('reads the fee basis, leaves a vehicle with a parent to its parent, and lists a fund with no rate', () => {
    const navBasis = run({ positions: [], funds: [fund({ feeBasis: 'NET_ASSETS' })] });
    expect(of(navBasis, 'MANAGEMENT_FEE')[0].amount).toBeCloseTo(-400e6 * 0.0125 / 4, 0);
    const vehicle = run({ positions: [], funds: [fund({ id: 'spv', parentId: 'main' })] });
    expect(vehicle.flows).toHaveLength(0);
    const noRate = run({ positions: [], funds: [fund({ feeRatePct: null, expensePct: null })] });
    expect(noRate.gaps).toMatchObject({ noFeeRate: ['main'], noExpenseRatio: ['main'] });
    expect(noRate.feeFunds).toEqual([]);
  });
});
