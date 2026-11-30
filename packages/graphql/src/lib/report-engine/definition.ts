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
import type { DataQuerySpec } from '../data-query-engine';
import { compileExpressionText } from '../expression-text';
import { parseFormat } from './format';
import type { Align } from './model';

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
  | LinesDef
  | { kind: 'pagebreak' };

export type BandDef =
  | BlockDef
  | { kind: 'when'; test: string; then: BandDef[]; otherwise?: BandDef[] }
  | { kind: 'repeat'; over: string; sort?: Array<{ by: string; dir?: 'asc' | 'desc' }>; body: BandDef[] };

export interface ReportDefinition {
  code: string;
  name: string;
  description?: string;
  domainCode: string;
  exposedDomains?: string[];
  canvas: 'document';
  page: { width: number; height: number; margin: { top: number; right: number; bottom: number; left: number } };
  header?: { left?: string; right?: string };
  footer?: { left?: string };
  /**
   * The data. A query with `per` runs once for each row of that query, starting
   * at that row's record (a repeat's own data: each deal's tranches).
   */
  queries: Array<DataQuerySpec & { per?: string }>;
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
  if (def.canvas !== 'document') say('canvas', 'Only documents can be defined yet; decks and workbooks come in later phases.');
  const queryKeys = new Set<string>();
  for (const q of def.queries ?? []) {
    if (!q.key) say('queries', 'Every query needs a key.');
    else if (queryKeys.has(q.key)) say(`queries.${q.key}`, 'Keys must be unique.');
    queryKeys.add(q.key);
    if (q.start !== 'CONTEXT') say(`queries.${q.key}`, 'A report reads from its subject: start must be CONTEXT.');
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
  text('header.left', def.header?.left);
  text('header.right', def.header?.right);
  text('footer.left', def.footer?.left);
  const walk = (bands: BandDef[], path: string) =>
    bands.forEach((b, i) => {
      const at = `${path}[${i}] ${b.kind}`;
      switch (b.kind) {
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
        case 'lines':
          b.lines.forEach((l) => (formula(`${at} ${l.label}`, l.value), format(`${at} ${l.label}`, l.format)));
          break;
        case 'when':
          formula(at, b.test);
          walk(b.then, `${at}.then`);
          walk(b.otherwise ?? [], `${at}.otherwise`);
          break;
        case 'repeat':
          if (!queryKeys.has(b.over)) say(at, `over names "${b.over}", which is not a query.`);
          walk(b.body, `${at}.body`);
          break;
      }
    });
  walk(def.body ?? [], 'body');
  void names;
  return problems;
}
