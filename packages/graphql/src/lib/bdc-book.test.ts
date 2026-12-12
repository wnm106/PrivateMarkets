import { describe, expect, it } from 'vitest';
import {
  bdcFlags, capitalStructure, deriveQuarter, deriveQuarters, expectedIncentiveFee, liquidityOf, quarterLabel, regulatoryTests, returnPeriods, taxYearOf, taxYears,
  type BdcTerms, type InstrumentInput, type QuarterInput,
} from './bdc-book';

const terms: BdcTerms = {
  baseFeePct: 1, baseFeeBasis: 'GROSS_ASSETS', hurdleQtrPct: 1.5, incentiveIncomePct: 17.5, incentiveCgPct: 17.5,
  minAssetCoveragePct: 150, targetDeLow: 0.9, targetDeHigh: 1.25, taxYearEndMonth: 12,
};

const M = 1e6;
function quarter(periodEnd: string, over: Partial<QuarterInput> = {}): QuarterInput {
  return {
    id: periodEnd, name: periodEnd, periodEnd, filed: null, form: null,
    interestIncome: 100 * M, pikIncome: 5 * M, dividendIncome: 3 * M, feeIncome: 2 * M,
    interestExpense: 30 * M, baseFee: 10 * M, incentiveFee: 11 * M, feeWaiver: 0, adminExpense: 1.5 * M, otherExpense: 2 * M, taxExpense: 0.5 * M,
    realizedGain: -1 * M, unrealizedChange: -3 * M, cgIncentiveFee: 0,
    totalAssets: 4000 * M, investmentsFv: 3850 * M, investmentsCost: 3900 * M, cash: 110 * M,
    netAssets: 2000 * M, debt: 2000 * M, sbaDebt: 150 * M, preferred: 0,
    sharesOutstanding: 100 * M, weightedShares: 100 * M, sharePrice: 20.5,
    sharesIssued: 0, issueProceeds: 0, sharesRepurchased: 0, repurchaseCost: 0,
    divBasePs: 0.48, divSupplementalPs: 0.02, divSpecialPs: 0,
    portfolioCompanies: 180, debtYieldCostPct: 10.2, firstLienPct: 90, floatingRatePct: 95, nonAccrualCost: 39 * M, nonAccrualFv: 18 * M,
    newCommitments: 400 * M, fundings: 350 * M, repayments: 300 * M,
    taxableIncome: 56 * M, capGainNetIncome: 0, spillover: 70 * M,
    charOrdinaryPct: 95, charQualifiedPct: 1, charCapGainPct: 4, charRocPct: 0,
    qualifyingAssetsPct: 85, ricGoodIncomePct: 99, ricDiversifiedPct: 72, ricLargestIssuerPct: 3,
    ...over,
  };
}

describe('deriveQuarter', () => {
  const prev = quarter('2026-06-30', { netAssets: 1990 * M, sharesOutstanding: 99.5 * M, totalAssets: 3960 * M });
  const q = deriveQuarter(quarter('2026-09-30'), prev, terms);
  it('builds NII from income, before and after the adviser fees', () => {
    expect(q.tii).toBe(110 * M);
    expect(q.preFeeNii).toBe(76 * M);
    expect(q.preIncentiveNii).toBe(66 * M);
    expect(q.nii).toBe(55 * M);
    expect(q.netIncrease).toBe(51 * M);
    expect(q.perShare.nii).toBeCloseTo(0.55);
  });
  it('gives dividend coverage on the base and the total dividend', () => {
    expect(q.coverage.base).toBeCloseTo(114.58, 1);
    expect(q.coverage.total).toBeCloseTo(110, 1);
  });
  it('annualizes yields on average net assets', () => {
    expect(q.yields.niiOnNav).toBeCloseTo(55 * 4 / 1995 * 100, 3);
    expect(q.yields.dividendOnNav).toBeCloseTo(0.48 * 4 / 20 * 100, 3);
  });
  it('leaves SBA debentures out of asset coverage', () => {
    // (2000 + 1850) / 1850
    expect(q.leverage.assetCoverage).toBeCloseTo(208.1, 1);
    expect(q.leverage.debtToEquity).toBeCloseTo(1);
  });
  it('bridges NAV per share, with what share moves leave explained separately', () => {
    const total = q.navBridge.filter((s) => s.key !== 'start' && s.key !== 'end').reduce((a, s) => a + (s.perShare ?? 0), 0);
    expect((q.navBridge[0].perShare ?? 0) + total).toBeCloseTo(q.navBridge[q.navBridge.length - 1].perShare ?? 0, 9);
    expect(q.navBridge.map((s) => s.key)).toEqual(['start', 'nii', 'dividends', 'gains', 'shares', 'end']);
  });
  it('checks the base fee against the average of opening and closing gross assets', () => {
    expect(q.feeChecks.base.expected).toBeCloseTo(3980 * M * 0.01 / 4);
    expect(q.feeChecks.base.status).toBe('MATCH');
  });
});

describe('expectedIncentiveFee', () => {
  it('pays nothing up to the hurdle, all of the excess in the catch-up, and the rate above it', () => {
    expect(expectedIncentiveFee(14 * M, 1000 * M, terms, 0)).toMatchObject({ expected: 0, zone: 'BELOW_HURDLE', status: 'MATCH' });
    const catchUp = expectedIncentiveFee(17 * M, 1000 * M, terms, null);
    expect(catchUp.zone).toBe('CATCH_UP');
    expect(catchUp.expected).toBeCloseTo(2 * M);
    expect(catchUp.catchUpPct).toBeCloseTo(1.818, 3);
    const above = expectedIncentiveFee(30 * M, 1000 * M, terms, 4 * M);
    expect(above).toMatchObject({ zone: 'ABOVE_CATCH_UP', status: 'DIFFERS' });
    expect(above.expected).toBeCloseTo(5.25 * M);
  });
});

describe('capitalStructure', () => {
  const inst = (over: Partial<InstrumentInput>): InstrumentInput => ({
    id: over.name || 'x', name: 'x', domain: 'BDC_FINANCING', type: 'UNSECURED_NOTE', secured: false, inAssetCoverage: true, holder: null,
    commitment: null, outstanding: 0, borrowingBase: null, rateType: 'FIXED', couponPct: null, benchmark: null, spreadBps: null,
    issued: null, maturity: null, rating: null, ...over,
  });
  const latest = deriveQuarters([quarter('2026-09-30', { netAssets: 600 * M, cash: 20 * M, debt: 740 * M, sbaDebt: 0, preferred: 50 * M })], terms)[0];
  const cap = capitalStructure([
    inst({ name: 'Revolver', domain: 'CREDIT_FACILITY', type: 'ASSET_BASED', commitment: 500 * M, outstanding: 340 * M, spreadBps: 225, maturity: '2028-12-31' }),
    inst({ name: '2027 notes', outstanding: 175 * M, couponPct: 5.95, maturity: '2027-03-15' }),
    inst({ name: 'Baby bond', type: 'BABY_BOND', outstanding: 100 * M, couponPct: 7.75, maturity: '2028-05-31' }),
    inst({ name: 'CLO', type: 'SECURITIZATION', secured: true, rateType: 'FLOATING', outstanding: 125 * M, spreadBps: 235, maturity: '2035-10-15' }),
    inst({ name: 'Preferred', type: 'PREFERRED', outstanding: 50 * M, couponPct: 6, maturity: '2028-10-01' }),
  ], latest, terms, '2026-09-30');
  it('splits debt and preferred and counts preferred in the second coverage only', () => {
    expect(cap.debt).toBe(740 * M);
    expect(cap.preferred).toBe(50 * M);
    expect(cap.secured).toBe(465 * M);
    expect(cap.assetCoverage).toBeCloseTo(1390 / 740 * 100, 6);
    expect(cap.assetCoverageWithPreferred).toBeCloseTo(1390 / 790 * 100, 6);
    expect(cap.reportedDifference).toBe(0);
  });
  it('sizes the room left under the asset coverage minimum', () => {
    // (600 + 50 + 740 + x) / (740 + x) = 1.5
    expect(cap.debtCapacity).toBeCloseTo((600 + 50 - 0.5 * 740) / 0.5 * M);
    expect(cap.navCushionPct).toBeCloseTo((600 - (0.5 * 740 - 50)) / 600 * 100);
  });
  it('flags what falls due within a year and counts undrawn commitments as liquidity', () => {
    expect(cap.dueWithinYear).toBe(175 * M);
    expect(cap.undrawn).toBe(160 * M);
    expect(cap.liquidity).toBe(180 * M);
    expect(cap.stack.map((s) => s.layer)).toEqual(['SECURED', 'UNSECURED', 'PREFERRED', 'EQUITY']);
  });
});

describe('tax years', () => {
  it('names the tax year by the month it ends', () => {
    expect(taxYearOf('2026-09-30', 12)).toBe('2026');
    expect(taxYearOf('2026-12-31', 9)).toBe('2027');
    expect(quarterLabel('2026-09-30')).toBe('Q3 2026');
  });
  it('tests distributions against 90 percent of taxable income and the excise threshold', () => {
    const qs = deriveQuarters(['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'].map((d) => quarter(d, { taxableIncome: 60 * M, capGainNetIncome: 0 })), terms);
    const [y2025, y2026] = taxYears(qs, terms);
    expect(y2025.complete).toBe(true);
    expect(y2025.distributions).toBeCloseTo(200 * M);
    // 200 of the 216 required in the year, and 16 of the next year's dividends count back.
    expect(y2025.meets90).toBe('PASS');
    expect(y2025.spillback).toBeCloseTo(16 * M);
    expect(y2025.exciseShortfall).toBeCloseTo(0.98 * 240 * M - 200 * M);
    expect(y2025.exciseTaxEstimate).toBeCloseTo((0.98 * 240 - 200) * 0.04 * M);
    expect(y2026.complete).toBe(false);
    expect(y2026.exciseTaxEstimate).toBe(0);
  });
});

describe('flags', () => {
  it('puts an uncovered dividend and a near maturity first', () => {
    const qs = deriveQuarters([
      quarter('2026-06-30'),
      quarter('2026-09-30', { incentiveFee: 30 * M, nonAccrualCost: 160 * M }),
    ], terms);
    const cap = capitalStructure([{ id: 'n', name: 'Notes due 2027', domain: 'BDC_FINANCING', type: 'UNSECURED_NOTE', secured: false, inAssetCoverage: true, holder: null, commitment: null, outstanding: 400 * M, borrowingBase: null, rateType: 'FIXED', couponPct: 3.875, benchmark: null, spreadBps: null, issued: null, maturity: '2027-01-15', rating: null }], qs[1], terms, '2026-09-30');
    const flags = bdcFlags(qs, cap, taxYears(qs, terms), regulatoryTests([], [], qs));
    expect(flags[0].severity).toBe('HIGH');
    expect(flags.map((f) => f.key)).toEqual(expect.arrayContaining(['coverage', 'maturity', 'nonAccrual', 'fee-incentive fee']));
  });
});

describe('RIC and BDC tests', () => {
  const qs = deriveQuarters([quarter('2026-06-30'), quarter('2026-09-30')], terms);
  const rule = (id: string, key: string, order: number, direction: 'MIN' | 'MAX', clientId: string | null = null) => ({
    id, code: id.toUpperCase(), name: `Rule ${id}`, description: `About ${id}`, clientId, direction,
    metadata: { bdc_test: key, bdc_order: order, statute: 'Statute' },
  });
  const result = (ruleId: string, asOfDate: string, computed: number | null, hard: number, soft: number, status: string, direction = 'MIN') => ({
    id: `res-${ruleId}`, ruleId, asOfDate, evaluatedAt: '2026-12-11T10:00:00Z', computed, soft, hard, direction, status,
    terms: [{ side: 'numerator', label: 'Reported', value: computed, sign: 1 }],
  });

  it('shows each rule\'s stored result in rule order, with the engine\'s status', () => {
    const tests = regulatoryTests(
      [rule('b', 'largestIssuer', 5, 'MAX'), rule('a', 'qualifyingAssets', 2, 'MIN'), { ...rule('x', '', 9, 'MIN'), metadata: {} }],
      [result('a', '2026-09-30', 72, 70, 75, 'SOFT_BREACH'), result('b', '2026-12-11', 26, 25, 20, 'HARD_BREACH', 'MAX')],
      qs,
    );
    expect(tests.map((t) => t.key)).toEqual(['qualifyingAssets', 'largestIssuer']);
    expect(tests[0]).toMatchObject({ value: 72, limit: 70, warning: 75, cushion: 2, status: 'NEAR', quarterLabel: qs[1].label, behind: false, note: null });
    expect(tests[1]).toMatchObject({ direction: 'MAX', cushion: -1, status: 'FAIL' });
    expect(tests[0].terms).toEqual([{ side: 'numerator', label: 'Reported', value: 72, sign: 1, attributeCode: null }]);
    expect(tests[0].quarterId).toBe(qs[1].id);
  });

  it('says when a result read an earlier quarter, and when there is none', () => {
    const tests = regulatoryTests([rule('a', 'qualifyingAssets', 1, 'MIN'), rule('c', 'goodIncome', 2, 'MIN')], [result('a', '2026-07-15', 80, 70, 75, 'PASS')], qs);
    expect(tests[0]).toMatchObject({ quarterLabel: qs[0].label, behind: true, status: 'PASS' });
    expect(tests[1]).toMatchObject({ resultId: null, value: null, status: 'NO_DATA' });
    expect(tests[1].note).toMatch(/Not scored/);
  });

  it('prefers a client\'s own copy of a test to the shared rule', () => {
    const tests = regulatoryTests([rule('shared', 'goodIncome', 1, 'MIN'), rule('own', 'goodIncome', 1, 'MIN', 'client-1')], [], qs);
    expect(tests.map((t) => t.ruleId)).toEqual(['own']);
  });

  it('flags a test inside its warning level', () => {
    const cap = capitalStructure([], qs[1], terms, '2026-09-30');
    const tests = regulatoryTests([rule('a', 'qualifyingAssets', 1, 'MIN')], [result('a', '2026-09-30', 72, 70, 75, 'SOFT_BREACH')], qs);
    const flags = bdcFlags(qs, cap, taxYears(qs, terms), tests);
    expect(flags.find((f) => f.key === 'test-qualifyingAssets')?.severity).toBe('MEDIUM');
  });
});

describe('returns', () => {
  // NAV per share 20 -> 20.10, price 20.5 -> 21, dividends 0.50 each quarter.
  const qs = deriveQuarters([
    quarter('2025-06-30'), quarter('2025-09-30', { netAssets: 2010 * M, sharePrice: 21 }),
    quarter('2025-12-31', { netAssets: 2010 * M, sharePrice: 21 }), quarter('2026-03-31', { netAssets: 2010 * M, sharePrice: 21 }),
    quarter('2026-06-30', { netAssets: 2010 * M, sharePrice: 21 }), quarter('2026-09-30', { netAssets: 2010 * M, sharePrice: 21 }),
  ], terms);
  it('adds the dividend to the change in NAV per share and in price', () => {
    expect(qs[0].totalReturn.nav).toBeNull();
    expect(qs[1].totalReturn.nav).toBeCloseTo((20.1 - 20 + 0.5) / 20 * 100, 9);
    expect(qs[1].totalReturn.market).toBeCloseTo((21 - 20.5 + 0.5) / 20.5 * 100, 9);
  });
  it('compounds the latest quarter, the last four and the whole window', () => {
    const periods = returnPeriods(qs);
    expect(periods.map((p) => p.key)).toEqual(['quarter', 'year', 'window']);
    const q = 0.5 / 20.1;
    expect(periods[1].nav).toBeCloseTo((Math.pow(1 + q, 4) - 1) * 100, 9);
    expect(periods[1].navAnnualized).toBeNull();
    expect(periods[2].quarters).toBe(5);
    expect(periods[2].navAnnualized).toBeCloseTo((Math.pow((1 + 0.6 / 20) * Math.pow(1 + q, 4), 4 / 5) - 1) * 100, 9);
  });
});

describe('liquidity', () => {
  const latest = deriveQuarters([quarter('2026-09-30', { cash: 20 * M, sharesOutstanding: 100 * M })], terms)[0];
  const cap = capitalStructure([
    { id: 'r', name: 'Revolver', domain: 'CREDIT_FACILITY', type: 'ASSET_BASED', secured: true, inAssetCoverage: true, holder: null, commitment: 500 * M, outstanding: 340 * M, borrowingBase: 450 * M, rateType: 'FLOATING', couponPct: null, benchmark: 'SOFR', spreadBps: 225, issued: null, maturity: '2028-12-31', rating: null },
    { id: 'n', name: '2027 notes', domain: 'BDC_FINANCING', type: 'UNSECURED_NOTE', secured: false, inAssetCoverage: true, holder: null, commitment: null, outstanding: 175 * M, borrowingBase: null, rateType: 'FIXED', couponPct: 5.95, benchmark: null, spreadBps: null, issued: null, maturity: '2027-03-15', rating: null },
  ], latest, terms, '2026-09-30');
  it('sets cash and undrawn facilities against commitments, maturities and the next dividend', () => {
    const l = liquidityOf(cap, latest, 60 * M);
    expect(l.sources).toBe(180 * M);
    expect(l.uses).toBe(60 * M + 175 * M + 50 * M);
    expect(l.coverage).toBeCloseTo(180 / 285, 9);
    expect(l.facilities[0].utilizationPct).toBeCloseTo(68, 9);
  });
});
