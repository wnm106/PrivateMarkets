/**
 * A borrower's financial statements read from any table, whatever its layout.
 *
 * A table may come from a PDF page (page-tables.ts), from an outside reader
 * (LlamaParse, Azure), or from a spreadsheet or CSV. It may have lines down the
 * side and periods across the top, or one row per period with a column per
 * line. It may mix quarters with year-to-date, last-twelve-months, budget,
 * forecast and variance columns. Each column is read for what it holds
 * (periods.ts), and each line is matched to a field of the statement record:
 *
 *   name      the field's own name or code
 *   alias     a stored alias of the field: the borrower's known wording
 *   synonym   a phrase finance packages use for the same thing (vocabulary.ts)
 *   similar   the same words give or take one, with nothing that changes the meaning
 *
 * A synonym or similar match is the borrower having renamed a line, and is
 * reported for a person to confirm and keep as an alias. A line that matches no
 * field is a figure the data model has no place for, and is reported too.
 *
 * Quarters and balances become one statement per quarter end and basis
 * (actual, budget, forecast). Lines the platform calculates are not taken from
 * the file: they are checked against the platform's own formula. Year-to-date,
 * last-twelve-months and annual columns are not loaded either; they are checked
 * against the sum of the quarters. Every figure keeps the box it was read from.
 *
 * Pure.
 */

import type { TextBox } from './page-lines';
import type { PageLine } from './page-lines';
import { readFigure, scaleOf, scaleTextOf, splitLineNumber, type FigureUnit, type PageTable } from './page-tables';
import { quarterEndOf, readColumnPeriod, shiftQuarter, type ColumnPeriod, type PeriodBasis, type PeriodOptions } from './periods';
import { extraQualifiers, metricOf, phraseGroup } from './vocabulary';
import { jaccard, labelsEquivalent, normalizeLabel, tokensOf } from '../statement-template/normalize';
import { projectStatementBook, statementAttributesFromRegister, type RegisterAttribute } from '../statement-book';
import { findDate } from '../import-intake/interpret';
import { compileRules, type ExtractionRules } from './extraction-map';

/* ------------------------------------------------------------ inputs */

/** A field of the statement record a line can be matched to. */
export interface CatalogLine {
  code: string;
  name: string;
  section: string | null;
  /** The platform calculates it, so a file's figure is checked, not loaded. */
  derived: boolean;
  rollup: string | null;
  dataType: string | null;
  displayFormat: string | null;
  aliases: string[];
}

export interface ReadingRow {
  label: string;
  lineNo: string | null;
  section: string;
  heading: boolean;
  marks: string[];
  labelBox: TextBox | null;
  values: string[];
  boxes: Array<TextBox | null>;
}

/** A table to read, in one shape whatever read it. */
export interface ReadingTable {
  id: string;
  name: string;
  page: number | null;
  title: string;
  context: string[];
  scaleText: string | null;
  columns: string[];
  rows: ReadingRow[];
  notes: Array<{ mark: string; text: string }>;
  /** Each column is one statement's period, as in a file with one row per period and a period end column. */
  periodsAreStatements?: boolean;
}

export interface ReadOptions extends PeriodOptions {
  /** The quarter the package reports, when known. */
  periodEnd?: string | null;
  /** The statement record's fields as registered, for checking the lines the platform calculates. */
  register?: RegisterAttribute[];
  /** Words elsewhere in the document that say how figures are scaled. */
  documentScaleText?: string | null;
  /** A person's overrides from the file's extraction map (extraction-map.ts). They win over the reader's own choices. */
  rules?: ExtractionRules | null;
}

/* ------------------------------------------------------------ outputs */

/** How a line found its field. 'map' is a person's choice kept on the file's extraction map. */
export type MatchHow = 'name' | 'alias' | 'synonym' | 'similar' | 'map';

export interface LineMatch {
  code: string;
  name: string;
  how: MatchHow;
  confidence: number;
  derived: boolean;
  /** Another field the line fits nearly as well, when there is one. */
  alternative: { code: string; name: string } | null;
}

export type LineUnit = 'amount' | 'percent' | 'multiple' | 'days' | 'count';

export interface ReadValue {
  /** In units: thousands multiplied out, a percent as a fraction (69.4% is 0.694). */
  value: number | null;
  printed: string;
  box: TextBox | null;
  /** How finely the figure was printed, in the same units: 1000 for a whole figure in thousands, 100,000 for 51.5 in millions. */
  step: number;
}

export interface ReadLine {
  tableId: string;
  page: number | null;
  row: number;
  label: string;
  /** The label as matched: without its number, footnote marks, sign words and references. */
  clean: string;
  lineNo: string | null;
  section: string;
  marks: string[];
  labelBox: TextBox | null;
  unit: LineUnit;
  match: LineMatch | null;
  values: Array<ReadValue | null>;
  /** The extraction map leaves this line out on purpose: it has no field, and is not reported as missing one. */
  leftOut?: boolean;
}

export interface ReadColumn {
  tableId: string;
  index: number;
  label: string;
  period: ColumnPeriod;
  /** What the column is used for. */
  use: 'statement' | 'check' | 'skip';
  why: string;
}

export interface StatementFigure {
  code: string;
  value: number;
  label: string;
  tableId: string;
  page: number | null;
  row: number;
  column: number;
  box: TextBox | null;
  how: MatchHow;
  /** How finely it was printed (ReadValue.step). */
  step: number;
}

export interface ReadStatement {
  end: string;
  basis: PeriodBasis;
  /** A twelve-month column (LTM, full year) read as its own statement. Left out for a quarter. */
  periodType?: 'LTM' | 'YEAR';
  /** Lines to load: fields the platform stores. */
  figures: Record<string, StatementFigure>;
  /** Lines the platform calculates, as the file prints them, for checking. */
  calculated: Record<string, StatementFigure>;
}

export type FindingKind =
  | 'not_in_model'
  | 'renamed'
  | 'known_alias'
  | 'ambiguous'
  | 'calculation_differs'
  | 'sum_differs'
  | 'conflict'
  | 'column_unread'
  | 'scale_assumed'
  | 'period_assumed'
  // Set against the statements on file (on-file.ts).
  | 'restated'
  | 'matches_file'
  | 'rounded_on_file'
  | 'period_end_on_file'
  | 'costs_printed_negative';

export interface FindingPlace {
  tableId: string;
  page: number | null;
  box: TextBox | null;
}

export interface Finding {
  kind: FindingKind;
  severity: 'info' | 'review' | 'problem';
  title: string;
  detail: string;
  label?: string;
  code?: string;
  codeName?: string;
  /** Figures that show it: period and value as printed. */
  figures?: Array<{ period: string; printed: string; value: number | null }>;
  where: FindingPlace[];
}

export interface ReadCheck {
  kind: 'calculation' | 'sum' | 'balance';
  code: string | null;
  label: string;
  period: string;
  printed: number;
  expected: number;
  ties: boolean;
  where: FindingPlace;
}

export interface StatementReading {
  tables: Array<{ id: string; name: string; page: number | null; title: string; scale: number; kind: TableKind; lines: number; skipped?: boolean }>;
  columns: ReadColumn[];
  lines: ReadLine[];
  statements: ReadStatement[];
  /**
   * Twelve-month columns (LTM, full year) as statements of their own, kept apart from the quarters. They are loaded
   * with their period type, and the statement book starts its twelve months from them when fewer than four quarters
   * are on file.
   */
  twelveMonths?: ReadStatement[];
  checks: ReadCheck[];
  findings: Finding[];
  /** The latest actual quarter the file reports. */
  periodEnd: string | null;
}

/* ------------------------------------------------------------ table shapes */

/**
 * A table read from a PDF page, as a reading table. A table with its periods
 * down the side ("Quarter ended" then a date on each row, a line in each
 * column) is turned so its periods run across the top, like any other.
 */
export function readingTableFromPage(table: PageTable): ReadingTable {
  const figureRows = table.rows.filter((row) => !row.heading && row.label);
  const periodRows = figureRows.filter((row) => row.label.length <= 32 && PERIODISH(row.label));
  const columnsArePeriods = table.columns.some((column) => PERIODISH(column.label));
  if (figureRows.length >= 2 && periodRows.length / figureRows.length >= 0.6 && !columnsArePeriods) {
    return {
      id: table.id,
      name: table.title || `Page ${table.page} table`,
      page: table.page,
      title: table.title,
      context: table.context,
      scaleText: table.scaleText,
      periodsAreStatements: true,
      columns: periodRows.map((row) => row.label),
      rows: table.columns.map((column, index) => ({
        label: column.label,
        lineNo: null,
        section: '',
        heading: false,
        marks: [],
        labelBox: column.box,
        values: periodRows.map((row) => row.values[index] || ''),
        boxes: periodRows.map((row) => row.boxes[index] ?? null),
      })),
      notes: table.notes.map((note) => ({ mark: note.mark, text: note.text })),
    };
  }
  return {
    id: table.id,
    name: table.title || `Page ${table.page} table`,
    page: table.page,
    title: table.title,
    context: table.context,
    scaleText: table.scaleText,
    columns: table.columns.map((column) => column.label),
    rows: table.rows.map((row) => ({ ...row })),
    notes: table.notes.map((note) => ({ mark: note.mark, text: note.text })),
  };
}

interface GridLocation {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridTable {
  id: string;
  name: string;
  headers: string[];
  rows: Record<string, string>[];
  locations?: Array<Array<GridLocation | null>>;
  /** Text above the table: its title, period and units. */
  preamble?: string[];
}

const PERIODISH = (text: string) => {
  const period = readColumnPeriod(text);
  return Boolean(period.end) || period.measure === 'LTM' || period.measure === 'YTD';
};

function isFigureText(text: string): boolean {
  return readFigure(String(text || '').trim()) != null;
}

/**
 * A table read by a spreadsheet parser or an outside reader, as a reading
 * table. Periods across the top are kept; a table with one row per period is
 * turned so its periods run across the top too.
 */
export function readingTableFromGrid(table: GridTable): ReadingTable {
  const headers = table.headers;
  const rows = table.rows;
  const boxAt = (row: number, column: number): TextBox | null => {
    const location = table.locations?.[row]?.[column];
    return location ? { page: location.page, x: location.x, y: location.y, w: location.w, h: location.h } : null;
  };
  const textShare = (header: string) => {
    const values = rows.map((row) => String(row[header] ?? '').trim()).filter(Boolean);
    if (!values.length) return 0;
    return values.filter((value) => !isFigureText(value) && !findDate(value)).length / values.length;
  };
  const page = table.locations?.flat().find(Boolean)?.page ?? null;
  const context = table.preamble || [];
  const title = context.find((line) => !scaleTextOf(line)) || table.name;
  const scaleText = [...context, table.name].map(scaleTextOf).find(Boolean) || null;

  const periodHeaders = headers.filter((header) => PERIODISH(header) || /^(budget|plan|forecast|prior year|actual)$/i.test(header.trim()));
  const labelHeader = headers.find((header) => !periodHeaders.includes(header) && textShare(header) >= 0.6) || headers[0];

  if (periodHeaders.length) {
    const columns = headers.filter((header) => header !== labelHeader && rows.some((row) => isFigureText(row[header] ?? '')));
    const columnIndex = columns.map((header) => headers.indexOf(header));
    let section = '';
    return {
      id: table.id,
      name: table.name,
      page,
      title,
      context,
      scaleText,
      columns,
      rows: rows.map((row, rowIndex) => {
        const raw = String(row[labelHeader] ?? '').trim();
        const values = columns.map((header) => String(row[header] ?? '').trim());
        const heading = Boolean(raw) && values.every((value) => !value);
        if (heading) section = raw;
        const { lineNo, rest } = splitLineNumber(raw);
        return {
          label: rest,
          lineNo,
          section: heading ? '' : section,
          heading,
          marks: [],
          labelBox: boxAt(rowIndex, headers.indexOf(labelHeader)),
          values,
          boxes: columnIndex.map((index) => boxAt(rowIndex, index)),
        };
      }),
      notes: [],
    };
  }

  // One row per period: the column whose values are periods becomes the headings. A period is short:
  // "Term loan outstanding at September 30, 2026" is a line that names a date, not a period.
  const periodColumn = headers.find((header) => {
    const values = rows.map((row) => String(row[header] ?? '').trim()).filter(Boolean);
    return values.length > 0 && values.filter((value) => value.length <= 32 && PERIODISH(value)).length / values.length >= 0.6;
  });
  if (periodColumn) {
    const basisColumn = headers.find((header) => /^(basis|scenario|version|type)$/i.test(header.trim()));
    const lineHeaders = headers.filter((header) => header !== periodColumn && header !== basisColumn && rows.some((row) => isFigureText(row[header] ?? '')) && textShare(header) < 0.5);
    return {
      id: table.id,
      name: table.name,
      page,
      title,
      context,
      scaleText,
      periodsAreStatements: true,
      columns: rows.map((row) => [String(row[periodColumn] ?? '').trim(), basisColumn ? String(row[basisColumn] ?? '').trim() : ''].filter(Boolean).join(' ')),
      rows: lineHeaders.map((header) => {
        const { lineNo, rest } = splitLineNumber(header);
        const column = headers.indexOf(header);
        return {
          label: rest,
          lineNo,
          section: '',
          heading: false,
          marks: [],
          labelBox: null,
          values: rows.map((row) => String(row[header] ?? '').trim()),
          boxes: rows.map((_, rowIndex) => boxAt(rowIndex, column)),
        };
      }),
      notes: [],
    };
  }

  // No period at all: a label and its figures, such as a covenant schedule with one Amount column.
  const columns = headers.filter((header) => header !== labelHeader && rows.some((row) => isFigureText(row[header] ?? '')));
  return {
    id: table.id,
    name: table.name,
    page,
    title,
    context,
    scaleText,
    columns,
    rows: rows.map((row, rowIndex) => {
      const { lineNo, rest } = splitLineNumber(String(row[labelHeader] ?? '').trim());
      return {
        label: rest,
        lineNo,
        section: '',
        heading: false,
        marks: [],
        labelBox: boxAt(rowIndex, headers.indexOf(labelHeader)),
        values: columns.map((header) => String(row[header] ?? '').trim()),
        boxes: columns.map((header) => boxAt(rowIndex, headers.indexOf(header))),
      };
    }),
    notes: [],
  };
}

/* ------------------------------------------------------------ labels */

const SUBTRACTING = /^(less|minus|deduct)\b/i;
/** A line that names a cost: kept as a positive amount, the way every statement on file keeps it. */
const COST_LINE = /\b(costs?|expenses?|interest|tax(es)?|depreciation|amorti[sz]ation|d\s?&\s?a|sg\s?&\s?a|selling|marketing|administrative|research|development|r\s?&\s?d|rent|salaries|wages|compensation)\b/i;
/** Words that make the line a result or an income, which can be negative in its own right. */
const NOT_A_COST = /\b(before|after|net (income|loss|earnings)|loss|gain|profit|revenues?|sales|ebitda|ebit|margin|income from|operating income|other income|interest income|investment income|benefit)\b/i;
const SIGN_WORDS = /^(plus|add|add back|add:|less|less:|minus|deduct|deduct:|plus:|\+|-|–)\s*:?\s+/i;
// Only a date or a period comes off the end: "Cash at beginning of period" keeps its words.
const DATE_WORDS = String.raw`(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})`;
const DATED_TAIL = new RegExp(String.raw`\s+(?:(?:at|as of|as at|on|ended|ending)\s+${DATE_WORDS}|for the (?:test period|quarter|period|year|fiscal (?:quarter|year))(?:\s+ended(?:\s+${DATE_WORDS})?)?)\s*$`, 'i');
const PRICING_TAIL = /\s+(?:sofr|libor|euribor|sonia|prime|base rate)\s*[+-].*$/i;

const REFERENCE_START = /^\(\s*(?:(?:lines?|schedule|annex|exhibit|appendix|part|clause|section|note|see|sec\.)[\s\d(IVX]|[A-Z0-9]{1,2}\s*[+÷\/x-]\s*[A-Z0-9]{1,2})/i;

/** Parenthesised references, however nested: "(clause (v))", "(Schedule 3, line 10)", "(lines 1 + 2)". */
function removeReferences(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    if (rest[0] === '(' && REFERENCE_START.test(rest)) {
      let depth = 0;
      let end = index;
      for (; end < text.length; end += 1) {
        if (text[end] === '(') depth += 1;
        if (text[end] === ')') depth -= 1;
        if (depth === 0) break;
      }
      index = end + 1;
      continue;
    }
    out += text[index];
    index += 1;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** A label as it is matched: no number, footnote marks, sign words, references, dates or pricing. */
export function cleanLabel(label: string): string {
  let text = label.replace(/\s+/g, ' ').trim();
  text = splitLineNumber(text).rest;
  text = text.replace(SIGN_WORDS, '');
  text = removeReferences(text);
  text = text.replace(PRICING_TAIL, '');
  text = text.replace(DATED_TAIL, '');
  text = text.replace(/\s*(\(\d{1,2}\)|\*+|[†‡§])\s*$/g, '');
  text = text.replace(/[:,;]\s*$/, '').trim();
  return text || label.trim();
}

function lineUnit(label: string, figures: Array<{ unit: FigureUnit } | null>): LineUnit {
  if (/\b(days|dso|dpo|dio|dsi)\b/i.test(label)) return 'days';
  if (/\b(headcount|employees|fte|customers|units|shares)\b/i.test(label) && !/\bper\b/i.test(label)) return 'count';
  const units = figures.filter(Boolean).map((figure) => figure!.unit).filter((unit) => unit !== 'none');
  const count = (unit: FigureUnit) => units.filter((one) => one === unit).length;
  if (count('percent') > units.length / 2) return 'percent';
  if (count('multiple') > units.length / 2) return 'multiple';
  if (/\b(margin|ratio|%|percent|conversion)\b/i.test(label) && count('amount') && units.every((unit) => unit !== 'amount' || true)) {
    if (/\bmargin\b|%|percent/i.test(label) && count('percent')) return 'percent';
  }
  return 'amount';
}

/* ------------------------------------------------------------ matching */

export type TableKind = 'INCOME' | 'BALANCE' | 'CASH_FLOW' | 'OTHER';

function kindOfText(text: string): TableKind | null {
  const lower = text.toLowerCase();
  if (/balance sheet|financial position|assets and liabilities|net assets/.test(lower)) return 'BALANCE';
  if (/cash flow/.test(lower)) return 'CASH_FLOW';
  if (/income statement|statement of (income|operations|earnings)|profit and loss|p\s?&\s?l|statements? of operations/.test(lower)) return 'INCOME';
  return null;
}

/** The kind of statement a field belongs to, from its display section. */
export function kindOfSection(section: string | null): TableKind {
  const lower = String(section || '').toLowerCase();
  if (/balance/.test(lower)) return 'BALANCE';
  if (/cash flow/.test(lower)) return 'CASH_FLOW';
  if (/income|operations|profit/.test(lower)) return 'INCOME';
  return 'OTHER';
}

interface IndexedLine extends CatalogLine {
  norm: string;
  normCode: string;
  aliasNorms: string[];
  groups: Set<string>;
  kind: TableKind;
  unitKind: 'amount' | 'percent' | 'multiple' | 'text';
}

function unitKindOf(line: CatalogLine): IndexedLine['unitKind'] {
  const type = String(line.dataType || '').toUpperCase();
  const format = String(line.displayFormat || '').toLowerCase();
  if (type === 'STRING' || type === 'DATE' || type === 'BOOLEAN') return 'text';
  if (format === 'multiple') return 'multiple';
  if (format === 'ratio' || format === 'percent' || type === 'PERCENTAGE') return 'percent';
  return 'amount';
}

function indexCatalog(catalog: CatalogLine[]): IndexedLine[] {
  return catalog.map((line) => {
    const groups = new Set<string>();
    for (const phrase of [line.name, ...line.aliases]) {
      const group = phraseGroup(phrase);
      if (group != null) groups.add(group);
    }
    return {
      ...line,
      norm: normalizeLabel(line.name),
      normCode: normalizeLabel(line.code),
      aliasNorms: line.aliases.map(normalizeLabel),
      groups,
      kind: kindOfSection(line.section),
      unitKind: unitKindOf(line),
    };
  });
}

function unitFits(unit: LineUnit, line: IndexedLine): boolean {
  if (line.unitKind === 'text') return false;
  if (unit === 'percent') return line.unitKind === 'percent';
  if (unit === 'multiple') return line.unitKind === 'multiple';
  if (unit === 'days' || unit === 'count') return false;
  return line.unitKind === 'amount';
}

function scoreLine(clean: string, line: IndexedLine): { score: number; how: MatchHow } | null {
  const norm = normalizeLabel(clean);
  if (!norm) return null;
  if (norm === line.norm || norm === line.normCode) return { score: 1, how: 'name' };
  if (line.aliasNorms.includes(norm) || line.aliases.some((alias) => labelsEquivalent(alias, clean))) return { score: 0.97, how: 'alias' };
  if (labelsEquivalent(clean, line.name)) return { score: 0.95, how: 'name' };
  // A phrase the vocabulary lists for the field is that field, whatever words it carries ("Pro forma cost savings").
  const group = phraseGroup(clean);
  if (group != null && line.groups.has(group)) return { score: 0.86, how: 'synonym' };
  const blocked = extraQualifiers(clean, line.name).length > 0 || extraQualifiers(line.name, clean).length > 0;
  if (blocked) return null;
  const mine = tokensOf(clean);
  const theirs = tokensOf(line.name);
  const overlap = jaccard(mine, theirs);
  const contains = theirs.length >= 2 && theirs.every((token) => mine.includes(token));
  const within = mine.length >= 2 && mine.every((token) => theirs.includes(token));
  if (contains || within) return { score: Math.min(0.82, 0.62 + overlap * 0.25), how: 'similar' };
  if (overlap >= 0.6) return { score: Math.min(0.8, 0.5 + overlap * 0.3), how: 'similar' };
  return null;
}

const MATCH_AT = 0.6;

/** A matcher over a catalog, for readers that match labels outside a statement table (certificates). */
export function labelMatcher(catalog: CatalogLine[]): (label: string, unit?: LineUnit, kind?: TableKind) => LineMatch | null {
  const index = indexCatalog(catalog.filter((line) => !/^(STRING|DATE|BOOLEAN)$/i.test(String(line.dataType || ''))));
  return (label, unit = 'amount', kind = 'OTHER') => matchLine(cleanLabel(label), unit, kind, index);
}

/** Whether a table's own headings name periods, as a statement's do. A covenant schedule's "Amount" does not. */
export function hasPeriodHeadings(table: ReadingTable, options: PeriodOptions = {}): boolean {
  return table.columns.some((label) => {
    const period = readColumnPeriod(label, [table.title, ...table.context], options);
    return !period.change && Boolean(period.end) && period.measure !== 'UNKNOWN';
  });
}

function matchLine(clean: string, unit: LineUnit, kind: TableKind, index: IndexedLine[]): LineMatch | null {
  const scored: Array<{ line: IndexedLine; score: number; how: MatchHow }> = [];
  for (const line of index) {
    if (!unitFits(unit, line)) continue;
    const hit = scoreLine(clean, line);
    if (!hit) continue;
    let score = hit.score;
    if (kind !== 'OTHER' && line.kind === kind) score += 0.04;
    else if (kind !== 'OTHER' && line.kind !== 'OTHER' && line.kind !== kind) score -= 0.08;
    scored.push({ line, score, how: hit.how });
  }
  scored.sort((a, b) => b.score - a.score || Number(a.line.derived) - Number(b.line.derived));
  const best = scored[0];
  if (!best || best.score < MATCH_AT) return null;
  const runner = scored.find((hit) => hit.line.code !== best.line.code && hit.score >= best.score - 0.03);
  return {
    code: best.line.code,
    name: best.line.name,
    how: best.how,
    confidence: Math.round(Math.min(1, best.score) * 100) / 100,
    derived: best.line.derived,
    alternative: runner ? { code: runner.line.code, name: runner.line.name } : null,
  };
}

function tableKind(table: ReadingTable, index: IndexedLine[]): TableKind {
  const fromTitle = kindOfText([table.title, table.name, ...table.context.slice(0, 2)].join(' · '));
  if (fromTitle) return fromTitle;
  const votes = new Map<TableKind, number>();
  for (const row of table.rows) {
    if (row.heading) continue;
    const norm = normalizeLabel(cleanLabel(row.label));
    for (const line of index) {
      if (line.norm === norm && line.kind !== 'OTHER') votes.set(line.kind, (votes.get(line.kind) || 0) + 1);
    }
  }
  // A cash flow statement repeats net income and D&A; its "change in" lines decide it.
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return 'OTHER';
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) return 'OTHER';
  return ranked[0][0];
}

/* ------------------------------------------------------------ columns */

function columnPeriods(table: ReadingTable, options: ReadOptions): ColumnPeriod[] {
  const context = [table.title, ...table.context].filter(Boolean);
  const periods = table.columns.map((label) => readColumnPeriod(label, context, options));
  // A sheet or table that is a forecast, a budget or our underwritten case ("Quarterly Forecast", "Plan 2027",
  // "Underwriting case") makes every
  // column in it one, unless a column says it is actual.
  const named = `${table.name} ${table.title}`;
  const tableBasis: PeriodBasis | null = /\b(underwrit(ten|ing)|ic case|lender case|base case)\b/i.test(named) ? 'UNDERWRITTEN' : /\b(budget|plan)\b/i.test(named) ? 'BUDGET' : /\b(forecast|fcst|outlook|projection|projected)\b/i.test(named) ? 'FORECAST' : null;
  if (tableBasis) {
    periods.forEach((period, index) => {
      if (period.basis === 'ACTUAL' && !/\b(actual|act|reported)\b/i.test(table.columns[index] || '')) period.basis = tableBasis;
    });
  }
  // A column with no period of its own ("Amount") takes what the words around the table say.
  for (const period of periods) {
    if (period.change || period.end || period.measure !== 'UNKNOWN') continue;
    for (const line of context) {
      const said = readColumnPeriod(line, [], options);
      if (said.end && (said.measure === 'LTM' || said.measure === 'QUARTER' || said.measure === 'YEAR' || said.measure === 'POINT')) {
        period.end = said.end;
        period.measure = said.measure;
        period.months = said.months;
        break;
      }
      if (said.end) {
        period.end = said.end;
        period.measure = 'POINT';
        break;
      }
    }
  }
  // A budget, forecast or LTM column with no date of its own covers the period of the nearest dated column.
  periods.forEach((period, index) => {
    if (period.change || period.end) return;
    const dated = [...periods.slice(0, index)].reverse().find((other) => other.end && !other.change && (other.measure === 'QUARTER' || other.measure === 'POINT' || other.measure === 'YTD'))
      || periods.slice(index + 1).find((other) => other.end && !other.change);
    if (!dated) return;
    period.end = dated.end;
    if (period.measure === 'UNKNOWN') {
      period.measure = dated.measure;
      period.months = dated.months;
    }
    if (period.measure === 'YTD' && !period.months && period.end) period.months = ((Number(period.end.slice(5, 7)) - (options.fiscalYearEndMonth || 12) + 11) % 12) + 1;
  });
  if (!periods.some((period) => period.end) && options.periodEnd) {
    for (const period of periods) {
      if (!period.change && period.measure === 'UNKNOWN') {
        period.end = options.periodEnd;
        period.measure = 'POINT';
      }
    }
  }
  return periods;
}

function columnUse(period: ColumnPeriod): { use: ReadColumn['use']; why: string } {
  if (period.change) return { use: 'skip', why: 'A change or variance between other columns.' };
  if (!period.end) return { use: 'skip', why: 'The heading gives no period.' };
  if (period.measure === 'QUARTER') return { use: 'statement', why: 'A quarter.' };
  if (period.measure === 'POINT') {
    const end = quarterEndOf(period.end);
    return end === period.end ? { use: 'statement', why: 'Balances at a quarter end.' } : { use: 'skip', why: `Balances at ${period.end}, which is not a quarter end.` };
  }
  if (period.measure === 'LTM') return { use: 'check', why: 'Last twelve months: checked against the sum of four quarters.' };
  if (period.measure === 'YTD') return { use: 'check', why: 'Year to date: checked against the sum of its quarters.' };
  if (period.measure === 'YEAR') return { use: 'check', why: 'A full year: checked against the sum of its quarters.' };
  if (period.measure === 'MONTH') return { use: 'skip', why: 'A single month. Statements are kept by quarter.' };
  return { use: 'skip', why: 'The heading was not understood as a period.' };
}

/* ------------------------------------------------------------ reading */

const BALANCE_WORDS = /\b(cash|debt|loan|balance|outstanding|assets|liabilities|equity|receivable|payable|reserves|ending|beginning|inventory|goodwill)\b/i;

function periodWords(end: string, basis: PeriodBasis): string {
  const month = Number(end.slice(5, 7));
  return `Q${Math.ceil(month / 3)} ${end.slice(0, 4)}${basis === 'ACTUAL' ? '' : ` ${basis.toLowerCase()}`}`;
}

function place(line: ReadLine, column?: number): FindingPlace {
  return { tableId: line.tableId, page: line.page, box: column != null ? line.values[column]?.box ?? line.labelBox : line.labelBox };
}

/** How far apart two figures may be from rounding alone: half a printed step for each figure involved. */
function tolerance(step: number, inputs: number): number {
  return step * 0.5 * (Math.max(1, inputs) + 1) + 1e-6;
}

function stepOf(printed: string, unit: LineUnit, scale: number): number {
  const decimals = printed.match(/\.(\d+)/)?.[1].length ?? 0;
  const unitStep = 10 ** -decimals;
  if (unit === 'percent') return unitStep / 100;
  if (unit === 'amount') return unitStep * scale;
  return unitStep;
}

/** Read a package's statements from its tables. */
export function readStatements(tables: ReadingTable[], catalog: CatalogLine[], options: ReadOptions = {}): StatementReading {
  const index = indexCatalog(catalog.filter((line) => !/^(STRING|DATE|BOOLEAN)$/i.test(String(line.dataType || ''))));
  const byCode = new Map(index.map((line) => [line.code, line]));
  const columns: ReadColumn[] = [];
  const lines: ReadLine[] = [];
  const tableSummaries: StatementReading['tables'] = [];
  const findings: Finding[] = [];
  const statements = new Map<string, ReadStatement>();
  const periodsOf = new Map<string, ColumnPeriod[]>();
  const kindOf = new Map<string, TableKind>();
  const scaleOfTable = new Map<string, number>();
  const unscaledTables: string[] = [];
  const assumedQuarters = new Set<string>();
  const costsInParentheses = new Map<string, Array<{ label: string; box: TextBox | null }>>();
  const rules = compileRules(options.rules);
  // How each column is used, with the map's overrides applied: the statements are built from these.
  const usesOf = new Map<string, Array<ReadColumn['use']>>();

  for (const table of tables) {
    const tableRule = rules.table(table);
    const periods = columnPeriods(table, options);
    periodsOf.set(table.id, periods);
    const kind = tableRule?.kind || tableKind(table, index);
    kindOf.set(table.id, kind);
    const scaleText = (tableRule?.scaleText ?? null) || table.scaleText || options.documentScaleText || null;
    const scale = scaleOf(scaleText);
    scaleOfTable.set(table.id, scale);
    if (tableRule?.skip) {
      // The map leaves the whole table out: nothing on it is read, loaded or checked.
      periodsOf.set(table.id, []);
      usesOf.set(table.id, []);
      tableSummaries.push({ id: table.id, name: table.name, page: table.page, title: table.title, scale, kind, lines: 0, skipped: true });
      continue;
    }
    if (!scaleText) unscaledTables.push(table.id);
    const uses: Array<ReadColumn['use']> = [];
    periods.forEach((period, columnIndex) => {
      const label = table.columns[columnIndex] || '';
      const columnRule = rules.column(table, columnIndex, label);
      if (columnRule?.basis) period.basis = columnRule.basis;
      const read = columnUse(period);
      const use = columnRule?.use || read.use;
      const why = columnRule?.use && columnRule.use !== read.use ? `Set on the extraction map (the reader would have: ${read.why.charAt(0).toLowerCase()}${read.why.slice(1)})` : read.why;
      uses.push(use);
      columns.push({ tableId: table.id, index: columnIndex, label, period, use, why });
    });
    usesOf.set(table.id, uses);

    let count = 0;
    let parent = '';
    table.rows.forEach((row, rowIndex) => {
      if (row.heading || !row.label) return;
      const figures = row.values.map((value) => (value ? readFigure(value) : null));
      if (!figures.some((figure) => figure && figure.value != null)) return;
      let clean = cleanLabel(row.label);
      // "of which restricted" under "Cash and cash equivalents" is restricted cash.
      const part = clean.match(/^(?:of which|thereof|including|incl\.?)\s+(.+)$/i);
      if (part && parent) clean = `${part[1]} ${parent.split(/\s+/)[0].toLowerCase()}`;
      else parent = clean;
      // "Less: restricted cash (8,938)" prints a deduction: the line itself is 8,938.
      const deducted = SUBTRACTING.test(splitLineNumber(row.label).rest);
      // An income statement that prints its costs in parentheses: "Cost of revenue (11,418)" is a cost of 11,418.
      const amounts = figures.filter((figure): figure is NonNullable<typeof figure> => Boolean(figure && figure.value != null && figure.unit !== 'percent'));
      const costInParentheses = kind === 'INCOME' && !deducted && amounts.length > 0 && amounts.every((figure) => (figure.value as number) < 0)
        && COST_LINE.test(clean) && !NOT_A_COST.test(clean);
      const unit = lineUnit(clean, figures);
      // The map's choice for the line wins: a field, or left out on purpose.
      const lineRule = rules.line(table, clean);
      const forced = lineRule?.code ? byCode.get(lineRule.code) : undefined;
      const match: LineMatch | null = lineRule === undefined
        ? matchLine(clean, unit, kind, index)
        : forced
          ? { code: forced.code, name: forced.name, how: 'map', confidence: 1, derived: forced.derived, alternative: null }
          : null;
      const values: Array<ReadValue | null> = row.values.map((printed, columnIndex) => {
        const figure = figures[columnIndex];
        if (!printed || !figure) return null;
        let value = figure.value;
        if (value != null) {
          if ((deducted || costInParentheses) && value < 0) value = -value;
          // The map's flip comes last, so it also turns a cost read from parentheses back into a credit.
          if (lineRule?.flip) value = -value;
          if (unit === 'percent' && figure.unit === 'percent') value = value / 100;
          else if (unit === 'amount' && figure.unit === 'amount') value = value * scale;
        }
        return { value, printed, box: row.boxes[columnIndex] ?? null, step: stepOf(printed, unit, scale) };
      });
      if (costInParentheses && match && !lineRule?.flip) {
        const list = costsInParentheses.get(table.id) || [];
        list.push({ label: row.label, box: row.labelBox ?? null });
        costsInParentheses.set(table.id, list);
      }
      lines.push({ tableId: table.id, page: table.page, row: rowIndex, label: row.label, clean, lineNo: row.lineNo, section: row.section, marks: row.marks, labelBox: row.labelBox, unit, match, values, ...(lineRule && !lineRule.code ? { leftOut: true } : {}) });
      count += 1;
    });
    tableSummaries.push({ id: table.id, name: table.name, page: table.page, title: table.title, scale, kind, lines: count });
  }

  // Twelve-month columns (LTM, full year), by period end, basis and period type, apart from the quarters.
  const twelveMonths = new Map<string, ReadStatement>();
  const twelveFor = (end: string, basis: PeriodBasis, periodType: 'LTM' | 'YEAR') => {
    const key = `${end}|${basis}|${periodType}`;
    let found = twelveMonths.get(key);
    if (!found) {
      found = { end, basis, periodType, figures: {}, calculated: {} };
      twelveMonths.set(key, found);
    }
    return found;
  };
  // Statements: each quarter or balance column, by quarter end and basis.
  const keyOf = (end: string, basis: PeriodBasis) => `${end}|${basis}`;
  const statementFor = (end: string, basis: PeriodBasis) => {
    const key = keyOf(end, basis);
    let found = statements.get(key);
    if (!found) {
      found = { end, basis, figures: {}, calculated: {} };
      statements.set(key, found);
    }
    return found;
  };
  for (const line of lines) {
    if (!line.match) continue;
    const field = byCode.get(line.match.code);
    if (!field) continue;
    const periods = periodsOf.get(line.tableId) || [];
    const tableKindHere = kindOf.get(line.tableId) || 'OTHER';
    line.values.forEach((cell, columnIndex) => {
      const period = periods[columnIndex];
      if (cell && cell.value != null && period?.end && !period.change && (period.measure === 'LTM' || period.measure === 'YEAR')) {
        const twelve = twelveFor(period.end, period.basis, period.measure);
        const into = field.derived ? twelve.calculated : twelve.figures;
        if (!into[field.code]) {
          into[field.code] = { code: field.code, value: cell.value, label: line.label, tableId: line.tableId, page: line.page, row: line.row, column: columnIndex, box: cell.box, how: line.match!.how, step: cell.step };
        }
        return;
      }
      if (!cell || cell.value == null || !period || (usesOf.get(line.tableId) || [])[columnIndex] !== 'statement' || !period.end) return;
      const end = period.measure === 'POINT' ? quarterEndOf(period.end) : period.end;
      // A flow in a column of balances is not that quarter's flow, unless the column is a statement's period:
      // a period end column, or a dated column of an income or cash flow statement.
      if (period.measure === 'POINT' && String(field.rollup || '').toUpperCase() === 'SUM') {
        const table = tables.find((one) => one.id === line.tableId);
        const statementPeriod = Boolean(table?.periodsAreStatements) || tableKindHere === 'INCOME' || tableKindHere === 'CASH_FLOW';
        if (!statementPeriod) return;
        assumedQuarters.add(`${line.tableId}|${columnIndex}`);
      }
      const statement = statementFor(end, period.basis);
      const figure: StatementFigure = {
        code: field.code,
        value: cell.value,
        label: line.label,
        tableId: line.tableId,
        page: line.page,
        row: line.row,
        column: columnIndex,
        box: cell.box,
        how: line.match!.how,
        step: cell.step,
      };
      const into = field.derived ? statement.calculated : statement.figures;
      const existing = into[field.code];
      if (!existing) {
        into[field.code] = figure;
        return;
      }
      if (Math.abs(existing.value - figure.value) > tolerance(Math.max(existing.step, figure.step), 1)) {
        findings.push({
          kind: 'conflict',
          severity: 'problem',
          title: `${field.name} for ${periodWords(end, period.basis)} is printed two ways`,
          detail: `"${existing.label}" gives ${formatValue(existing.value)} and "${figure.label}" gives ${formatValue(figure.value)}. The first is kept; the other is a question for the borrower.`,
          code: field.code,
          codeName: field.name,
          label: line.label,
          where: [
            { tableId: existing.tableId, page: existing.page, box: existing.box },
            { tableId: figure.tableId, page: figure.page, box: figure.box },
          ],
        });
        return;
      }
      // The same figure twice: keep the finer one (thousands over a rounded millions page), then the one
      // from the statement it belongs to.
      if (figure.step < existing.step) into[field.code] = figure;
      else if (figure.step === existing.step && field.kind === tableKindHere && field.kind !== kindOf.get(existing.tableId)) into[field.code] = figure;
    });
  }

  const ordered = [...statements.values()].sort((a, b) => a.end.localeCompare(b.end) || a.basis.localeCompare(b.basis));
  const checks: ReadCheck[] = [];

  // Lines the platform calculates, against its own formula over the file's figures.
  if (options.register?.length) {
    const attributes = statementAttributesFromRegister(options.register);
    const dependencies = new Map(options.register.map((row) => [row.attributeCode, row.derivationDependencies || []]));
    const formulas = new Map(options.register.map((row) => [row.attributeCode, row.derivationFormula || '']));
    const leaves = (code: string, seen = new Set<string>()): string[] => {
      if (seen.has(code)) return [];
      seen.add(code);
      const inputs = dependencies.get(code) || [];
      if (!formulas.get(code)) return [code];
      return inputs.flatMap((input) => leaves(input, seen));
    };
    // A running total needs every quarter since the first; a file never holds them all.
    const runsFromStart = (code: string, seen = new Set<string>()): boolean => {
      if (seen.has(code)) return false;
      seen.add(code);
      if (/"cumsum"/.test(formulas.get(code) || '')) return true;
      return (dependencies.get(code) || []).some((input) => runsFromStart(input, seen));
    };
    const looksBack = (code: string, seen = new Set<string>()): boolean => {
      if (seen.has(code)) return false;
      seen.add(code);
      if (/"(prior|trail|cumsum|when_prior)"/.test(formulas.get(code) || '')) return true;
      return (dependencies.get(code) || []).some((input) => looksBack(input, seen));
    };
    for (const basis of ['ACTUAL', 'BUDGET', 'FORECAST', 'UNDERWRITTEN'] as PeriodBasis[]) {
      const series = ordered.filter((statement) => statement.basis === basis);
      if (!series.length) continue;
      const projection = projectStatementBook(
        series.map((statement) => ({ end: statement.end, values: Object.fromEntries(Object.entries(statement.figures).map(([code, figure]) => [code, figure.value])) })),
        attributes,
        '9999-12-31',
        'quarter',
      );
      const columnAt = new Map(projection.columns.map((column) => [column.end.slice(0, 10), column]));
      for (const statement of series) {
        const column = columnAt.get(statement.end);
        if (!column) continue;
        const previous = series.find((other) => other.end === shiftQuarter(statement.end, -1));
        for (const [code, printed] of Object.entries(statement.calculated)) {
          const computed = column.values[code];
          if (computed == null || !Number.isFinite(computed)) continue;
          const needed = [...new Set(leaves(code))];
          if (!needed.length || needed.some((leaf) => statement.figures[leaf] == null)) continue;
          if (runsFromStart(code)) continue;
          if (looksBack(code) && (!previous || needed.some((leaf) => previous.figures[leaf] == null))) continue;
          const field = byCode.get(code);
          const isRatio = field?.unitKind === 'percent' || field?.unitKind === 'multiple';
          const step = Math.max(printed.step, ...needed.map((leaf) => statement.figures[leaf]?.step || 0));
          const allowed = isRatio ? Math.max(0.0015, step) : tolerance(step, needed.length);
          const ties = Math.abs(computed - printed.value) <= allowed;
          const where = { tableId: printed.tableId, page: printed.page, box: printed.box };
          checks.push({ kind: 'calculation', code, label: printed.label, period: periodWords(statement.end, basis), printed: printed.value, expected: computed, ties, where });
          if (!ties) {
            findings.push({
              kind: 'calculation_differs',
              severity: 'problem',
              title: `${field?.name || code} for ${periodWords(statement.end, basis)} does not follow from the file's own lines`,
              detail: `The file prints ${formatValue(printed.value, isRatio)}; the platform's formula on the file's figures gives ${formatValue(computed, isRatio)}, a difference of ${formatValue(printed.value - computed, isRatio)}. Both are kept: the file's figure as reported, and the platform's calculation, which is the value in use.`,
              code,
              codeName: field?.name,
              label: printed.label,
              where: [where],
            });
          }
        }
      }
    }
  }

  // Year to date, last twelve months and full years, against the quarters.
  const quarterValue = (line: ReadLine, end: string, basis: PeriodBasis): number | null => {
    if (line.match) {
      const statement = statements.get(keyOf(end, basis));
      const figure = statement?.figures[line.match.code] ?? statement?.calculated[line.match.code];
      if (figure) return figure.value;
    }
    // A line with no field: the same label in a quarter column of any table.
    for (const other of lines) {
      if (other.clean.toLowerCase() !== line.clean.toLowerCase()) continue;
      const periods = periodsOf.get(other.tableId) || [];
      for (let columnIndex = 0; columnIndex < periods.length; columnIndex += 1) {
        const period = periods[columnIndex];
        if (period.measure === 'QUARTER' && period.end === end && period.basis === basis && !period.change) {
          const value = other.values[columnIndex]?.value;
          if (value != null) return value;
        }
      }
    }
    return null;
  };
  for (const line of lines) {
    if (line.unit !== 'amount') continue;
    const periods = periodsOf.get(line.tableId) || [];
    const field = line.match ? byCode.get(line.match.code) : null;
    const rollup = String(field?.rollup || '').toUpperCase();
    const isBalance = field ? rollup === 'PERIOD_END' || (rollup !== 'SUM' && BALANCE_WORDS.test(line.clean)) : BALANCE_WORDS.test(line.clean);
    line.values.forEach((cell, columnIndex) => {
      const period = periods[columnIndex];
      if (!cell || cell.value == null || !period?.end || period.change) return;
      if (!['LTM', 'YTD', 'YEAR'].includes(period.measure)) return;
      const quarters = period.measure === 'YTD' ? Math.round((period.months || 3) / 3) : 4;
      const opening = /\b(beginning|opening|start)\b/i.test(line.clean);
      const pointValue = quarterValue(line, opening ? shiftQuarter(period.end, -(quarters - 1)) : period.end, period.basis);
      let sumValue: number | null = 0;
      for (let step = 0; step < quarters; step += 1) {
        const value = quarterValue(line, shiftQuarter(period.end, -step), period.basis);
        if (value == null) {
          sumValue = null;
          break;
        }
        sumValue += value;
      }
      const allowed = tolerance(cell.step, quarters);
      const tiesSum = sumValue != null && Math.abs(sumValue - cell.value) <= allowed;
      const tiesPoint = pointValue != null && Math.abs(pointValue - cell.value) <= allowed;
      // A field says which it should be; a line with no field, or one that could be either, ties if either does.
      const known = field ? (rollup === 'SUM' ? 'sum' : rollup === 'PERIOD_END' ? 'balance' : null) : null;
      const kindHere = opening ? 'balance' : known || (tiesSum ? 'sum' : tiesPoint ? 'balance' : isBalance ? 'balance' : 'sum');
      const expected = kindHere === 'sum' ? sumValue : pointValue;
      if (expected == null) return;
      const ties = kindHere === 'sum' ? tiesSum : tiesPoint;
      const where = place(line, columnIndex);
      checks.push({ kind: kindHere, code: line.match?.code ?? null, label: line.label, period: `${period.label}`, printed: cell.value, expected, ties, where });
      if (!ties) {
        findings.push({
          kind: 'sum_differs',
          severity: 'problem',
          title: `"${line.clean}" for ${period.label} is not ${kindHere === 'balance' ? 'the balance at its end' : 'the sum of its quarters'}`,
          detail: `The file prints ${formatValue(cell.value)}; its quarters give ${formatValue(expected)}, a difference of ${formatValue(cell.value - expected)}.`,
          label: line.label,
          code: line.match?.code,
          where: [where],
        });
      }
    });
  }

  // Lines the data model has no place for, and lines the borrower renamed.
  const byLabel = new Map<string, ReadLine[]>();
  for (const line of lines) {
    const key = normalizeLabel(line.clean);
    byLabel.set(key, [...(byLabel.get(key) || []), line]);
  }
  for (const [, group] of byLabel) {
    const first = group[0];
    const figures = group.flatMap((line) => {
      const periods = periodsOf.get(line.tableId) || [];
      return line.values.map((cell, columnIndex) => (cell && periods[columnIndex] && !periods[columnIndex].change ? { period: periods[columnIndex].label, printed: cell.printed, value: cell.value } : null)).filter(Boolean) as NonNullable<Finding['figures']>;
    }).slice(0, 6);
    const where = group.map((line) => place(line));
    const pages = [...new Set(group.map((line) => line.page).filter((page) => page != null))];
    const onPages = pages.length ? ` (page${pages.length === 1 ? '' : 's'} ${pages.join(', ')})` : '';
    // A covenant's figure or limit in a package ("Total leverage ratio", "Maximum permitted") is the
    // certificate's to compare, not a statement line the data model lacks.
    if (group.every((line) => line.leftOut)) continue;
    if (!first.match && (metricOf(first.clean)?.code || /^(maximum|minimum)\s+(permitted|required)\b|\bheadroom\b|\bcushion\b/i.test(first.clean))) continue;
    if (!first.match) {
      findings.push({
        kind: 'not_in_model',
        severity: 'review',
        title: `"${first.clean}" has no field in the data model`,
        detail: `The file reports it${onPages}, and no statement field holds it, so it is not loaded. Add a field for it, or record that it is not needed.`,
        label: first.clean,
        figures,
        where,
      });
      continue;
    }
    const match = first.match;
    if (match.how === 'synonym' || match.how === 'similar') {
      findings.push({
        kind: 'renamed',
        severity: 'review',
        title: `"${first.clean}" looks like ${match.name} under another name`,
        detail: `Read as ${match.name}${match.how === 'synonym' ? ' because finance packages use both words for it' : ' because the words are nearly the same'}${onPages}.${match.alternative ? ` It could also be ${match.alternative.name}.` : ''} Confirm it, and keep "${first.clean}" as an alias so the next file maps itself.`,
        label: first.clean,
        code: match.code,
        codeName: match.name,
        figures,
        where,
      });
    } else if (match.how === 'alias') {
      findings.push({
        kind: 'known_alias',
        severity: 'info',
        title: `"${first.clean}" is the borrower's name for ${match.name}`,
        detail: 'A stored alias says so.',
        label: first.clean,
        code: match.code,
        codeName: match.name,
        where,
      });
    } else if (match.alternative && match.how === 'name' && match.confidence < 1) {
      findings.push({
        kind: 'ambiguous',
        severity: 'review',
        title: `"${first.clean}" fits ${match.name} and ${match.alternative.name}`,
        detail: `It was read as ${match.name}. Check it on the mapping screen.`,
        label: first.clean,
        code: match.code,
        codeName: match.name,
        where,
      });
    }
  }

  for (const column of columns) {
    if (column.use === 'skip' && column.why.includes('not understood') && column.label) {
      findings.push({
        kind: 'column_unread',
        severity: 'review',
        title: `The column "${column.label}" was not read as a period`,
        detail: 'Its figures are not loaded or checked. Say what period it covers if it matters.',
        where: [{ tableId: column.tableId, page: tables.find((table) => table.id === column.tableId)?.page ?? null, box: null }],
      });
    }
  }
  if (costsInParentheses.size) {
    const all = [...costsInParentheses.values()].flat();
    findings.push({
      kind: 'costs_printed_negative',
      severity: 'info',
      title: `${all.length} cost line${all.length === 1 ? ' is' : 's are'} printed in parentheses and ${all.length === 1 ? 'was' : 'were'} read as positive costs`,
      detail: `${all.slice(0, 6).map((line) => `"${line.label}"`).join(', ')}${all.length > 6 ? ' and others' : ''}. Costs are kept as positive amounts, so EBITDA and the covenant figures subtract them. If a line is really a credit, flip it on the extraction map.`,
      where: [...costsInParentheses.entries()].flatMap(([tableId, list]) => list.map((line) => ({ tableId, page: tables.find((table) => table.id === tableId)?.page ?? null, box: line.box }))),
    });
  }
  if (assumedQuarters.size) {
    const labels = [...assumedQuarters].map((key) => {
      const [tableId, index] = key.split('|');
      return columns.find((column) => column.tableId === tableId && column.index === Number(index))?.label || '';
    });
    findings.push({
      kind: 'period_assumed',
      severity: 'review',
      title: `${labels.length} column${labels.length === 1 ? '' : 's'} give a date and no period, and were read as the quarter to that date`,
      detail: `${labels.filter(Boolean).slice(0, 6).map((label) => `"${label}"`).join(', ')}. If the figures cover a year or year to date, say so before loading.`,
      where: [...assumedQuarters].map((key) => ({ tableId: key.split('|')[0], page: tables.find((table) => table.id === key.split('|')[0])?.page ?? null, box: null })),
    });
  }
  const unscaled = unscaledTables.filter((id) => lines.some((line) => line.tableId === id && line.unit === 'amount' && line.match));
  if (unscaled.length) {
    findings.push({
      kind: 'scale_assumed',
      severity: 'review',
      title: 'The file does not say whether its figures are in thousands or millions',
      detail: `Figures in ${unscaled.length} table${unscaled.length === 1 ? '' : 's'} were read as printed. Confirm the units before loading.`,
      where: unscaled.map((id) => ({ tableId: id, page: tables.find((table) => table.id === id)?.page ?? null, box: null })),
    });
  }

  const actualEnds = ordered.filter((statement) => statement.basis === 'ACTUAL' && Object.keys(statement.figures).length > 0).map((statement) => statement.end);
  const periodEnd = options.periodEnd && actualEnds.includes(options.periodEnd) ? options.periodEnd : actualEnds[actualEnds.length - 1] || options.periodEnd || null;

  const twelve = [...twelveMonths.values()].filter((statement) => Object.keys(statement.figures).length > 0)
    .sort((a, b) => a.end.localeCompare(b.end) || a.basis.localeCompare(b.basis));
  return { tables: tableSummaries, columns, lines, statements: ordered, twelveMonths: twelve, checks, findings, periodEnd };
}

export function formatValue(value: number, ratio = false): string {
  if (ratio) return `${(value * 100).toFixed(1)}%`;
  const rounded = Math.round(value);
  return rounded < 0 ? `(${Math.abs(rounded).toLocaleString('en-US')})` : rounded.toLocaleString('en-US');
}

/* ------------------------------------------------------------ names */

const DOCUMENT_WORDS = /\b(page|confidential|sample|illustrative|unaudited|audited|quarter|quarterly|report|reporting|package|certificate|schedule|statement|statements|usd|thousands|millions|draft|prepared|board|directors|letter|management|financial|covenant|compliance|period|ended|fiscal|year|strictly|data|document|contents|appendix|exhibit|section|table|budget|forecast|outlook|dashboard|performance)\b/i;
const ENTITY_TAIL = /\s+(and|&)\s+(its\s+)?(consolidated\s+)?subsidiaries$/i;

/** Letters set apart for display: "C O R M O R A N T". The last pair may be kerned together ("S U P P LY"). */
const LETTER_SPACED = /^(?:[A-Z0-9&] ){2,}[A-Z0-9&]{1,2}$/;

/**
 * A line's words as a reader sees them. A cover that sets each word's letters
 * apart prints each word as its own run, so each run is closed up and the words
 * keep a space between them: "C O R M O R A N T" "S U P P L Y" is Cormorant Supply.
 */
function readableText(line: PageLine): string {
  if (!line.cells?.length) return line.text;
  let out = '';
  let lastSpaced = false;
  for (const cell of line.cells) {
    const text = cell.text.trim();
    const spaced = LETTER_SPACED.test(text);
    const word = spaced ? titleWord(text.replace(/ /g, '')) : text;
    // A spaced-out word beside ordinary text is a phrase of its own ("... · Cormorant Supply").
    out += out ? (spaced !== lastSpaced ? '   ' : ' ') + word : word;
    lastSpaced = spaced;
  }
  return out;
}

function titleWord(word: string): string {
  return word.length <= 3 ? word : word.charAt(0) + word.slice(1).toLowerCase();
}

/**
 * The borrower a file name gives, for a file whose pages never name it:
 * "Cormorant_Supply_3Q26_Financial_Data.xlsx" is Cormorant Supply. The words
 * before the first that has a digit or that files use about themselves.
 */
export function nameFromFileName(fileName: string): string | null {
  const words = fileName.replace(/\.[a-z0-9]{2,5}$/i, '').split(/[\s_\-.]+/).filter(Boolean);
  const kept: string[] = [];
  for (const word of words) {
    if (/\d/.test(word) || DOCUMENT_WORDS.test(word) || /^(q[1-4]|fy|ltm|ytd|qbr|review|business|cert|final|financials|financial|v\d*)$/i.test(word)) break;
    kept.push(/^[a-z]/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word);
  }
  return kept.length && kept.length <= 6 ? kept.join(' ') : null;
}

/**
 * Names the document is about: phrases in its running headers and footers, its
 * cover and its table captions. Most repeated first. A phrase with a date, a
 * number or a word documents use about themselves is left out.
 */
export function namesInDocument(lines: PageLine[]): string[] {
  const counts = new Map<string, { name: string; pages: Set<number>; count: number }>();
  const pages = new Set(lines.map((line) => line.page));
  const firstPage = Math.min(...pages);
  for (const line of lines) {
    const pieces = readableText(line).split(/\s+[·|•–—]\s+|\s{3,}/);
    for (const raw of pieces) {
      let piece = raw.replace(ENTITY_TAIL, '').replace(/[.,;:]+$/, '').trim();
      piece = piece.replace(/^(from|to|prepared for|by)\s*:?\s+/i, '').replace(/,?\s+as\s+(borrower|issuer|company|parent)$/i, '').trim();
      const words = piece.split(/\s+/);
      if (words.length < 1 || words.length > 6 || piece.length < 3) continue;
      if (/\d/.test(piece) || DOCUMENT_WORDS.test(piece)) continue;
      if (!words.every((word) => /^[A-Z&]/.test(word) || /^(of|and|the|de|du|la|&)$/i.test(word))) continue;
      if (words.length === 1 && piece === piece.toUpperCase()) continue;
      const key = piece.toLowerCase();
      const entry = counts.get(key) || { name: piece, pages: new Set<number>(), count: 0 };
      entry.pages.add(line.page);
      entry.count += line.page === firstPage ? 2 : 1;
      counts.set(key, entry);
    }
  }
  return [...counts.values()]
    .filter((entry) => entry.pages.size >= 2 || entry.count >= 2)
    .sort((a, b) => b.pages.size - a.pages.size || b.count - a.count)
    .map((entry) => entry.name)
    .slice(0, 8);
}
