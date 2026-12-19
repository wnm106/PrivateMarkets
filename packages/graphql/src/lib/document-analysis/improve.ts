/**
 * What would make an agreement score better, worked out from the rubric itself.
 *
 * Each tier of a criterion is a test on fields (conditions.ts). solveCondition finds the smallest
 * set of field changes that makes a failing test pass: the least move on a choice, the limit on a
 * figure, a basket cut to its turns of EBITDA. Each change is applied to a copy of the agreement's
 * fields and the whole agreement is scored again, so a recommendation's gain is the real gain:
 * points, a hard cap lifted, downside variance and drift cleared. A change the rubric does not
 * then confirm is dropped. Nothing here asks a model.
 */
import { basketCapacity, evaluateCondition, type ConditionContext } from './conditions';
import { valueWords } from './format';
import { catalogOf, scoreDocument } from './score';
import type {
  Basket, Condition, EbitdaReference, ExtractedField, FieldMap, FieldTest, FieldValue, Framework, FrameworkField, Playbook, Scorecard, Tier,
} from './types';

export interface FieldChange {
  field: string;
  label: string;
  status: 'FOUND' | 'ABSENT';
  value: FieldValue;
  fromText: string;
  toText: string;
}

const TIER_RANK: Record<Tier, number> = { ABSENT: 0, WEAK: 1, MARKET: 2, STRONG: 3 };

export function tierRank(tier: Tier | null | undefined): number {
  return tier ? TIER_RANK[tier] : 0;
}

function proposed(field: string, status: 'FOUND' | 'ABSENT', value: FieldValue): ExtractedField {
  return { fieldCode: field, status, value: status === 'FOUND' ? value : null, note: 'Proposed change', confidence: null, citations: [], definitions: [], source: 'PERSON' };
}

function currentValue(fields: FieldMap, code: string): FieldValue | undefined {
  const read = fields[code];
  return read?.status === 'FOUND' ? read.value : undefined;
}

/** The option to move to: the allowed one nearest the current one in the field's list (the lists run strong to weak), the stronger on a tie. */
function nearestOption(field: FrameworkField | undefined, current: unknown, allowed: (code: string) => boolean): string | null {
  const options = field?.options?.map((option) => option.code) ?? [];
  const candidates = options.filter(allowed);
  if (!candidates.length) return null;
  const at = typeof current === 'string' ? options.indexOf(current) : -1;
  if (at < 0) return candidates[0];
  return [...candidates].sort((a, b) => Math.abs(options.indexOf(a) - at) - Math.abs(options.indexOf(b) - at) || options.indexOf(a) - options.indexOf(b))[0];
}

const isBasket = (value: unknown): value is Basket => !!value && typeof value === 'object' && !Array.isArray(value);

/** A basket cut so its day-one size is at most `turns` of EBITDA (or `usd`), keeping its shape where it can. */
function cutBasket(basket: Basket | null, limitUsd: number | null, turns: number | null): Basket | null {
  const base: Basket = basket ?? { fixedUsd: null, growerPctEbitda: null, testType: null, leverageCondition: null, reclassificationAllowed: null };
  const growerPct = turns !== null ? Math.round(turns * 10000) / 100 : null;
  if (limitUsd === null && growerPct === null) return null;
  const fixed = limitUsd === null ? base.fixedUsd : base.fixedUsd === null ? null : Math.min(base.fixedUsd, Math.round(limitUsd));
  switch (base.testType) {
    case 'GROWER':
      return growerPct === null ? null : { ...base, growerPctEbitda: base.growerPctEbitda === null ? growerPct : Math.min(base.growerPctEbitda, growerPct) };
    case 'GREATER_OF':
    case 'LESSER_OF':
      return {
        ...base,
        fixedUsd: fixed,
        growerPctEbitda: base.growerPctEbitda === null || growerPct === null ? base.growerPctEbitda : Math.min(base.growerPctEbitda, growerPct),
      };
    case 'FIXED':
      return limitUsd === null ? null : { ...base, fixedUsd: fixed };
    default:
      // Unlimited, ratio-only or unsized: a fixed basket of the limit.
      return limitUsd === null
        ? { ...base, fixedUsd: null, growerPctEbitda: growerPct, testType: 'GROWER' }
        : { ...base, fixedUsd: Math.round(limitUsd), growerPctEbitda: null, testType: 'FIXED' };
  }
}

function step(field: FrameworkField | undefined): number {
  return field && ['days', 'months', 'number', 'bps'].includes(field.type) ? 1 : 0.01;
}

/** The change that makes one test pass, or that makes it fail when `negate`. Null when no field value can. */
function solveTest(test: FieldTest, negate: boolean, ctx: ConditionContext): Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }> | null {
  const [code, ...path] = test.field.split('.');
  const field = ctx.catalog.get(code);
  const current = currentValue(ctx.fields, code);
  const op = negate
    ? ({ eq: 'ne', ne: 'eq', in: 'notIn', notIn: 'in', lt: 'gte', lte: 'gt', gt: 'lte', gte: 'lt', present: 'missing', missing: 'present', isTrue: 'isFalse', isFalse: 'isTrue' } as const)[test.op]
    : test.op;
  const set = (value: FieldValue) => [{ field: code, status: 'FOUND' as const, value }];

  if (test.measure) {
    if (op !== 'lte' && op !== 'lt') return null;
    const limit = typeof test.value === 'number' ? test.value - (op === 'lt' ? 0.01 : 0) : null;
    if (limit === null) return null;
    if (limit <= 0) return [{ field: code, status: 'ABSENT', value: null }];
    const basket = isBasket(current) ? current : null;
    const turns = test.measure === 'xEbitda' ? limit : ctx.ebitda ? limit / ctx.ebitda : null;
    const usd = test.measure === 'capacityUsd' ? limit : ctx.ebitda ? limit * ctx.ebitda : null;
    const cut = cutBasket(basket, usd, turns);
    if (!cut) return null;
    const { usd: after } = basketCapacity(cut, ctx.ebitda);
    return after === null ? null : set(cut);
  }

  if (path.length) {
    // A part of a basket.
    const basket: Basket = isBasket(current) ? { ...current } : { fixedUsd: null, growerPctEbitda: null, testType: null, leverageCondition: null, reclassificationAllowed: null };
    const key = path[0] as keyof Basket;
    const leaf = solveScalar(op, test.value, (basket as unknown as Record<string, unknown>)[key], undefined);
    if (leaf === undefined) return null;
    (basket as unknown as Record<string, unknown>)[key] = leaf;
    return set(basket);
  }

  if (op === 'missing') return [{ field: code, status: 'ABSENT', value: null }];
  if (op === 'present') return null;
  if (field?.type === 'enum') {
    if (op === 'eq') return set(test.value as string);
    if (op === 'ne') return pick(nearestOption(field, current, (option) => option !== test.value));
    if (op === 'in') return pick(nearestOption(field, current, (option) => (test.value as unknown[]).includes(option)));
    if (op === 'notIn') return pick(nearestOption(field, current, (option) => !(test.value as unknown[]).includes(option)));
    return null;
  }
  const leaf = solveScalar(op, test.value, current, field);
  return leaf === undefined ? null : set(leaf as FieldValue);

  function pick(option: string | null) {
    return option === null ? null : set(option);
  }
}

/** The value a scalar must take to pass a test. Undefined when none can. */
function solveScalar(op: string, wanted: unknown, current: unknown, field: FrameworkField | undefined): unknown {
  switch (op) {
    case 'eq': return wanted;
    case 'isTrue': return true;
    case 'isFalse': return false;
    case 'in': return Array.isArray(wanted) ? wanted[0] : undefined;
    case 'lte': return typeof wanted === 'number' ? (typeof current === 'number' && current <= wanted ? current : wanted) : undefined;
    case 'gte': return typeof wanted === 'number' ? (typeof current === 'number' && current >= wanted ? current : wanted) : undefined;
    case 'lt': return typeof wanted === 'number' ? wanted - step(field) : undefined;
    case 'gt': return typeof wanted === 'number' ? wanted + step(field) : undefined;
    default: return undefined;
  }
}

function apply(fields: FieldMap, changes: Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }>): FieldMap {
  const next = { ...fields };
  for (const change of changes) next[change.field] = proposed(change.field, change.status, change.value);
  return next;
}

/**
 * The fewest field changes that make a condition pass on these fields, or null when the rubric's
 * tests cannot be met by any field value. `all` takes every failing part in turn; `any` takes the
 * branch with the fewest changes.
 */
export function solveCondition(condition: Condition | undefined, ctx: ConditionContext): Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }> | null {
  if (!condition || evaluateCondition(condition, ctx).pass) return [];
  if ('all' in condition) {
    let fields = ctx.fields;
    const changes: Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }> = [];
    for (const part of condition.all) {
      const solved = solveCondition(part, { ...ctx, fields });
      if (solved === null) return null;
      changes.push(...solved);
      fields = apply(fields, solved);
    }
    return evaluateCondition(condition, { ...ctx, fields }).pass ? dedupe(changes) : null;
  }
  if ('any' in condition) {
    const options = condition.any.map((part) => solveCondition(part, ctx)).filter((solved): solved is NonNullable<typeof solved> => solved !== null);
    return options.sort((a, b) => a.length - b.length)[0] ?? null;
  }
  if ('not' in condition) {
    const inner = condition.not;
    if ('field' in inner) {
      const solved = solveTest(inner, true, ctx);
      return solved && !evaluateCondition(inner, { ...ctx, fields: apply(ctx.fields, solved) }).pass ? solved : null;
    }
    return null;
  }
  const solved = solveTest(condition, false, ctx);
  return solved && evaluateCondition(condition, { ...ctx, fields: apply(ctx.fields, solved) }).pass ? solved : null;
}

function dedupe<T extends { field: string }>(changes: T[]): T[] {
  const last = new Map<string, T>();
  for (const change of changes) last.set(change.field, change);
  return [...last.values()];
}

export interface Recommendation {
  criterion: string;
  criterionLabel: string;
  pillar: string;
  fromTier: Tier;
  toTier: Tier;
  toTierLabel: string;
  /** The tier reached is at least the house target. */
  reachesHouse: boolean;
  houseTier: Tier | null;
  changes: FieldChange[];
  scoreBefore: number;
  scoreAfter: number;
  scoreGain: number;
  rawGain: number;
  riskBefore: number;
  riskAfter: number;
  capsLifted: string[];
  /** The criterion was a Material drift and no longer is. */
  driftCleared: boolean;
  leakageBefore: number | null;
  leakageAfter: number | null;
}

export interface ImprovementPlan {
  scoreBefore: number;
  recommendations: Recommendation[];
  /** Every change that brings a criterion up to the house, made together. */
  toHouse: { changes: number; scoreAfter: number; riskAfter: number; capsLeft: string[] } | null;
  /** Criteria short of where they could be that no field change reaches. */
  unreachable: Array<{ criterion: string; label: string; toTier: Tier }>;
}

function describe(framework: Framework, fields: FieldMap, changes: Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }>): FieldChange[] {
  const catalog = catalogOf(framework);
  return changes.map((change) => {
    const field = catalog.get(change.field);
    const before = fields[change.field];
    const words = (status: string | undefined, value: FieldValue | undefined) =>
      !status ? 'Not read' : status === 'ABSENT' ? 'None in the agreement' : status === 'FOUND' && field ? valueWords(value ?? null, field) : status === 'NOT_ADDRESSED' ? 'Not addressed' : 'Unclear';
    return {
      field: change.field,
      label: field?.label ?? change.field,
      status: change.status,
      value: change.value,
      fromText: words(before?.status, before?.value),
      toText: words(change.status, change.value),
    };
  });
}

/**
 * Every way to lift a criterion to a better tier, each scored on the whole agreement, best first:
 * the most points after caps, then the most downside variance cleared.
 */
export function improvementPlan(input: { framework: Framework; playbook: Playbook; fields: FieldMap; ebitda: EbitdaReference; scorecard?: Scorecard }): ImprovementPlan {
  const { framework, playbook, fields, ebitda } = input;
  const before = input.scorecard ?? scoreDocument({ framework, playbook, fields, ebitda });
  const ctx: ConditionContext = { fields, catalog: catalogOf(framework), ebitda: ebitda.value };
  const recommendations: Recommendation[] = [];
  const unreachable: ImprovementPlan['unreachable'] = [];
  const toHouseChanges: Array<{ field: string; status: 'FOUND' | 'ABSENT'; value: FieldValue }> = [];

  for (const criterion of framework.definition.criteria) {
    const now = before.criteria.find((item) => item.code === criterion.code)!;
    for (const tier of criterion.tiers) {
      if (tierRank(tier.tier) <= tierRank(now.tier)) continue;
      // The last tier has no test: it is what is left, never a target.
      if (!tier.when) continue;
      const changes = solveCondition(tier.when, ctx);
      if (changes === null || changes.length === 0) {
        if (changes === null) unreachable.push({ criterion: criterion.code, label: criterion.label, toTier: tier.tier });
        continue;
      }
      const after = scoreDocument({ framework, playbook, fields: apply(fields, changes), ebitda });
      const reached = after.criteria.find((item) => item.code === criterion.code)!;
      if (tierRank(reached.tier) < tierRank(tier.tier)) continue;
      const houseTier = playbook.definition.targets[criterion.code] ?? null;
      const reachesHouse = houseTier !== null && tierRank(reached.tier) >= tierRank(houseTier);
      if (reachesHouse && tierRank(now.tier) < tierRank(houseTier) && !recommendations.some((item) => item.criterion === criterion.code && item.reachesHouse)) {
        toHouseChanges.push(...changes);
      }
      const liftedCaps = before.caps.filter((cap) => !after.caps.some((other) => other.code === cap.code)).map((cap) => cap.label);
      recommendations.push({
        criterion: criterion.code,
        criterionLabel: criterion.label,
        pillar: criterion.pillar,
        fromTier: now.tier,
        toTier: reached.tier,
        toTierLabel: reached.tierLabel,
        reachesHouse,
        houseTier,
        changes: describe(framework, fields, changes),
        scoreBefore: before.score,
        scoreAfter: after.score,
        scoreGain: Math.round((after.score - before.score) * 100) / 100,
        rawGain: Math.round((after.rawScore - before.rawScore) * 100) / 100,
        riskBefore: before.riskVariance,
        riskAfter: after.riskVariance,
        capsLifted: liftedCaps,
        driftCleared: now.materialDrift && !reached.materialDrift,
        leakageBefore: before.leakage.multiple,
        leakageAfter: after.leakage.multiple,
      });
    }
  }

  recommendations.sort((a, b) =>
    b.scoreGain - a.scoreGain
    || (b.riskBefore - b.riskAfter) - (a.riskBefore - a.riskAfter)
    || b.capsLifted.length - a.capsLifted.length
    || a.changes.length - b.changes.length);

  let toHouse: ImprovementPlan['toHouse'] = null;
  if (toHouseChanges.length) {
    const all = scoreDocument({ framework, playbook, fields: apply(fields, dedupe(toHouseChanges)), ebitda });
    toHouse = { changes: dedupe(toHouseChanges).length, scoreAfter: all.score, riskAfter: all.riskVariance, capsLeft: all.caps.filter((cap) => cap.binding).map((cap) => cap.label) };
  }
  return { scoreBefore: before.score, recommendations, toHouse, unreachable };
}

/** The tier a criterion would have if these fields were laid over the agreement's: how a precedent would read here. */
export function tierWith(framework: Framework, playbook: Playbook, fields: FieldMap, ebitda: EbitdaReference, criterion: string, overlay: Record<string, FieldValue>): Tier | null {
  const changes = Object.entries(overlay).map(([field, value]) => ({ field, status: 'FOUND' as const, value }));
  if (!changes.length) return null;
  const card = scoreDocument({ framework, playbook, fields: apply(fields, changes), ebitda });
  return card.criteria.find((item) => item.code === criterion)?.tier ?? null;
}
