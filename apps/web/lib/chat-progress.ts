/**
 * What the assistant is doing while it works, streamed to the chat panel as it happens.
 *
 * The chat route sends one JSON event per line when the panel asks for a stream: the
 * model's thought summary as it is written, each tool step as it starts and ends, and
 * the reply itself last. The panel folds them into steps with `applyProgress` and shows
 * one line per step, like a terminal agent's working lines.
 *
 * Client and server both import this file, so it holds no server code.
 */

export type ToolStepState = 'running' | 'done' | 'error' | 'held';

export type ChatProgressEvent =
  /** More of the model's thought summary. `round` is the model call it belongs to. */
  | { type: 'thinking'; round: number; delta: string }
  /** A tool step starting or ending. `id` pairs the two. */
  | { type: 'tool'; id: number; label: string; state: ToolStepState }
  /** The reply: what the route returns when it does not stream. Always the last event. */
  | { type: 'result'; status: number; body: Record<string, any> };

export type ChatProgressStep =
  | { kind: 'thought'; round: number; text: string }
  | { kind: 'tool'; id: number; label: string; state: ToolStepState };

/** Folds one event into the steps shown so far. Returns a new array. */
export function applyProgress(steps: readonly ChatProgressStep[], event: ChatProgressEvent): ChatProgressStep[] {
  if (event.type === 'thinking') {
    if (!event.delta) return steps.slice();
    const last = steps[steps.length - 1];
    // A thought continues until a tool runs or the next model call starts.
    if (last?.kind === 'thought' && last.round === event.round) {
      return [...steps.slice(0, -1), { ...last, text: last.text + event.delta }];
    }
    return [...steps, { kind: 'thought', round: event.round, text: event.delta }];
  }
  if (event.type === 'tool') {
    const index = steps.findIndex((step) => step.kind === 'tool' && step.id === event.id);
    if (index < 0) return [...steps, { kind: 'tool', id: event.id, label: event.label, state: event.state }];
    const next = steps.slice();
    next[index] = { kind: 'tool', id: event.id, label: event.label, state: event.state };
    return next;
  }
  return steps.slice();
}

const HEADING = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*$/;
const MAX_LINE = 160;

/** Shortens a line at a word, so a long first sentence still reads as one line. */
function shorten(text: string, max = MAX_LINE): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[,;:.\s]+$/, '')}…`;
}

/**
 * The headline lines of a thought summary. Gemini titles each part of its summary in
 * bold, and those titles are the lines. A summary with no titles (Claude's) is read by
 * its first sentence.
 */
export function thoughtLines(text: string): string[] {
  const headings = text.split('\n').map((line) => HEADING.exec(line)?.[1]?.trim() ?? '').filter(Boolean);
  if (headings.length) return headings.map((line) => shorten(line));
  const plain = text.replace(/[*_`#>]/g, '').trim();
  if (!plain) return [];
  const sentence = /^(.+?[.!?])(?:\s|$)/s.exec(plain)?.[1] ?? plain.split('\n')[0];
  return [shorten(sentence)];
}

/** The last paragraph of a thought, shown under the live step as it is written. */
export function thoughtTail(text: string): string {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph && !HEADING.test(paragraph));
  const last = paragraphs[paragraphs.length - 1] ?? '';
  return last.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
}

const VERBS: Array<[RegExp, string]> = [
  [/^get_/, 'Reading'],
  [/^read_/, 'Reading'],
  [/^list_/, 'Listing'],
  [/^search_/, 'Searching'],
  [/^find_/, 'Finding'],
  [/^query_/, 'Querying'],
  [/^preview_/, 'Previewing'],
  [/^analyze_/, 'Analyzing'],
  [/^compare_/, 'Comparing'],
  [/^validate_/, 'Checking'],
  [/^parse_/, 'Reading'],
  [/^start_/, 'Starting'],
  [/^run_/, 'Running'],
];

/** Arguments that name what a call is about, in the order they are tried. */
const DETAIL_ARGS = ['query', 'search', 'name', 'entityName', 'label', 'topic', 'question', 'surface', 'code', 'entityCode', 'attributeCode', 'path'];

/**
 * The line a tool step shows: the tool's name as a verb and object, and what it is
 * about when an argument names it. "search_entities" with { query: "Brightwater" }
 * reads "Searching entities · Brightwater".
 */
export function toolStepLabel(name: string, args?: Record<string, unknown> | null): string {
  const tool = String(name || 'tool');
  const verb = VERBS.find(([pattern]) => pattern.test(tool));
  const object = (verb ? tool.replace(verb[0], '') : tool).replace(/[_-]+/g, ' ').trim();
  const head = verb ? `${verb[1]} ${object}`.trim() : `Running ${object}`;
  const detail = detailOf(args);
  return detail ? `${head} · ${detail}` : head;
}

/** The domain a structured query or call reads, in words: DEAL_TRANCHE reads "deal tranche". */
function domainWords(value: unknown): string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value) ? value.toLowerCase().replace(/_+/g, ' ') : '';
}

/**
 * What a call is about, from the first argument that names it. A query written as JSON
 * is never shown as JSON: it reads as the domain it starts from, or not at all.
 */
function detailOf(args: Record<string, unknown> | null | undefined): string {
  for (const key of DETAIL_ARGS) {
    const value = args?.[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    const text = value.trim();
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        const spec = JSON.parse(text);
        const domain = domainWords(spec?.domainCode);
        if (domain) return domain;
      } catch {
        // Not JSON after all; it is still not a readable detail.
      }
      continue;
    }
    return shorten(text, 80);
  }
  return domainWords(args?.domainCode);
}

/** Splits streamed text into whole lines, keeping the unfinished end for the next chunk. */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.map((line) => line.trim()).filter(Boolean), rest };
}
