/**
 * The one interpreter of a framework's tests (GUARDRAILS rule 2): a criterion's
 * tiers, a hard cap. Every reader scores through evaluateCondition, so a test
 * means the same on the page, to the assistant and in a comparison.
 */
import type { Basket, Condition, FieldMap, FieldTest, FrameworkField } from './types';

export interface ConditionContext {
  fields: FieldMap;
  /** By code, for the words of a reason. */
  catalog: Map<string, FrameworkField>;
  /** The EBITDA a basket's grower share and its turns are worked out on. */
  ebitda: number | null;
}

export interface ConditionResult {
  pass: boolean;
  /** One line per test, in the order tested, saying what was read. */
  reasons: string[];
}

type Read = { state: 'found'; value: unknown } | { state: 'absent' } | { state: 'unknown' };

const isBasket = (value: unknown): value is Basket =>
  !!value && typeof value === 'object' && !Array.isArray(value) && ('fixedUsd' in value || 'growerPctEbitda' in value || 'testType' in value);

/** What a basket lets the borrower use on day one, in dollars. Infinity when it is unlimited; null when it turns on a ratio alone. */
export function basketCapacity(basket: Basket | null | undefined, ebitda: number | null): { usd: number | null; how: string } {
  if (!basket) return { usd: 0, how: 'No such basket.' };
  const fixed = typeof basket.fixedUsd === 'number' ? basket.fixedUsd : null;
  const grower = typeof basket.growerPctEbitda === 'number' && ebitda !== null ? (basket.growerPctEbitda / 100) * ebitda : null;
  const growerWords = typeof basket.growerPctEbitda === 'number'
    ? `${basket.growerPctEbitda}% of EBITDA${ebitda === null ? ' (no EBITDA to apply it to)' : ` = ${usdWords(grower)}`}`
    : null;
  const test = basket.testType ?? (fixed !== null && basket.growerPctEbitda != null ? 'GREATER_OF' : fixed !== null ? 'FIXED' : basket.growerPctEbitda != null ? 'GROWER' : null);
  switch (test) {
    case 'UNLIMITED':
      return { usd: Number.POSITIVE_INFINITY, how: 'Unlimited.' };
    case 'RATIO':
      return fixed !== null
        ? { usd: fixed, how: `Ratio-based, with a fixed amount of ${usdWords(fixed)} usable whatever the ratio.` }
        : { usd: null, how: 'Ratio-based only: its day-one size turns on headroom under the ratio, which the agreement does not fix.' };
    case 'FIXED':
      return { usd: fixed, how: `Fixed at ${usdWords(fixed)}.` };
    case 'GROWER':
      return { usd: grower, how: growerWords ? `Grower: ${growerWords}.` : 'Grower with no share stated.' };
    case 'LESSER_OF': {
      const parts = [fixed, grower].filter((part): part is number => part !== null);
      return { usd: parts.length ? Math.min(...parts) : null, how: `The lesser of ${usdWords(fixed)} and ${growerWords ?? 'no grower'}.` };
    }
    case 'GREATER_OF': {
      const parts = [fixed, grower].filter((part): part is number => part !== null);
      return { usd: parts.length ? Math.max(...parts) : null, how: `The greater of ${usdWords(fixed)} and ${growerWords ?? 'no grower'}.` };
    }
    default:
      return { usd: null, how: 'The basket\'s size is not stated.' };
  }
}

export function usdWords(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'no amount';
  if (!Number.isFinite(value)) return 'unlimited';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}bn`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}m`;
  if (abs >= 1e3) return `$${Math.round(value / 1e3)}k`;
  return `$${Math.round(value)}`;
}

function readField(ctx: ConditionContext, path: string): Read {
  const [code, ...rest] = path.split('.');
  const field = ctx.fields[code];
  if (!field) return { state: 'unknown' };
  if (field.status === 'ABSENT') return { state: 'absent' };
  if (field.status !== 'FOUND' || field.value === null || field.value === undefined) return { state: 'unknown' };
  let value: unknown = field.value;
  for (const key of rest) {
    if (!value || typeof value !== 'object') return { state: 'unknown' };
    value = (value as Record<string, unknown>)[key];
  }
  return value === null || value === undefined ? { state: 'unknown' } : { state: 'found', value };
}

function measured(ctx: ConditionContext, test: FieldTest): Read {
  const read = readField(ctx, test.field);
  if (!test.measure) return read;
  if (read.state === 'unknown') return read;
  // A basket the agreement does not have gives nothing.
  const basket = read.state === 'absent' ? null : isBasket(read.value) ? read.value : null;
  if (read.state === 'found' && !basket) return { state: 'unknown' };
  const { usd } = basketCapacity(basket, ctx.ebitda);
  if (usd === null) return { state: 'unknown' };
  if (test.measure === 'capacityUsd') return { state: 'found', value: usd };
  if (!Number.isFinite(usd)) return { state: 'found', value: Number.POSITIVE_INFINITY };
  if (usd === 0) return { state: 'found', value: 0 };
  // Turns of EBITDA. A pure grower is its share whatever the EBITDA.
  if (ctx.ebitda && ctx.ebitda > 0) return { state: 'found', value: usd / ctx.ebitda };
  if (basket && basket.fixedUsd == null && typeof basket.growerPctEbitda === 'number') return { state: 'found', value: basket.growerPctEbitda / 100 };
  return { state: 'unknown' };
}

const OP_WORDS: Record<FieldTest['op'], string> = {
  eq: 'is', ne: 'is not', in: 'is one of', notIn: 'is none of', lt: 'is below', lte: 'is at most', gt: 'is above', gte: 'is at least',
  present: 'is stated', missing: 'is not found', isTrue: 'is yes', isFalse: 'is no',
};

function subject(ctx: ConditionContext, test: FieldTest): string {
  const [code, ...rest] = test.field.split('.');
  const label = ctx.catalog.get(code)?.label ?? code;
  const part = rest.length ? ` ${rest.join(' ')}` : '';
  const measure = test.measure === 'xEbitda' ? ' (turns of EBITDA)' : test.measure === 'capacityUsd' ? ' (day-one $)' : '';
  return `${label}${part}${measure}`;
}

function optionLabel(ctx: ConditionContext, test: FieldTest, value: unknown): string {
  const field = ctx.catalog.get(test.field.split('.')[0]);
  const option = field?.options?.find((candidate) => candidate.code === value);
  if (option) return option.label;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'unlimited';
    return test.measure === 'xEbitda' ? `${round(value, 2)}x` : String(round(value, 4));
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

function testField(ctx: ConditionContext, test: FieldTest): ConditionResult {
  const read = measured(ctx, test);
  const wanted = Array.isArray(test.value) ? test.value.map((item) => optionLabel(ctx, test, item)).join(', ') : test.value === undefined ? '' : optionLabel(ctx, test, test.value);
  const found = read.state === 'found' ? optionLabel(ctx, test, read.value) : read.state === 'absent' ? 'no such provision' : 'not found';
  let pass = false;
  if (test.op === 'missing') pass = read.state !== 'found';
  else if (test.op === 'present') pass = read.state === 'found';
  else if (read.state === 'found') {
    const value = read.value;
    switch (test.op) {
      case 'eq': pass = value === test.value; break;
      case 'ne': pass = value !== test.value; break;
      case 'in': pass = Array.isArray(test.value) && (test.value as unknown[]).includes(value); break;
      case 'notIn': pass = Array.isArray(test.value) && !(test.value as unknown[]).includes(value); break;
      case 'isTrue': pass = value === true; break;
      case 'isFalse': pass = value === false; break;
      case 'lt': pass = typeof value === 'number' && typeof test.value === 'number' && value < test.value; break;
      case 'lte': pass = typeof value === 'number' && typeof test.value === 'number' && value <= test.value; break;
      case 'gt': pass = typeof value === 'number' && typeof test.value === 'number' && value > test.value; break;
      case 'gte': pass = typeof value === 'number' && typeof test.value === 'number' && value >= test.value; break;
      default: pass = false;
    }
  }
  const words = `${subject(ctx, test)} ${OP_WORDS[test.op]}${wanted ? ` ${wanted}` : ''}`;
  return { pass, reasons: [`${words}: ${pass ? 'yes' : 'no'} (${found})`] };
}

export function evaluateCondition(condition: Condition | undefined, ctx: ConditionContext): ConditionResult {
  if (!condition) return { pass: true, reasons: [] };
  if ('all' in condition) {
    const reasons: string[] = [];
    for (const part of condition.all) {
      const result = evaluateCondition(part, ctx);
      reasons.push(...result.reasons);
      // The first test that fails is why; the rest are not read.
      if (!result.pass) return { pass: false, reasons };
    }
    return { pass: true, reasons };
  }
  if ('any' in condition) {
    const reasons: string[] = [];
    for (const part of condition.any) {
      const result = evaluateCondition(part, ctx);
      reasons.push(...result.reasons);
      if (result.pass) return { pass: true, reasons };
    }
    return { pass: false, reasons };
  }
  if ('not' in condition) {
    const inner = evaluateCondition(condition.not, ctx);
    return { pass: !inner.pass, reasons: inner.reasons.map((reason) => `not: ${reason}`) };
  }
  return testField(ctx, condition);
}

/** Every field a condition reads. */
export function conditionFields(condition: Condition | undefined): string[] {
  if (!condition) return [];
  if ('all' in condition) return condition.all.flatMap(conditionFields);
  if ('any' in condition) return condition.any.flatMap(conditionFields);
  if ('not' in condition) return conditionFields(condition.not);
  return [condition.field.split('.')[0]];
}
