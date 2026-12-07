/**
 * Fits what a page publishes to the assistant into a size budget without cutting it mid-way.
 * A blind cut keeps the first few items of a list and loses the rest, so the assistant answers
 * about step 3 of a 20-step run as if it were the last. Here every item of every list is kept as
 * long as possible: long text is shortened first, then nested detail is folded away from the
 * deepest level up, and only then are long lists cut, each with a note saying how many were left out.
 */

/** Text the assistant needs whole to read a tab right. */
const KEEP_WHOLE = new Set(['purpose', 'howToRead', 'label']);

type Step = { text?: number; depth?: number; list?: number };

function shrink(value: unknown, step: Step, depth: number, key: string | null): unknown {
  if (typeof value === 'string') {
    if (step.text && !KEEP_WHOLE.has(key || '') && value.length > step.text) return `${value.slice(0, step.text)}…`;
    return value;
  }
  if (value === null || typeof value !== 'object') return value;
  if (step.depth && depth >= step.depth) {
    return Array.isArray(value) ? `[${value.length} items left out for size]` : '[detail left out for size]';
  }
  if (Array.isArray(value)) {
    const kept = step.list && value.length > step.list ? value.slice(0, step.list) : value;
    const out = kept.map((item) => shrink(item, step, depth + 1, null));
    if (kept.length < value.length) out.push(`…${value.length - kept.length} more left out for size`);
    return out;
  }
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shrink(v, step, depth + 1, k)]));
}

const STEPS: Step[] = [
  { text: 600 },
  { text: 240 },
  { text: 240, depth: 10 },
  { text: 240, depth: 9 },
  { text: 120, depth: 9 },
  { text: 120, depth: 8 },
  { text: 80, depth: 8, list: 40 },
  { text: 80, depth: 7, list: 25 },
];

/**
 * The JSON of `value` within `max` characters, and whether anything was left out. Whatever is left out
 * is marked where it was, so the assistant knows the screen holds more than it was given.
 */
export function fitScreenJson(value: unknown, max: number): { json: string; trimmed: boolean } {
  const whole = JSON.stringify(value);
  if (whole.length <= max) return { json: whole, trimmed: false };
  for (const step of STEPS) {
    const json = JSON.stringify(shrink(value, step, 0, null));
    if (json.length <= max) return { json, trimmed: true };
  }
  const last = JSON.stringify(shrink(value, STEPS[STEPS.length - 1], 0, null));
  return { json: `${last.slice(0, max)}…[truncated]`, trimmed: true };
}
