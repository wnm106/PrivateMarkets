/**
 * Widgets a person designs for their home page, in words, with the assistant (docs/HOME_WIDGETS.md,
 * "Widgets you design"). Pure: no database, no network.
 *
 * A design is data, never code. It says what the widget shows (`display`), how it looks (`accent`,
 * `style`) and where its figures come from (`data`). The app draws every display itself, so each
 * value still answers right-click and a chart is drawn at the size shown.
 *
 * Data comes from one of four places:
 *   tapestrai  a data query (the engine dashboards use), read at the page's As Of and Known dates;
 *   connector  a read-only tool on one of the client's assistant connections (docs/ASSISTANT_CONNECTIONS.md);
 *   website    a public https page, feed or JSON address;
 *   note       text the person wrote.
 * A connector or website is read from outside Tapestrai, so a design that names one is saved only
 * with the person's say-so, recorded on the design (`allowedSources`), and read only while that
 * say-so still covers what the design names.
 */
import { validateDataQueries, type DataQuerySpec } from './data-query-engine';

export const WIDGET_DISPLAYS = ['number', 'list', 'bars', 'table', 'note', 'links'] as const;
export type WidgetDisplay = (typeof WIDGET_DISPLAYS)[number];

/** The house accents a design may use. The app maps each to its own colours, so a widget never strays from the theme. */
export const WIDGET_ACCENTS = ['blue', 'teal', 'green', 'amber', 'red', 'violet', 'slate'] as const;
export type WidgetAccent = (typeof WIDGET_ACCENTS)[number];

/** plain: accent on the heading edge. tinted: a soft accent wash behind the body. bold: a solid accent heading band. */
export const WIDGET_STYLES = ['plain', 'tinted', 'bold'] as const;
export type WidgetStyle = (typeof WIDGET_STYLES)[number];

export const WIDGET_FORMATS = ['money', 'number', 'percent', 'count', 'date', 'text'] as const;
export type WidgetFormat = (typeof WIDGET_FORMATS)[number];

export const MAX_WIDGET_ROWS = 25;
const MAX_SPEC_BYTES = 20_000;

export interface WidgetColumn {
  field: string;
  label: string;
  format?: WidgetFormat;
}

export interface TapestraiData {
  source: 'tapestrai';
  /** A DOMAIN data query. Home has no record open, so CONTEXT is refused. */
  query: DataQuerySpec;
  /** The field each row is named by (a groupBy field, entity_name, or "<alias>.entity_name"). */
  label?: string;
  /** The metric alias or field each row's figure is. */
  value?: string;
  /** Table only: the columns shown, in order. */
  columns?: WidgetColumn[];
  format?: WidgetFormat;
}

export interface ConnectorData {
  source: 'connector';
  /** The connection's server code, as Admin > Assistant connections lists it. */
  server: string;
  tool: string;
  args?: Record<string, unknown>;
  /** Where the rows are in the tool's structured answer, as a dotted path ("data.items"). Empty: the answer itself. */
  items?: string;
  label?: string;
  value?: string;
  columns?: WidgetColumn[];
  format?: WidgetFormat;
}

export interface WebsiteData {
  source: 'website';
  url: string;
  /** For JSON: the dotted path to the rows, or to the figure for a number. */
  items?: string;
  label?: string;
  value?: string;
  columns?: WidgetColumn[];
  format?: WidgetFormat;
}

export interface NoteData {
  source: 'note';
  text: string;
}

export type WidgetData = TapestraiData | ConnectorData | WebsiteData | NoteData;

export interface WidgetSpec {
  version: 1;
  title: string;
  subtitle?: string;
  display: WidgetDisplay;
  accent: WidgetAccent;
  style: WidgetStyle;
  /** How many rows a list, bars or table shows at most. */
  rows?: number;
  data: WidgetData;
}

/** A connector tool or website host a person allowed a design to read. */
export type OutsideSource = { kind: 'connector'; server: string; tool: string } | { kind: 'website'; host: string };

const PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const SERVER = /^[A-Z][A-Z0-9_]{1,39}$/;

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const out = value.replace(/\s+/g, ' ').trim();
  return out && out.length <= max ? out : null;
}

/** The address a website design may read: https, no user name or password, no port. Null when it is not one. */
export function websiteAddress(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!url.hostname.includes('.')) return null;
    return url;
  } catch {
    return null;
  }
}

function checkColumns(columns: unknown, problems: string[]): WidgetColumn[] | undefined {
  if (columns === undefined) return undefined;
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 8) {
    problems.push('columns must list one to eight columns');
    return undefined;
  }
  return columns.map((column: any, index) => {
    const field = typeof column?.field === 'string' ? column.field.trim() : '';
    const label = text(column?.label, 40) || field;
    if (!field || field.length > 80) problems.push(`columns[${index}] needs a field`);
    if (column?.format !== undefined && !WIDGET_FORMATS.includes(column.format)) problems.push(`columns[${index}].format must be one of ${WIDGET_FORMATS.join(', ')}`);
    return { field, label, ...(column?.format ? { format: column.format as WidgetFormat } : {}) };
  });
}

function checkPath(name: string, value: unknown, problems: string[]): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 120 || !PATH.test(value)) {
    problems.push(`${name} must be a dotted path such as data.items`);
    return undefined;
  }
  return value;
}

function checkFormat(value: unknown, problems: string[]): WidgetFormat | undefined {
  if (value === undefined || value === null) return undefined;
  if (!WIDGET_FORMATS.includes(value as WidgetFormat)) {
    problems.push(`format must be one of ${WIDGET_FORMATS.join(', ')}`);
    return undefined;
  }
  return value as WidgetFormat;
}

function checkData(raw: any, display: WidgetDisplay, problems: string[]): WidgetData | null {
  const source = raw?.source;
  if (source === 'note') {
    const body = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (!body || body.length > 2000) problems.push('A note needs text of up to 2,000 characters');
    if (display !== 'note') problems.push('A note is shown with display "note"');
    return { source: 'note', text: body };
  }
  if (display === 'note') problems.push('display "note" shows a note: set data.source to "note"');
  const format = checkFormat(raw?.format, problems);
  const columns = checkColumns(raw?.columns, problems);
  if (display === 'table' && !columns) problems.push('A table needs columns');
  if (source === 'tapestrai') {
    const query = raw.query && typeof raw.query === 'object' ? { ...raw.query, key: 'widget' } : null;
    if (!query) {
      problems.push('data.query is required: a data query, as get_data_query_spec describes');
      return null;
    }
    if (query.start !== 'DOMAIN') problems.push('Home has no record open: the query must start at DOMAIN');
    if (query.grid) delete query.grid;
    problems.push(...validateDataQueries([query]));
    const label = raw.label === undefined ? undefined : String(raw.label);
    const value = raw.value === undefined ? undefined : String(raw.value);
    if (label !== undefined && !FIELD.test(label)) problems.push('label must be a field name');
    if (value !== undefined && !FIELD.test(value)) problems.push('value must be a metric alias or a field');
    if (display === 'number') {
      if (!Array.isArray(query.metrics) || query.metrics.length === 0) problems.push('A number needs a query with metrics and no groupBy');
      if (Array.isArray(query.groupBy) && query.groupBy.length) problems.push('A number shows one figure: leave groupBy out');
    }
    if ((display === 'list' || display === 'bars') && !value) problems.push(`${display} needs value: the metric alias or field each row shows`);
    if (display === 'links') problems.push('links shows a website\'s headlines: use list or table for Tapestrai data');
    return { source: 'tapestrai', query: query as DataQuerySpec, ...(label ? { label } : {}), ...(value ? { value } : {}), ...(columns ? { columns } : {}), ...(format ? { format } : {}) };
  }
  if (source === 'connector') {
    const server = typeof raw.server === 'string' ? raw.server.trim().toUpperCase() : '';
    const tool = typeof raw.tool === 'string' ? raw.tool.trim() : '';
    if (!SERVER.test(server)) problems.push('server must be a connection\'s server code');
    if (!tool || tool.length > 120) problems.push('tool must be the name of one of the connection\'s tools');
    const args = raw.args === undefined ? {} : raw.args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) problems.push('args must be an object');
    if (display === 'links') problems.push('links shows a website\'s headlines');
    return {
      source: 'connector', server, tool, args: args as Record<string, unknown>,
      ...optional({ items: checkPath('items', raw.items, problems), label: checkPath('label', raw.label, problems), value: checkPath('value', raw.value, problems) }),
      ...(columns ? { columns } : {}), ...(format ? { format } : {}),
    };
  }
  if (source === 'website') {
    const url = websiteAddress(raw.url);
    if (!url) problems.push('url must be a public https address with no port, user name or password');
    if (display === 'number' && !raw.value) problems.push('A number from a website needs value: the dotted path to the figure in its JSON');
    return {
      source: 'website', url: url ? url.toString() : String(raw.url || ''),
      ...optional({ items: checkPath('items', raw.items, problems), label: checkPath('label', raw.label, problems), value: checkPath('value', raw.value, problems) }),
      ...(columns ? { columns } : {}), ...(format ? { format } : {}),
    };
  }
  problems.push('data.source must be tapestrai, connector, website or note');
  return null;
}

function optional<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/**
 * Checks a design and returns it reduced to the keys kept, or every problem found. Codes in a
 * query are not checked here: the preview runs the query and reports what the data says.
 */
export function checkWidgetSpec(raw: unknown): { spec: WidgetSpec | null; problems: string[] } {
  const problems: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { spec: null, problems: ['The design must be an object'] };
  const input = raw as Record<string, any>;
  if (JSON.stringify(input).length > MAX_SPEC_BYTES) return { spec: null, problems: ['The design is too large'] };
  const title = text(input.title, 60);
  if (!title) problems.push('title is required, up to 60 characters');
  const subtitle = input.subtitle === undefined || input.subtitle === null || input.subtitle === '' ? undefined : text(input.subtitle, 120);
  if (subtitle === null) problems.push('subtitle is up to 120 characters');
  const display = WIDGET_DISPLAYS.includes(input.display) ? (input.display as WidgetDisplay) : null;
  if (!display) problems.push(`display must be one of ${WIDGET_DISPLAYS.join(', ')}`);
  const accent = input.accent === undefined ? 'blue' : WIDGET_ACCENTS.includes(input.accent) ? (input.accent as WidgetAccent) : null;
  if (!accent) problems.push(`accent must be one of ${WIDGET_ACCENTS.join(', ')}`);
  const style = input.style === undefined ? 'plain' : WIDGET_STYLES.includes(input.style) ? (input.style as WidgetStyle) : null;
  if (!style) problems.push(`style must be one of ${WIDGET_STYLES.join(', ')}`);
  let rows: number | undefined;
  if (input.rows !== undefined && input.rows !== null) {
    rows = Number(input.rows);
    if (!Number.isInteger(rows) || rows < 1 || rows > MAX_WIDGET_ROWS) problems.push(`rows must be a whole number from 1 to ${MAX_WIDGET_ROWS}`);
  }
  const data = display ? checkData(input.data, display, problems) : null;
  if (problems.length || !title || !display || !accent || !style || !data) return { spec: null, problems };
  return {
    spec: { version: 1, title, ...(subtitle ? { subtitle } : {}), display, accent, style, ...(rows ? { rows } : {}), data },
    problems: [],
  };
}

/** The connector tool or website host a design reads from outside Tapestrai. Null for Tapestrai data and notes. */
export function outsideSourceOf(spec: WidgetSpec): OutsideSource | null {
  if (spec.data.source === 'connector') return { kind: 'connector', server: spec.data.server, tool: spec.data.tool };
  if (spec.data.source === 'website') {
    const url = websiteAddress(spec.data.url);
    return url ? { kind: 'website', host: url.hostname.toLowerCase() } : null;
  }
  return null;
}

export function sameSource(a: OutsideSource | null, b: OutsideSource | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'connector' && b.kind === 'connector') return a.server === b.server && a.tool === b.tool;
  if (a.kind === 'website' && b.kind === 'website') return a.host === b.host;
  return false;
}

/** Whether the say-so kept on a design still covers what it reads. */
export function sourceAllowed(spec: WidgetSpec, allowed: readonly OutsideSource[] | null | undefined): boolean {
  const needed = outsideSourceOf(spec);
  return !needed || (allowed || []).some((item) => sameSource(item, needed));
}

export function sourceLabel(source: OutsideSource): string {
  return source.kind === 'website' ? source.host : `${source.server} ${source.tool}`;
}

/** How many rows a design shows at a size, when it does not say. */
export function rowsFor(spec: WidgetSpec, size: 'S' | 'M' | 'L'): number {
  return spec.rows ?? (size === 'S' ? 5 : size === 'M' ? 8 : 15);
}

/** Reads a dotted path out of JSON ("data.items.0.price"). Undefined when any step is missing. */
export function atPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current: any = value;
  for (const step of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    current = Array.isArray(current) && /^\d+$/.test(step) ? current[Number(step)] : current[step];
  }
  return current;
}

/** One sentence on where a design's figures come from, for a person to read before allowing it. */
export function describeData(spec: WidgetSpec): string {
  const data = spec.data;
  if (data.source === 'note') return 'Text you wrote. It reads nothing.';
  if (data.source === 'website') return `Reads ${data.url} from the public web each time Home opens. It is outside Tapestrai and not as of your As Of date.`;
  if (data.source === 'connector') return `Calls ${data.tool} on the ${data.server} connection each time Home opens, with ${JSON.stringify(data.args || {})}. It is outside Tapestrai and not as of your As Of date.`;
  const query = data.query;
  const what = query.domainCode ? `${query.domainCode} records` : 'records of every type';
  const metrics = (query.metrics || []).map((metric) => `${metric.agg}${metric.field ? ` of ${metric.field}` : ''}`).join(', ');
  const groups = (query.groupBy || []).join(', ');
  const filters = (query.filters || []).map((filter) => `${filter.field} ${filter.op}${filter.value !== undefined ? ` ${JSON.stringify(filter.value)}` : ''}`).join(' and ');
  return `Tapestrai ${what}${filters ? ` where ${filters}` : ''}${metrics ? `: ${metrics}` : ''}${groups ? ` by ${groups}` : ''}, at your As Of and Known dates.`;
}

/** What the assistant is told about designing a widget. */
export const WIDGET_DESIGN_GUIDE = `
A home widget design is one JSON object. The app draws it; you never write HTML or CSS.

{
  "title": "NAV by fund",                 // the heading, up to 60 characters
  "subtitle": "Top funds by NAV",         // optional, up to 120 characters
  "display": "number" | "list" | "bars" | "table" | "note" | "links",
  "accent": ${WIDGET_ACCENTS.map((item) => `"${item}"`).join(' | ')},
  "style": "plain" | "tinted" | "bold",   // plain: accent edge on the heading. tinted: soft accent wash. bold: solid accent heading band
  "rows": 10,                             // optional, 1 to ${MAX_WIDGET_ROWS}; the default follows the widget's size (S 5, M 8, L 15)
  "data": { ... }                         // one of the four below
}

data, Tapestrai's own records (read at the person's As Of and Known dates, as they can see them):
  { "source": "tapestrai", "query": <a data query with "start": "DOMAIN">, "label": "<field naming each row>", "value": "<metric alias or field>", "format": "money" | "number" | "percent" | "count" | "date" | "text", "columns": [{ "field", "label", "format" }] }
  number: metrics and no groupBy; value is the metric alias. list and bars: groupBy one field (or rows with select) and orderBy the value desc; label is the groupBy field. table: columns name the fields shown.
data, one of the client's assistant connections (a read-only tool; the person must allow it):
  { "source": "connector", "server": "<SERVER_CODE>", "tool": "<tool name>", "args": { ... }, "items": "<dotted path to the rows in its structured answer>", "label": "<path in a row>", "value": "<path in a row, or to the figure>" }
data, a public website (the person must allow it):
  { "source": "website", "url": "https://...", "items": "<dotted path, for JSON>", "label": "...", "value": "..." }
  An HTML page or RSS/Atom feed gives its headlines: use display "links" (or "list"). A JSON address gives fields by dotted path.
data, a note: { "source": "note", "text": "..." } with display "note".

Find codes with get_model_map or get_template_metadata; never invent them. Try every design with preview_home_widget and fix what it reports before you save it. To change a widget, read it with list_home_widgets, change only what the person asked, and save it under its id.
`.trim();
