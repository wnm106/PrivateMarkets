import { describe, expect, it } from 'vitest';
import {
  bondMath, cashFlowRows, classifyFlow, concentrationOf, debtRisk, equityRisk, fundInterest, historyDates, maxDrawdown, paymentsPerYear,
  positionRows, quarterFlows, returnsOf, securityFlags, statementOf, totalsOf, volatility,
  type CashFlowInput, type DebtTerms, type PositionInput, type StatementInput,
} from './security-book';

const position = (over: Partial<PositionInput> = {}): PositionInput => ({
  id: 'p1', name: 'Position', fundId: 'f1', fundName: 'Fund One', par: 10_000_000, unfunded: null, commitment: null,
  cost: 9_800_000, costCode: 'COST_BASIS', fairValue: 9_900_000, fairValueCode: 'MARKET_VALUE', price: 99, priceCode: 'FAIR_MARKET_PRICE',
  shares: null, sharesCode: null, income: null, realized: null, accrued: null, irrOnFile: null, moicOnFile: null, nonAccrual: null,
  tradeDate: '2024-01-10', hypothetical: false, booked: false, valuationLevel: null, leverage: null, fundBook: 99_000_000, ...over,
});

const terms = (over: Partial<DebtTerms> = {}): DebtTerms => ({
  couponPct: 6, spreadBps: null, fixed: true, maturity: '2031-06-15', frequency: 'SEMI_ANNUAL', price: 100, priceDate: null, lien: null,
  pik: false, covLite: null, revolver: false, delayedDraw: false, defaulted: false, deferring: false, ccc: false, recoveryPct: null, ratings: [], onFile: {}, ...over,
});

describe('bond math', () => {
  it('a bond at par on a coupon date yields its coupon', () => {
    const m = bondMath({ couponPct: 6, price: 100, settle: '2026-06-15', maturity: '2031-06-15', perYear: 2 })!;
    expect(m.ytm).toBeCloseTo(6, 3);
    expect(m.accrued).toBeCloseTo(0, 6);
    // Five-year 6% semiannual par bond: Macaulay about 4.39 years, modified about 4.27.
    expect(m.macaulay).toBeCloseTo(4.39, 1);
    expect(m.modified).toBeCloseTo(m.macaulay / 1.03, 3);
    expect(m.dv01Per100).toBeCloseTo((m.modified * 100) / 10000, 6);
    expect(m.currentYield).toBeCloseTo(6, 6);
  });

  it('a discount raises the yield above the coupon', () => {
    const m = bondMath({ couponPct: 8.125, price: 86.1, settle: '2026-12-10', maturity: '2029-03-01', perYear: 2 })!;
    expect(m.ytm).toBeGreaterThan(14);
    expect(m.accrued).toBeGreaterThan(0);
  });

  it('reads payment frequency from the record', () => {
    expect(paymentsPerYear('QUARTERLY', 2)).toBe(4);
    expect(paymentsPerYear('SEMI_ANNUAL', 4)).toBe(2);
    expect(paymentsPerYear(null, 4)).toBe(4);
  });
});

describe('debt risk', () => {
  it('prefers analytics on the record over the ones worked out', () => {
    const d = debtRisk(terms({ onFile: { YIELD_TO_MATURITY: 7.1 } }), positionRows([position()]), '2026-06-15', 'BOND');
    expect(d.yieldToMaturity).toEqual({ value: 7.1, basis: 'ON_FILE', code: 'YIELD_TO_MATURITY' });
    expect(d.modifiedDuration.basis).toBe('WORKED_OUT');
    expect(d.dv01Holdings).toBeCloseTo((d.dv01Per100.value! * 10_000_000) / 100, 2);
  });

  it('a floating loan gets a spread to maturity and a reset, not a fixed-rate yield', () => {
    const d = debtRisk(terms({ couponPct: 8.24, spreadBps: 450, fixed: false, maturity: '2030-12-10', frequency: null, price: null }), positionRows([position({ price: 96 })]), '2026-12-10', 'LOAN');
    expect(d.couponType).toBe('FLOATING');
    expect(d.yieldToMaturity.value).toBeNull();
    // 450 + (100 - 96) / 4 years * 100 = 550 bps.
    expect(d.spreadToMaturityBps.value).toBeCloseTo(550, 0);
    expect(d.rateResetYears).toBe(0.25);
  });
});

describe('cash flows and returns', () => {
  const flow = (over: Partial<CashFlowInput>): CashFlowInput => ({ id: 'c', name: 'Flow', positionId: 'p1', date: '2024-01-10', type: 'PURCHASE', amount: 9_800_000, holderAmount: null, status: 'PAID', face: null, ...over });

  it('signs flows from the holder side and leaves non-cash entries out', () => {
    expect(classifyFlow(flow({})).signed).toBe(-9_800_000);
    expect(classifyFlow(flow({ type: 'INTEREST', amount: 300_000 })).signed).toBe(300_000);
    expect(classifyFlow(flow({ type: 'PIK', amount: 50_000 })).signed).toBe(0);
    expect(classifyFlow(flow({ type: 'INTEREST', amount: 300_000, status: 'PROJECTED' })).signed).toBe(0);
    expect(classifyFlow(flow({ type: 'SOMETHING', amount: 5, holderAmount: -5 })).bucket).toBe('INVESTED');
  });

  it('pools each position with its flows and fair value', () => {
    const positions = positionRows([position({ fairValue: 10_000_000 })]);
    const rows = cashFlowRows([
      flow({ id: 'a' }),
      flow({ id: 'b', type: 'INTEREST', date: '2024-07-10', amount: 300_000 }),
      flow({ id: 'c', type: 'INTEREST', date: '2025-01-10', amount: 300_000 }),
      flow({ id: 'late', type: 'INTEREST', date: '2027-01-10', amount: 300_000 }),
    ], () => 'Fund One', '2025-01-10');
    expect(rows.map((r) => r.id)).toEqual(['c', 'b', 'a']);
    const r = returnsOf(positions, rows, '2025-01-10');
    expect(r.total.paidIn).toBe(9_800_000);
    expect(r.total.distributed).toBe(600_000);
    expect(r.total.moic).toBeCloseTo(10_600_000 / 9_800_000, 6);
    expect(r.total.irr).toBeGreaterThan(0.08);
    const q = quarterFlows(rows);
    expect(q.map((x) => x.quarter)).toEqual(['2024 Q1', '2024 Q3', '2025 Q1']);
    expect(q[0].invested).toBe(9_800_000);
  });
});

describe('positions and concentration', () => {
  it('works out unrealized gain and the share of each fund', () => {
    const rows = positionRows([position(), position({ id: 'p2', fundId: 'f2', fundName: 'Fund Two', fairValue: 5_000_000, fundBook: 20_000_000 }), position({ id: 'h', hypothetical: true })]);
    expect(rows[0].unrealized).toBe(100_000);
    const t = totalsOf(rows);
    expect(t.positions).toBe(2);
    expect(t.fairValue).toBe(14_900_000);
    const c = concentrationOf(rows);
    expect(c[0]).toMatchObject({ fundName: 'Fund Two', sharePct: 25 });
  });
});

describe('equity risk', () => {
  const prices = [100, 110, 99, 120, 90, 130].map((price, i) => ({ date: historyDates('2026-12-10', 5)[i], price }));
  it('measures volatility and the worst fall from a peak', () => {
    expect(volatility(prices)).toBeGreaterThan(30);
    expect(maxDrawdown(prices)).toBeCloseTo(-25, 6);
    expect(volatility(prices.slice(0, 3))).toBeNull();
  });
  it('works out ownership and return on cost', () => {
    const e = equityRisk({ history: prices.map((p) => ({ ...p, fairValue: null, par: null, priceSource: 'SECURITY' })), positions: positionRows([position({ shares: 1_000_000, cost: 100_000_000 })]), price: 130, sharesOutstanding: 50_000_000, onFile: { BETA: 1.2 }, names: { BETA: 'Beta' } });
    expect(e.ownershipPct).toBe(2);
    expect(e.returnOnCost).toBe(30);
    expect(e.onFile).toEqual([{ code: 'BETA', name: 'Beta', value: 1.2 }]);
  });
});

describe('an interest in a fund', () => {
  const s = (over: Partial<StatementInput>): StatementInput => ({
    id: 's', name: 'Statement', periodEnd: '2026-09-30', received: null, kind: null, beginning: 10_000_000, contributions: 1_000_000, distributions: 500_000,
    managementFees: 50_000, expenses: 10_000, income: 20_000, realized: 100_000, unrealized: 400_000, carry: 60_000, ending: 10_900_000,
    commitment: 25_000_000, unfunded: null, contributedItd: null, distributedItd: null, fundNav: 1_090_000_000, gpIrr: null, gpTvpi: null, ...over,
  });

  it('rolls a statement forward and finds what it does not explain', () => {
    expect(statementOf(s({})).unexplained).toBe(0);
    expect(statementOf(s({ ending: 11_000_000 })).unexplained).toBe(100_000);
    expect(statementOf(s({})).ownershipPct).toBe(1);
  });

  it('rolls the NAV forward with flows after it and looks through to our share of each holding', () => {
    const flows = cashFlowRows([
      { id: 'c1', name: 'Call', positionId: 'p1', date: '2025-01-10', type: 'CAPITAL_CALL', amount: 12_000_000, holderAmount: -12_000_000, status: 'PAID', face: null },
      { id: 'd1', name: 'Dist', positionId: 'p1', date: '2026-06-10', type: 'DISTRIBUTION', amount: 2_000_000, holderAmount: 2_000_000, status: 'PAID', face: null },
      { id: 'c2', name: 'Call', positionId: 'p1', date: '2026-11-10', type: 'CAPITAL_CALL', amount: 1_000_000, holderAmount: -1_000_000, status: 'PAID', face: null },
    ], () => 'Fund One', '2026-12-10');
    const f = fundInterest({
      statements: [s({}), s({ id: 'old', periodEnd: '2026-06-30', ending: 10_000_000 })],
      holdings: [
        { id: 'h1', name: 'Atlas', statementId: 's', sector: 'Industrials', geography: 'North America', assetType: 'Equity', fundFairValue: 300_000_000, fundCost: 200_000_000, invested: null, status: null, netLeverage: 5 },
        { id: 'h2', name: 'Brightline', statementId: 's', sector: 'Technology', geography: 'Europe', assetType: 'Equity', fundFairValue: 100_000_000, fundCost: 100_000_000, invested: null, status: null, netLeverage: null },
        { id: 'old', name: 'Old', statementId: 'old', sector: null, geography: null, assetType: null, fundFairValue: 1, fundCost: 1, invested: null, status: null, netLeverage: null },
      ],
      flows,
      positions: positionRows([position()]),
      asOf: '2026-12-10',
    });
    expect(f.latest?.periodEnd).toBe('2026-09-30');
    expect(f.adjustedNav).toBe(11_900_000);
    expect(f.called).toBe(13_000_000);
    expect(f.unfunded).toBe(12_000_000);
    expect(f.tvpi).toBeCloseTo((2_000_000 + 11_900_000) / 13_000_000, 4);
    expect(f.holdings.map((h) => h.id)).toEqual(['h1', 'h2']);
    // 1% of the fund: 300m * 1% = 3m.
    expect(f.holdings[0].ourValue).toBe(3_000_000);
    expect(f.holdings[0].moic).toBe(1.5);
    expect(f.lookThrough.bySector[0]).toMatchObject({ key: 'Industrials', sharePct: 75 });
    expect(f.lookThrough.weightedLeverage).toBe(5);
  });
});

describe('flags', () => {
  it('raises a non-accrual first and a fund concentration', () => {
    const positions = positionRows([position({ nonAccrual: true, fundBook: 50_000_000 })]);
    const debt = debtRisk(terms({ price: 85 }), positions, '2026-06-15', 'LOAN');
    const flags = securityFlags({
      asOfDate: '2026-06-15', knowledgeDate: '', assetClass: 'LOAN', security: null, issuer: null, deal: null, tranche: null, attributes: [],
      positions, totals: totalsOf(positions), history: [], cashFlows: [], quarters: [], returns: returnsOf(positions, [], '2026-06-15'),
      debt, equity: null, concentration: concentrationOf(positions), issuerExposure: [], fund: null,
    });
    expect(flags[0]).toMatchObject({ severity: 'HIGH', area: 'risk' });
    expect(flags.some((f) => /19.8% of its book/.test(f.text))).toBe(true);
    expect(flags.some((f) => /ten points below par/.test(f.text))).toBe(true);
  });
});

describe('history dates', () => {
  it('lists quarter ends before the As Of date, then the As Of date', () => {
    expect(historyDates('2026-12-10', 3)).toEqual(['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-10']);
    expect(historyDates('2026-09-30', 2)).toEqual(['2026-03-31', '2026-06-30', '2026-09-30']);
  });
});
