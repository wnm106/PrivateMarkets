import { isCalculationSource } from './receipt-freshness';

/**
 * True when the value on the record comes from a source other than the calculation, so the formula under
 * it is not being used. A record with no value has no winner, and the calculation is shown as it is.
 */
export function isCalculationUnused(shownValue: string | null | undefined, sourceCode: string | null | undefined): boolean {
  if (!shownValue || shownValue === '—' || !sourceCode) return false;
  return !isCalculationSource(sourceCode);
}

function nameList(names: string[]): string {
  if (names.length < 3) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why the record does not use the formula. formulaValue is the formatted result, blank when there is none. */
export function unusedCalculationReason({
  components,
  formulaValue,
  sourceCode,
  sourceName,
}: {
  components: Array<{ attributeName: string; value: string | null }>;
  formulaValue: string;
  sourceCode: string;
  sourceName: string;
}): string {
  if (!formulaValue) {
    const blank = (value: string | null) => value == null || value === '';
    // An input read from many records is only named when none of them has a value.
    const stored = new Set(components.filter((component) => !blank(component.value)).map((component) => component.attributeName));
    const missing = [...new Set(components.map((component) => component.attributeName))].filter((name) => !stored.has(name));
    if (!missing.length) return 'The formula has no result for this date.';
    return `${nameList(missing)} ${missing.length === 1 ? 'has' : 'have'} no stored value, so the formula has no result.`;
  }
  const why = sourceCode.toUpperCase() === 'MANUAL'
    ? 'A manual entry overrides the calculation.'
    : `The record takes its value from ${sourceName}.`;
  return `${why} The formula works out to ${formulaValue}, which this record does not use.`;
}
