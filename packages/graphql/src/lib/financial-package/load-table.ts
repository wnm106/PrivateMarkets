/**
 * The statements a package was read into, as one table the standard import can
 * map, stage, check and promote: one row per statement, one column per field.
 *
 * Every figure keeps the box it was read from, so the mapping and quality
 * screens point at the page. A reported quarter is a statement of the issuer;
 * a budget or forecast quarter is a statement of its own, linked to the issuer
 * as a plan, so a reported quarter that arrives later never lands on it.
 *
 * Every row gives the statement's whole key: its issuer, period end, period
 * type and basis (identifier STATEMENT_KEY). The import matches on the key, so
 * a row loads onto the statement on file with the same four whatever code it
 * carries, and a row without them is not loaded.
 *
 * Each column carries a hint saying where it goes, which the mapping screen
 * shows for a person to confirm. Nothing is loaded here.
 *
 * Pure.
 */

import type { TextBox } from './page-lines';
import type { PeriodBasis } from './periods';
import type { CatalogLine, ReadStatement, StatementReading } from './statement-reading';
import { BASIS_FIELD, PERIOD_TYPE_FIELD, PLAN_STATEMENT_LINK } from '../statement-book';

export const STATEMENT_DOMAIN = 'STATEMENT_PERIOD';
export const ISSUER_DOMAIN = 'ISSUER';
export const REPORTED_LINK = 'STATEMENT_ISSUER';
export const PLAN_LINK = PLAN_STATEMENT_LINK;
export const PERIOD_END_FIELD = 'STATEMENT_END';
export { BASIS_FIELD, PERIOD_TYPE_FIELD };

/** How long a period a statement covers, as STATEMENT_PERIOD_TYPE holds it. */
export type StatementPeriodType = 'MONTH' | 'QUARTER' | 'YTD' | 'LTM' | 'YEAR';
/**
 * The reader keeps statements by quarter: a year-to-date column is checked against its quarters, and a month is
 * skipped (statement-reading.ts). A twelve-month or full-year column is checked against its quarters too, and is
 * also loaded as its own statement with period type LTM or YEAR, where the twelve months start from when fewer than
 * four quarters are on file.
 */
export const READ_PERIOD_TYPE: StatementPeriodType = 'QUARTER';

export const LOAD_TABLE_ID = 'statements-by-period';
export const LINES_TABLE_ID = 'lines-in-file';

export const COLUMN = {
  statement: 'Statement',
  name: 'Statement name',
  borrower: 'Borrower',
  planOf: 'Plan of',
  periodEnd: 'Period end',
  periodType: 'Period type',
  basis: 'Basis',
  asOf: 'As of',
} as const;

export interface CellBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  precision: 'cell' | 'row' | 'table';
}

export interface LoadHint {
  sourceColumn: string;
  role: 'identity' | 'name' | 'parent' | 'attribute' | 'as_of';
  domainCode: string | null;
  attributeCode: string | null;
  parentDomainCode: string | null;
  relationshipCode?: string | null;
  confidence: number;
  reason: string;
}

export interface LoadTable {
  id: string;
  name: string;
  headers: string[];
  rows: Record<string, string>[];
  locations: Array<Array<CellBox | null>>;
  pages?: Array<{ page: number; width: number; height: number }>;
  hints: LoadHint[];
}

/** The record a statement loads onto: one on file, or a new one. */
export interface StatementRecord {
  code: string;
  name: string;
  existing: boolean;
}

export interface LoadPlan {
  issuer: { code: string; name: string };
  /** The record for a period end, basis and period type: the issuer's statement with that key, or a new one. */
  recordFor: (end: string, basis: PeriodBasis, periodType?: StatementPeriodType) => StatementRecord;
  catalog: CatalogLine[];
  pages?: Array<{ page: number; width: number; height: number }>;
}

function cellBox(box: TextBox | null): CellBox | null {
  return box ? { page: box.page, x: box.x, y: box.y, w: box.w, h: box.h, precision: 'cell' } : null;
}

function plain(value: number): string {
  // Whole units for amounts, enough places for a ratio.
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6);
}

/** The statements as a table to load, with where each column goes. */
export function statementLoadTable(reading: StatementReading, plan: LoadPlan): LoadTable {
  const byCode = new Map(plan.catalog.map((line) => [line.code, line]));
  // A line the platform calculates is loaded too, as the borrower reported it: the calculation is the value in
  // use whenever it works out, and the reported figure is kept beside it for the record and for comparison.
  const figuresOf = (statement: ReadStatement) => ({ ...statement.calculated, ...statement.figures });
  // Quarters, then twelve-month columns (LTM, full year) as statements of their own period type.
  const statements = [...reading.statements, ...(reading.twelveMonths || [])].filter((statement) => Object.keys(figuresOf(statement)).length > 0);
  const codes = [...new Set(statements.flatMap((statement) => Object.keys(figuresOf(statement))))]
    .filter((code) => byCode.has(code))
    .sort((a, b) => (plan.catalog.findIndex((line) => line.code === a)) - (plan.catalog.findIndex((line) => line.code === b)));

  const used = new Set<string>(Object.values(COLUMN));
  const headerOf = new Map<string, string>();
  for (const code of codes) {
    const name = byCode.get(code)!.name;
    const header = used.has(name) ? `${name} (${code})` : name;
    used.add(header);
    headerOf.set(code, header);
  }
  const hasPlans = statements.some((statement) => statement.basis !== 'ACTUAL');
  const fixed = [COLUMN.statement, COLUMN.name, COLUMN.borrower, ...(hasPlans ? [COLUMN.planOf] : []), COLUMN.periodEnd, COLUMN.periodType, COLUMN.basis, COLUMN.asOf];
  const headers = [...fixed, ...codes.map((code) => headerOf.get(code)!)];

  const rows: Record<string, string>[] = [];
  const locations: Array<Array<CellBox | null>> = [];
  const ordered = [...statements].sort((a, b) => a.basis.localeCompare(b.basis) || a.end.localeCompare(b.end) || (a.periodType || '').localeCompare(b.periodType || ''));
  for (const statement of ordered) {
    const periodType: StatementPeriodType = statement.periodType || READ_PERIOD_TYPE;
    const record = plan.recordFor(statement.end, statement.basis, periodType);
    const plan_ = statement.basis !== 'ACTUAL';
    const row: Record<string, string> = {
      [COLUMN.statement]: record.code,
      [COLUMN.name]: record.name,
      [COLUMN.borrower]: plan_ ? '' : plan.issuer.name,
      [COLUMN.periodEnd]: statement.end,
      [COLUMN.periodType]: periodType,
      [COLUMN.basis]: statement.basis,
      [COLUMN.asOf]: statement.end,
    };
    if (hasPlans) row[COLUMN.planOf] = plan_ ? plan.issuer.name : '';
    const boxes: Array<CellBox | null> = headers.map(() => null);
    const all = figuresOf(statement);
    for (const code of codes) {
      const figure = all[code];
      const header = headerOf.get(code)!;
      row[header] = figure ? plain(figure.value) : '';
      if (figure) boxes[headers.indexOf(header)] = cellBox(figure.box);
    }
    rows.push(row);
    locations.push(boxes);
  }

  const hints: LoadHint[] = [
    { sourceColumn: COLUMN.statement, role: 'identity', domainCode: STATEMENT_DOMAIN, attributeCode: null, parentDomainCode: null, confidence: 0.99, reason: 'The statement each row loads onto: the one on file for the quarter, or a new one.' },
    { sourceColumn: COLUMN.name, role: 'name', domainCode: STATEMENT_DOMAIN, attributeCode: null, parentDomainCode: null, confidence: 0.99, reason: "The statement's name." },
    { sourceColumn: COLUMN.borrower, role: 'parent', domainCode: STATEMENT_DOMAIN, attributeCode: null, parentDomainCode: ISSUER_DOMAIN, relationshipCode: REPORTED_LINK, confidence: 0.99, reason: 'A reported quarter is a statement of the borrower.' },
    { sourceColumn: COLUMN.periodEnd, role: 'attribute', domainCode: STATEMENT_DOMAIN, attributeCode: PERIOD_END_FIELD, parentDomainCode: null, confidence: 0.99, reason: 'The quarter end, read from the column headings. Part of the statement\'s key.' },
    { sourceColumn: COLUMN.periodType, role: 'attribute', domainCode: STATEMENT_DOMAIN, attributeCode: PERIOD_TYPE_FIELD, parentDomainCode: null, confidence: 0.99, reason: 'Statements are kept by quarter; a twelve-month column loads as LTM or YEAR. Part of the statement\'s key.' },
    { sourceColumn: COLUMN.basis, role: 'attribute', domainCode: STATEMENT_DOMAIN, attributeCode: BASIS_FIELD, parentDomainCode: null, confidence: 0.99, reason: 'Actual, Budget or Forecast, read from the column headings. Part of the statement\'s key.' },
    { sourceColumn: COLUMN.asOf, role: 'as_of', domainCode: null, attributeCode: null, parentDomainCode: null, confidence: 0.99, reason: "Each statement's figures are dated from its own quarter end, so a restated quarter restates that quarter." },
  ];
  if (hasPlans) {
    hints.push(
      { sourceColumn: COLUMN.planOf, role: 'parent', domainCode: STATEMENT_DOMAIN, attributeCode: null, parentDomainCode: ISSUER_DOMAIN, relationshipCode: PLAN_LINK, confidence: 0.99, reason: 'A budget or forecast quarter is a plan of the borrower, kept apart from its reported quarters.' },
    );
  }
  for (const code of codes) {
    const line = byCode.get(code)!;
    const labels = [...new Set(statements.map((statement) => figuresOf(statement)[code]?.label).filter(Boolean))];
    const how = statements.map((statement) => figuresOf(statement)[code]?.how).find(Boolean);
    hints.push({
      sourceColumn: headerOf.get(code)!,
      role: 'attribute',
      domainCode: STATEMENT_DOMAIN,
      attributeCode: code,
      parentDomainCode: null,
      confidence: how === 'name' || how === 'alias' || how === 'map' ? 0.98 : 0.8,
      reason: `Read from "${labels.join('", "')}"${how === 'synonym' || how === 'similar' ? `, which the borrower calls what the platform calls ${line.name}` : how === 'map' ? `, sent to ${line.name} by the file's extraction map` : ''}.${line.derived ? ' The platform calculates it: its calculation is the value in use whenever it works out, and this figure is kept as the borrower reported it.' : ''}`,
    });
  }

  return { id: LOAD_TABLE_ID, name: 'Statements by period', headers, rows, locations, pages: plan.pages, hints };
}

/** Every line the package holds, what it was read as, and why, with the box of its label. */
export function linesTable(reading: StatementReading, pages?: LoadTable['pages']): LoadTable {
  const headers = ['Line', 'Page', 'Table', 'Read as', 'How', 'Loaded', 'Note'];
  const tableName = new Map(reading.tables.map((table) => [table.id, table.title || table.name]));
  const flagged = new Map<string, string>();
  for (const finding of reading.findings) {
    if (finding.label && (finding.kind === 'not_in_model' || finding.kind === 'renamed' || finding.kind === 'ambiguous')) flagged.set(finding.label.toLowerCase(), finding.title);
  }
  const rows: Record<string, string>[] = [];
  const locations: Array<Array<CellBox | null>> = [];
  for (const line of reading.lines) {
    const loaded = line.match ? (line.match.derived ? 'Loaded as reported; the platform calculates it' : 'Loaded') : 'Not loaded';
    rows.push({
      Line: line.label,
      Page: line.page == null ? '' : String(line.page),
      Table: tableName.get(line.tableId) || line.tableId,
      'Read as': line.match ? line.match.name : '',
      How: line.match ? { name: 'its name', alias: 'a stored alias', synonym: 'another name for it', similar: 'nearly the same words', map: 'the extraction map' }[line.match.how] : line.leftOut ? 'left out on the extraction map' : 'no field holds it',
      Loaded: loaded,
      Note: flagged.get(line.clean.toLowerCase()) || '',
    });
    locations.push([cellBox(line.labelBox), null, null, null, null, null, null]);
  }
  return { id: LINES_TABLE_ID, name: 'Lines in the file', headers, rows, locations, pages, hints: [] };
}

/** The code a new statement gets, shaped like the issuer's statements already on file. Only the key decides the match. */
export function statementCode(existingCodes: string[], issuerCode: string, end: string, basis: PeriodBasis, periodType: StatementPeriodType = 'QUARTER'): string {
  const stamp = end.slice(0, 7).replace('-', '');
  const pattern = existingCodes.find((code) => /\d{6}$/.test(code));
  const base = pattern ? pattern.replace(/\d{6}$/, stamp) : `${issuerCode}-STMT-${stamp}`;
  const typed = periodType === 'QUARTER' ? base : `${base}-${periodType}`;
  return basis === 'ACTUAL' ? typed : `${typed}-${basis}`;
}

/** A statement's name, as the issuer's statements are named: "Brightwater Health Sep 2026 forecast", "Brightwater Health LTM Sep 2026". */
export function statementName(issuerName: string, end: string, basis: PeriodBasis, periodType: StatementPeriodType = 'QUARTER'): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const kind = { MONTH: 'month', QUARTER: '', YTD: 'YTD', LTM: 'LTM', YEAR: 'year' }[periodType];
  const label = `${issuerName}${kind ? ` ${kind}` : ''} ${months[Number(end.slice(5, 7)) - 1]} ${end.slice(0, 4)}`;
  return basis === 'ACTUAL' ? label : `${label} ${basis.toLowerCase()}`;
}

export type { ReadStatement };
