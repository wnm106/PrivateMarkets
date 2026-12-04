import { describe, expect, it } from 'vitest';
import {
  accrualPeriods, addMonths, adjust, buildRate, curvesFrom, monthlySchedule, parsePricing, positionSchedule,
  positionShare, projectDealTranches, projectInstrument, resolveTerms, yearFraction,
  type Curve, type InstrumentTerms, type MarketData, type RateLeg,
} from './index';

const leg = (over: Partial<RateLeg> = {}): RateLeg => ({
  kind: 'FLOATING', fixedRate: null, index: 'TERM_SOFR_3M', currency: 'USD', resetMethod: 'IN_ADVANCE', accrualMethod: 'SIMPLE',
  lookbackDays: 0, spread: 0.0575, adjustment: 0, floor: null, floorAppliesTo: 'INDEX', cap: null, capAppliesTo: 'ALL_IN',
  rounding: 'NONE', decimals: null, pikRate: 0, fixing: null, ...over,
});

const terms = (over: Partial<InstrumentTerms> = {}): InstrumentTerms => ({
  instrumentId: 'tr-1', name: 'Term loan', currency: 'USD', startDate: '2026-01-15', maturityDate: '2027-01-15',
  commitment: 100_000_000, fundedAtStart: 100_000_000,
  rateTerms: [{ from: '2026-01-15', to: '2027-01-15', leg: leg(), contractId: null, label: 'Security terms' }],
  dayCount: 'ACT_360', frequency: 'QUARTERLY', businessDay: 'MODIFIED_FOLLOWING', stub: 'SHORT_FINAL', rollDay: null,
  adjustAccrual: false, unfundedFeeRate: 0, principal: [], amortization: { method: 'BULLET', quarterlyRate: 0 },
  sources: {}, assumptions: [], ...over,
});

const flat = (rate: number): MarketData => ({
  curves: [],
  flat: { rate, source: { level: 'DEAL', entityId: 'deal-1', domainCode: 'DEAL', attributeCode: 'SERVICING_INDEX_RATE', label: 'Index Rate', raw: String(rate * 100) } },
});

describe('dates', () => {
  it('holds a roll to the month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
  });

  it('works out year fractions by day count', () => {
    expect(yearFraction('2026-01-01', '2026-04-01', 'ACT_360')).toBeCloseTo(90 / 360, 12);
    expect(yearFraction('2026-01-31', '2026-02-28', 'THIRTY_360')).toBeCloseTo(28 / 360, 12);
    expect(yearFraction('2026-01-15', '2026-07-15', 'THIRTY_360')).toBeCloseTo(0.5, 12);
    expect(yearFraction('2027-07-01', '2028-07-01', 'ACT_ACT_ISDA')).toBeCloseTo(184 / 365 + 182 / 366, 12);
    expect(yearFraction('2026-01-15', '2026-07-15', 'ACT_ACT_ICMA', { periodStart: '2026-01-15', periodEnd: '2026-07-15', perYear: 2 })).toBeCloseTo(0.5, 12);
  });

  it('moves a weekend onto a business day', () => {
    expect(adjust('2026-01-31', 'FOLLOWING')).toBe('2026-02-02');
    expect(adjust('2026-01-31', 'MODIFIED_FOLLOWING')).toBe('2026-01-30');
    expect(adjust('2026-02-02', 'MODIFIED_FOLLOWING')).toBe('2026-02-02');
  });

  it('builds quarterly periods with a short final stub', () => {
    const periods = accrualPeriods({ start: '2026-01-15', maturity: '2026-12-01', frequency: 'QUARTERLY' });
    expect(periods.map((period) => period.end)).toEqual(['2026-04-15', '2026-07-15', '2026-10-15', '2026-12-01']);
    expect(periods[3].stub).toBe(true);
    expect(periods[0].stub).toBe(false);
  });

  it('builds a short initial stub back from maturity', () => {
    const periods = accrualPeriods({ start: '2026-02-01', maturity: '2027-01-15', frequency: 'QUARTERLY', stub: 'SHORT_INITIAL' });
    expect(periods[0].end).toBe('2026-04-15');
    expect(periods[0].stub).toBe(true);
  });
});

describe('rates', () => {
  it('applies a floor to the index and says it bound', () => {
    const build = buildRate(leg({ floor: 0.04 }), flat(0.035), { start: '2026-01-15', end: '2026-04-15' });
    expect(build.floorBound).toBe(true);
    expect(build.effectiveIndex).toBeCloseTo(0.04, 12);
    expect(build.allIn).toBeCloseTo(0.0975, 12);
  });

  it('applies a cap to the all-in rate', () => {
    const build = buildRate(leg({ cap: 0.09 }), flat(0.043), { start: '2026-01-15', end: '2026-04-15' });
    expect(build.capBound).toBe(true);
    expect(build.allIn).toBeCloseTo(0.09, 12);
  });

  it('reads the forward in force at the fixing date', () => {
    const curve: Curve = {
      id: 'c', name: 'USD SOFR', index: 'SOFR', currency: 'USD', asOf: '2026-01-01',
      points: [
        { id: 'p1', start: '2026-01-01', end: '2026-07-01', tenor: '6M', rate: 0.043 },
        { id: 'p2', start: '2026-07-01', end: '2027-01-01', tenor: '6M', rate: 0.039 },
      ],
    };
    const market: MarketData = { curves: [curve], flat: null };
    expect(buildRate(leg(), market, { start: '2026-07-15', end: '2026-10-15' }).index).toBeCloseTo(0.039, 12);
    const arrears = buildRate(leg({ index: 'SOFR', resetMethod: 'IN_ARREARS', accrualMethod: 'SIMPLE_AVERAGE' }), market, { start: '2026-06-01', end: '2026-08-01' });
    expect(arrears.index).toBeCloseTo((0.043 * 30 + 0.039 * 31) / 61, 10);
    expect(arrears.indexFrom).toBe('CURVE');
  });

  it('uses a set fixing before the curve', () => {
    const build = buildRate(leg({ fixing: 0.0412 }), flat(0.05), { start: '2026-01-15', end: '2026-04-15' });
    expect(build.indexFrom).toBe('FIXING');
    expect(build.allIn).toBeCloseTo(0.0987, 12);
  });

  it('rounds the rate in percent', () => {
    const build = buildRate(leg({ rounding: 'HALF_UP', decimals: 2, spread: 0.057549 }), flat(0.0431), { start: '2026-01-15', end: '2026-04-15' });
    expect(build.allIn).toBeCloseTo(0.1006, 12);
  });
});

describe('pricing labels', () => {
  it('reads floating, fixed, PIK and floor terms', () => {
    expect(parsePricing('SOFR + 575, 1.00% floor')).toEqual({ index: 'SOFR', spread: 0.0575, fixed: null, pik: null, floor: 0.01 });
    expect(parsePricing('11.0% cash + 3.0% PIK')).toEqual({ index: null, spread: null, fixed: 0.11, pik: 0.03, floor: null });
    expect(parsePricing('12.0% cash').fixed).toBeCloseTo(0.12, 12);
  });
});

describe('terms resolver', () => {
  const deal = { id: 'deal-1', attributes: { SERVICING_INDEX_RATE: '4.30', SERVICING_AMORTIZATION_PCT: '0.25', SERVICING_UNDRAWN_FEE_PCT: '1.50' } };

  it('falls back to the tranche pricing and deal servicing terms, and says so', () => {
    const { terms: resolved, flat: level } = resolveTerms({
      instrumentId: 'tr-1', name: 'TL', startDate: '2026-01-15',
      tranche: { id: 'tr-1', attributes: { TRANCHE_SIZE: 100_000_000, TRANCHE_PRICING: 'SOFR + 575, 1.00% floor' } },
      security: { id: 'sec-1', attributes: { MATURITY_DATE: '2031-01-15', CURRENCY: 'USD' } },
      contracts: [], schedule: [], deal,
    });
    expect(resolved?.rateTerms[0].leg.spread).toBeCloseTo(0.0575, 12);
    expect(resolved?.rateTerms[0].leg.floor).toBeCloseTo(0.01, 12);
    expect(resolved?.sources.spread.attributeCode).toBe('TRANCHE_PRICING');
    expect(resolved?.amortization).toEqual({ method: 'PERCENT', quarterlyRate: 0.0025 });
    expect(resolved?.maturityDate).toBe('2031-01-15');
    expect(level?.rate).toBeCloseTo(0.043, 12);
    expect(resolved?.assumptions.some((line) => line.includes('payment frequency'))).toBe(true);
    // The undrawn fee belongs to unfunded tranches only.
    expect(resolved?.unfundedFeeRate).toBe(0);
  });

  it('ranks the contract over the security over the tranche label', () => {
    const { terms: resolved } = resolveTerms({
      instrumentId: 'tr-1', name: 'TL', startDate: '2026-01-15',
      tranche: { id: 'tr-1', attributes: { TRANCHE_SIZE: 100, TRANCHE_PRICING: 'SOFR + 575' } },
      security: { id: 'sec-1', attributes: { SPREAD_BPS: '550', MATURITY_DATE: '2030-01-15' } },
      contracts: [{ id: 'k-1', attributes: { CONTRACT_SPREAD_BPS: '525', CONTRACT_DAY_COUNT: 'ACT_365F', CONTRACT_PAYMENT_FREQUENCY: 'MONTHLY', CONTRACT_FLOOR_RATE: '0.75' } }],
      schedule: [], deal: null,
    });
    expect(resolved?.rateTerms[0].leg.spread).toBeCloseTo(0.0525, 12);
    expect(resolved?.sources.spread.level).toBe('CONTRACT');
    expect(resolved?.dayCount).toBe('ACT_365F');
    expect(resolved?.frequency).toBe('MONTHLY');
    expect(resolved?.rateTerms[0].leg.floor).toBeCloseTo(0.0075, 12);

    const { terms: noContract } = resolveTerms({
      instrumentId: 'tr-1', name: 'TL', startDate: '2026-01-15',
      tranche: { id: 'tr-1', attributes: { TRANCHE_SIZE: 100, TRANCHE_PRICING: 'SOFR + 575' } },
      security: { id: 'sec-1', attributes: { SPREAD_BPS: '550' } }, contracts: [], schedule: [], deal: null,
    });
    expect(noContract?.rateTerms[0].leg.spread).toBeCloseTo(0.055, 12);
    expect(noContract?.sources.spread.level).toBe('SECURITY');
  });

  it('treats a cash percent label as a fixed coupon, not a spread', () => {
    const { terms: resolved } = resolveTerms({
      instrumentId: 'tr-2', name: 'Mezz', startDate: '2026-01-15',
      tranche: { id: 'tr-2', attributes: { TRANCHE_SIZE: 50, TRANCHE_PRICING: '11.0% cash + 3.0% PIK' } },
      security: null, contracts: [], schedule: [], deal: null,
    });
    expect(resolved?.rateTerms[0].leg.kind).toBe('FIXED');
    expect(resolved?.rateTerms[0].leg.fixedRate).toBeCloseTo(0.11, 12);
    expect(resolved?.rateTerms[0].leg.pikRate).toBeCloseTo(0.03, 12);
    expect(resolved?.dayCount).toBe('THIRTY_360');
  });

  it('rolls the last contract period on to maturity, dropping its fixing', () => {
    const { terms: resolved } = resolveTerms({
      instrumentId: 'tr-1', name: 'TL', startDate: '2026-01-15',
      tranche: { id: 'tr-1', attributes: { TRANCHE_SIZE: 100 } },
      security: { id: 'sec-1', attributes: { MATURITY_DATE: '2027-01-15' } },
      contracts: [{ id: 'k-1', name: 'Q1 contract', attributes: { CONTRACT_EFFECTIVE_DATE: '2026-01-15', CONTRACT_END_DATE: '2026-04-15', CONTRACT_SPREAD_BPS: '500', CONTRACT_BASE_RATE_FIXING: '4.31' } }],
      schedule: [], deal: null,
    });
    expect(resolved?.rateTerms).toHaveLength(2);
    expect(resolved?.rateTerms[0].leg.fixing).toBeCloseTo(0.0431, 12);
    expect(resolved?.rateTerms[1].from).toBe('2026-04-15');
    expect(resolved?.rateTerms[1].leg.fixing).toBeNull();
    expect(resolved?.assumptions.some((line) => line.includes('roll on the same terms'))).toBe(true);
  });
});

describe('instrument kernel', () => {
  it('pays a fixed bond its coupons and its principal at maturity', () => {
    const bond = projectInstrument(terms({
      startDate: '2026-01-15', maturityDate: '2028-01-15', commitment: 1_000_000, fundedAtStart: 1_000_000,
      rateTerms: [{ from: '2026-01-15', to: '2028-01-15', leg: leg({ kind: 'FIXED', fixedRate: 0.06 }), contractId: null, label: 'Bond' }],
      dayCount: 'THIRTY_360', frequency: 'SEMI_ANNUAL', businessDay: 'UNADJUSTED',
    }), { curves: [], flat: null });
    const coupons = bond.flows.filter((flow) => flow.type === 'INTEREST_CASH');
    expect(coupons).toHaveLength(4);
    coupons.forEach((flow) => expect(flow.amount).toBeCloseTo(30_000, 6));
    expect(bond.flows.find((flow) => flow.type === 'BALLOON')?.amount).toBeCloseTo(1_000_000, 6);
    expect(bond.checks.every((check) => check.ok)).toBe(true);
  });

  it('accrues a floating loan at Actual/360 with the floor and amortizes a share each quarter', () => {
    const loan = projectInstrument(terms({
      rateTerms: [{ from: '2026-01-15', to: '2027-01-15', leg: leg({ floor: 0.045 }), contractId: null, label: 'TL' }],
      amortization: { method: 'PERCENT', quarterlyRate: 0.0025 },
    }), flat(0.043));
    const first = loan.periods[0];
    expect(first.rate.floorBound).toBe(true);
    expect(first.cashInterest).toBeCloseTo(100_000_000 * (0.045 + 0.0575) * 90 / 360, 4);
    const amort = loan.flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED');
    expect(amort).toHaveLength(3);
    expect(amort[0].amount).toBeCloseTo(250_000, 6);
    expect(loan.flows.find((flow) => flow.type === 'BALLOON')?.amount).toBeCloseTo(99_250_000, 4);
    expect(loan.checks.every((check) => check.ok)).toBe(true);
    expect(loan.assumptions.some((line) => line.includes('held flat at 4.30%'))).toBe(true);
  });

  it('charges the undrawn fee until a delayed draw, then interest on what was drawn', () => {
    const ddtl = projectInstrument(terms({
      fundedAtStart: 0, commitment: 20_000_000, unfundedFeeRate: 0.01,
      principal: [{ id: 'd1', label: 'Add-on', date: '2026-03-01', amount: 8_000_000, kind: 'DRAW', status: 'PROJECTED' }],
    }), flat(0.04));
    const first = ddtl.periods[0];
    const beforeDays = 45; // Jan 15 to Mar 1
    const afterDays = 45;  // Mar 1 to Apr 15
    expect(first.fee).toBeCloseTo(20_000_000 * 0.01 * beforeDays / 360 + 12_000_000 * 0.01 * afterDays / 360, 4);
    expect(first.cashInterest).toBeCloseTo(8_000_000 * (0.04 + 0.0575) * afterDays / 360, 4);
    expect(ddtl.flows.find((flow) => flow.type === 'DRAW')?.amount).toBeCloseTo(-8_000_000, 6);
    expect(ddtl.checks.every((check) => check.ok)).toBe(true);
  });

  it('capitalises PIK on each payment date and repays it at maturity', () => {
    const pik = projectInstrument(terms({
      rateTerms: [{ from: '2026-01-15', to: '2027-01-15', leg: leg({ kind: 'FIXED', fixedRate: 0.11, pikRate: 0.03 }), contractId: null, label: 'Mezz' }],
      dayCount: 'THIRTY_360', commitment: 10_000_000, fundedAtStart: 10_000_000,
    }), { curves: [], flat: null });
    const capitalised = pik.flows.filter((flow) => flow.type === 'INTEREST_PIK').reduce((sum, flow) => sum + flow.amount, 0);
    expect(pik.flows.filter((flow) => flow.type === 'INTEREST_PIK')[1].amount).toBeGreaterThan(pik.flows.filter((flow) => flow.type === 'INTEREST_PIK')[0].amount);
    expect(pik.flows.find((flow) => flow.type === 'BALLOON')?.amount).toBeCloseTo(10_000_000 + capitalised, 4);
    expect(pik.checks.every((check) => check.ok)).toBe(true);
  });

  it('resets monthly, pays interest quarterly and principal on its own day, and capitalises PIK each quarter', () => {
    const loan = projectInstrument(terms({
      rateTerms: [{ from: '2026-01-15', to: '2027-01-15', leg: leg({ kind: 'FIXED', fixedRate: 0.1, pikRate: 0.02, resetFrequency: 'MONTHLY' }), contractId: null, label: 'Leverage' }],
      dayCount: 'ACT_360', amortization: { method: 'PERCENT', quarterlyRate: 0.01 }, principalFrequency: 'QUARTERLY', principalPaymentDay: 25,
    }), { curves: [], flat: null });
    expect(loan.periods).toHaveLength(12);
    // Three monthly periods' interest is paid on the quarter's payment date.
    const firstQuarter = loan.flows.filter((flow) => flow.type === 'INTEREST_CASH' && flow.date === loan.periods[2].payDate);
    expect(firstQuarter).toHaveLength(3);
    expect(loan.periods[0].payDate).toBe(loan.periods[2].payDate);
    // PIK goes into principal once a quarter, not each month.
    expect(loan.flows.filter((flow) => flow.type === 'INTEREST_PIK')).toHaveLength(4);
    // Principal falls on the 25th after each quarter's end, between interest dates.
    const amort = loan.flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED');
    expect(amort.map((flow) => flow.date)).toEqual(['2026-04-27', '2026-07-27', '2026-10-26']);
    expect(amort[0].amount).toBeCloseTo(1_000_000, 6);
    expect(loan.checks.every((check) => check.ok)).toBe(true);
  });

  it('repays the scheduled principal rows on their dates', () => {
    const loan = projectInstrument(terms({
      amortization: { method: 'SCHEDULE', quarterlyRate: 0 },
      principal: [
        { id: 'a1', label: 'Q2', date: '2026-04-15', amount: 1_000_000, kind: 'SCHEDULED', status: 'SCHEDULED' },
        { id: 'a2', label: 'Q3', date: '2026-07-15', amount: 1_000_000, kind: 'SCHEDULED', status: 'SCHEDULED' },
      ],
    }), flat(0.04));
    expect(loan.flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED').map((flow) => flow.date)).toEqual(['2026-04-15', '2026-07-15']);
    expect(loan.periods[1].opening).toBeCloseTo(99_000_000, 6);
    expect(loan.flows.find((flow) => flow.type === 'BALLOON')?.amount).toBeCloseTo(98_000_000, 6);
  });

  it('gives the same hash for the same inputs', () => {
    const market = flat(0.04);
    expect(projectInstrument(terms(), market).inputHash).toBe(projectInstrument(terms(), market).inputHash);
    expect(projectInstrument(terms(), market).inputHash).not.toBe(projectInstrument(terms(), flat(0.05)).inputHash);
  });
});

describe('positions and months', () => {
  it('takes the allocation over the size, else the hold percent', () => {
    expect(positionShare({ size: 100, held: 25, holdPct: 50 })).toBeCloseTo(0.25, 12);
    expect(positionShare({ size: 100, held: 0, holdPct: 50 })).toBeCloseTo(0.5, 12);
    expect(positionShare({ size: 0, held: 0, holdPct: 0 })).toBe(0);
  });

  it('rolls the position forward by month from the projected flows', () => {
    const loan = projectInstrument(terms({ amortization: { method: 'PERCENT', quarterlyRate: 0.0025 } }), flat(0.043));
    const { months, payments } = monthlySchedule([{ projection: loan, share: 0.1, label: 'TL' }], { start: '2026-01-15', asOfDate: '2026-01-15', funded: false, months: 13 });
    expect(months[0].drawdown).toBeCloseTo(10_000_000, 6);
    expect(months[0].opening).toBeNull();
    // Interest accrued in each month adds up to what is paid.
    const accrued = months.slice(0, 4).reduce((sum, month) => sum + month.cashInterest, 0);
    const paidApril = payments.find((payment) => payment.date === '2026-04-15');
    expect(paidApril?.interest).toBeCloseTo(loan.periods[0].cashInterest * 0.1, 6);
    expect(accrued).toBeGreaterThan(paidApril?.interest || 0);
    expect(months[3].repayment).toBeCloseTo(25_000, 6);
    expect(months[3].closing).toBeCloseTo(9_975_000, 6);
    expect(months[3].coupon).toBeCloseTo(0.1005, 12);
    expect(months[12].repayment).toBeCloseTo(loan.flows.find((flow) => flow.type === 'BALLOON')!.amount * 0.1, 4);
  });

  it('projects a deal from tranche faces and records, with curves read from their records', () => {
    const projections = projectDealTranches({
      closeDate: '2026-01-15',
      tranches: [
        { id: 'tl', name: 'Term loan', size: 100, holdPct: 0, pricing: 'SOFR + 500', unfunded: false, securityId: 'sec-tl' },
        { id: 'dd', name: 'Delayed draw', size: 20, holdPct: 50, pricing: 'SOFR + 500', unfunded: true, securityId: 'sec-dd' },
      ],
      held: (id) => (id === 'tl' ? 40 : 0),
      records: {
        deal: { id: 'deal', attributes: { SERVICING_UNDRAWN_FEE_PCT: '1.0' } },
        tranches: [],
        securities: [{ id: 'sec-tl', attributes: { MATURITY_DATE: '2027-01-15' } }, { id: 'sec-dd', attributes: { MATURITY_DATE: '2027-01-15' } }],
        contracts: [],
        schedule: [{ id: 'draw', parentId: 'sec-dd', attributes: { AMORT_TYPE: 'DELAYED_DRAW', AMORT_DATE: '2026-06-01', AMORT_PRINCIPAL_AMOUNT: '10' } }],
        curves: [{ id: 'curve', attributes: { CURVE_INDEX: 'SOFR', CURVE_CURRENCY: 'USD' } }],
        forwardRates: [{ id: 'fr', parentId: 'curve', attributes: { FORWARD_START_DATE: '2026-01-01', FORWARD_RATE_VALUE: '4.00', FORWARD_TENOR: '1Y' } }],
      },
    });
    expect(projections[0].share).toBeCloseTo(0.4, 12);
    expect(projections[1].share).toBeCloseTo(0.5, 12);
    expect(projections[0].projection?.periods[0].rate.indexFrom).toBe('CURVE');
    expect(projections[1].terms?.unfundedFeeRate).toBeCloseTo(0.01, 12);
    const schedule = positionSchedule(projections, { closeDate: '2026-01-15', asOfDate: '2026-01-15', funded: false, months: 13 });
    expect(schedule?.months[0].drawdown).toBeCloseTo(40, 9);
    expect(schedule?.months[5].drawdown).toBeCloseTo(5, 9);
    expect(curvesFrom([], [])).toEqual([]);
  });
});
