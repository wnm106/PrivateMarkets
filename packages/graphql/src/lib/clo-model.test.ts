import { describe, expect, it } from 'vitest';
import { kpisAcross, modelSets, setFigures, splitDrift, testsAcross, type Fill, type ModelTarget, type SecurityFacts } from './clo-model';
import type { Test } from './clo-book';

const facts = (id: string, over: Partial<SecurityFacts> = {}): SecurityFacts => ({
  securityId: id, name: id, issuerId: `I-${id}`, issuer: `Issuer ${id}`, industry: 'Healthcare', obligorGroup: null, ratingMoodys: 'B2',
  factor: 2720, ccc: false, spreadBps: 350, fixedRate: false, maturity: '2031-06-30', lien: 'FIRST_LIEN', currentPrice: 99, priceSource: 'CURRENT_PRICE', ...over,
});
const target = (id: string, securityId: string, par: number, price: number | null = 99, status: ModelTarget['status'] = 'ACTIVE'): ModelTarget => ({
  targetId: id, securityId, par, price, maxPrice: null, status, priority: null, reason: null, note: null,
});
const fill = (securityId: string, par: number, cost: number, over: Partial<Fill> = {}): Fill => ({
  positionId: `P-${securityId}-${par}`, fundId: 'CLO', inWarehouseFund: false, securityId, par, cost, mark: cost, tradeDate: '2026-10-01', unsettled: false, attributes: {}, ...over,
});
const terms = { benchmarkPct: 4, periodsPerYear: 4, targetPar: 30_000_000 };

describe('modelSets', () => {
  const f = new Map(['A', 'B', 'C', 'D', 'E'].map((id) => [id, facts(id)]));
  f.set('C', facts('C', { currentPrice: null, priceSource: null }));
  const targets = [target('T1', 'A', 10_000_000, 99), target('T2', 'B', 10_000_000, 98), target('T3', 'C', 5_000_000, 97), target('T4', 'D', 5_000_000, 99, 'DROPPED')];
  const fills = [
    fill('A', 4_000_000, 99.5),
    fill('B', 11_000_000, 97.5, { inWarehouseFund: true, attributes: { FAIR_MARKET_PRICE: '97.5', MARKET_VALUE: '1', POSITION_SCENARIO_CODE: 'X' } }),
    fill('D', 2_000_000, 99),
    fill('E', 3_000_000, 100, { unsettled: true }),
  ];
  const sets = modelSets(targets, fills, f, terms);
  const row = (sid: string) => sets.rows.find((r) => r.securityId === sid)!;

  it('states each target against its fills', () => {
    expect(row('A')).toMatchObject({ state: 'PARTIAL', filledPar: 4_000_000, remainingPar: 6_000_000, costDrift: 20_000, priceDrift: 0 });
    expect(row('B')).toMatchObject({ state: 'OVER', remainingPar: 0, inWarehouseFundPar: 11_000_000, priceDrift: null });
    expect(row('C')).toMatchObject({ state: 'OPEN', remainingPar: 5_000_000 });
    expect(row('D')).toMatchObject({ state: 'DROPPED', targetPar: 0, filledPar: 2_000_000 });
    expect(row('E')).toMatchObject({ state: 'UNPLANNED', targetId: null, unsettledPar: 3_000_000 });
  });

  it('builds Model from active targets, Blended from fills plus remaining, Filled from fills', () => {
    expect(sets.positions.model.map((p) => p.securityId)).toEqual(['A', 'B', 'C']);
    expect(sets.totals.modelPar).toBe(25_000_000);
    expect(sets.totals.filledPar).toBe(20_000_000);
    expect(sets.totals.remainingPar).toBe(11_000_000);
    expect(setFigures(sets.positions.blended, f).par).toBe(31_000_000);
    // Filled toward the model caps each target at its par: 4m of A and 10m of B out of 25m.
    expect(sets.totals.progressPct).toBeCloseTo(56, 6);
    expect(sets.totals.unplannedPar).toBe(5_000_000);
  });

  it('prices remaining par at today\'s price, else the target price, and counts the unpriced', () => {
    const remaining = sets.positions.blended.filter((p) => p.source === 'REMAINING');
    expect(remaining.find((p) => p.securityId === 'A')!.price).toBe(99);
    expect(remaining.find((p) => p.securityId === 'C')!.price).toBe(97);
    expect(sets.totals.unpriced).toBe(1);
  });

  it('sends only warehouse fills as legs, without the values the engine writes', () => {
    expect(sets.legs.filled).toHaveLength(1);
    expect(sets.legs.filled[0]).toEqual({ security_id: 'B', par: 11_000_000, attributes: { FAIR_MARKET_PRICE: '97.5' } });
    expect(sets.legs.blended.map((l) => [l.security_id, l.par])).toEqual([['B', 11_000_000], ['A', 6_000_000], ['C', 5_000_000]]);
    expect(sets.legs.model.map((l) => l.par)).toEqual([10_000_000, 10_000_000, 5_000_000]);
    expect(sets.legs.model[1].attributes).toMatchObject({ FAIR_MARKET_PRICE: '98', COST_BASIS_PRICE: '98', CLO_IS_DISCOUNT_OBLIGATION: 'false' });
    // 10m at 4% + 350bp a quarter.
    expect(Number(sets.legs.model[0].attributes.CLO_EXPECTED_INTEREST)).toBeCloseTo(187_500, 2);
  });
});

describe('setFigures and splitDrift', () => {
  it('splits par by bucket and reports Blended minus Model in points', () => {
    const f = new Map([['A', facts('A', { industry: 'Healthcare' })], ['B', facts('B', { industry: 'Software', ratingMoodys: 'B3' })]]);
    const model = setFigures([{ securityId: 'A', par: 50, price: 99, source: 'TARGET' }, { securityId: 'B', par: 50, price: 99, source: 'TARGET' }], f);
    const blended = setFigures([{ securityId: 'A', par: 75, price: 98, source: 'FILL' }, { securityId: 'B', par: 25, price: 99, source: 'REMAINING' }], f);
    const filled = setFigures([{ securityId: 'A', par: 75, price: 98, source: 'FILL' }], f);
    expect(blended.cost).toBeCloseTo(98.25, 6);
    expect(blended.parBuild).toBeCloseTo(1.75, 6);
    const industry = splitDrift(model, blended, filled).find((d) => d.dimension === 'industry')!;
    expect(industry.buckets.find((b) => b.key === 'Healthcare')).toMatchObject({ modelPct: 50, blendedPct: 75, filledPct: 100, driftPts: 25 });
  });
});

describe('testsAcross', () => {
  const t = (ruleCode: string, value: number, status: string, over: Partial<Test> = {}): Test => ({
    ruleCode, ruleName: ruleCode, category: 'COLLATERAL_QUALITY', metric: 'WARF', rank: null, group: null, direction: 'MAX', value,
    numerator: null, denominator: null, limit: 3000, softLimit: null, status, unit: null, cushion: 3000 - value, cushionPct: null,
    limitAttribute: null, limitHolder: null, error: null, ...over,
  });
  it('flags a test that passes in Model but fails in Blended, and marks Filled coverage informational before closing', () => {
    const oc = (v: number, s: string) => t('OC_A', v, s, { metric: 'OC', rank: 1, direction: 'MIN', limit: 120, category: 'COVERAGE' });
    const across = testsAcross({
      model: [t('WARF', 2800, 'PASS'), oc(130, 'PASS')],
      blended: [t('WARF', 3050, 'HARD_BREACH'), oc(128, 'PASS')],
      filled: [t('WARF', 2900, 'PASS'), oc(40, 'HARD_BREACH')],
    }, true);
    expect(across[0]).toMatchObject({ ruleCode: 'WARF', slipping: true, drift: -250 });
    expect(across.find((a) => a.ruleCode === 'OC_A')).toMatchObject({ filledInformational: true, slipping: false, drift: -2 });
    const kpis = kpisAcross(across);
    expect(kpis.map((k) => k.metric)).toEqual(['WARF', 'OC']);
    expect(kpis[0]).toMatchObject({ model: 2800, blended: 3050, filled: 2900, blendedCushion: -50 });
  });
});
