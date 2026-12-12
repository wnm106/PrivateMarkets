/**
 * Extraction maps: the stored record of how a borrower's file is read, from its
 * tables down to the field each figure goes to. See docs/FINANCIAL_PACKAGES.md,
 * "Extraction maps".
 *
 * The reader (statement-reading.ts) still makes every choice by itself. A map
 * keeps those choices, so a person can see them, and holds a person's
 * overrides, which the reader applies before its own: a table skipped or read
 * as another statement or scale, a column read as another basis or not used,
 * a line sent to another field or left out on purpose.
 *
 * Nothing here names a borrower, a layout or a field. A map's keys are the
 * file's own wording with its dates and figures taken out, so the next
 * quarter's file of the same layout finds the same map.
 */

import { normalizeLabel } from '../statement-template/normalize';
import type { TextBox } from './page-lines';
import type { PeriodBasis } from './periods';
import type { ReadColumn, ReadLine, ReadingTable, StatementReading, TableKind } from './statement-reading';

/* ------------------------------------------------------------ keys */

const MONTHS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b\.?/gi;

/**
 * Wording with its dates, years and figures taken out, so the same heading in
 * next quarter's file has the same key: "Three months ended Sep 30, 2026" and
 * "Three months ended Dec 31, 2026" are both "three months ended #".
 */
export function shapeText(text: string | null | undefined): string {
  return String(text || '')
    .toLowerCase()
    .replace(MONTHS, '#')
    .replace(/\b(q[1-4]|[1-4]q|fy|h[12])\s*'?\d{2,4}\b/g, '#')
    .replace(/[0-9][0-9,./'-]*/g, '#')
    .replace(/[^a-z#%$]+/g, ' ')
    .replace(/(#\s*)+/g, '# ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A table's key: its title, or its sheet name when it has none. */
export function tableKeyOf(table: { title?: string | null; name?: string | null }): string {
  return shapeText(table.title) || shapeText(table.name) || 'table';
}

export function headingKeyOf(label: string): string {
  return shapeText(label) || '#';
}

export function lineKeyOf(clean: string): string {
  return normalizeLabel(clean);
}

/* ------------------------------------------------------------ rules */

export type ColumnUse = ReadColumn['use'];

/** A person's override of the reader, for one table, column or line. */
export interface TableRule {
  key: string;
  skip?: boolean;
  kind?: TableKind;
  /** The scale as words ("$ in thousands"), read by the same rule as the file's own. */
  scaleText?: string | null;
}

export interface ColumnRule {
  table: string;
  /** The column's place in its table, from 0: a heading that is only a year ("2026", "2025") says nothing on its own. */
  index: number;
  heading: string;
  use?: ColumnUse;
  basis?: PeriodBasis;
}

export interface LineRule {
  /** The table key, or null for the line wherever it is printed. */
  table?: string | null;
  /** The line's key (lineKeyOf). */
  label: string;
  /** The field it goes to, or null: left out on purpose. */
  code: string | null;
  /** Flip the sign of every figure on the line. */
  flip?: boolean;
}

export interface ExtractionRules {
  tables?: TableRule[];
  columns?: ColumnRule[];
  lines?: LineRule[];
}

export interface CompiledRules {
  table(table: ReadingTable): TableRule | null;
  column(table: ReadingTable, index: number, heading: string): ColumnRule | null;
  /** undefined: the reader decides. A rule: the person decided. */
  line(table: ReadingTable, clean: string): LineRule | undefined;
  empty: boolean;
}

export function compileRules(rules: ExtractionRules | null | undefined): CompiledRules {
  const tables = new Map((rules?.tables || []).map((rule) => [rule.key, rule]));
  const columns = new Map((rules?.columns || []).map((rule) => [`${rule.table}|${rule.index}|${rule.heading}`, rule]));
  const lines = new Map((rules?.lines || []).map((rule) => [`${rule.table ?? '*'}|${rule.label}`, rule]));
  return {
    empty: !tables.size && !columns.size && !lines.size,
    table: (table) => tables.get(tableKeyOf(table)) || null,
    column: (table, index, heading) => columns.get(`${tableKeyOf(table)}|${index}|${headingKeyOf(heading)}`) || null,
    line: (table, clean) => {
      const key = lineKeyOf(clean);
      return lines.get(`${tableKeyOf(table)}|${key}`) || lines.get(`*|${key}`);
    },
  };
}

/** How many overrides a set of rules holds. */
export function ruleCount(rules: ExtractionRules | null | undefined): number {
  return (rules?.tables?.length || 0) + (rules?.columns?.length || 0) + (rules?.lines?.length || 0);
}

/* ------------------------------------------------------------ layouts */

/**
 * A layout's fingerprint: its table keys and line keys. Two files of the same
 * layout share most of them whatever quarter they report.
 */
export function fingerprintOf(tables: ReadingTable[]): string[] {
  const keys = new Set<string>();
  for (const table of tables) {
    keys.add(`t:${tableKeyOf(table)}`);
    for (const row of table.rows) {
      if (row.heading || !row.label) continue;
      const key = lineKeyOf(row.label);
      if (key) keys.add(`l:${key}`);
    }
  }
  return [...keys].sort();
}

/** The share of two fingerprints' keys they have in common, 0 to 1. */
export function layoutSimilarity(left: string[], right: string[]): number {
  if (!left.length || !right.length) return 0;
  const mine = new Set(left);
  let shared = 0;
  for (const key of right) if (mine.has(key)) shared += 1;
  return shared / (mine.size + right.length - shared);
}

/** How alike two layouts must be for a map to read a file without asking. */
export const SAME_LAYOUT = 0.6;

export interface MapCandidate {
  id: string;
  name: string;
  issuerId: string | null;
  fingerprint: string[];
  version: number;
}

export interface MapChoice<T extends MapCandidate = MapCandidate> {
  map: T;
  similarity: number;
  sameBorrower: boolean;
}

/**
 * The map that reads a file: the most alike layout at or over SAME_LAYOUT, the
 * borrower's own maps before the client's others when they are as alike.
 * Every candidate is returned ranked, for the person choosing.
 */
export function rankMaps<T extends MapCandidate>(maps: T[], fingerprint: string[], issuerId: string | null): { best: MapChoice<T> | null; ranked: MapChoice<T>[] } {
  const ranked = maps
    .map((map) => ({ map, similarity: Math.round(layoutSimilarity(map.fingerprint, fingerprint) * 1000) / 1000, sameBorrower: Boolean(issuerId && map.issuerId === issuerId) }))
    .filter((choice) => choice.similarity > 0)
    .sort((a, b) => (b.similarity + (b.sameBorrower ? 0.05 : 0)) - (a.similarity + (a.sameBorrower ? 0.05 : 0)) || b.map.version - a.map.version);
  const best = ranked.find((choice) => choice.similarity >= SAME_LAYOUT) || null;
  return { best, ranked };
}

/* ------------------------------------------------------------ the map as read */

export type FileKind = 'PACKAGE' | 'DATA_WORKBOOK' | 'CERTIFICATE';

export interface MapTable {
  key: string;
  title: string;
  page: number | null;
  kind: TableKind;
  scale: number;
  scaleText: string | null;
  lines: number;
  skipped: boolean;
  overridden: boolean;
}

export interface MapColumn {
  table: string;
  index: number;
  heading: string;
  label: string;
  end: string | null;
  months: number | null;
  measure: string;
  basis: PeriodBasis;
  use: ColumnUse;
  why: string;
  overridden: boolean;
}

export interface MapLine {
  table: string;
  page: number | null;
  key: string;
  label: string;
  clean: string;
  code: string | null;
  name: string | null;
  how: string | null;
  confidence: number | null;
  leftOut: boolean;
  overridden: boolean;
  /** Figures on the line that load into a statement. */
  loads: number;
}

/** What a map says about a file: each table, column and line as read, with the person's overrides marked. */
export interface MapReading {
  fingerprint: string[];
  tables: MapTable[];
  columns: MapColumn[];
  lines: MapLine[];
  counts: { tables: number; skipped: number; columns: number; lines: number; placed: number; leftOut: number; unplaced: number; overrides: number };
}

/** The map as the reader applied it to one file. */
export function mapReading(reading: StatementReading, tables: ReadingTable[], rules: ExtractionRules | null | undefined): MapReading {
  const compiled = compileRules(rules);
  const byId = new Map(tables.map((table) => [table.id, table]));
  const keyOfId = (id: string) => {
    const table = byId.get(id);
    return table ? tableKeyOf(table) : id;
  };
  const mapTables: MapTable[] = reading.tables.map((summary) => {
    const table = byId.get(summary.id);
    const rule = table ? compiled.table(table) : null;
    return {
      key: keyOfId(summary.id),
      title: summary.title || summary.name,
      page: summary.page,
      kind: summary.kind,
      scale: summary.scale,
      scaleText: table?.scaleText ?? rule?.scaleText ?? null,
      lines: summary.lines,
      skipped: Boolean(summary.skipped),
      overridden: Boolean(rule),
    };
  });
  const columns: MapColumn[] = reading.columns.map((column) => {
    const table = byId.get(column.tableId);
    const rule = table ? compiled.column(table, column.index, column.label) : null;
    return {
      table: keyOfId(column.tableId),
      index: column.index,
      heading: headingKeyOf(column.label),
      label: column.label,
      end: column.period.end,
      months: column.period.months,
      measure: column.period.measure,
      basis: column.period.basis,
      use: column.use,
      why: column.why,
      overridden: Boolean(rule),
    };
  });
  const loadsOf = (line: ReadLine) => {
    if (!line.match) return 0;
    let count = 0;
    for (const statement of reading.statements) {
      const figure = statement.figures[line.match.code] || statement.calculated[line.match.code];
      if (figure && figure.tableId === line.tableId && figure.row === line.row) count += 1;
    }
    return count;
  };
  const lines: MapLine[] = reading.lines.map((line) => {
    const table = byId.get(line.tableId);
    const rule = table ? compiled.line(table, line.clean) : undefined;
    return {
      table: keyOfId(line.tableId),
      page: line.page,
      key: lineKeyOf(line.clean),
      label: line.label,
      clean: line.clean,
      code: line.match?.code ?? null,
      name: line.match?.name ?? null,
      how: line.match?.how ?? null,
      confidence: line.match?.confidence ?? null,
      leftOut: Boolean(line.leftOut),
      overridden: rule !== undefined,
      loads: loadsOf(line),
    };
  });
  const placed = lines.filter((line) => line.code).length;
  const leftOut = lines.filter((line) => line.leftOut).length;
  return {
    fingerprint: fingerprintOf(tables),
    tables: mapTables,
    columns,
    lines,
    counts: {
      tables: mapTables.length,
      skipped: mapTables.filter((table) => table.skipped).length,
      columns: columns.length,
      lines: lines.length,
      placed,
      leftOut,
      unplaced: lines.length - placed - leftOut,
      overrides: ruleCount(rules),
    },
  };
}

/* ------------------------------------------------------------ the path of a figure */

/** One figure's path from the file to the record it loads onto, as the Extraction tab draws it. */
export interface FigurePath {
  page: number | null;
  /** Where the figure is printed, in points from the page's top left. */
  box: TextBox | null;
  table: string;
  tableTitle: string;
  column: string;
  period: string;
  basis: PeriodBasis;
  line: string;
  /** The line's row in its table, for showing figures in the file's order. */
  row: number;
  code: string;
  name: string;
  how: string;
  value: number;
  statementEnd: string;
  calculated: boolean;
}

/** Every figure the reading loads, each with the path it took. */
export function figurePaths(reading: StatementReading, tables: ReadingTable[], names: Map<string, string>): FigurePath[] {
  const byId = new Map(tables.map((table) => [table.id, table]));
  const paths: FigurePath[] = [];
  for (const statement of reading.statements) {
    const entries = [
      ...Object.values(statement.figures).map((figure) => ({ figure, calculated: false })),
      ...Object.entries(statement.calculated).filter(([code]) => !(code in statement.figures)).map(([, figure]) => ({ figure, calculated: true })),
    ];
    for (const { figure, calculated } of entries) {
      const table = byId.get(figure.tableId);
      paths.push({
        page: figure.page,
        box: figure.box ? { page: figure.box.page, x: figure.box.x, y: figure.box.y, w: figure.box.w, h: figure.box.h } : null,
        table: table ? tableKeyOf(table) : figure.tableId,
        tableTitle: table?.title || table?.name || '',
        column: table?.columns[figure.column] || '',
        period: statement.end,
        basis: statement.basis,
        line: figure.label,
        row: figure.row,
        code: figure.code,
        name: names.get(figure.code) || figure.code,
        how: figure.how,
        value: figure.value,
        statementEnd: statement.end,
        calculated,
      });
    }
  }
  const order = new Map(tables.map((table, index) => [tableKeyOf(table), index]));
  return paths.sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || (order.get(a.table) ?? 0) - (order.get(b.table) ?? 0) || a.row - b.row || a.statementEnd.localeCompare(b.statementEnd));
}

/* ------------------------------------------------------------ editing */

/** Rules with one override set, replacing any for the same table, column or line. */
export function withRule(rules: ExtractionRules | null | undefined, change:
  | { kind: 'table'; rule: TableRule }
  | { kind: 'column'; rule: ColumnRule }
  | { kind: 'line'; rule: LineRule }
  | { kind: 'clear-table'; key: string }
  | { kind: 'clear-column'; table: string; index: number }
  | { kind: 'clear-line'; table: string | null; label: string }): ExtractionRules {
  const next: ExtractionRules = { tables: [...(rules?.tables || [])], columns: [...(rules?.columns || [])], lines: [...(rules?.lines || [])] };
  if (change.kind === 'table' || change.kind === 'clear-table') {
    const key = change.kind === 'table' ? change.rule.key : change.key;
    next.tables = next.tables!.filter((rule) => rule.key !== key);
    if (change.kind === 'table') next.tables.push(change.rule);
  } else if (change.kind === 'column' || change.kind === 'clear-column') {
    const [table, index] = change.kind === 'column' ? [change.rule.table, change.rule.index] : [change.table, change.index];
    next.columns = next.columns!.filter((rule) => !(rule.table === table && rule.index === index));
    if (change.kind === 'column') next.columns.push(change.rule);
  } else {
    const [table, label] = change.kind === 'line' ? [change.rule.table ?? null, change.rule.label] : [change.table, change.label];
    next.lines = next.lines!.filter((rule) => !((rule.table ?? null) === table && rule.label === label));
    if (change.kind === 'line') next.lines.push(change.rule);
  }
  return next;
}

/** What changed between two versions' rules, in words, for History. */
export function rulesChanged(before: ExtractionRules | null | undefined, after: ExtractionRules | null | undefined): string[] {
  const words = (rules: ExtractionRules | null | undefined) => new Map<string, string>([
    ...(rules?.tables || []).map((rule) => [`Table "${rule.key}"`, rule.skip ? 'skipped' : [rule.kind && `read as ${rule.kind.toLowerCase().replace('_', ' ')}`, rule.scaleText && `scale ${rule.scaleText}`].filter(Boolean).join(', ') || 'as read'] as [string, string]),
    ...(rules?.columns || []).map((rule) => [`Column ${rule.index + 1} ("${rule.heading}") in "${rule.table}"`, [rule.use && `used as ${rule.use}`, rule.basis && `basis ${rule.basis.toLowerCase()}`].filter(Boolean).join(', ') || 'as read'] as [string, string]),
    ...(rules?.lines || []).map((rule) => [`Line "${rule.label}"${rule.table ? ` in "${rule.table}"` : ''}`, `${rule.code ? `to ${rule.code}` : 'left out'}${rule.flip ? ', sign flipped' : ''}`] as [string, string]),
  ]);
  const old = words(before);
  const now = words(after);
  const out: string[] = [];
  for (const [what, said] of now) {
    if (!old.has(what)) out.push(`${what}: ${said}`);
    else if (old.get(what) !== said) out.push(`${what}: ${old.get(what)} → ${said}`);
  }
  for (const [what] of old) if (!now.has(what)) out.push(`${what}: back to the reader's own choice`);
  return out;
}
