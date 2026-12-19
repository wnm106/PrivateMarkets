/**
 * The scorecard: deterministic and auditable. The fields read from a document
 * go through the framework's rubric (evaluateCondition), then its hard caps,
 * then against the playbook's house targets. Nothing here asks a model.
 *
 *   d_i     = (S_deal - S_house) / M_i
 *   V_net   = sum of M_i * d_i                      (deal less house)
 *   V_risk  = sum of M_i * max(0, -d_i)             (only where the deal is short)
 *   Material drift on a clause: max(0, -d_i) >= the playbook's material shortfall
 *   Day-1 leakage = sum of the leakage baskets' day-one capacity / EBITDA
 */
import { basketCapacity, evaluateCondition, usdWords, type ConditionContext } from './conditions';
import { bandFor } from './framework';
import type {
  Basket, CapApplied, CriterionScore, EbitdaReference, FieldMap, Framework, FrameworkField, Leakage, Playbook, PillarScore, Scorecard,
} from './types';

const round2 = (value: number) => Math.round(value * 100) / 100;

export interface FinancialsEbitda {
  value: number;
  /** "LTM EBITDA at 2026-09-30 from the borrower's statements". */
  detail: string;
}

function isBasket(value: unknown): value is Basket {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The EBITDA baskets and leakage are sized on: the borrower's own LTM EBITDA when its statements give
 * one, else what the agreement states at closing, else what its grower baskets imply ($X is Y% of EBITDA).
 */
export function referenceEbitda(framework: Framework, fields: FieldMap, financials: FinancialsEbitda | null): EbitdaReference {
  if (financials && financials.value > 0) return { value: financials.value, source: 'FINANCIALS', detail: financials.detail };
  const closingCode = framework.definition.leakage.closingEbitdaField;
  const closing = closingCode ? fields[closingCode] : undefined;
  if (closing?.status === 'FOUND' && typeof closing.value === 'number' && closing.value > 0) {
    const label = framework.definition.fields.find((field) => field.code === closingCode)?.label ?? closingCode;
    return { value: closing.value, source: 'AGREEMENT', detail: `${label} as the agreement states it.` };
  }
  const implied: Array<{ label: string; value: number }> = [];
  for (const field of framework.definition.fields) {
    if (field.type !== 'basket') continue;
    const read = fields[field.code];
    if (read?.status !== 'FOUND' || !isBasket(read.value)) continue;
    const { fixedUsd, growerPctEbitda } = read.value;
    if (typeof fixedUsd === 'number' && fixedUsd > 0 && typeof growerPctEbitda === 'number' && growerPctEbitda > 0) {
      implied.push({ label: field.label, value: fixedUsd / (growerPctEbitda / 100) });
    }
  }
  if (implied.length) {
    const sorted = [...implied].sort((a, b) => a.value - b.value);
    const middle = sorted.length % 2 ? sorted[(sorted.length - 1) / 2].value : (sorted[sorted.length / 2 - 1].value + sorted[sorted.length / 2].value) / 2;
    return {
      value: middle,
      source: 'IMPLIED',
      detail: `Implied by the grower baskets, each fixed amount over its share of EBITDA (the median of ${implied.length}): ${implied.map((item) => `${item.label} ${usdWords(item.value)}`).join('; ')}.`,
    };
  }
  return { value: null, source: 'NONE', detail: 'No EBITDA: the borrower has no LTM EBITDA on file, the agreement states none, and no grower basket implies one.' };
}

export function catalogOf(framework: Framework): Map<string, FrameworkField> {
  return new Map(framework.definition.fields.map((field) => [field.code, field]));
}

function leakageOf(framework: Framework, playbook: Playbook | null, fields: FieldMap, ebitda: EbitdaReference): Leakage {
  const lines = framework.definition.leakage.baskets.map((line) => {
    const read = fields[line.field];
    if (read?.status === 'ABSENT') return { field: line.field, label: line.label, capacityUsd: 0, unlimited: false, unknown: false, how: 'The agreement has no such basket.' };
    if (read?.status !== 'FOUND' || !isBasket(read.value)) {
      return { field: line.field, label: line.label, capacityUsd: null, unlimited: false, unknown: true, how: 'Not found in the agreement.' };
    }
    const { usd, how } = basketCapacity(read.value, ebitda.value);
    const unlimited = usd !== null && !Number.isFinite(usd);
    return { field: line.field, label: line.label, capacityUsd: unlimited ? null : usd, unlimited, unknown: usd === null, how };
  });
  const sized = lines.filter((line) => line.capacityUsd !== null);
  const totalUsd = sized.length ? sized.reduce((sum, line) => sum + (line.capacityUsd as number), 0) : null;
  const unlimited = lines.some((line) => line.unlimited);
  const multiple = !unlimited && totalUsd !== null && ebitda.value ? totalUsd / ebitda.value : null;
  const bands = playbook?.definition.settings.leakageBands ?? [];
  const band = unlimited ? bands[bands.length - 1] ?? null : bandFor(multiple, bands);
  return { lines, totalUsd, ebitda, multiple, unlimited, incomplete: lines.some((line) => line.unknown), band };
}

export interface ScoreInput {
  framework: Framework;
  playbook: Playbook;
  fields: FieldMap;
  ebitda: EbitdaReference;
}

export function scoreDocument({ framework, playbook, fields, ebitda }: ScoreInput): Scorecard {
  const definition = framework.definition;
  const ctx: ConditionContext = { fields, catalog: catalogOf(framework), ebitda: ebitda.value };
  const shares = playbook.definition.settings.tierShares;
  if (Object.values(shares).some((share) => !Number.isFinite(share))) {
    throw new Error('The playbook has no tier shares, so the rubric cannot be scored. Set them on Document templates, Playbook.');
  }
  const materialShortfall = playbook.definition.settings.materialShortfall;

  const criteria: CriterionScore[] = definition.criteria.map((criterion) => {
    const known = criterion.fields.some((code) => fields[code]?.status === 'FOUND' || fields[code]?.status === 'ABSENT');
    let tier: CriterionScore['tier'] = 'ABSENT';
    let tierLabel = 'Not found in the document';
    const reasons: string[] = [];
    if (!known) {
      reasons.push(`None of ${criterion.fields.map((code) => ctx.catalog.get(code)?.label ?? code).join(', ')} was found, so it earns nothing until the document is read again or a person sets it.`);
    } else {
      for (const candidate of criterion.tiers) {
        const result = evaluateCondition(candidate.when, ctx);
        reasons.push(...result.reasons.map((reason) => `${candidate.tier}: ${reason}`));
        if (result.pass) {
          tier = candidate.tier;
          tierLabel = candidate.label;
          break;
        }
      }
      if (tier === 'ABSENT') {
        // A rubric whose last tier has a test that failed: the weakest tier is what is left.
        const last = criterion.tiers[criterion.tiers.length - 1];
        tier = last?.tier ?? 'WEAK';
        tierLabel = last?.label ?? 'Weak';
      }
    }
    const points = round2(criterion.maxPoints * shares[tier]);
    const houseTier = playbook?.definition.targets[criterion.code] ?? null;
    const housePoints = houseTier ? round2(criterion.maxPoints * shares[houseTier]) : null;
    const variance = housePoints === null ? null : (points - housePoints) / criterion.maxPoints;
    const shortfall = variance === null ? 0 : Math.max(0, -variance);
    return {
      code: criterion.code,
      pillar: criterion.pillar,
      label: criterion.label,
      tier,
      tierLabel,
      points,
      maxPoints: criterion.maxPoints,
      houseTier,
      housePoints,
      variance: variance === null ? null : round2(variance * 10000) / 10000,
      shortfall: round2(shortfall * 10000) / 10000,
      materialDrift: shortfall >= materialShortfall - 1e-9 && shortfall > 0,
      reasons,
      fields: criterion.fields,
    };
  });

  const pillars: PillarScore[] = definition.pillars.map((pillar) => {
    const mine = criteria.filter((criterion) => criterion.pillar === pillar.code);
    return {
      code: pillar.code,
      label: pillar.label,
      points: round2(mine.reduce((sum, criterion) => sum + criterion.points, 0)),
      maxPoints: round2(mine.reduce((sum, criterion) => sum + criterion.maxPoints, 0)),
      housePoints: round2(mine.reduce((sum, criterion) => sum + (criterion.housePoints ?? 0), 0)),
    };
  });

  const rawScore = round2(criteria.reduce((sum, criterion) => sum + criterion.points, 0));
  const caps: CapApplied[] = [];
  let score = rawScore;
  for (const cap of definition.hardCaps) {
    const result = evaluateCondition(cap.when, ctx);
    if (!result.pass) continue;
    caps.push({ code: cap.code, label: cap.label, cap: cap.cap, binding: cap.cap < score, reasons: result.reasons });
    score = Math.min(score, cap.cap);
  }
  // A cap read before a lower one may no longer be the one that binds.
  const lowest = caps.length ? Math.min(...caps.map((cap) => cap.cap)) : null;
  for (const cap of caps) cap.binding = lowest !== null && cap.cap === lowest && lowest < rawScore;

  const scored = criteria.filter((criterion) => criterion.housePoints !== null);
  const houseScore = round2(scored.reduce((sum, criterion) => sum + (criterion.housePoints as number), 0));
  const netVariance = round2(scored.reduce((sum, criterion) => sum + (criterion.points - (criterion.housePoints as number)), 0));
  const riskVariance = round2(scored.reduce((sum, criterion) => sum + Math.max(0, (criterion.housePoints as number) - criterion.points), 0));
  const fieldsFound = definition.fields.filter((field) => fields[field.code]?.status === 'FOUND' || fields[field.code]?.status === 'ABSENT').length;

  return {
    frameworkId: framework.id,
    frameworkVersion: framework.version,
    playbookId: playbook?.id ?? null,
    playbookVersion: playbook?.version ?? null,
    rawScore,
    score: round2(score),
    maxScore: round2(definition.criteria.reduce((sum, criterion) => sum + criterion.maxPoints, 0)),
    caps,
    pillars,
    criteria,
    houseScore,
    netVariance,
    riskVariance,
    riskBand: playbook ? bandFor(riskVariance, playbook.definition.settings.riskBands) : null,
    materialDrifts: criteria.filter((criterion) => criterion.materialDrift).length,
    leakage: leakageOf(framework, playbook, fields, ebitda),
    fieldsFound,
    fieldsTotal: definition.fields.length,
  };
}
