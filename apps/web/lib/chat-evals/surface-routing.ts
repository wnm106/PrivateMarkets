/**
 * The surface routing eval: does the assistant answer a question about one record from that
 * record's surface (read_surface), and do the figures it quotes come from what the surface said?
 *
 * Pure: the runner (app/api/evals/surface-routing/route.ts) calls the real chat route and
 * re-reads the surfaces; this file only decides whether a case passed.
 */

export interface SurfaceRoutingCase {
  name: string;
  /** Asked from the home page, so the record is not on screen. */
  question: string;
  /** The record the question is about, by its exact name. The runner resolves its id. */
  recordName?: string;
  /** Whether the first data call should be read_surface (false for a question across many records). */
  expectSurface: boolean;
  /** The surface the record should be read on, as read_surface names it. */
  surfaceName?: string;
}

export interface ToolCall { name: string; args: Record<string, unknown> }

export interface CaseOutcome {
  name: string;
  passed: boolean;
  checks: Array<{ check: string; pass: boolean; detail: string }>;
  tools: string[];
  answer: string;
}

/** Calls that only find a record; anything else is a data call. */
const FINDERS = new Set(['search_entities', 'list_entities', 'get_entity_types', 'lookup_entity']);

/** At least this many figures in the answer must come from the surface, and this share of them. */
const MIN_GROUNDED = 3;
const MIN_GROUNDED_SHARE = 0.6;

/**
 * The figures an answer quotes, as numbers: "$1.80M" is 1,800,000, "4.21%" is 4.21,
 * "2.97x" is 2.97, "$19,000,000" is 19,000,000. Years and list numbers on their own are left out.
 */
export function figuresIn(text: string): number[] {
  const out: number[] = [];
  // Link targets carry record ids, and dates are not figures.
  const prose = text
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  const pattern = /(\$)?\(?(-?\d[\d,]*(?:\.\d+)?)\)?\s*(bn|[kmb](?![a-z])|%|x(?![a-z])|bps|pts)?/gi;
  for (const match of prose.matchAll(pattern)) {
    const [, dollar, raw, unit] = match;
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const plainInteger = !dollar && !unit && /^-?\d+$/.test(raw.replace(/,/g, ''));
    // A bare small integer (a count, a list number, a day) or a year says little about grounding.
    if (plainInteger && (Math.abs(value) < 100 || (value >= 1900 && value <= 2100))) continue;
    const scale = /^bn$/i.test(unit || '') || /^b$/i.test(unit || '') ? 1e9 : /^m$/i.test(unit || '') ? 1e6 : /^k$/i.test(unit || '') ? 1e3 : 1;
    out.push(value * scale);
  }
  return out;
}

/** Every number in a read_surface result, wherever it sits, including figures a surface publishes as text ("$310.7M"). */
export function figuresOf(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
  else if (typeof value === 'string') out.push(...figuresIn(value));
  else if (Array.isArray(value)) value.forEach((item) => figuresOf(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => figuresOf(item, out));
  return out;
}

/**
 * Whether an answer's figure is one the surface gave, allowing for rounding and for the
 * forms a figure is written in: a share as a percent (0.0421 as 4.21%), basis points, millions.
 */
export function grounded(figure: number, source: number[]): boolean {
  const forms = [figure, figure / 100, figure * 100, figure / 10000];
  return source.some((value) => forms.some((form) => {
    if (form === 0 || value === 0) return form === value;
    const tolerance = Math.max(Math.abs(value) * 0.01, Math.abs(value) < 10 ? 0.006 : 0);
    return Math.abs(form - value) <= tolerance;
  }));
}

export function checkCase(input: {
  testCase: SurfaceRoutingCase;
  answer: string;
  tools: ToolCall[];
  /** The record's id, resolved by the runner from recordName. */
  recordId: string | null;
  /** What read_surface returns for each call the model made, re-read by the runner. */
  surfaceReads: Array<{ surface?: string; found?: boolean; tabs?: unknown; note?: string }>;
}): CaseOutcome {
  const { testCase, answer, tools, recordId, surfaceReads } = input;
  const checks: CaseOutcome['checks'] = [];
  const firstData = tools.find((call) => !FINDERS.has(call.name));
  const surfaceCalls = tools.filter((call) => call.name === 'read_surface');

  checks.push({
    check: 'Answered',
    pass: Boolean(answer.trim()) && !/did not finish within the allotted steps/i.test(answer),
    detail: answer.trim() ? `${answer.length} characters` : 'no answer',
  });

  if (testCase.expectSurface) {
    checks.push({
      check: 'First data call is read_surface',
      pass: firstData?.name === 'read_surface',
      detail: firstData ? firstData.name : 'no data call',
    });
    checks.push({
      check: 'read_surface is for the record asked about',
      pass: Boolean(recordId) && surfaceCalls.some((call) => call.args.entityId === recordId),
      detail: recordId ? `${surfaceCalls.map((call) => String(call.args.entityId)).join(', ') || 'none'} (expected ${recordId})` : `record "${testCase.recordName}" not found`,
    });
    if (testCase.surfaceName) {
      const names = [...new Set(surfaceReads.map((read) => read.surface).filter(Boolean))];
      checks.push({
        check: `Read on the ${testCase.surfaceName}`,
        pass: names.includes(testCase.surfaceName),
        detail: names.join(', ') || 'no surface read',
      });
    }
    const source = surfaceReads.flatMap((read) => figuresOf(read.tabs));
    const quoted = figuresIn(answer);
    const matched = quoted.filter((figure) => grounded(figure, source));
    const share = quoted.length ? matched.length / quoted.length : 0;
    checks.push({
      check: 'Figures come from the surface',
      pass: matched.length >= MIN_GROUNDED && share >= MIN_GROUNDED_SHARE,
      detail: `${matched.length} of ${quoted.length} figures in the answer are in what the surface returned (${Math.round(share * 100)}%)`,
    });
  } else {
    checks.push({
      check: 'Does not read one record\'s surface',
      pass: surfaceCalls.length === 0,
      detail: surfaceCalls.length ? `${surfaceCalls.length} read_surface call(s)` : 'none',
    });
  }

  return {
    name: testCase.name,
    passed: checks.every((check) => check.pass),
    checks,
    tools: tools.map((call) => call.name),
    answer,
  };
}
