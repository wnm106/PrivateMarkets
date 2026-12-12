/**
 * Editing a report definition: what the Design tab does when a person drags a
 * block, drops a field or changes a property. Pure functions over the definition
 * (data, never code); each returns a new definition and never changes the one given.
 * Bands are addressed by JSON pointers (/body/3, /body/5/then/0), the same pointers
 * the layout tags every box with, so a box on the page selects its band.
 */
import { queryFields } from '../accounting/report-readers';
import type { DataQueryHop, DataQueryLookup, DataQuerySpec } from '../data-query-engine';
import { EXPRESSION_FUNCTIONS } from '../expression-library';
import { BUILT_INS, SLIDE_SIZES, type BandDef, type BlockDef, type ChartType, type FrameBlockDef, type FrameDef, type ReportDefinition, type SlideDef } from './definition';
import { atPointer, withPointer } from './interpret';

export type BandKind = BandDef['kind'];

/** What the palette offers, in order, with what each block is for. */
export const BLOCK_PALETTE: Array<{ kind: BandKind; chart?: ChartType; label: string; hint: string }> = [
  { kind: 'heading', label: 'Heading', hint: 'A title or section heading; can quote fields.' },
  { kind: 'paragraph', label: 'Text', hint: 'A paragraph with fields in it: "NAV rose to {{ NAV | usd_m }}".' },
  { kind: 'kpis', label: 'Figure cards', hint: 'A row of headline figures, each a formula.' },
  { kind: 'table', label: 'Table', hint: "A query's rows, with columns, groups, subtotals and a total." },
  { kind: 'lines', label: 'Statement', hint: 'Labelled figures in one column, with subtotal and total lines.' },
  { kind: 'chart', chart: 'column', label: 'Column chart', hint: 'Categories across, values up; grouped or stacked.' },
  { kind: 'chart', chart: 'bar', label: 'Bar chart', hint: 'Categories down, values across; grouped or stacked.' },
  { kind: 'chart', chart: 'line', label: 'Line chart', hint: 'Values over periods, one line per series.' },
  { kind: 'chart', chart: 'waterfall', label: 'Waterfall', hint: 'A bridge from a start to a total, step by step.' },
  { kind: 'check', label: 'Check', hint: 'A tie-out sentence: whether two figures agree.' },
  { kind: 'when', label: 'Only when…', hint: 'Show what is inside only when a test holds.' },
  { kind: 'repeat', label: 'For each row…', hint: 'Repeat what is inside once per row of a query.' },
  { kind: 'pagebreak', label: 'Page break', hint: 'Start a new page.' },
];

/** A workbook's palette: sheets, then the blocks a sheet can hold. */
export const WORKBOOK_PALETTE: Array<{ kind: BandKind; chart?: ChartType; label: string; hint: string }> = [
  { kind: 'sheet', label: 'Sheet', hint: 'A worksheet: its blocks go down it in order, with real Excel formulas for totals.' },
  ...BLOCK_PALETTE.filter((b) => ['heading', 'paragraph', 'kpis', 'table', 'lines', 'check', 'when'].includes(b.kind) || (b.kind === 'chart' && b.chart !== 'waterfall')).map((b) =>
    b.kind === 'chart' ? { ...b, hint: `${b.hint} Written as a native Excel chart.` } : b,
  ),
  { kind: 'repeat', label: 'For each row…', hint: 'Repeat the sheets inside once per row of a query: a sheet for every fund.' },
];

/** A deck's palette: slides, then the blocks a frame can hold. */
export const DECK_PALETTE: Array<{ kind: BandKind; chart?: ChartType; master?: SlideDef['master']; label: string; hint: string }> = [
  { kind: 'slide', master: 'content', label: 'Slide', hint: 'A slide with a title, the accent rule, a footer and a number.' },
  { kind: 'slide', master: 'title', label: 'Title slide', hint: 'An opening slide: the title large on the accent colour.' },
  { kind: 'slide', master: 'section', label: 'Section slide', hint: 'A divider between parts of the deck.' },
  ...BLOCK_PALETTE.filter((b) => b.kind !== 'pagebreak' && b.kind !== 'when' && b.kind !== 'repeat').map((b) => ({ ...b, hint: `${b.hint} Drop it on a slide to place it in a frame.` })),
  { kind: 'when', label: 'Only when…', hint: 'Show the slides inside only when a test holds.' },
  { kind: 'repeat', label: 'For each row…', hint: 'Repeat the slides inside once per row of a query: three slides for every deal.' },
];

// ---------------------------------------------------------------------------
// Pointers
// ---------------------------------------------------------------------------

/** "/body/3/then/0" -> { container: "/body/3/then", index: 0 }. */
export function splitPointer(pointer: string): { container: string; index: number } {
  const i = pointer.lastIndexOf('/');
  return { container: pointer.slice(0, i), index: Number(pointer.slice(i + 1)) };
}

/** The band containers inside a band: a when's then and otherwise, a repeat's body. */
export function containersOf(band: BandDef): Array<{ key: 'then' | 'otherwise' | 'body' | 'blocks'; label: string }> {
  if (band.kind === 'slide') return [];
  if (band.kind === 'sheet') return [{ key: 'blocks', label: 'On this sheet' }];
  if (band.kind === 'when') return [{ key: 'then', label: 'Shown when it holds' }, { key: 'otherwise', label: 'Otherwise' }];
  if (band.kind === 'repeat') return [{ key: 'body', label: 'For each row' }];
  return [];
}

const bandsAt = (def: ReportDefinition, container: string): BandDef[] => (atPointer(def, container) as BandDef[] | undefined) ?? [];

/** The band at a pointer, or undefined. */
export function bandAt(def: ReportDefinition, pointer: string): BandDef | undefined {
  const b = atPointer(def, pointer) as BandDef | undefined;
  return b && typeof b === 'object' && 'kind' in b ? b : undefined;
}

/** Is `inner` the band at `outer` or inside it? */
export const within = (inner: string, outer: string) => inner === outer || inner.startsWith(`${outer}/`);

export function insertBand(def: ReportDefinition, container: string, index: number, band: BandDef): ReportDefinition {
  const list = [...bandsAt(def, container)];
  list.splice(Math.max(0, Math.min(index, list.length)), 0, band);
  return withPointer(def, container, list);
}

export function removeBand(def: ReportDefinition, pointer: string): ReportDefinition {
  const { container, index } = splitPointer(pointer);
  const list = [...bandsAt(def, container)];
  list.splice(index, 1);
  return withPointer(def, container, list);
}

export function replaceBand(def: ReportDefinition, pointer: string, band: BandDef): ReportDefinition {
  return withPointer(def, pointer, band);
}

/** Move a band to a position in a container. Returns the new definition and the band's new pointer. */
export function moveBand(def: ReportDefinition, from: string, container: string, index: number): { def: ReportDefinition; pointer: string } {
  const band = bandAt(def, from);
  if (!band || within(container, from)) return { def, pointer: from };
  const src = splitPointer(from);
  // Removing the band shifts what follows it in the same container, and in any container under it.
  let target = index;
  if (src.container === container && src.index < index) target--;
  let targetContainer = container;
  const prefix = `${src.container}/`;
  if (container.startsWith(prefix)) {
    const rest = container.slice(prefix.length).split('/');
    const at = Number(rest[0]);
    if (at > src.index) targetContainer = `${src.container}/${at - 1}${rest.length > 1 ? `/${rest.slice(1).join('/')}` : ''}`;
  }
  const removed = removeBand(def, from);
  const len = bandsAt(removed, targetContainer).length;
  const at = Math.max(0, Math.min(target, len));
  return { def: insertBand(removed, targetContainer, at, band), pointer: `${targetContainer}/${at}` };
}

export function duplicateBand(def: ReportDefinition, pointer: string): { def: ReportDefinition; pointer: string } {
  const band = bandAt(def, pointer);
  if (!band) return { def, pointer };
  const { container, index } = splitPointer(pointer);
  return { def: insertBand(def, container, index + 1, JSON.parse(JSON.stringify(band))), pointer: `${container}/${index + 1}` };
}

// ---------------------------------------------------------------------------
// The outline the tree draws
// ---------------------------------------------------------------------------

export interface OutlineNode {
  pointer: string;
  kind: BandKind;
  label: string;
  depth: number;
  /** A frame on a slide, rather than a band. */
  frame?: boolean;
  /** For when and repeat: the containers inside it, each with its pointer. */
  containers: Array<{ pointer: string; label: string; count: number }>;
}

const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const stripFields = (s: string) => s.replace(/\{\{\s*([^}|]+?)\s*(\|[^}]*)?\}\}/g, '[$1]');

/** A band's name in the tree. */
export function bandLabel(b: BandDef): string {
  switch (b.kind) {
    case 'heading':
      return clip(stripFields(b.text)) || 'Heading';
    case 'paragraph':
      return clip(stripFields(b.text)) || 'Text';
    case 'kpis':
      return `Cards: ${clip(b.items.map((i) => i.label).join(', '), 40) || 'none'}`;
    case 'table':
      return clip(stripFields(b.caption)) || 'Table';
    case 'bars':
      return clip(stripFields(b.caption)) || 'Bars';
    case 'chart':
      return clip(stripFields(b.caption)) || 'Chart';
    case 'lines':
      return clip(stripFields(b.caption)) || 'Statement';
    case 'check':
      return `Check: ${b.key}`;
    case 'pagebreak':
      return 'Page break';
    case 'when':
      return `Only when ${clip(b.test, 36)}`;
    case 'repeat':
      return `For each row of ${b.over}`;
    case 'slide':
      return clip(stripFields(b.title)) || 'Slide';
    case 'sheet':
      return clip(stripFields(b.name)) || 'Sheet';
  }
  return 'Block';
}

export const KIND_LABEL: Record<BandKind, string> = {
  heading: 'Heading',
  paragraph: 'Text',
  kpis: 'Figure cards',
  table: 'Table',
  bars: 'Bars',
  chart: 'Chart',
  lines: 'Statement',
  check: 'Check',
  pagebreak: 'Page break',
  when: 'Only when',
  repeat: 'For each row',
  slide: 'Slide',
  sheet: 'Sheet',
};

export function outline(def: ReportDefinition): OutlineNode[] {
  const out: OutlineNode[] = [];
  const walk = (bands: BandDef[], path: string, depth: number) =>
    bands.forEach((b, i) => {
      const pointer = `${path}/${i}`;
      const containers = containersOf(b).map((c) => ({ pointer: `${pointer}/${c.key}`, label: c.label, count: ((b as any)[c.key] as BandDef[] | undefined)?.length ?? 0 }));
      out.push({ pointer, kind: b.kind, label: bandLabel(b), depth, containers });
      if (b.kind === 'slide')
        b.frames.forEach((f, j) => out.push({ pointer: `${pointer}/frames/${j}`, kind: f.block.kind, label: f.name ?? bandLabel(f.block), depth: depth + 1, containers: [], frame: true }));
      for (const c of containersOf(b)) walk(((b as any)[c.key] as BandDef[] | undefined) ?? [], `${pointer}/${c.key}`, depth + 1);
    });
  walk(def.body ?? [], '/body', 0);
  return out;
}

// ---------------------------------------------------------------------------
// New blocks
// ---------------------------------------------------------------------------

/** A query that returns many rows (not the subject itself), for a new table or chart to read. */
function rowQuery(def: ReportDefinition): DataQuerySpec | undefined {
  return def.queries.find((q) => !q.per && (q.path?.length ?? 0) > 0 && q.limit !== 1) ?? def.queries.find((q) => !q.per);
}

/** A query's name in words: its label, or its key (capitalAccounts reads "Capital accounts"). */
export function queryLabel(q: { key: string; label?: string }): string {
  if (q.label) return q.label;
  const s = q.key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A field of a query in words: inv.entity_name reads "Investor", COMMITMENT_AMOUNT "Commitment amount". */
function fieldWords(q: DataQuerySpec | undefined, field: string): string {
  const dot = field.indexOf('.');
  const alias = dot > 0 ? field.slice(0, dot) : null;
  const code = dot > 0 ? field.slice(dot + 1) : field;
  const lookup = alias ? q?.lookups?.find((l) => l.alias === alias)?.label ?? alias : null;
  const words = code === 'entity_name' ? 'name' : code.replace(/_/g, ' ').toLowerCase();
  if (lookup) return code === 'entity_name' ? lookup.toLowerCase() : `${lookup.toLowerCase()} ${words}`;
  return words;
}

const firstSelect = (q: DataQuerySpec | undefined, numeric = false) => {
  const fields = queryFields(q).filter((f) => !f.endsWith('entity_id'));
  return numeric ? fields.find((f) => /AMOUNT|VALUE|NAV|COST|BALANCE|COMMITMENT|PAID|TOTAL/.test(f)) : fields.find((f) => /name/i.test(f)) ?? fields[0];
};

/** A new band of a kind, filled with something that lays out against this definition's queries. */
export function newBand(kind: BandKind, def: ReportDefinition, chart: ChartType = 'column'): BandDef {
  const q = rowQuery(def);
  const label = firstSelect(q) ?? 'entity_name';
  const amount = firstSelect(q, true);
  switch (kind) {
    case 'heading':
      return { kind: 'heading', text: 'New section', level: 2 };
    case 'paragraph':
      return { kind: 'paragraph', text: 'Write here. Drag a field from Fields to quote a figure, such as {{ SUBJECT_NAME }}.' };
    case 'kpis':
      return { kind: 'kpis', items: [{ label: 'As of', value: 'AS_OF', format: 'date' }] };
    case 'table':
      return {
        kind: 'table',
        caption: q ? queryLabel(q) : 'New table',
        from: q?.key ?? '',
        columns: [
          { header: 'Name', width: 220, value: label },
          ...(amount ? [{ header: 'Amount', width: 110, align: 'right' as const, value: amount, format: 'usd_m', total: `SUM(${amount})` }] : []),
        ],
        ...(amount ? { total: { label: 'Total' } } : {}),
        empty: 'Nothing to show at this date.',
      };
    case 'chart':
      if (chart === 'waterfall')
        return {
          kind: 'chart',
          type: 'waterfall',
          caption: 'Bridge',
          steps: [
            { label: 'Start', value: '0', kind: 'start' },
            { label: 'Change', value: '0' },
            { label: 'End', value: '0', kind: 'total' },
          ],
          axisFormat: 'usd_m',
        };
      return {
        kind: 'chart',
        type: chart,
        caption: chart === 'line' ? 'Over time' : `${q ? queryLabel(q) : 'Rows'} by ${fieldWords(q, label)}`,
        from: q?.key ?? '',
        category: label,
        series: [amount ? { label: 'Amount', value: `SUM(${amount})`, format: 'usd_m' } : { label: 'Count', value: `COUNT(${label})`, format: 'int' }],
        ...(chart === 'line' ? {} : { top: 10 }),
      };
    case 'lines':
      return { kind: 'lines', caption: 'Statement', columnHeader: 'Amount', lines: [{ label: 'Line', value: '0', format: 'usd_m' }], empty: 'No statement is on file.' };
    case 'check':
      return { kind: 'check', key: def.checks?.[0]?.key ?? '' };
    case 'when':
      return { kind: 'when', test: q ? `COUNT(${q.key}) > 0` : '1', then: [] };
    case 'repeat':
      return { kind: 'repeat', over: q?.key ?? '', body: [{ kind: 'heading', text: `{{ ${label} }}`, level: 2 }] };
    case 'bars':
      return { kind: 'bars', caption: 'Bars', from: q?.key ?? '', group: label, value: amount ? `SUM(${amount})` : `COUNT(${label})` };
    case 'pagebreak':
      return { kind: 'pagebreak' };
    case 'slide':
      return { kind: 'slide', title: 'New slide', master: 'content', frames: [] };
    case 'sheet':
      return { kind: 'sheet', name: 'New sheet', blocks: [{ kind: 'heading', text: '{{ SUBJECT_NAME }}', level: 1 }] };
  }
  return { kind: 'pagebreak' };
}

// ---------------------------------------------------------------------------
// Decks: slides and frames
// ---------------------------------------------------------------------------

/** Below a content slide's title and rule, above its footer. */
export const SLIDE_CONTENT = { top: 84, left: 40, right: 40, bottom: 40 };

/** A new frame's size for a block, before the designer moves or sizes it. */
function frameSize(kind: BandKind, def: ReportDefinition): { w: number; h: number } {
  const cw = def.page.width - SLIDE_CONTENT.left - SLIDE_CONTENT.right;
  switch (kind) {
    case 'heading':
      return { w: Math.min(cw, 600), h: 32 };
    case 'paragraph':
    case 'check':
      return { w: Math.min(cw, 420), h: 120 };
    case 'kpis':
      return { w: cw, h: 76 };
    default:
      return { w: Math.min(cw, 430), h: 300 };
  }
}

/** A new frame holding a new block, centred on a point when one is given, kept on the slide. */
export function newFrame(kind: BandKind, def: ReportDefinition, at?: { x: number; y: number }, chart: ChartType = 'column'): FrameDef {
  const { w, h } = frameSize(kind, def);
  const x = at ? at.x - w / 2 : SLIDE_CONTENT.left;
  const y = at ? at.y - 12 : SLIDE_CONTENT.top;
  const block = (kind === 'slide' || kind === 'when' || kind === 'repeat' || kind === 'pagebreak' ? newBand('paragraph', def) : newBand(kind, def, chart)) as FrameBlockDef;
  return { ...snapFrame({ x, y, w, h }, def.page.width, def.page.height), block };
}

/** Snap a frame to a 4-point grid and keep it on the slide. */
export function snapFrame(f: { x: number; y: number; w: number; h: number }, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const g = (n: number) => Math.round(n / 4) * 4;
  const w = Math.max(24, Math.min(W, g(f.w)));
  const h = Math.max(16, Math.min(H, g(f.h)));
  return { x: Math.max(0, Math.min(W - w, g(f.x))), y: Math.max(0, Math.min(H - h, g(f.y))), w, h };
}

/** Put a frame on a slide (last, so it draws on top). Returns the definition and the frame's pointer. */
export function addFrame(def: ReportDefinition, slide: string, frame: FrameDef): { def: ReportDefinition; pointer: string } {
  const s = bandAt(def, slide);
  if (!s || s.kind !== 'slide') return { def, pointer: slide };
  const frames = [...s.frames, frame];
  return { def: withPointer(def, `${slide}/frames`, frames), pointer: `${slide}/frames/${frames.length - 1}` };
}

/** The slide a pointer is on or in: /body/2/frames/1 is on /body/2. */
export function slideOf(def: ReportDefinition, pointer: string): string | null {
  const m = /^(.*)\/frames\/\d+(\/.*)?$/.exec(pointer);
  const p = m ? m[1] : pointer;
  return bandAt(def, p)?.kind === 'slide' ? p : null;
}

/** Is this a frame's pointer: /body/2/frames/1. */
export const isFramePointer = (pointer: string) => /\/frames\/\d+$/.test(pointer);

/** A blank deck: a title slide and one content slide. */
export function blankDeck(code: string, name: string, domainCode: string): ReportDefinition {
  const { width, height } = SLIDE_SIZES.WIDE;
  return {
    code,
    name,
    domainCode,
    canvas: 'deck',
    page: { width, height, margin: { ...SLIDE_CONTENT } },
    footer: { left: `${name} · {{ SUBJECT_NAME }} · Confidential · As of {{ AS_OF | date }}` },
    queries: [{ key: 'subject', label: 'The record', start: 'CONTEXT', includeAnchor: true, path: [], select: ['entity_code', 'entity_name'] }],
    body: [
      { kind: 'slide', master: 'title', title: '{{ SUBJECT_NAME }}', subtitle: `${name} · {{ AS_OF | date }}`, frames: [] },
      { kind: 'slide', master: 'content', title: 'Summary', frames: [{ x: 40, y: 84, w: 880, h: 120, block: { kind: 'paragraph', text: 'Drag blocks from Insert onto the slide, and fields from Fields into them.' } }] },
    ],
  };
}

/** A blank workbook: one sheet with a title and a table of the record's fields. */
export function blankWorkbook(code: string, name: string, domainCode: string): ReportDefinition {
  return {
    code,
    name,
    domainCode,
    canvas: 'workbook',
    // A workbook stays live by default: record figures as =TAP, read at the As Of on its Live settings sheet.
    tap: true,
    theme: { family: 'Carlito' },
    page: { width: 792, height: 612, margin: { top: 36, right: 36, bottom: 36, left: 36 } },
    footer: { left: `${name} · {{ SUBJECT_NAME }} · As of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}` },
    queries: [{ key: 'subject', label: 'The record', start: 'CONTEXT', includeAnchor: true, path: [], select: ['entity_code', 'entity_name'] }],
    body: [
      {
        kind: 'sheet',
        name: 'Summary',
        blocks: [
          { kind: 'heading', text: '{{ SUBJECT_NAME }}', level: 1 },
          { kind: 'paragraph', text: 'As of {{ AS_OF | date }}. Drag blocks from Insert onto this sheet, and fields from Fields into them.', tone: 'muted' },
        ],
      },
    ],
  };
}

/** A blank document: a title and a paragraph. */
export function blankDocument(code: string, name: string, domainCode: string): ReportDefinition {
  return {
    code,
    name,
    domainCode,
    canvas: 'document',
    page: { width: 612, height: 792, margin: { top: 72, right: 54, bottom: 60, left: 54 } },
    header: { left: name, right: '{{ SUBJECT_NAME }} · As of {{ AS_OF | date }}' },
    queries: [{ key: 'subject', label: 'The record', start: 'CONTEXT', includeAnchor: true, path: [], select: ['entity_code', 'entity_name'] }],
    body: [
      { kind: 'heading', text: '{{ SUBJECT_NAME }}', level: 1 },
      { kind: 'paragraph', text: 'Drag blocks from Insert onto the page, and fields from Fields into them.' },
    ],
  };
}

/** A bars block as the equivalent chart, so the chart builder can edit it. */
export function barsToChart(b: Extract<BlockDef, { kind: 'bars' }>): BandDef {
  return {
    kind: 'chart',
    type: 'bar',
    caption: b.caption,
    from: b.from,
    where: b.where,
    category: b.group,
    categoryFormat: b.groupFormat,
    blank: b.blank,
    series: [{ label: 'Value', value: b.value, format: b.format }],
    top: b.top,
    empty: b.empty,
  };
}

// ---------------------------------------------------------------------------
// Fields: what a formula can name, and adding a field from the entity tree
// ---------------------------------------------------------------------------

export interface FieldChoice {
  /** What the formula says: statement.NAV_BS_NET_ASSETS, inv.entity_name, NET_ASSETS, AS_OF. */
  ref: string;
  /** The query it is a field of, if any. */
  query?: string;
  /** The field within the query: NAV, inv.entity_name. */
  field?: string;
  label: string;
  group: string;
  kind: 'field' | 'name' | 'parameter' | 'builtin';
}

/** Everything a formula in this definition can name, grouped as the Fields list shows it. */
export function fieldChoices(def: ReportDefinition, attributeNames: Record<string, string> = {}): FieldChoice[] {
  const out: FieldChoice[] = [];
  for (const q of def.queries) {
    for (const field of queryFields(q)) {
      if (field.endsWith('entity_id')) continue;
      const code = field.includes('.') ? field.slice(field.indexOf('.') + 1) : field;
      const alias = field.includes('.') ? field.slice(0, field.indexOf('.')) : null;
      const lookup = alias ? q.lookups?.find((l) => l.alias === alias) : undefined;
      const name = code === 'entity_name' ? 'Name' : code === 'entity_code' ? 'Code' : attributeNames[code] ?? code;
      out.push({ ref: `${q.key}.${field}`, query: q.key, field, label: lookup ? `${lookup.label ?? alias}: ${name}` : name, group: queryLabel(q), kind: 'field' });
    }
  }
  for (const n of def.names ?? []) out.push({ ref: n.name, label: n.label ?? n.name, group: 'Named formulas', kind: 'name' });
  for (const p of def.parameters ?? []) out.push({ ref: p.name, label: p.label ?? p.name, group: 'Parameters', kind: 'parameter' });
  const builtin: Record<(typeof BUILT_INS)[number], string> = { AS_OF: 'As of date', KNOWN_AT: 'Known at', SUBJECT_NAME: "Record's name", SUBJECT_CODE: "Record's code", SUBJECT_ID: "Record's id" };
  for (const b of BUILT_INS) out.push({ ref: b, label: builtin[b], group: 'The run', kind: 'builtin' });
  return out;
}

/**
 * How a formula names a field where it is used. Inside a table, chart or repeat over
 * the field's own query a row's field is named bare (MARKET_VALUE); anywhere else the
 * query's first row is read (statement.NAV), or, for an amount in a query of many rows,
 * its total (SUM(positions.MARKET_VALUE)).
 */
export function fieldFormula(choice: FieldChoice, rowsOf: string | undefined, opts: { total?: boolean } = {}): string {
  if (!choice.query || !choice.field) return choice.ref;
  if (rowsOf && choice.query === rowsOf) return opts.total ? `SUM(${choice.field})` : choice.field;
  return opts.total ? `SUM(${choice.ref})` : choice.ref;
}

/** A field dropped into text: {{ formula | format }}. */
export const textField = (formula: string, format?: string) => `{{ ${formula}${format ? ` | ${format}` : ''} }}`;

const AMOUNT_FIELD = /AMOUNT|VALUE|NAV|COST|BALANCE|COMMITMENT|PAID|TOTAL|SIZE|PRINCIPAL|FAIR/;

/** Whether a query returns many rows (a path from the subject and no limit of one), not one record. */
export const manyRows = (def: ReportDefinition, query: string | undefined) => {
  const q = query ? def.queries.find((x) => x.key === query) : undefined;
  return !!q && (q.path?.length ?? 0) > 0 && q.limit !== 1 && !q.includeAnchor;
};

/** A figure card from a field: an amount in a query of many rows is its total; anything else reads as it is. */
export function cardFor(def: ReportDefinition, choice: FieldChoice, rowsOf: string | undefined): { label: string; value: string; format?: string } {
  const amount = AMOUNT_FIELD.test(choice.field ?? choice.ref);
  const total = amount && choice.query !== rowsOf && manyRows(def, choice.query);
  return { label: choice.label.replace(/^.*: /, ''), value: fieldFormula(choice, rowsOf, { total }), ...(amount ? { format: 'usd_m' } : {}) };
}

/** One step along the entity tree from the subject, as the Fields tree offers it. */
export interface TreeHop {
  direction: 'UP' | 'DOWN';
  relationshipCode: string;
  domainCode: string;
  label: string;
}

const sameHop = (a: { direction: string; relationshipCode?: string }, b: { direction: string; relationshipCode?: string }) => a.direction === b.direction && a.relationshipCode === b.relationshipCode;

const camel = (code: string) => code.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
function freshKey(base: string, taken: Set<string>): string {
  let k = base;
  for (let i = 2; taken.has(k); i++) k = `${base}${i}`;
  return k;
}

/**
 * Add a field reached from the subject along `hops` (none: the subject itself) to the
 * definition's queries. The first hop is the query's path (its rows); later hops are
 * lookups from each row (a position's security, then its issuer). An existing query
 * with the same path is reused; a new one is added otherwise. Returns the definition
 * and the field as a choice, ready to drop.
 */
export function addTreeField(
  def: ReportDefinition,
  subjectDomain: string,
  hops: TreeHop[],
  attribute: { code: string; label: string },
): { def: ReportDefinition; choice: FieldChoice } {
  const queries = [...def.queries];
  const keys = new Set([...queries.map((q) => q.key), ...(def.names ?? []).map((n) => n.name)]);
  const [first, ...rest] = hops;
  let qi = first
    ? queries.findIndex((q) => !q.per && q.path?.length === 1 && sameHop(q.path[0], first) && !q.includeAnchor)
    : queries.findIndex((q) => !q.per && (q.path?.length ?? 0) === 0 && q.start === 'CONTEXT');
  if (qi < 0) {
    const key = freshKey(first ? `${camel(first.domainCode)}s` : camel(subjectDomain), keys);
    const path: DataQueryHop[] = first ? [{ direction: first.direction, relationshipCode: first.relationshipCode, domainCode: first.domainCode } as DataQueryHop] : [];
    queries.push({ key, label: first ? first.label : 'The record', start: 'CONTEXT', ...(first ? {} : { includeAnchor: true }), path, select: first ? ['entity_id', 'entity_name'] : ['entity_code', 'entity_name'] });
    qi = queries.length - 1;
  }
  const q: DataQuerySpec = { ...queries[qi], select: [...(queries[qi].select ?? [])], lookups: [...(queries[qi].lookups ?? [])] };
  let alias: string | null = null;
  let from: string | undefined;
  for (const hop of rest) {
    let l = q.lookups!.find((x) => sameHop(x, hop) && (x.from ?? undefined) === from);
    if (!l) {
      const taken = new Set(q.lookups!.map((x) => x.alias));
      const base = hop.domainCode.toLowerCase().replace(/[^a-z]/g, '').slice(0, 3) || 'rel';
      l = { alias: freshKey(base, taken), direction: hop.direction, relationshipCode: hop.relationshipCode, domainCode: hop.domainCode, label: hop.label, ...(from ? { from } : {}) } as DataQueryLookup;
      q.lookups!.push(l);
      // The related record's id, so its values open the right record's sources.
      if (!q.select!.includes(`${l.alias}.entity_id`)) q.select!.push(`${l.alias}.entity_id`);
    }
    alias = l.alias;
    from = l.alias;
  }
  if (!q.lookups!.length) delete q.lookups;
  const field = alias ? `${alias}.${attribute.code}` : attribute.code;
  if (!q.select!.includes(field)) q.select!.push(field);
  queries[qi] = q;
  const lookupLabel = alias ? q.lookups?.find((l) => l.alias === alias)?.label : undefined;
  return {
    def: { ...def, queries },
    choice: { ref: `${q.key}.${field}`, query: q.key, field, label: lookupLabel ? `${lookupLabel}: ${attribute.label}` : attribute.label, group: queryLabel(q), kind: 'field' },
  };
}

// ---------------------------------------------------------------------------
// Functions the expression builder offers
// ---------------------------------------------------------------------------

export interface FunctionChoice {
  code: string;
  signature: string;
  description: string;
  group: 'Totals over rows' | 'Logic' | 'Numbers and text' | 'Dates';
  /** What to insert: the call with its first argument's place empty. */
  insert: string;
}

const REPORT_FUNCTIONS: FunctionChoice[] = [
  { code: 'SUM', signature: 'SUM(query.FIELD)', description: "Total of a field over a query's rows, or over the rows in scope inside a table.", group: 'Totals over rows', insert: 'SUM()' },
  { code: 'AVG', signature: 'AVG(query.FIELD)', description: 'Average of a field over the rows.', group: 'Totals over rows', insert: 'AVG()' },
  { code: 'WAVG', signature: 'WAVG(query.FIELD, query.WEIGHT)', description: 'Weighted average: each value counts as much as its weight.', group: 'Totals over rows', insert: 'WAVG(, )' },
  { code: 'COUNT', signature: 'COUNT(query)', description: 'How many rows; COUNT(query.FIELD) counts rows where the field has a value.', group: 'Totals over rows', insert: 'COUNT()' },
  { code: 'MIN', signature: 'MIN(query.FIELD)', description: 'Smallest value over the rows (earliest date).', group: 'Totals over rows', insert: 'MIN()' },
  { code: 'MAX', signature: 'MAX(query.FIELD)', description: 'Largest value over the rows (latest date).', group: 'Totals over rows', insert: 'MAX()' },
  { code: 'IF', signature: 'IF(test, then, otherwise)', description: 'One value when the test holds, another when it does not.', group: 'Logic', insert: 'IF(, , )' },
  { code: 'AND', signature: 'a AND b', description: 'Both hold.', group: 'Logic', insert: ' AND ' },
  { code: 'OR', signature: 'a OR b', description: 'Either holds.', group: 'Logic', insert: ' OR ' },
  { code: 'NOT', signature: 'NOT(test)', description: 'The test does not hold.', group: 'Logic', insert: 'NOT()' },
  { code: 'ISBLANK', signature: 'ISBLANK(value)', description: 'The value is blank.', group: 'Logic', insert: 'ISBLANK()' },
  { code: 'WORDS', signature: 'WORDS(CODE)', description: 'A CODE_LIKE_THIS as words, for a label.', group: 'Numbers and text', insert: 'WORDS()' },
];

const dateLike = (code: string) => /DATE|YEAR|MONTH|DAY|QUARTER|EOMONTH|EDATE/.test(code);

export function functionChoices(): FunctionChoice[] {
  const seen = new Set(REPORT_FUNCTIONS.map((f) => f.code));
  const library = EXPRESSION_FUNCTIONS.filter((f) => f.callable && f.category === 'ROW' && !seen.has(f.code)).map(
    (f): FunctionChoice => ({ code: f.code, signature: f.signature, description: f.description, group: dateLike(f.code) ? 'Dates' : 'Numbers and text', insert: `${f.code}()` }),
  );
  return [...REPORT_FUNCTIONS, ...library];
}
