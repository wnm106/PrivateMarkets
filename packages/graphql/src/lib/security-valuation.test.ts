import { describe, expect, it } from 'vitest';
import { debtRisk, fundInterest, positionRows, type CashFlowRow, type PositionInput, type SecurityBook, type StatementInput } from './security-book';
import { debtValuation, discount, discountCurve, fundValuation, solveSpread, takahashiAlexander, DEFAULT_FUND_ASSUMPTIONS, type DebtFlow } from './security-valuation';

const position = (over: Partial<PositionInput> = {}): PositionInput => ({
  id: 'p1', name: 'Position', fundId: 'f1', fundName: 'Fund One', par: 10_000_000, unfunded: null, commitment: null,
  cost: 9_800_000, costCode: 'COST_BASIS', fairValue: 9_900_000, fairValueCode: 'MARKET_VALUE', price: 99, priceCode: 'FAIR_MARKET_PRICE',
  shares: null, sharesCode: null, income: null, realized: null, accrued: null, irrOnFile: null, moicOnFile: null, nonAccrual: null,
  tradeDate: '2025-06-30', hypothetical: false, booked: false, valuationLevel: null, leverage: null, fundBook: 99_000_000, ...over,
});

const flat = (pct: number) => discountCurve({ curves: [], index: null, currency: 'USD', flat: null, enteredPct: pct, impliedPct: null });

describe('discounting', () => {
  const flows: DebtFlow[] = [
    { date: '2027-06-30', interest: 6, fee: 0, principal: 0, balance: 100 },
    { date: '2028-06-30', interest: 6, fee: 0, principal: 100, balance: 100 },
  ];
  it('a 6% annual coupon discounted at 6% is worth par', () => {
    const { value } = discount(flows, '2026-06-30', flat(4), 200, 0, 70);
    expect(value).toBeCloseTo(100, 1);
  });
  it('defaults with partial recovery lower the value', () => {
    const clean = discount(flows, '2026-06-30', flat(4), 200, 0, 70).value;
    const lossy = discount(flows, '2026-06-30', flat(4), 200, 3, 70).value;
    expect(lossy).toBeLessThan(clean);
    // Two years of 3% defaults losing 30% of the balance: roughly 1.8 points.
    expect(clean - lossy).toBeGreaterThan(1.2);
    expect(clean - lossy).toBeLessThan(2.4);
  });
  it('solves the spread back from a price', () => {
    const price = discount(flows, '2026-06-30', flat(4), 350, 0, 70).value;
    expect(solveSpread(flows, '2026-06-30', flat(4), price, 0, 70)).toBeCloseTo(350, 0);
  });
});

describe('loan DCF', () => {
  const security = { id: 's1', name: 'Loan', attributes: { MATURITY_DATE: '2030-06-30', IS_FIXED_RATE: 'false', SPREAD_BPS: '500', COUPON_RATE: '9.3', INTEREST_PAYMENT_FREQUENCY: 'QUARTERLY', CURRENCY: 'USD' } };
  const positions = positionRows([position({ cost: 9_800_000, par: 10_000_000 })]);
  const debt = debtRisk({
    couponPct: 9.3, spreadBps: 500, fixed: false, maturity: '2030-06-30', frequency: 'QUARTERLY', price: 99, priceDate: null, lien: 'FIRST_LIEN',
    pik: false, covLite: null, revolver: false, delayedDraw: false, defaulted: false, deferring: false, ccc: false, recoveryPct: null, ratings: [], onFile: {},
  }, positions, '2026-06-30', 'LOAN');
  const book = { asOfDate: '2026-06-30', security: { id: 's1', code: 'S1', name: 'Loan', description: null, templateCode: null, templateName: null, currency: 'USD' }, debt, positions, attributes: [] } as unknown as Pick<SecurityBook, 'asOfDate' | 'security' | 'debt' | 'positions' | 'attributes'>;

  it('at its own spread a floating loan values near par', () => {
    const v = debtValuation({ book, security, contracts: [], curves: [], assumptions: { spreadFrom: 'CONTRACTUAL' } });
    expect(v.ok).toBe(true);
    expect(v.spreads.contractual).toBeCloseTo(500, 0);
    expect(v.base.from).toBe('IMPLIED');
    expect(v.price!).toBeGreaterThan(99);
    expect(v.price!).toBeLessThan(101);
    expect(v.rows.length).toBeGreaterThan(10);
    expect(v.heldValue).toBeCloseTo((v.price! * 10_000_000) / 100, 0);
  });
  it('calibrates to the purchase price by default and the mark solves back to the mark', () => {
    const v = debtValuation({ book, security, contracts: [], curves: [], assumptions: {} });
    expect(v.inputs.spreadFrom).toBe('CALIBRATED');
    expect(v.calibration.purchasePrice).toBeCloseTo(98, 4);
    // Bought below par: the calibrated spread is wider than the loan's own.
    expect(v.spreads.calibrated!).toBeGreaterThan(500);
    const m = debtValuation({ book, security, contracts: [], curves: [], assumptions: { spreadFrom: 'MARK' } });
    expect(m.price!).toBeCloseTo(99, 2);
  });
  it('a wider spread lowers the value; sensitivity is ordered', () => {
    const v = debtValuation({ book, security, contracts: [], curves: [], assumptions: { spreadFrom: 'CONTRACTUAL', moveBps: 100 } });
    const base = debtValuation({ book, security, contracts: [], curves: [], assumptions: { spreadFrom: 'CONTRACTUAL' } });
    expect(v.price!).toBeLessThan(base.price!);
    const prices = v.sensitivity.map((s) => s.price!);
    expect([...prices].sort((a, b) => b - a)).toEqual(prices);
    expect(v.spreadDuration!).toBeGreaterThan(2);
  });
  it('mid-period, the price is clean: accrued interest is taken off and the mark still solves back', () => {
    const mid = { ...book, asOfDate: '2026-08-15' } as typeof book;
    const v = debtValuation({ book: mid, security, contracts: [], curves: [], assumptions: { spreadFrom: 'MARK' } });
    expect(v.projectedFrom).toBe('2025-06-30');
    expect(v.accrued).toBeGreaterThan(1);
    expect(v.accrued).toBeLessThan(2.4);
    expect(v.price!).toBeCloseTo(99, 2);
    expect(v.totals.presentValue).toBeCloseTo(v.price! + v.accrued, 3);
  });
  it('an early exit shortens the life', () => {
    const v = debtValuation({ book, security, contracts: [], curves: [], assumptions: { spreadFrom: 'CONTRACTUAL', exitDate: '2027-12-31' } });
    expect(v.rows[v.rows.length - 1].date).toBe('2027-12-31');
    expect(v.weightedLife!).toBeLessThan(2);
  });
  describe('expected life', () => {
    it('a loan is taken as repaid 3.5 years after As Of by default; anything else runs to maturity', () => {
      const loan = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { spreadFrom: 'CONTRACTUAL' } });
      expect(loan.inputs.expectedLifeYears).toBe(3.5);
      expect(loan.repayment).toEqual({ date: '2029-12-30', from: 'EXPECTED_LIFE', lifeYears: 3.5, maturity: '2030-06-28' });
      expect(loan.rows[loan.rows.length - 1].date).toBe('2029-12-30');
      expect(loan.rows[loan.rows.length - 1].principal).toBeCloseTo(100, 4);
      const bond = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'BOND', assumptions: { spreadFrom: 'CONTRACTUAL' } });
      expect(bond.inputs.expectedLifeYears).toBeNull();
      expect(bond.repayment.from).toBe('MATURITY');
      expect(bond.rows[bond.rows.length - 1].date).toBe('2030-06-28');
    });
    it('a life of zero runs to maturity, a life past maturity is capped at it, and a date entered wins', () => {
      const zero = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { expectedLifeYears: 0 } });
      expect(zero.repayment.from).toBe('MATURITY');
      const long = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { expectedLifeYears: 7 } });
      expect(long.repayment).toMatchObject({ date: '2030-06-28', from: 'MATURITY' });
      const dated = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { exitDate: '2027-12-31' } });
      expect(dated.repayment).toMatchObject({ date: '2027-12-31', from: 'ENTERED' });
    });
    it('the calibration counts the same life from the trade date: a discount earned over a shorter life is a wider spread', () => {
      const short = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: {} });
      const full = debtValuation({ book, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { expectedLifeYears: 0 } });
      // Bought at 98 with five years to maturity: over 3.5 years the two points are earned faster.
      expect(short.spreads.calibrated!).toBeGreaterThan(full.spreads.calibrated!);
      // Priced on the day it was bought, at the calibrated spread, it is worth what was paid.
      const atTrade = { ...book, asOfDate: '2025-07-01' } as typeof book;
      const v = debtValuation({ book: atTrade, security, contracts: [], curves: [], assetClass: 'LOAN', assumptions: { expectedLifeYears: 3.5 } });
      expect(v.spreads.calibrated).toBeCloseTo(short.spreads.calibrated!, 0);
      expect(v.price!).toBeCloseTo(98, 0);
    });
  });
});

describe('Takahashi-Alexander', () => {
  it('at growth equal to the discount rate the value is the NAV when nothing is left to call', () => {
    const run = takahashiAlexander({ asOf: '2026-06-30', nav: 1_000_000, unfunded: 0, age: 4, a: { ...DEFAULT_FUND_ASSUMPTIONS, growthPct: 12, discountPct: 12 } });
    expect(run.value).toBeCloseTo(1_000_000, -1);
    expect(run.years[run.years.length - 1].nav).toBeCloseTo(0, 2);
    expect(run.years.length).toBe(8);
  });
  it('calls the unfunded at the contribution rates and distributes more each year', () => {
    const run = takahashiAlexander({ asOf: '2026-06-30', nav: 0, unfunded: 1_000_000, age: 0, a: DEFAULT_FUND_ASSUMPTIONS });
    expect(run.years[0].call).toBeCloseTo(250_000, 2);
    expect(run.years[1].call).toBeCloseTo(750_000 * 0.333, 0);
    expect(run.years[2].call).toBeCloseTo(750_000 * 0.667 * 0.5, -1);
    expect(run.years[3].distributionRatePct).toBeGreaterThan(run.years[2].distributionRatePct);
  });
  it('values a fund interest from its statements', () => {
    const statements: StatementInput[] = [{
      id: 's1', name: 'Q2', periodEnd: '2026-06-30', received: null, kind: null, beginning: 9_000_000, contributions: 1_000_000, distributions: 0,
      managementFees: 0, expenses: 0, income: 0, realized: 0, unrealized: 0, carry: 0, ending: 10_000_000, commitment: 20_000_000, unfunded: null,
      contributedItd: 10_000_000, distributedItd: 1_000_000, fundNav: 400_000_000, gpIrr: null, gpTvpi: null,
    }];
    const flows: CashFlowRow[] = [
      { id: 'c1', name: 'Call', positionId: 'p1', date: '2022-03-31', type: 'CAPITAL_CALL', amount: 10_000_000, holderAmount: -10_000_000, status: null, face: null, fundName: 'F', bucket: 'INVESTED', signed: -10_000_000 },
      { id: 'd1', name: 'Dist', positionId: 'p1', date: '2025-12-31', type: 'DISTRIBUTION', amount: 1_000_000, holderAmount: 1_000_000, status: null, face: null, fundName: 'F', bucket: 'DISTRIBUTION', signed: 1_000_000 },
    ];
    const positions = positionRows([position({ commitment: 20_000_000 })]);
    const fund = fundInterest({ statements, holdings: [], flows, positions, asOf: '2026-09-30' });
    const v = fundValuation({ book: { asOfDate: '2026-09-30', attributes: [], positions, fund, cashFlows: flows }, assumptions: {} });
    expect(v.ok).toBe(true);
    expect(v.vintage.from).toBe('FIRST_CALL');
    expect(v.age!).toBeCloseTo(4.5, 0);
    expect(v.start.unfunded).toBeCloseTo(10_000_000, 0);
    expect(v.projected.calls).toBeGreaterThan(0);
    expect(v.tvpiAtEnd!).toBeGreaterThan(1);
    expect(v.irrAtEnd!).toBeGreaterThan(0);
    // Growth below the discount rate: a discount to NAV.
    expect(v.premiumPct!).toBeLessThan(0);
    expect(v.sensitivity).toHaveLength(9);
  });
});
