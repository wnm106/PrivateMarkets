/**
 * A report definition: stored data, never code. It names the entity type it
 * belongs to, the queries it reads (DataQuerySpec, from the subject along the
 * tree), the formulas it works out, the checks it runs, and the blocks it prints.
 *
 * Formulas are expression text (`expression-text.ts` with dotted names and
 * comparisons). Text may carry fields: `{{ formula | format }}`.
 *
 * Names a formula can use, looked up in this order:
 *  1. a field of the current row (inside a table, group or repeat): `MARKET_VALUE`, `iss.SECTOR`;
 *  2. a query's field, read from its first row: `statement.NAV_BS_NET_ASSETS`;
 *  3. a named formula of the report: `NET_ASSETS`;
 *  4. a parameter or a built-in: `AS_OF`, `KNOWN_AT`, `SUBJECT_NAME`, `SUBJECT_CODE`.
 * Aggregates (SUM, AVG, MIN, MAX, WAVG, COUNT) read a query's rows (`SUM(positions.MARKET_VALUE)`)
 * or, inside a table, the rows in scope (`SUM(MARKET_VALUE)` is the group's total in a subtotal).
 */
import { ACCOUNTING_READERS, isAccountingReader } from '../accounting/report-readers';
import type { DataQuerySpec } from '../data-query-engine';
import { compileExpressionText } from '../expression-text';
import { FONT_FAMILIES } from './fonts';
import { parseFormat } from './format';
import type { Align } from './model';
import { themeProblems, type ThemeDef } from './theme';

export interface ReportParameter {
  name: string;
  label?: string;
  type?: 'text' | 'number' | 'date' | 'select' | 'boolean';
  options?: string[];
  default?: unknown;
}

export interface NamedFormula {
  name: string;
  label?: string;
  formula: string;
  format?: string;
}

/** A check: `formula` is the difference that should be zero; within `tolerance` it ties. */
export interface CheckDef {
  key: string;
  label: string;
  formula: string;
  tolerance?: number;
  format?: string;
}

export interface ColumnDef {
  header: string;
  width: number;
  align?: Align;
  value: string;
  format?: string;
  /** Formula for subtotal and total rows, over the rows in scope, e.g. `SUM(MARKET_VALUE)`. */
  total?: string;
}

export interface TableDef {
  kind: 'table';
  caption: string;
  /** The query whose rows the table shows. */
  from: string;
  where?: string;
  sort?: Array<{ by: string; dir?: 'asc' | 'desc' }>;
  limit?: number;
  columns: ColumnDef[];
  groupBy?: {
    value: string;
    format?: string;
    /** Shown for rows whose group value is blank. */
    blank?: string;
    /** Order groups by this formula over the group's rows (default: by label). */
    sortBy?: string;
    dir?: 'asc' | 'desc';
    /** Subtotal rows: always, never, or only when a group has more than one row (default). */
    subtotals?: 'always' | 'never' | 'many';
  };
  total?: { label: string };
  empty: string;
  hideEmptyColumns?: boolean;
  /** Workbooks that follow their record: rows to keep for records with more rows than this one. */
  reserve?: number;
}

export interface BarsDef {
  kind: 'bars';
  caption: string;
  from: string;
  where?: string;
  group: string;
  groupFormat?: string;
  blank?: string;
  value: string;
  format?: string;
  top?: number;
  labelWidth?: number;
  /** Shown in place of the chart when no group has a value. */
  empty?: string;
}

export type ChartType = 'bar' | 'column' | 'line' | 'waterfall';
export const CHART_TYPES: ChartType[] = ['column', 'bar', 'line', 'waterfall'];

export interface ChartSeriesDef {
  label: string;
  /** The series' value over a category's rows: SUM(MARKET_VALUE). */
  value: string;
  format?: string;
  /** Hex without #; the theme's series colours in order when not given. */
  color?: string;
}

export interface WaterfallStepDef {
  label: string;
  /** A figure: statement.NAV_CH_CONTRIBUTIONS. */
  value: string;
  format?: string;
  /** start and total draw from zero; change draws from the running total (default). */
  kind?: 'start' | 'change' | 'total';
}

/**
 * A chart, laid out in points at the size it prints. Bar, column and line charts group
 * a query's rows into categories and draw each series' value over a category's rows;
 * a waterfall draws a list of figures as a bridge from a start to a total.
 */
export interface ChartDef {
  kind: 'chart';
  type: ChartType;
  caption: string;
  from?: string;
  where?: string;
  /** Each row's category: iss.SECTOR, STATEMENT_PERIOD_END. */
  category?: string;
  categoryFormat?: string;
  /** The category for rows with none. */
  blank?: string;
  series?: ChartSeriesDef[];
  /** With several series: side by side (grouped, the default) or stacked. */
  stack?: 'grouped' | 'stacked';
  /** Order categories by the first series' value or by the category itself. Lines default to the category. */
  order?: 'value' | 'category';
  dir?: 'asc' | 'desc';
  /** Keep the first n categories and fold the rest into one "others" category (bar and column). */
  top?: number;
  steps?: WaterfallStepDef[];
  /** Format for the axis; the first series' format when not given. */
  axisFormat?: string;
  /** Plot height in points (bar charts grow with their categories instead). */
  height?: number;
  /** Print each value on its mark (default on for bars, columns and waterfalls). */
  labels?: boolean;
  empty?: string;
  /**
   * On a sheet: put the chart to the right of the block above it, over that block's rows,
   * instead of under it. Falls back to under it when the sheet has no room to the right.
   */
  beside?: boolean;
}

export interface LinesDef {
  kind: 'lines';
  caption: string;
  columnHeader: string;
  lines: Array<{ label: string; value: string; format?: string; kind?: 'data' | 'subtotal' | 'total' }>;
  empty: string;
}

export type BlockDef =
  | { kind: 'heading'; text: string; level?: 1 | 2 }
  | { kind: 'paragraph'; text: string; tone?: 'body' | 'muted' | 'note' }
  | { kind: 'kpis'; items: Array<{ label: string; value: string; format?: string }> }
  | { kind: 'check'; key: string }
  | TableDef
  | BarsDef
  | ChartDef
  | LinesDef
  | { kind: 'pagebreak' };

/** What a frame on a slide can hold: any block but a page break. */
export type FrameBlockDef = Exclude<BlockDef, { kind: 'pagebreak' }>;

/**
 * A frame: one block at an exact position on a slide, in points from the top left.
 * Text that does not fit shrinks (never below 9pt) or, with `overflow: 'fail'`, is
 * counted as an overflow on the Checks tab. A table that does not fit continues onto a
 * copy of the slide (`overflow: 'continue'`, the default for the slide's first table).
 */
export interface FrameDef {
  x: number;
  y: number;
  w: number;
  h: number;
  block: FrameBlockDef;
  overflow?: 'shrink' | 'continue' | 'fail';
  /** A name for the frame in the outline. */
  name?: string;
}

export const SLIDE_MASTERS = ['content', 'title', 'section', 'blank'] as const;
export type SlideMaster = (typeof SLIDE_MASTERS)[number];

/** A slide: a title, a master (the chrome around it) and frames. Decks only. */
export interface SlideDef {
  kind: 'slide';
  title: string;
  master?: SlideMaster;
  /** A line under a title or section slide's title. */
  subtitle?: string;
  frames: FrameDef[];
}

/**
 * A sheet of a workbook: its blocks placed down the sheet in order, one under another
 * with a blank row between. Tables become ranges with real Excel formulas for their
 * totals and for columns worked out from other columns; figures read from records can
 * be written as =TAP formulas so the add-in refreshes them. Workbooks only.
 */
export interface SheetDef {
  kind: 'sheet';
  /** The tab's name; may carry fields: {{ SUBJECT_CODE }}. Excel allows 31 characters. */
  name: string;
  blocks: BandDef[];
  /** Keep the first table's header row in view when scrolling (default on). */
  freezeHeader?: boolean;
  /** Hex without #. */
  tabColor?: string;
}

/** What a sheet can hold: no page breaks, and charts as native Excel charts (column, bar and line). */
export const SHEET_BLOCKS = ['heading', 'paragraph', 'kpis', 'table', 'lines', 'chart', 'check', 'when', 'repeat'] as const;

export type BandDef =
  | BlockDef
  | SheetDef
  | SlideDef
  | { kind: 'when'; test: string; then: BandDef[]; otherwise?: BandDef[] }
  | { kind: 'repeat'; over: string; sort?: Array<{ by: string; dir?: 'asc' | 'desc' }>; body: BandDef[] };

/** Slide sizes in points: 16:9 (13.33 x 7.5 in) and 4:3 (10 x 7.5 in). */
export const SLIDE_SIZES = {
  WIDE: { width: 960, height: 540, label: '16:9 widescreen' },
  STANDARD: { width: 720, height: 540, label: '4:3 standard' },
} as const;

export interface ReportDefinition {
  code: string;
  name: string;
  description?: string;
  domainCode: string;
  exposedDomains?: string[];
  /** A document flows over pages (PDF); a deck places frames on slides (PowerPoint and PDF); a workbook is sheets (Excel and PDF). */
  canvas: 'document' | 'deck' | 'workbook';
  /** Workbooks: write each figure read from a record as =TAP(attribute, record, as of), so the add-in can refresh it. */
  tap?: boolean;
  /**
   * Workbooks with tap: every figure read from a query row is written as =TAPESTRAI.ROWFIELD over
   * the Record cell on Live settings, so typing another record there runs the workbook for it.
   * Tables keep room for `reserve` rows (or the query's limit) and blank the rows a record lacks.
   */
  followRecord?: boolean;
  /** Fonts, colours and text styles: the house theme with these changes. */
  theme?: ThemeDef;
  page: { width: number; height: number; margin: { top: number; right: number; bottom: number; left: number } };
  header?: { left?: string; right?: string };
  footer?: { left?: string };
  /**
   * The data. A query with `per` runs once for each row of that query, starting
   * at that row's record (a repeat's own data: each deal's tranches).
   */
  /**
   * A query reads along the tree from the subject. One with `reader` reads the subject's books instead
   * (accounting/report-readers.ts): `reader` names it, `basis` the basis (GAAP when left out) and
   * `periodFrom` the period's first day (a date, or the name of a parameter; the first of the end day's month when left out).
   */
  queries: Array<DataQuerySpec & { per?: string; reader?: string; basis?: string; periodFrom?: string }>;
  parameters?: ReportParameter[];
  names?: NamedFormula[];
  checks?: CheckDef[];
  body: BandDef[];
}

export const BUILT_INS = ['AS_OF', 'KNOWN_AT', 'SUBJECT_NAME', 'SUBJECT_CODE', 'SUBJECT_ID'] as const;

const FIELD = /\{\{\s*([^}|]+?)\s*(?:\|\s*([a-z_]+(?::\d+)?)\s*)?\}\}/g;

/** The fields in a text: `{{ formula | format }}`. */
export function textFields(text: string): Array<{ match: string; formula: string; format?: string }> {
  return [...text.matchAll(FIELD)].map((m) => ({ match: m[0], formula: m[1], format: m[2] }));
}

export const compileFormula = (formula: string) => compileExpressionText(formula, { dottedNames: true, comparisons: true });

/** What is wrong with a definition, before it is saved or run. Empty when it is valid. */
export function validateDefinition(def: ReportDefinition): string[] {
  const problems: string[] = [];
  const say = (where: string, message: string) => problems.push(`${where}: ${message}`);
  if (!def.code || !/^[A-Z][A-Z0-9_]*$/.test(def.code)) say('code', 'Use capital letters, digits and _, starting with a letter.');
  if (!def.name) say('name', 'Give the report a name.');
  if (!def.domainCode) say('domainCode', 'Choose the entity type the report belongs to.');
  if (def.canvas !== 'document' && def.canvas !== 'deck' && def.canvas !== 'workbook') say('canvas', 'A template is a document, a deck or a workbook.');
  const deck = def.canvas === 'deck';
  const workbook = def.canvas === 'workbook';
  const sheetNames = new Set<string>();
  const queryKeys = new Set<string>();
  for (const q of def.queries ?? []) {
    if (!q.key) say('queries', 'Every query needs a key.');
    else if (queryKeys.has(q.key)) say(`queries.${q.key}`, 'Keys must be unique.');
    queryKeys.add(q.key);
    if (q.start !== 'CONTEXT') say(`queries.${q.key}`, 'A report reads from its subject: start must be CONTEXT.');
    if (q.reader && !isAccountingReader(q.reader)) say(`queries.${q.key}`, `"${q.reader}" is not a reader. The readers are ${Object.keys(ACCOUNTING_READERS).join(', ')}.`);
    if (q.reader && q.per) say(`queries.${q.key}`, 'A reader reads the subject\'s own books, so it cannot run per row.');
  }
  for (const q of def.queries ?? []) {
    if (!q.per) continue;
    const parent = def.queries.find((p) => p.key === q.per);
    if (!parent) say(`queries.${q.key}`, `per names "${q.per}", which is not a query.`);
    else if (parent.per) say(`queries.${q.key}`, `per names "${q.per}", which itself runs per row; name a query that runs once.`);
  }
  const names = new Set<string>();
  const formula = (where: string, text: string | undefined) => {
    if (!text) return;
    try {
      compileFormula(text);
    } catch (e) {
      say(where, `The formula "${text}" does not read: ${(e as Error).message}`);
    }
  };
  const format = (where: string, spec: string | undefined) => {
    try {
      parseFormat(spec);
    } catch (e) {
      say(where, (e as Error).message);
    }
  };
  const text = (where: string, t: string | undefined) => {
    for (const f of textFields(t ?? '')) {
      formula(where, f.formula);
      format(where, f.format);
    }
  };
  for (const n of def.names ?? []) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(n.name)) say(`names.${n.name}`, 'A name uses capital letters, digits and _.');
    if (queryKeys.has(n.name)) say(`names.${n.name}`, 'A name cannot be the key of a query.');
    names.add(n.name);
    formula(`names.${n.name}`, n.formula);
    format(`names.${n.name}`, n.format);
  }
  const checks = new Set((def.checks ?? []).map((c) => c.key));
  for (const c of def.checks ?? []) formula(`checks.${c.key}`, c.formula);
  problems.push(...themeProblems(def.theme, FONT_FAMILIES.map((f) => f.family)));
  if (!def.page || !(def.page.width > 0) || !(def.page.height > 0)) say('page', 'Give the page a width and height in points.');
  else {
    const m = def.page.margin;
    if (!m || m.left + m.right >= def.page.width - 72 || m.top + m.bottom >= def.page.height - 72) say('page.margin', 'The margins leave less than an inch for content.');
  }
  text('header.left', def.header?.left);
  text('header.right', def.header?.right);
  text('footer.left', def.footer?.left);
  const walk = (bands: BandDef[], path: string, inSlide = false, inSheet = false) =>
    bands.forEach((b, i) => {
      const at = `${path}[${i}] ${b.kind}`;
      // A deck's body is slides and a workbook's sheets (in "Only when" and "For each row" too); a document's is blocks.
      const wrapper = b.kind === 'when' || b.kind === 'repeat';
      if (!inSlide && deck && b.kind !== 'slide' && !wrapper) say(at, 'A deck holds slides: put this block in a frame on a slide.');
      if (!deck && b.kind === 'slide') say(at, 'Slides belong to decks.');
      if (workbook && !inSheet && b.kind !== 'sheet' && !wrapper) say(at, 'A workbook holds sheets: put this block on a sheet.');
      if (b.kind === 'sheet' && (!workbook || inSheet)) say(at, workbook ? 'A sheet cannot be inside another sheet.' : 'Sheets belong to workbooks.');
      if (inSheet && !(SHEET_BLOCKS as readonly string[]).includes(b.kind)) say(at, b.kind === 'bars' ? 'Bars are not written to Excel; use a Chart of type bar.' : 'This block cannot go on a sheet.');
      if (inSheet && b.kind === 'chart' && b.type === 'waterfall') say(at, 'Excel waterfalls are not written yet; use a column, bar or line chart on a sheet.');
      if (!inSheet && b.kind === 'chart' && b.beside) say(at, 'Beside the block above applies to charts on a sheet.');
      switch (b.kind) {
        case 'sheet': {
          text(at, b.name);
          const plain = b.name.replace(/\{\{[^}]*\}\}/g, 'X');
          if (!b.name.trim()) say(at, 'Give the sheet a name.');
          else if (/[\\/?*[\]:]/.test(plain)) say(at, 'A sheet name cannot hold \\ / ? * [ ] or :.');
          else if (plain.length > 31) say(at, 'Excel allows 31 characters in a sheet name.');
          else if (!/\{\{/.test(b.name) && sheetNames.has(b.name.toLowerCase())) say(at, `Another sheet is called "${b.name}".`);
          sheetNames.add(b.name.toLowerCase());
          walk(b.blocks ?? [], `${at}.blocks`, false, true);
          break;
        }
        case 'slide': {
          text(at, b.title);
          text(at, b.subtitle);
          if (b.master && !SLIDE_MASTERS.includes(b.master)) say(at, `master must be one of ${SLIDE_MASTERS.join(', ')}.`);
          b.frames.forEach((f, j) => {
            const where = `${at}.frames[${j}]`;
            if (![f.x, f.y, f.w, f.h].every((n) => typeof n === 'number' && Number.isFinite(n))) say(where, 'A frame needs x, y, w and h in points.');
            else if (f.w < 12 || f.h < 12) say(where, 'A frame must be at least 12 points wide and tall.');
            else if (f.x < 0 || f.y < 0 || f.x + f.w > def.page.width + 0.5 || f.y + f.h > def.page.height + 0.5) say(where, 'The frame runs off the slide.');
            if (!f.block) say(where, 'A frame needs a block.');
            else if ((f.block as BandDef).kind === 'pagebreak' || (f.block as BandDef).kind === 'slide') say(where, 'A frame cannot hold a page break or a slide.');
            else walk([f.block], `${where}`, true);
          });
          break;
        }
        case 'heading':
        case 'paragraph':
          text(at, b.text);
          break;
        case 'kpis':
          b.items.forEach((it) => (formula(at, it.value), format(at, it.format)));
          break;
        case 'check':
          if (!checks.has(b.key)) say(at, `No check is called "${b.key}".`);
          break;
        case 'table':
          if (!queryKeys.has(b.from)) say(at, `from names "${b.from}", which is not a query.`);
          formula(at, b.where);
          b.columns.forEach((c) => (formula(`${at} ${c.header}`, c.value), formula(`${at} ${c.header}`, c.total), format(`${at} ${c.header}`, c.format)));
          if (b.groupBy) (formula(at, b.groupBy.value), formula(at, b.groupBy.sortBy), format(at, b.groupBy.format));
          if (!b.empty) say(at, 'Say what an empty table shows (empty).');
          break;
        case 'bars':
          if (!queryKeys.has(b.from)) say(at, `from names "${b.from}", which is not a query.`);
          formula(at, b.group);
          formula(at, b.value);
          format(at, b.format);
          break;
        case 'chart':
          text(at, b.caption);
          if (!CHART_TYPES.includes(b.type)) say(at, `type must be one of ${CHART_TYPES.join(', ')}.`);
          format(at, b.axisFormat);
          if (b.type === 'waterfall') {
            if (!b.steps?.length) say(at, 'A waterfall needs at least one step.');
            (b.steps ?? []).forEach((st) => (formula(`${at} ${st.label}`, st.value), format(`${at} ${st.label}`, st.format)));
          } else {
            if (!b.from || !queryKeys.has(b.from)) say(at, `from names "${b.from ?? ''}", which is not a query.`);
            if (!b.category) say(at, 'Say what each category is (category).');
            formula(at, b.category);
            formula(at, b.where);
            format(at, b.categoryFormat);
            if (!b.series?.length) say(at, 'Add at least one series.');
            (b.series ?? []).forEach((se) => (formula(`${at} ${se.label}`, se.value), format(`${at} ${se.label}`, se.format)));
          }
          if (b.height !== undefined && (b.height < 100 || b.height > 400)) say(at, 'height must be between 100 and 400 points.');
          break;
        case 'lines':
          b.lines.forEach((l) => (formula(`${at} ${l.label}`, l.value), format(`${at} ${l.label}`, l.format)));
          break;
        case 'when':
          formula(at, b.test);
          walk(b.then, `${at}.then`, inSlide, inSheet);
          walk(b.otherwise ?? [], `${at}.otherwise`, inSlide, inSheet);
          break;
        case 'repeat':
          if (!queryKeys.has(b.over)) say(at, `over names "${b.over}", which is not a query.`);
          walk(b.body, `${at}.body`, inSlide, inSheet);
          break;
      }
    });
  walk(def.body ?? [], 'body');
  void names;
  return problems;
}
