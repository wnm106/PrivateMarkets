import { describe, expect, it } from 'vitest';
import { aalPieceOf, aalRulesOf, distribute, pieceLeg, principalSplit, type AalRules } from './distribute';
import { projectInstrument } from './project';
import type { InstrumentTerms, MarketData, RateLeg } from './types';

const leg = (over: Partial<RateLeg> = {}): RateLeg => ({
  kind: 'FLOATING', fixedRate: null, index: 'TERM_SOFR_3M', currency: 'USD', resetMethod: 'IN_ADVANCE', accrualMethod: 'SIMPLE',
  lookbackDays: 0, spread: 0.06, adjustment: 0, floor: null, floorAppliesTo: 'INDEX', cap: null, capAppliesTo: 'ALL_IN',
  rounding: 'NONE', decimals: null, pikRate: 0, fixing: null, ...over,
});

const terms = (over: Partial<InstrumentTerms> = {}): InstrumentTerms => ({
  instrumentId: 'loan', name: 'Unitranche', currency: 'USD', startDate: '2026-01-15', maturityDate: '2028-01-15',
  commitment: 100_000_000, fundedAtStart: 100_000_000,
  rateTerms: [{ from: '2026-01-15', to: '2028-01-15', leg: leg(), contractId: null, label: 'Unitranche' }],
  dayCount: 'ACT_360', frequency: 'QUARTERLY', businessDay: 'MODIFIED_FOLLOWING', stub: 'SHORT_FINAL', rollDay: null,
  adjustAccrual: false, unfundedFeeRate: 0, principal: [], amortization: { method: 'PERCENT', quarterlyRate: 0.0025 },
  sources: {}, assumptions: [], ...over,
});

const market = (rate: number): MarketData => ({ curves: [], flat: { rate, source: { level: 'DEAL', entityId: null, domainCode: null, attributeCode: null, label: 'Index', raw: null } } });

// The design's example: the borrower pays S+600 on 100; the first-out holds 60 at S+400; the last-out earns S+900 on 40.
const rules: AalRules = { firstOutShare: 0.6, firstOutSpread: 0.04, firstOutFixedRate: null, triggerDate: null, securityId: 'sec' };

describe('distribution rules', () => {
  it('read the rules and the piece from their records', () => {
    expect(aalRulesOf({ id: 'sec', name: null, attributes: { AAL_FIRST_OUT_SHARE: '60', AAL_FIRST_OUT_SPREAD_BPS: '400', AAL_TRIGGER_DATE: '2027-01-01' } }))
      .toEqual({ firstOutShare: 0.6, firstOutSpread: 0.04, firstOutFixedRate: null, triggerDate: '2027-01-01', securityId: 'sec' });
    expect(aalRulesOf({ id: 'sec', name: null, attributes: {} })).toBeNull();
    expect(aalPieceOf('Last-out')).toBe('LAST_OUT');
    expect(aalPieceOf('FIRST_OUT')).toBe('FIRST_OUT');
    expect(aalPieceOf('')).toBeNull();
  });

  it('give the last-out the residual spread and all the PIK, and the first-out its own spread', () => {
    const last = pieceLeg(leg({ pikRate: 0.01 }), rules, 'LAST_OUT');
    expect(last.leg.spread).toBeCloseTo(0.09, 12);
    expect(last.leg.pikRate).toBeCloseTo(0.025, 12);
    expect(last.note).toContain('residual');
    const first = pieceLeg(leg({ pikRate: 0.01 }), rules, 'FIRST_OUT');
    expect(first.leg).toMatchObject({ spread: 0.04, pikRate: 0 });
    const fixed = pieceLeg(leg({ kind: 'FIXED', fixedRate: 0.1, index: null }), { ...rules, firstOutSpread: null, firstOutFixedRate: 0.07 }, 'LAST_OUT');
    expect(fixed.leg.fixedRate).toBeCloseTo(0.145, 12);
  });

  it('share principal pro rata before the trigger and first-out first from it', () => {
    const triggered = { ...rules, triggerDate: '2027-01-01' };
    expect(principalSplit(1_000, '2026-06-30', { firstOut: 60_000, lastOut: 40_000 }, triggered)).toMatchObject({ firstOut: 600, lastOut: 400, method: 'PRO_RATA' });
    expect(principalSplit(1_000, '2027-03-31', { firstOut: 60_000, lastOut: 40_000 }, triggered)).toMatchObject({ firstOut: 1_000, lastOut: 0, method: 'SEQUENTIAL' });
    expect(principalSplit(1_000, '2027-03-31', { firstOut: 300, lastOut: 40_000 }, triggered)).toMatchObject({ firstOut: 300, lastOut: 700 });
  });

  it('split the loan once: the pieces add up, the last-out earns S+900 and the first-out S+400', () => {
    const whole = projectInstrument(terms(), market(0.04));
    const split = distribute(whole, rules);
    expect(split.checks.every((check) => check.ok)).toBe(true);
    expect(split.firstOut.checks.every((check) => check.ok)).toBe(true);
    expect(split.lastOut.checks.every((check) => check.ok)).toBe(true);
    expect(split.firstOut.periods[0].rate.allIn).toBeCloseTo(0.08, 9);
    expect(split.lastOut.periods[0].rate.allIn).toBeCloseTo(0.13, 9);
    expect(split.lastOut.periods[0].rate.spread).toBeCloseTo(0.09, 9);
    expect(split.firstOut.terms.commitment).toBe(60_000_000);
    const amort = split.firstOut.flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED');
    expect(amort[0].amount).toBeCloseTo(150_000, 6);
  });

  it('pay principal first-out first after the trigger', () => {
    const whole = projectInstrument(terms(), market(0.04));
    const split = distribute(whole, { ...rules, triggerDate: '2027-01-01' });
    const after = (flows: typeof whole.flows) => flows.filter((flow) => flow.type === 'PRINCIPAL_SCHEDULED' && flow.date >= '2027-01-01').reduce((sum, flow) => sum + flow.amount, 0);
    expect(after(split.lastOut.flows)).toBeCloseTo(0, 6);
    expect(after(split.firstOut.flows)).toBeCloseTo(after(whole.flows), 6);
    expect(split.checks.every((check) => check.ok)).toBe(true);
    expect(split.lastOut.assumptions.some((line) => line.includes('first-out first'))).toBe(true);
  });
});
