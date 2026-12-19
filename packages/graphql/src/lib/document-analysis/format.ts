/**
 * A field's value in words, the same on the page, to the assistant and in a comparison.
 */
import { usdWords } from './conditions';
import type { Basket, ExtractedField, FieldValue, FrameworkField, ScheduleStep } from './types';

export const NUMERIC_TYPES = new Set(['number', 'usd', 'bps', 'pct', 'multiple', 'months', 'days']);

const trim = (value: number, places = 2) => String(Math.round(value * 10 ** places) / 10 ** places);

const TEST_WORDS: Record<string, string> = {
  GREATER_OF: 'Greater of', LESSER_OF: 'Lesser of', FIXED: 'Fixed', GROWER: 'Grower', RATIO: 'Ratio-based', UNLIMITED: 'Unlimited',
};

export function basketWords(basket: Basket): string {
  const parts: string[] = [];
  const fixed = typeof basket.fixedUsd === 'number' ? usdWords(basket.fixedUsd) : null;
  const grower = typeof basket.growerPctEbitda === 'number' ? `${trim(basket.growerPctEbitda)}% of EBITDA` : null;
  if (basket.testType === 'UNLIMITED') parts.push('Unlimited');
  else if (fixed && grower) parts.push(`${basket.testType === 'LESSER_OF' ? 'Lesser' : 'Greater'} of ${fixed} and ${grower}`);
  else if (fixed || grower) parts.push(`${basket.testType === 'RATIO' ? 'Ratio-based, plus ' : ''}${fixed ?? grower}`);
  else if (basket.testType) parts.push(TEST_WORDS[basket.testType] ?? basket.testType);
  if (typeof basket.leverageCondition === 'number') parts.push(`at or below ${trim(basket.leverageCondition)}x leverage`);
  if (basket.reclassificationAllowed === true) parts.push('reclassification allowed');
  if (basket.reclassificationAllowed === false) parts.push('no reclassification');
  return parts.join('; ') || 'Size not stated';
}

export function scheduleWords(steps: ScheduleStep[], field: FrameworkField): string {
  return steps.map((step) => `${step.period}: ${numberWords(step.value, field)}`).join(' → ');
}

function numberWords(value: number, field: FrameworkField): string {
  switch (field.type) {
    case 'usd': return usdWords(value);
    case 'bps': return `${trim(value, 0)} bps`;
    case 'pct': return `${trim(value)}%`;
    case 'multiple': return `${trim(value)}x`;
    case 'months': return `${trim(value, 1)} months`;
    case 'days': return `${trim(value, 0)} days`;
    default: return trim(value, 4);
  }
}

export function valueWords(value: FieldValue, field: FrameworkField): string {
  if (value === null || value === undefined) return 'Not stated';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return numberWords(value, field);
  if (typeof value === 'string') {
    if (field.type === 'enum') return field.options?.find((option) => option.code === value)?.label ?? value;
    return value;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'string')) {
      return (value as string[]).map((item) => field.options?.find((option) => option.code === item)?.label ?? item).join(', ') || 'None';
    }
    return scheduleWords(value as ScheduleStep[], field);
  }
  return basketWords(value as Basket);
}

export const STATUS_WORDS: Record<string, string> = {
  FOUND: 'Found',
  ABSENT: 'None in the agreement',
  NOT_ADDRESSED: 'Not addressed',
  UNCLEAR: 'Unclear',
};

/** What a reader sees for a field: its value, or why there is none. */
export function fieldWords(read: ExtractedField | undefined, field: FrameworkField): string {
  if (!read) return 'Not read';
  if (read.status === 'FOUND') return valueWords(read.value, field);
  return STATUS_WORDS[read.status] ?? read.status;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().map((key) => `${key}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Two readings say the same thing. Not found and not addressed are the same: the document gives nothing. */
export function sameReading(a: ExtractedField | undefined, b: ExtractedField | undefined): boolean {
  const said = (read: ExtractedField | undefined) => (read && (read.status === 'FOUND' || read.status === 'ABSENT') ? read : undefined);
  const left = said(a);
  const right = said(b);
  if (!left || !right) return !left && !right;
  return left.status === right.status && (left.status === 'ABSENT' || stable(left.value) === stable(right.value));
}
