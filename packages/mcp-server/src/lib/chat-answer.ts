/**
 * Structured chat answers. A breakdown is a lead, headline figures, bars, and a
 * grid the panel renders — not a bullet for every row.
 */

export interface ChatKpi {
  label: string;
  value: string;
  detail?: string;
  /** The page the card opens: an app path or entity:DOMAIN/<id>. */
  href?: string;
}

export interface ChatMeterItem {
  label: string;
  value: number;
  detail?: string;
  /** A limit or target, in the same units as value. Drawn as a marker on the bar. */
  marker?: number;
}

export interface ChatMeters {
  title?: string;
  format: 'currency' | 'number' | 'percent';
  items: ChatMeterItem[];
}

export interface ChatChart {
  title?: string;
  chartType: 'bar' | 'line' | 'pie';
  labels: string[];
  series: Array<{ name: string; values: number[] }>;
}

export interface ChatTable {
  title?: string;
  columns: string[];
  rows: unknown[][];
  /** Outer dimension. Rows that share this value nest under one total. */
  groupBy?: string;
  /** How the model asked for the rows to be drawn. Left out, the screen decides from the rows. */
  layout?: ChatTableLayout;
}

/** A grid of rows and columns, or one card per row for a few items with sentences in them. */
export type ChatTableLayout = 'table' | 'cards';

export interface NestedTableGroup {
  label: string;
  total: number | null;
  rows: unknown[][];
}

export interface NestedTable {
  groupIndex: number;
  valueIndex: number;
  groups: NestedTableGroup[];
}

export interface ChatQuestion {
  /** The question the assistant is asking, displayed above the choices. */
  prompt: string;
  /**
   * The choices offered as clickable chips. 2–6 items.
   * Absent for free-text questions: the prompt is shown as a callout and
   * the user types their answer in the input.
   */
  choices?: string[];
  /**
   * More than one choice may be true. The screen shows checkboxes and a Send
   * button, and the picked labels go back as one message, joined by commas.
   */
  multiple?: boolean;
}

/**
 * A button under the answer. href opens a page or record; show asks the open page to
 * scroll to one of its rows, named by the key the page gave when the row was picked.
 */
export interface ChatAction {
  label: string;
  href?: string;
  show?: string;
}

export interface ChatAnswer {
  prose: string;
  lead: string;
  kpis: ChatKpi[];
  meters: ChatMeters[];
  chart: ChatChart | null;
  tables: ChatTable[];
  /** A structured question with clickable chip choices, shown below the response. */
  question: ChatQuestion | null;
  /**
   * Every question the reply asks, as cards the user answers together: question
   * first, then the entries of questions. At most MAX_QUESTIONS.
   */
  questions: ChatQuestion[];
  /** Up to three buttons: open the rule, show the row in the page's grid. */
  actions: ChatAction[];
  /** Up to three short questions the person may ask next, shown as chips. */
  followUps: string[];
}

const MAX_QUESTIONS = 4;
const MAX_ACTIONS = 3;
const MAX_FOLLOW_UPS = 3;

const CLOSED_FENCE = /```answer\s*([\s\S]*?)```/i;
const OPEN_FENCE = /```answer\s*([\s\S]*)$/i;
const MAX_KPIS = 4;
const MAX_METERS = 8;
const MAX_CHART = 8;
const MAX_ROWS = 200;
const MAX_COLS = 8;
/** A cell holds a sentence or two whole; a card shows it wrapped. */
const MAX_CELL = 600;

function text(value: unknown, max = 180): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim().slice(0, max);
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function cell(value: unknown): string | number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value.trim().slice(0, MAX_CELL);
  return null;
}

export type ChatTone = 'up' | 'down' | 'flat';

/** A status cell drawn as a pill: within limit, warning, breach, or neutral information. */
export type ChatStatus = 'ok' | 'warn' | 'stop' | 'info';

/**
 * A cell the model marked: a tone when the sign and the story do not agree, or
 * an href when the cell names a page, run, file or record the user can open.
 */
export interface TonedCell {
  text: string | number | null;
  tone?: ChatTone;
  href?: string;
  status?: ChatStatus;
}

export function isTonedCell(value: unknown): value is TonedCell {
  return !!value && typeof value === 'object' && !Array.isArray(value) && 'text' in value && ('tone' in value || 'href' in value || 'status' in value);
}

function statusName(value: unknown): ChatStatus | null {
  return value === 'ok' || value === 'warn' || value === 'stop' || value === 'info' ? value : null;
}

const STATUS_WORDS: Array<[RegExp, ChatStatus]> = [
  [/^(hard breach|breach(ed)?|above maximum|below minimum|fail(ed)?|exception|blocked|overdue|rejected|error|not met|default(ed)?)$/i, 'stop'],
  [/^(warning|soft breach|at risk|late|watch|pending|needs review|near limit)$/i, 'warn'],
  [/^(within limit|pass(ed)?|ok|met|resolved|done|complete(d)?|on track|approved|clean|matched)$/i, 'ok'],
  [/^(not scored|no data|no result|n\/a|not applied|disabled|draft|open)$/i, 'info'],
];

/**
 * The pill a cell is drawn as, or null for plain text. A status the model set wins;
 * otherwise a cell in a Status column, or one that reads as a known status word.
 */
export function statusFor(header: string, value: unknown): ChatStatus | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const marked = statusName((value as { status?: unknown }).status);
    if (marked) return marked;
  }
  const shown = isTonedCell(value) ? value.text : value;
  if (typeof shown !== 'string') return null;
  const word = shown.trim();
  if (!word || word.length > 24) return null;
  for (const [pattern, status] of STATUS_WORDS) if (pattern.test(word)) return status;
  return /^(status|state|outcome)$/i.test(header.trim()) ? 'info' : null;
}

/** An href the chat may open: an app path or entity:DOMAIN/<id>. Anything else is dropped. */
export function answerHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const href = value.trim();
  if (href.length > 500) return null;
  if (/^entity:[A-Za-z][A-Za-z0-9_]*[/:].+$/.test(href)) return href;
  if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) return href;
  return null;
}

/**
 * An href a table cell may open: what answerHref allows, and a public web page a
 * source is cited from. The chat route unlinks any web address the turn never read.
 */
export function cellHref(value: unknown): string | null {
  const inApp = answerHref(value);
  if (inApp) return inApp;
  if (typeof value !== 'string') return null;
  const href = value.trim();
  if (href.length > 500 || /[\s"'<>]/.test(href)) return null;
  return /^https?:\/\/[^/]+\.[^/]+/i.test(href) ? href : null;
}

/** The text a cell shows, whether it was written plain or marked. */
export function cellText(value: unknown): unknown {
  return isTonedCell(value) ? value.text : value;
}

/** Change, variance, and growth columns carry the direction of a move. */
export function columnCarriesTone(header: string): boolean {
  return /change|variance|\bvar\b|delta|growth|trend|diff/i.test(header);
}

function toneName(value: unknown): ChatTone | null {
  return value === 'up' || value === 'down' || value === 'flat' ? value : null;
}

function signedTone(value: string | number | null): ChatTone | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (value < 0) return 'down';
    if (value > 0) return 'up';
    return 'flat';
  }
  const shown = value.trim();
  if (/^\+/.test(shown)) return 'up';
  if (/^[−-]/.test(shown) || /^\(.*\)$/.test(shown)) return 'down';
  return null;
}

/**
 * Green, red, or neutral for one cell. An explicit tone wins. Otherwise a
 * signed figure, or any figure in a Change column, supplies the direction.
 */
export function toneFor(header: string, value: unknown): ChatTone | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const marked = toneName((value as { tone?: unknown }).tone);
    if (marked) return marked;
  }
  const shown = isTonedCell(value) ? value.text : value;
  const text = typeof shown === 'string' || typeof shown === 'number' ? shown : cell(shown);
  const signed = signedTone(text);
  if (typeof text === 'string' && /^[+\-−(]/.test(text.trim())) return signed;
  if (columnCarriesTone(header)) return signed;
  return null;
}

function storedCell(value: unknown): string | number | null | TonedCell {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const bag = value as { text?: unknown; value?: unknown; v?: unknown; tone?: unknown; href?: unknown; status?: unknown };
    const tone = toneName(bag.tone);
    const href = cellHref(bag.href);
    const status = statusName(bag.status);
    const inner = bag.text ?? bag.value ?? bag.v;
    const text = cell(inner);
    if (tone || (status && text != null) || (href && text != null)) {
      return { text, ...(tone ? { tone } : {}), ...(status && text != null ? { status } : {}), ...(href && text != null ? { href } : {}) };
    }
    return text;
  }
  // A markdown link in a cell survives the cut to 200 characters whole.
  if (typeof value === 'string' && /^\s*\[[^\]\n]+\]\([^)\s]+\)\s*$/.test(value)) return value.trim().slice(0, 700);
  return cell(value);
}

function kpis(value: unknown): ChatKpi[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_KPIS).flatMap((item) => {
    const label = text(item?.label, 40);
    const figure = text(item?.value, 40);
    if (!label || !figure) return [];
    const detail = text(item?.detail, 80);
    const href = answerHref(item?.href);
    return [{ label, value: figure, ...(detail ? { detail } : {}), ...(href ? { href } : {}) }];
  });
}

function meterGroup(value: unknown): ChatMeters | null {
  if (!value || typeof value !== 'object') return null;
  const format = (value as any).format === 'number' || (value as any).format === 'percent' ? (value as any).format : 'currency';
  const items = Array.isArray((value as any).items) ? (value as any).items : [];
  const parsed = items.slice(0, MAX_METERS).flatMap((item: any) => {
    const label = text(item?.label, 80);
    const amount = num(item?.value);
    if (!label || amount == null) return [];
    const detail = text(item?.detail, 80);
    const marker = num(item?.marker);
    return [{ label, value: amount, ...(detail ? { detail } : {}), ...(marker == null ? {} : { marker }) }];
  });
  if (!parsed.length) return null;
  const title = text((value as any).title, 80);
  return { ...(title ? { title } : {}), format, items: parsed };
}

function chart(value: unknown): ChatChart | null {
  if (!value || typeof value !== 'object') return null;
  const chartType = (value as any).chartType === 'line' || (value as any).chartType === 'pie' ? (value as any).chartType : 'bar';
  const labels = Array.isArray((value as any).labels) ? (value as any).labels.map((label: unknown) => text(label, 40)).filter(Boolean).slice(0, MAX_CHART) : [];
  const series = Array.isArray((value as any).series) ? (value as any).series.slice(0, 3).flatMap((item: any) => {
    const name = text(item?.name, 40) || 'Value';
    const values = Array.isArray(item?.values) ? item.values.map(num).map((n: number | null) => n ?? 0).slice(0, labels.length) : [];
    if (!values.length) return [];
    return [{ name, values }];
  }) : [];
  if (!labels.length || !series.length) return null;
  const title = text((value as any).title, 80);
  return { ...(title ? { title } : {}), chartType, labels, series };
}

function meterGroups(value: unknown): ChatMeters[] {
  if (Array.isArray(value)) return value.map(meterGroup).filter((group): group is ChatMeters => !!group);
  const one = meterGroup(value);
  return one ? [one] : [];
}

function oneTable(value: unknown): ChatTable | null {
  if (!value || typeof value !== 'object') return null;
  const columns: string[] = Array.isArray((value as any).columns)
    ? (value as any).columns.map((column: unknown) => text(column, 40)).filter((column: string) => column.length > 0).slice(0, MAX_COLS)
    : [];
  const rows = Array.isArray((value as any).rows) ? (value as any).rows.slice(0, MAX_ROWS).flatMap((row: unknown) => {
    if (!Array.isArray(row)) return [];
    return [columns.map((_column: string, index: number) => storedCell(row[index]))];
  }) : [];
  if (!columns.length || !rows.length) return null;
  const title = text((value as any).title, 80);
  const groupBy = text((value as any).groupBy, 40);
  const asked = (value as any).layout;
  const layout: ChatTableLayout | null = asked === 'cards' || asked === 'table' ? asked : null;
  return { ...(title ? { title } : {}), ...(groupBy ? { groupBy } : {}), ...(layout ? { layout } : {}), columns, rows };
}

/** A cell longer than this reads as a sentence, not a value. */
const PROSE_CHARS = 60;
/** More rows than this are compared down a column, so they stay a table. */
const MAX_CARD_ROWS = 8;

/** Whether a column names where a finding came from. */
export function isSourceColumn(header: string): boolean {
  return /\b(sources?|citations?|references?|cited)\b/i.test(header);
}

/**
 * How a table is drawn. A few rows whose cells are sentences read as one card per
 * row; figures, many rows and short cells stay a table. The model's own choice wins.
 */
export function tableLayout(table: ChatTable): ChatTableLayout {
  if (table.columns.length < 2 || table.groupBy) return 'table';
  if (table.layout) return table.layout;
  if (table.rows.length > MAX_CARD_ROWS) return 'table';
  let prose = 0;
  for (let index = 1; index < table.columns.length; index++) {
    const lengths = table.rows.map((row) => {
      const shown = cellText(row[index]);
      return typeof shown === 'string' ? shown.replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1').length : 0;
    });
    const longest = Math.max(0, ...lengths);
    const mean = lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, lengths.length);
    if (longest > PROSE_CHARS && mean > PROSE_CHARS / 2) prose += 1;
  }
  return prose >= 1 && prose * 2 >= table.columns.length - 1 - table.columns.slice(1).filter(isSourceColumn).length ? 'cards' : 'table';
}

function moneyColumn(columns: string[]): number {
  const named = columns.findIndex((column) => /exposure|market value|market_value|amount|nav/i.test(column) && !/share|percent|pct/i.test(column));
  if (named >= 0) return named;
  return columns.findIndex((column) => /value/i.test(column) && !/share|percent|pct/i.test(column));
}

/** Nests a crossed breakdown under its outer dimension, largest total first. */
export function nestTable(table: ChatTable): NestedTable | null {
  if (!table.groupBy) return null;
  const groupIndex = table.columns.findIndex((column) => column.toLowerCase() === table.groupBy!.toLowerCase());
  if (groupIndex < 0) return null;
  const valueIndex = moneyColumn(table.columns);
  const order: string[] = [];
  const buckets = new Map<string, unknown[][]>();
  for (const row of table.rows) {
    const label = String(cellText(row[groupIndex]) ?? 'Unassigned').trim() || 'Unassigned';
    const bucket = buckets.get(label);
    if (bucket) bucket.push(row);
    else {
      buckets.set(label, [row]);
      order.push(label);
    }
  }
  const groups = order.map((label) => {
    const rows = buckets.get(label) || [];
    const amounts = valueIndex < 0 ? [] : rows.map((row) => row[valueIndex]).filter((value): value is number => typeof value === 'number');
    const total = amounts.length ? amounts.reduce((sum, value) => sum + value, 0) : null;
    const sorted = [...rows].sort((a, b) => {
      const left = valueIndex < 0 || typeof a[valueIndex] !== 'number' ? 0 : a[valueIndex] as number;
      const right = valueIndex < 0 || typeof b[valueIndex] !== 'number' ? 0 : b[valueIndex] as number;
      return right - left;
    });
    return { label, total, rows: sorted };
  });
  groups.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
  return { groupIndex, valueIndex, groups };
}

function questionOf(value: unknown): ChatQuestion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prompt = text((value as any).prompt, 300);
  if (!prompt) return null;
  const raw = (value as any).choices;
  if (!Array.isArray(raw)) {
    // Free-text question: prompt only, no chips.
    return { prompt };
  }
  const multiple = (value as any).multiple === true || (value as any).multiSelect === true;
  // A pick-any list may run a little longer than a pick-one list.
  const limit = multiple ? 8 : 6;
  const labels = raw.map((item: unknown) => text(item, 80)).filter((item): item is string => item.length > 0);
  const choices = [...new Set(labels)].slice(0, limit);
  // Need at least 2 choices to show chips; fewer falls back to free-text prompt.
  if (choices.length < 2) return { prompt };
  return { prompt, choices, ...(multiple ? { multiple: true } : {}) };
}

function actionsOf(value: unknown): ChatAction[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_ACTIONS).flatMap((item) => {
    const label = text(item?.label, 40);
    if (!label) return [];
    const href = answerHref(item?.href);
    const show = text(item?.show, 200);
    if (!href && !show) return [];
    return [{ label, ...(href ? { href } : {}), ...(show && !href ? { show } : {}) }];
  });
}

function followUpsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const labels = value.map((item) => text(item, 120)).filter((item) => item.length > 0);
  return [...new Set(labels)].slice(0, MAX_FOLLOW_UPS);
}

/** question and questions together, in order, each prompt once. */
function questionsOf(parsed: any): ChatQuestion[] {
  const raw = [parsed.question, ...(Array.isArray(parsed.questions) ? parsed.questions : [])];
  const out: ChatQuestion[] = [];
  for (const item of raw) {
    const question = questionOf(item);
    if (!question || out.some((seen) => seen.prompt === question.prompt)) continue;
    out.push(question);
    if (out.length === MAX_QUESTIONS) break;
  }
  return out;
}

function tablesOf(parsed: any): ChatTable[] {
  const many = Array.isArray(parsed.tables) ? parsed.tables.map(oneTable).filter((item: ChatTable | null): item is ChatTable => !!item) : [];
  const single = oneTable(parsed.table);
  return single ? [single, ...many] : many;
}

function fmtMoney(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function shownValue(value: unknown): unknown {
  return isTonedCell(value) ? value.text : value;
}

function fmtCell(value: unknown, header: string): string {
  const shown = shownValue(value);
  if (shown == null || shown === '') return '';
  if (isTonedCell(value) && value.href && typeof shown !== 'number') return `[${String(shown).replace(/[|\]]/g, '/')}](${value.href})`;
  if (typeof shown !== 'number') return String(shown).replace(/\|/g, '/');
  if (/share|weight|percent|pct/i.test(header)) return `${(Math.abs(shown) <= 1 ? shown * 100 : shown).toFixed(1)}%`;
  if (/exposure|value|amount|nav|market/i.test(header)) return fmtMoney(shown);
  return shown.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function markdownTable(headers: string[], rows: unknown[][]): string {
  const head = `| ${headers.join(' | ')} |`;
  const rule = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${headers.map((header, index) => fmtCell(row[index], header)).join(' | ')} |`);
  return [head, rule, ...body].join('\n');
}

/**
 * Turns an answer block into markdown the chat already renders as tables.
 * The model emits a fenced block; the screen should never show that block.
 */
export function presentAnswer(source: string): string {
  const answer = parseChatAnswer(source);
  if (!answer || (!answer.kpis.length && !answer.meters.length && !answer.tables.length && !answer.chart && !answer.questions.length)) return source;
  const lines: string[] = [];
  if (answer.lead) lines.push(answer.lead, '');
  if (answer.kpis.length) {
    lines.push(markdownTable(['', ''], answer.kpis.map((kpi) => [kpi.label, `${kpi.value}${kpi.detail ? ` · ${kpi.detail}` : ''}`])), '');
  }
  for (const group of answer.meters) {
    if (group.title) lines.push(`**${group.title}**`, '');
    lines.push(markdownTable(
      ['', ''],
      group.items.map((item) => [item.label, `${fmtCell(item.value, group.format === 'currency' ? 'exposure' : group.format)}${item.detail ? ` · ${item.detail}` : ''}`]),
    ), '');
  }
  for (const table of answer.tables) {
    if (table.title) lines.push(`**${table.title}**`, '');
    const nested = nestTable(table);
    if (!nested) {
      lines.push(markdownTable(table.columns, table.rows), '');
      continue;
    }
    const detail = table.columns.map((name, index) => ({ name, index })).filter((column) => column.index !== nested.groupIndex);
    for (const group of nested.groups) {
      const total = group.total == null ? '' : ` — ${fmtMoney(group.total)}`;
      lines.push(`**${group.label}${total}**`, '');
      lines.push(markdownTable(
        detail.map((column) => column.name),
        group.rows.map((row) => detail.map((column) => {
          if (/share|weight|percent|pct/i.test(column.name) && group.total && typeof row[nested.valueIndex] === 'number') {
            return (row[nested.valueIndex] as number) / group.total;
          }
          return row[column.index];
        })),
      ), '');
    }
  }
  if (answer.chart) {
    const labels = answer.chart.labels.map((label, index) => `${label}: ${answer.chart!.series[0]?.values[index] ?? ''}`);
    lines.push(answer.chart.title || 'Chart', '', labels.join('\n'), '');
  }
  for (const question of answer.questions) {
    lines.push('', question.multiple && question.choices?.length ? `${question.prompt} (pick any)` : question.prompt);
    if (question.choices?.length) {
      lines.push('', question.choices.map((choice) => `- ${choice}`).join('\n'));
    }
  }
  if (answer.prose) lines.push(answer.prose);
  return lines.join('\n').trim();
}

/** Reads a JSON value, closing a block the model cut off mid-object. */
function parseJsonValue(raw: string): unknown | null {
  const body = raw.trim().replace(/```[\s]*$/, '').trim();
  try {
    return JSON.parse(body);
  } catch {
    const repaired = repairJson(body);
    if (!repaired) return null;
    try {
      return JSON.parse(repaired);
    } catch {
      return null;
    }
  }
}

/**
 * Drops a dangling key or an unclosed string, then closes the arrays and
 * objects that were still open. A finished lead and the complete cards survive.
 */
function repairJson(source: string): string | null {
  const start = source.indexOf('{');
  const list = source.indexOf('[');
  const openAt = start < 0 ? list : list < 0 ? start : Math.min(start, list);
  if (openAt < 0) return null;
  let text = source.slice(openAt);
  let inString = false;
  let escaped = false;
  let lastSafe = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        lastSafe = i + 1;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '}' || ch === ']' || ch === ',' || ch === ':') lastSafe = i + 1;
  }
  if (inString) text = text.slice(0, lastSafe);
  text = text.replace(/:\s*$/, '');
  text = text.replace(/,?\s*"[^"]*"\s*$/, '');
  text = text.replace(/,\s*$/, '');

  inString = false;
  escaped = false;
  const open: string[] = [];
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') open.push(ch);
    else if ((ch === '}' || ch === ']') && open.length) open.pop();
  }
  if (inString) return null;
  while (open.length) text += open.pop() === '{' ? '}' : ']';
  return text;
}

/** Pulls one answer block out of an assistant message. The prose is what remains. */
export function parseChatAnswer(source: string): ChatAnswer | null {
  const match = source.match(CLOSED_FENCE) || source.match(OPEN_FENCE);
  if (!match) return null;
  const parsed = parseJsonValue(match[1]);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const lead = text((parsed as any).lead, 2400);
  const parsedKpis = kpis((parsed as any).kpis);
  const parsedMeters = meterGroups((parsed as any).meters);
  const parsedChart = chart((parsed as any).chart);
  const parsedTables = tablesOf(parsed);
  const parsedQuestions = questionsOf(parsed);
  const parsedQuestion = parsedQuestions[0] ?? null;
  if (!lead && !parsedKpis.length && !parsedMeters.length && !parsedChart && !parsedTables.length && !parsedQuestion) return null;
  const fence = source.match(CLOSED_FENCE) ? CLOSED_FENCE : OPEN_FENCE;
  return {
    prose: source.replace(fence, '').trim(),
    lead,
    kpis: parsedKpis,
    meters: parsedMeters,
    chart: parsedChart,
    tables: parsedTables,
    question: parsedQuestion,
    questions: parsedQuestions,
    actions: actionsOf((parsed as any).actions),
    followUps: followUpsOf((parsed as any).followUps),
  };
}

export const CHAT_ANSWER_GUIDE = `
## How to present the answer
The answer block is the entire reply. Do not write a heading, paragraph, or bullet list after it. A single number is one or two sentences and does not need a block. kpis are the headline cards, already formatted. "By A and B" is one metric crossed by both dimensions, not a total for A plus a count for B. Exposure by fund and industry is one table with groupBy "Fund": each fund is a total, and the rows under it are that fund's industry exposures. Share of fund is the industry exposure divided by the fund total. A blank industry is Unclassified and still has an exposure. Do not add a second table that only counts positions by industry. meters, when used, rank the fund totals. A chart is a trend across time, or at most eight slices. When the question asks what each allocation or exposure is, every row carries that row's amount. Names and codes alone do not answer it. Show the booked amount and the proposed amount as separate columns or groups when both were returned.

Questions. When you need the user to choose one option before you can continue — a severity level, a scope, a yes/no decision — set "question" in the answer block instead of embedding a list of options in prose. The screen renders the question as a labelled group of clickable chips; clicking one sends that option as a user message. question.prompt is the question (one sentence). question.choices is 2–6 short labels (one to four words each). When more than one answer can be true at once, such as several readers, roles, funds or fields, set question.multiple to true: the screen shows checkboxes and a Send button, allows up to 8 choices, and the user's picks come back as one message with the labels joined by commas. Leave multiple out when only one answer can hold, such as a severity or a yes or no. Do not ask a question in the lead or in prose when you can express it as a "question" block.

Several questions. When you need more than one answer before you can continue, such as what the team decides and when they decide it, set "questions" to a list of up to 4 questions, each shaped like question. The screen shows each as a card the user answers, and one Send button returns every answer in one message, one line per question: "<prompt> <answer>". A question with choices shows chips (or checkboxes when multiple is true) and a box to type another answer; a question without choices shows a box to type in. Never write a question, or a list of options, in the lead: every question you ask goes in question or questions.

Status. A Status column, or any cell that is a status such as Within limit, Warning or Breach, is drawn as a colored pill. Write the status word as the page shows it. To set the color yourself, set the cell to { "text": "Warning", "status": "warn" }; status is "ok", "warn", "stop" or "info".

The selected row. When the page data has "selected", the person brought that row to the chat with Ask Assistant: "this", "it" and "this row" mean it. Answer about it first, and in a table set its row first.

Buttons and next questions. "actions" is up to 3 buttons under the answer, each { "label": "Open rule", "href": "/compliance/<code>" } to open a page or record, or { "label": "Show in grid", "show": "<key>" } to scroll the page to a row, where <key> is the key of the selected row or a key the page data gives. Use only an href or key the data gave you. "followUps" is up to 3 short questions the person is likely to ask next about what you just showed, each under ten words, written as they would ask it. Leave both out when nothing fits.

Visuals. Color the direction of a move. On a Change, variance, or growth column, write the signed figure ("+3.0%", "-$6.5M"). The screen paints an increase green and a decrease red. When a lower number is the good outcome, such as debt, leverage, or a cost, set the cell to { "text": "-4.4%", "tone": "up" } or "down" so the color follows the story rather than the sign. tone is "up", "down", or "flat".

Links. Every page, workflow, run, review, file or record the answer names is a link the user can click, when the data gave you its href (or its id and domain code). In a table, set that cell to { "text": "Confirm where each column goes", "href": "/workflows/runs/<id>" }, or for a record { "text": "Acme Fund III", "href": "entity:FUND/<id>" }. A kpi card that stands for one place takes "href" too. The lead may carry markdown links: [Acme Fund III](entity:FUND/<id>). Use only an href the data or the app guide gave you; never make one up.

Web sources. A fact from web_search names its source as a link to the page: in a table, the source cell is { "text": "KBRA Research, Nov 2026", "href": "<the url web_search returned for that source>" }; in the lead, a markdown link. The href is a url exactly as a tool result gave it. A web address no tool returned this conversation is removed before the answer is shown, so a source you cannot link is named plainly and described as unlinked; never write a url from memory, and never name a publisher as the source of a fact the search did not return from it.

Table or cards. A table is for figures, short values and many rows that are compared down a column. A few items (eight or fewer) that each carry sentences, such as a risk with what the market shows and where the company stands, are still written as a table, and the screen draws one card per row: the first column is the card's title, each other column a labelled paragraph, and a Source column is shown as the link under the paragraph before it. So put the Source column straight after the finding it supports, keep a cell to one or two sentences (600 characters at most), and keep headers short. Set "layout": "cards" or "layout": "table" on the table only to overrule the screen's choice.

A plot is a chart, not a second copy of the same points. When the user asks to plot, chart, graph, or show a metric over quarters or time, set chart. Use chartType "line" for a trend and "bar" for a few periods side by side. labels are the periods in order. Each series is one metric, with one value per label. At most eight points and three series. Do not repeat the plotted points as bullets or as another table.

\`\`\`answer
{
  "lead": "Total portfolio exposure is $15.65 billion across 6,203 positions as of October 29, 2026. No industry is recorded on the issuers, so that split is unclassified.",
  "kpis": [
    { "label": "Exposure", "value": "$15.65B", "detail": "6,203 positions" },
    { "label": "Funds", "value": "22", "detail": "65 positions with no fund" }
  ],
  "meters": {
    "title": "Exposure by fund",
    "format": "currency",
    "items": [{ "label": "Bench Fund 4", "value": 1164560000, "detail": "463 positions" }]
  },
  "tables": [{
    "title": "Exposure by fund and industry",
    "groupBy": "Fund",
    "columns": ["Fund", "Industry", "Exposure", "Share of fund"],
    "rows": [
      ["Bench Fund 4", "Software", 400000000, 0.343],
      ["Bench Fund 4", "Unclassified", 764561113, 0.657],
      ["Bench Fund 20", "Energy", 500000000, 0.482]
    ]
  }],
  "chart": {
    "title": "Revenue by quarter",
    "chartType": "line",
    "labels": ["Q1", "Q2", "Q3", "Q4"],
    "series": [{ "name": "Revenue", "values": [40.7, 43.1, 46.4, 51.5] }]
  }
}
\`\`\`

When asking a question with fixed choices (the reply format for a slot question):
\`\`\`answer
{
  "lead": "I have set the failing condition to SPREAD_BPS > 2000, which matches 0 of the 487 sampled securities.",
  "question": {
    "prompt": "How serious is a failure?",
    "choices": ["Critical", "High", "Medium", "Low"]
  }
}
\`\`\`

When you need two answers before you can go on:
\`\`\`answer
{
  "lead": "The team uses this to watch credit trends and to feed the risk rating review.",
  "questions": [
    { "prompt": "What decision does this support?", "choices": ["Review a company's risk rating", "Add it to the watch list", "Raise it with the deal team"], "multiple": true },
    { "prompt": "When do they make it?", "choices": ["Each quarter when statements arrive", "Before each risk rating review", "Monthly"] }
  ]
}
\`\`\`

When more than one answer can be true:
\`\`\`answer
{
  "lead": "The main reader scans for companies that are getting worse.",
  "question": {
    "prompt": "Who opens this, and in what role?",
    "choices": ["Portfolio manager", "Credit analyst", "Portfolio monitoring team", "Investment committee"],
    "multiple": true
  }
}
\`\`\`
`;
