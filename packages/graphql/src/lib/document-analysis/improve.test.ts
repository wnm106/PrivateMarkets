import { describe, expect, it } from 'vitest';
import { basket, dealWith, fieldMap, found, seededFramework, seededPlaybook, strongDeal } from './fixtures';
import { improvementPlan, solveCondition } from './improve';
import { rankPrecedents, wordSimilarity, type PrecedentCandidate } from './precedents';
import { catalogOf, referenceEbitda } from './score';
import type { FieldMap } from './types';

const framework = seededFramework();
const playbook = seededPlaybook();
const plan = (fields: FieldMap) => improvementPlan({ framework, playbook, fields, ebitda: referenceEbitda(framework, fields, null) });

describe('improvementPlan', () => {
  it('has nothing to recommend for an agreement strong everywhere', () => {
    const result = plan(fieldMap(strongDeal()));
    expect(result.recommendations).toEqual([]);
    expect(result.toHouse).toBeNull();
  });

  it('puts the change that lifts a hard cap first, scored on the whole agreement', () => {
    const result = plan(dealWith(found('serta_blocker', 'NONE')));
    const [best, next] = result.recommendations;
    expect(best).toMatchObject({ criterion: 'SERTA', fromTier: 'WEAK', toTier: 'STRONG', scoreBefore: 64, scoreAfter: 100, scoreGain: 36, riskAfter: 0, driftCleared: true, reachesHouse: true });
    expect(best.capsLifted).toEqual(['Missing Serta blocker']);
    expect(best.changes).toEqual([expect.objectContaining({ field: 'serta_blocker', fromText: 'Majority lenders can prime', toText: 'Each affected lender must consent, no exception' })]);
    // The open market version lifts the cap too, but leaves points and the house short.
    expect(next).toMatchObject({ criterion: 'SERTA', toTier: 'MARKET', scoreAfter: 96.8, reachesHouse: false });
    expect(result.toHouse).toMatchObject({ scoreAfter: 100, riskAfter: 0, capsLeft: [] });
  });

  it('finds the limit a figure must meet', () => {
    const result = plan(dealWith(found('addback_cap_pct', 30), found('addback_lookforward_months', 24)));
    const market = result.recommendations.find((item) => item.criterion === 'ADDBACK_CAP' && item.toTier === 'MARKET')!;
    expect(market.changes.map((change) => [change.field, change.toText])).toEqual([['addback_cap_pct', '25%'], ['addback_lookforward_months', '18 months']]);
    const strong = result.recommendations.find((item) => item.criterion === 'ADDBACK_CAP' && item.toTier === 'STRONG')!;
    expect(strong.changes.map((change) => change.toText)).toEqual(['15%', '12 months']);
  });

  it('cuts a basket to its turns of EBITDA, keeping its shape', () => {
    const result = plan(dealWith(found('incremental_free_clear', basket(75_000_000, 75, { testType: 'GREATER_OF' }))));
    const strong = result.recommendations.find((item) => item.criterion === 'INCREMENTAL' && item.toTier === 'STRONG')!;
    expect(strong.changes[0].value).toMatchObject({ fixedUsd: 50_000_000, growerPctEbitda: 50, testType: 'GREATER_OF' });
    expect(strong.changes[0].toText).toBe('Greater of $50.0m and 50% of EBITDA');
  });

  it('moves a choice the least way that passes', () => {
    const fields = dealWith(found('basket_stacking', 'UNRESTRICTED'), found('reclassification', 'UNRESTRICTED'));
    const ctx = { fields, catalog: catalogOf(framework), ebitda: 100_000_000 };
    const market = framework.definition.criteria.find((item) => item.code === 'RECLASSIFICATION')!.tiers[1].when;
    expect(solveCondition(market, ctx)).toEqual([
      // One way is a step from unrestricted; none would be two.
      { field: 'reclassification', status: 'FOUND', value: 'ONE_WAY' },
      { field: 'basket_stacking', status: 'FOUND', value: 'LIMITED' },
    ]);
  });

  it('turns covenant-lite into a covenant, lifting the cap', () => {
    const result = plan(dealWith(found('maintenance_covenant', 'NONE'), found('addback_cap_pct', 30)));
    const best = result.recommendations[0];
    expect(best.capsLifted).toEqual(['No maintenance covenant and add-backs above 25%']);
    expect(best.scoreBefore).toBe(59);
  });
});

describe('rankPrecedents', () => {
  const candidate = (over: Partial<PrecedentCandidate>): PrecedentCandidate => ({
    kind: 'LIBRARY', id: 'x', title: 'X', source: 'X', sourceUrl: null, documentId: null, charStart: null, date: '2024-01-01',
    tier: 'STRONG', tierLabel: 'Strong', text: 'No amendment shall subordinate the Liens without the consent of each Lender directly and adversely affected.',
    section: null, page: null, shared: true, sets: [], tierHere: 'STRONG', score: null, ...over,
  });

  it('puts the client\'s own deals first, then its model clauses, then public filings, and drops weaker tiers', () => {
    const ranked = rankPrecedents([
      candidate({ id: 'public' }),
      candidate({ id: 'model', shared: false }),
      candidate({ id: 'deal', kind: 'DEAL', score: 88 }),
      candidate({ id: 'weak', tier: 'MARKET' }),
    ], 'STRONG', 'Required Lenders may subordinate the Liens securing the Obligations', { today: '2026-12-19' });
    expect(ranked.map((item) => item.id)).toEqual(['deal', 'model', 'public']);
    expect(ranked[0].why).toMatch(/^One of your own deals/);
  });

  it('puts a clause whose terms would not reach the target here after those that would', () => {
    const ranked = rankPrecedents([candidate({ id: 'miss', kind: 'DEAL', tierHere: 'MARKET' }), candidate({ id: 'fits' })], 'STRONG', null);
    expect(ranked.map((item) => item.id)).toEqual(['fits', 'miss']);
    expect(ranked[1].why).toMatch(/read as market here/);
  });

  it('measures wording by shared words', () => {
    expect(wordSimilarity('subordinate the Liens', 'the Liens shall subordinate')).toBe(1);
    expect(wordSimilarity('subordinate the Liens', 'reporting deadlines')).toBe(0);
  });
});
