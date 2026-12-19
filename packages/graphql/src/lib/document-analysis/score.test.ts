import { describe, expect, it } from 'vitest';
import { absent, basket, dealWith, fieldMap, found, seededFramework, seededPlaybook, strongDeal } from './fixtures';
import { frameworkProblems, playbookProblems } from './framework';
import { referenceEbitda, scoreDocument } from './score';
import type { FieldMap } from './types';

const framework = seededFramework();
const playbook = seededPlaybook();

function score(fields: FieldMap, financials: { value: number; detail: string } | null = null) {
  return scoreDocument({ framework, playbook, fields, ebitda: referenceEbitda(framework, fields, financials) });
}

describe('the seeded credit agreement framework', () => {
  it('is sound, and its criteria add up to 100 points in four pillars', () => {
    expect(frameworkProblems(framework.definition)).toEqual([]);
    expect(playbookProblems(playbook.definition, framework.definition)).toEqual([]);
    const byPillar = Object.fromEntries(framework.definition.pillars.map((pillar) => [
      pillar.code, framework.definition.criteria.filter((criterion) => criterion.pillar === pillar.code).reduce((sum, criterion) => sum + criterion.maxPoints, 0),
    ]));
    expect(byPillar).toEqual({ LME: 30, COVENANTS: 25, BASKETS: 25, ECONOMICS: 20 });
    expect(framework.definition.domains.map((domain) => domain.code)).toEqual(['ECONOMICS', 'COVENANTS', 'BASKETS', 'LME', 'REPORTING']);
  });

  it('sets a house target for every criterion', () => {
    expect(Object.keys(playbook.definition.targets).sort()).toEqual(framework.definition.criteria.map((criterion) => criterion.code).sort());
  });
});

describe('scoreDocument', () => {
  it('gives a tight agreement every point, beats the house, and sizes its leakage', () => {
    const card = score(fieldMap(strongDeal()));
    expect(card.criteria.every((criterion) => criterion.tier === 'STRONG')).toBe(true);
    expect(card.rawScore).toBe(100);
    expect(card.score).toBe(100);
    expect(card.caps).toEqual([]);
    // LME 30 and maintenance 8 at Strong; the other 62 points at Market (60%).
    expect(card.houseScore).toBe(75.2);
    expect(card.netVariance).toBe(24.8);
    expect(card.riskVariance).toBe(0);
    expect(card.riskBand?.code).toBe('NONE');
    expect(card.leakage.ebitda).toMatchObject({ value: 100_000_000, source: 'AGREEMENT' });
    expect(card.leakage.totalUsd).toBe(50_000_000);
    expect(card.leakage.multiple).toBe(0.5);
    expect(card.leakage.band?.code).toBe('TIGHT');
  });

  it('caps the total at 64 when the Serta blocker is missing, however strong the rest', () => {
    const card = score(dealWith(found('serta_blocker', 'NONE')));
    const serta = card.criteria.find((criterion) => criterion.code === 'SERTA')!;
    expect(serta).toMatchObject({ tier: 'WEAK', points: 1.2, housePoints: 8, materialDrift: true });
    expect(card.rawScore).toBe(93.2);
    expect(card.score).toBe(64);
    expect(card.caps).toEqual([expect.objectContaining({ code: 'NO_SERTA', cap: 64, binding: true })]);
    expect(card.riskVariance).toBe(6.8);
    expect(card.riskBand?.code).toBe('MINOR');
    expect(card.materialDrifts).toBe(1);
  });

  it('binds only the lowest cap when several apply', () => {
    const card = score(dealWith(found('serta_blocker', 'NONE'), found('jcrew_blocker', 'NONE')));
    expect(card.score).toBe(64);
    expect(card.caps.map((cap) => [cap.code, cap.binding])).toEqual([['NO_SERTA', true], ['NO_JCREW', false]]);
  });

  it('caps covenant-lite with add-backs above 25% at 59', () => {
    const card = score(dealWith(found('maintenance_covenant', 'SPRINGING_REVOLVER'), found('addback_cap_pct', 30)));
    expect(card.criteria.find((criterion) => criterion.code === 'MAINTENANCE')?.tier).toBe('WEAK');
    expect(card.criteria.find((criterion) => criterion.code === 'ADDBACK_CAP')?.tier).toBe('WEAK');
    expect(card.rawScore).toBe(87.25);
    expect(card.score).toBe(59);
    expect(card.caps[0]).toMatchObject({ code: 'COV_LITE_LOOSE_ADDBACKS', binding: true });
  });

  it('gives a criterion nothing when none of its fields was found, and says so', () => {
    const fields = fieldMap(strongDeal().filter((field) => field.fieldCode !== 'jcrew_blocker'));
    const card = score(fields);
    const jcrew = card.criteria.find((criterion) => criterion.code === 'JCREW')!;
    expect(jcrew).toMatchObject({ tier: 'ABSENT', points: 0 });
    expect(jcrew.reasons[0]).toMatch(/None of J.Crew blocker was found/);
    // A blocker that cannot be found is treated as missing.
    expect(card.score).toBe(69);
  });

  it('tiers grower baskets in turns of EBITDA', () => {
    const card = score(dealWith(found('incremental_free_clear', basket(75_000_000, 75, { testType: 'GREATER_OF' }))));
    const incremental = card.criteria.find((criterion) => criterion.code === 'INCREMENTAL')!;
    expect(incremental.tier).toBe('MARKET');
    expect(incremental.reasons.some((reason) => reason.includes('0.75x'))).toBe(true);
  });

  it('reads an unlimited basket as loose leakage with no ceiling', () => {
    const card = score(dealWith(found('rp_day1_basket', basket(null, null, { testType: 'UNLIMITED' }))));
    expect(card.criteria.find((criterion) => criterion.code === 'RESTRICTED_PAYMENTS')?.tier).toBe('WEAK');
    expect(card.leakage.unlimited).toBe(true);
    expect(card.leakage.multiple).toBeNull();
    expect(card.leakage.band?.code).toBe('LOOSE');
  });

  it('counts a basket it cannot size as unknown, so the total is a floor', () => {
    const fields = fieldMap(strongDeal().filter((field) => field.fieldCode !== 'rp_day1_basket'));
    const card = score(fields);
    expect(card.leakage.incomplete).toBe(true);
    expect(card.leakage.lines.find((line) => line.field === 'rp_day1_basket')?.unknown).toBe(true);
    expect(card.criteria.find((criterion) => criterion.code === 'RESTRICTED_PAYMENTS')?.tier).toBe('WEAK');
  });

  it('classes downside variance into the playbook bands', () => {
    const card = score(dealWith(
      found('serta_blocker', 'NONE'), found('jcrew_blocker', 'QUALIFIED'), found('chewy_blocker', 'NONE'),
    ));
    // Serta 6.8 + J.Crew 3.2 + Chewy 5.1 short of the house.
    expect(card.riskVariance).toBe(15.1);
    expect(card.riskBand?.code).toBe('MATERIAL');
  });
});

describe('referenceEbitda', () => {
  const noClosing = fieldMap(strongDeal().filter((field) => field.fieldCode !== 'closing_ebitda_usd'));

  it('takes the borrower\'s LTM EBITDA first', () => {
    expect(referenceEbitda(framework, fieldMap(strongDeal()), { value: 120_000_000, detail: 'LTM at 2026-09-30' })).toMatchObject({ value: 120_000_000, source: 'FINANCIALS' });
  });

  it('implies EBITDA from grower baskets when nothing states it', () => {
    noClosing.general_debt_basket = found('general_debt_basket', basket(25_000_000, 25));
    noClosing.general_lien_basket = found('general_lien_basket', basket(30_000_000, 25));
    const reference = referenceEbitda(framework, noClosing, null);
    expect(reference.source).toBe('IMPLIED');
    expect(reference.value).toBe(110_000_000);
  });

  it('says when there is none', () => {
    const fields = fieldMap(strongDeal().filter((field) => field.fieldCode !== 'closing_ebitda_usd'));
    fields.general_debt_basket = absent('general_debt_basket');
    expect(referenceEbitda(framework, fields, null)).toMatchObject({ value: null, source: 'NONE' });
  });
});
