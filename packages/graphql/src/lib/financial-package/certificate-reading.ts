/**
 * A compliance certificate read into the covenants it certifies, whatever its
 * layout.
 *
 * A covenant is found wherever the certificate states it:
 *
 *   a summary row     "(a) Maximum Total Leverage Ratio 7.11(a) Not more than 5.00:1.00 3.55:1.00 ☒ Yes"
 *   prose             "Total leverage was 3.55x against a 5.00x maximum"
 *   a schedule        a table titled by the covenant, one line per step of its calculation
 *   a spreadsheet     a row per covenant with columns for the figure, the limit and the result
 *
 * The covenant is named by the platform's metric when its words say which
 * (vocabulary.ts); a covenant the platform does not test is kept and reported.
 * A schedule's lines are matched to statement fields with the same matcher the
 * statements use, and its references ("lines 1 + 2", "line 3 ÷ line 4",
 * "Schedule 3, line 10") are followed so each covenant comes down to the
 * statement lines it is calculated from. The certificate's own arithmetic is
 * checked as it goes.
 *
 * Pure.
 */

import type { PageLine, TextBox } from './page-lines';
import { readFigure, scaleOf, scaleTextOf, splitLineNumber } from './page-tables';
import { readColumnPeriod } from './periods';
import { metricOf } from './vocabulary';
import { cleanLabel, type GridTable, type LineMatch, type LineUnit, type ReadingTable } from './statement-reading';
import { findDate } from '../import-intake/interpret';
import { COVENANT_METRICS } from '../covenant-setup';

/** The usual direction of each metric the platform tests: leverage is a maximum, coverage and liquidity minimums. */
const COVENANT_DIRECTION: Record<string, 'MAX' | 'MIN'> = Object.fromEntries(Object.entries(COVENANT_METRICS).map(([code, metric]) => [code, metric.direction]));

export type Direction = 'MAX' | 'MIN';
export type CertUnit = 'MULTIPLE' | 'CURRENCY' | 'PERCENT';
export type Measure = 'LTM' | 'QUARTER' | 'POINT';

export interface CertPlace {
  page: number | null;
  box: TextBox | null;
  /** The table the figure was read from, when it was a table. */
  tableId?: string;
}

export interface CertComponent {
  lineNo: string | null;
  label: string;
  clean: string;
  /** In units: thousands multiplied out. A ratio as printed. */
  amount: number | null;
  printed: string;
  sign: 'ADD' | 'SUBTRACT';
  role: 'input' | 'subtotal' | 'ratio';
  /** The line numbers this line adds up, or divides (numerator first). */
  refs: string[];
  operator: '+' | '÷' | null;
  /** "Schedule 3, line 10": the schedule and line it is taken from. */
  from: { schedule: string; line: string } | null;
  match: LineMatch | null;
  measure: Measure;
  where: CertPlace;
}

export interface CertCap {
  /** The line the cap limits. */
  lineNo: string | null;
  label: string;
  percent: number | null;
  amount: number | null;
  /** What the percent is of, in the certificate's words. */
  base: string;
  where: CertPlace;
}

export interface CertifiedCovenant {
  /** As the certificate names it. */
  name: string;
  /** The platform's metric, or null when the platform has no such covenant. */
  metric: string | null;
  metricWords: string;
  direction: Direction | null;
  level: number | null;
  certified: number | null;
  unit: CertUnit | null;
  /** What the certificate says about compliance: true for "Yes" or "Complies". */
  compliant: boolean | null;
  clause: string | null;
  where: CertPlace[];
  components: CertComponent[];
  /** The lines its final figure is worked from: numerator and denominator, or the lines an amount adds up. */
  numeratorLine: string | null;
  denominatorLine: string | null;
  /** Each step of the certificate's own arithmetic, checked. */
  arithmetic: Array<{ line: string; printed: number; computed: number; ties: boolean }>;
}

export type CertFindingKind =
  | 'covenant_not_in_model'
  | 'arithmetic_differs'
  | 'compliance_contradicts'
  | 'figures_disagree'
  | 'no_covenants';

export interface CertFinding {
  kind: CertFindingKind;
  severity: 'info' | 'review' | 'problem';
  title: string;
  detail: string;
  metric?: string | null;
  where: CertPlace[];
}

export interface CertDeclaration {
  text: string;
  checked: boolean;
  where: CertPlace;
}

export interface CertSchedule {
  tableId: string;
  /** Its schedule number, such as "3" for "SCHEDULE 3". */
  tag: string | null;
  title: string;
  metric: string | null;
  components: CertComponent[];
}

export interface CertificateReading {
  isCertificate: boolean;
  /** Every schedule read, including those that define a figure, such as Adjusted EBITDA. */
  schedules: CertSchedule[];
  testDate: string | null;
  agreement: { name: string; date: string | null } | null;
  covenants: CertifiedCovenant[];
  caps: CertCap[];
  /** Statements ticked or left blank, such as "no Default or Event of Default exists". */
  declarations: CertDeclaration[];
  findings: CertFinding[];
}

/* ------------------------------------------------------------ words */

const MAX_WORDS = /\b(not more than|no more than|not to exceed|shall not exceed|no greater than|not greater than|maximum|max\.?|at most|less than or equal to|up to)\b|≤|<=/i;
const MIN_WORDS = /\b(not less than|no less than|at least|minimum|min\.?|greater than or equal to|no lower than)\b|≥|>=/i;
const YES_MARK = /[☒☑✓✔■x]\s*yes\b|\byes\s*[☒☑✓✔]|\bcomplies\b|\bin compliance\b|\bcompliant\b|\bpass(ed)?\b|\bsatisfied\b/i;
const NO_MARK = /[☒☑✓✔■x]\s*no\b|\bno\s*[☒☑✓✔]|\bnot in compliance\b|\bbreach(ed)?\b|\bfail(s|ed)?\b|\bdefault\b(?!\s+or event)|\bnot met\b|\bnon-?compliant\b/i;
/** A clause: "Section 7.11", "§ 6.02(a)", or a number with its lettered part, "7.11(a)". A ratio such as 3.55 is not one. */
const CLAUSE = /\b(?:section|§)\s*(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?(?:\([a-z0-9]{1,4}\))*)|\b(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?(?:\([a-z0-9]{1,4}\))+)/i;
const clauseOf = (text: string): string | null => {
  const match = text.match(CLAUSE);
  return match ? match[1] || match[2] || null : null;
};
const NUMBER = /\(?\$?\s?\d[\d,]*(?:\.\d+)?\)?(?:\s?:\s?1(?:\.0+)?|\s+to\s+1(?:\.0+)?|\s?x\b|%)?/gi;
/** Numbering that is not a figure: "Part 1", "Annex II", "Item 3", "Article 7", and a section number opening a row. */
const NUMBERING = /\b(?:part|item|annex|exhibit|appendix|article|step|page|note|schedule|clause|lines?)\s+(?:[0-9]{1,2}|[ivxlc]{1,5}|[a-z])\b(?:\s*(?:\+|to|and|÷|\/|-|,)\s*(?:line\s+)?(?:[0-9]{1,2}|[a-z])\b)*|^\s*\d{1,2}\.\d{1,2}\b(?!\s*(?:x|%|to\s+1|:))/gim;

interface Number_ {
  text: string;
  index: number;
  value: number;
  unit: CertUnit;
}

/** The figures in a run of text, leaving out clause numbers, dates and years. */
function numbersIn(text: string, scale: number): Number_[] {
  const found: Number_[] = [];
  const cleaned = text
    .replace(CLAUSE, (match) => ' '.repeat(match.length))
    .replace(/\b[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}\b/gi, (match) => ' '.repeat(match.length))
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, (match) => ' '.repeat(match.length))
    .replace(NUMBERING, (match) => ' '.repeat(match.length));
  for (const match of cleaned.matchAll(NUMBER)) {
    const raw = match[0].trim();
    if (!/\d/.test(raw)) continue;
    if (/^\(?\d{4}\)?$/.test(raw) && Number(raw.replace(/\D/g, '')) >= 1900 && Number(raw.replace(/\D/g, '')) <= 2100) continue;
    const figure = readFigure(raw.replace(/\s+/g, ''));
    if (!figure || figure.value == null) continue;
    const dollar = raw.includes('$');
    const unit: CertUnit = figure.unit === 'multiple' ? 'MULTIPLE' : figure.unit === 'percent' ? 'PERCENT' : 'CURRENCY';
    // An amount without a dollar sign in a schedule "in thousands" is in thousands; one with a dollar sign is as written.
    const value = unit === 'CURRENCY' && !dollar ? figure.value * scale : figure.value;
    found.push({ text: raw, index: match.index ?? 0, value, unit });
  }
  return found;
}

const MAX_ALL = new RegExp(MAX_WORDS.source, 'gi');
const MIN_ALL = new RegExp(MIN_WORDS.source, 'gi');

/**
 * The words that set the limit. "Maximum Total Leverage Ratio ... Not more than 5.00:1.00" has two;
 * the one with a figure beside it is the limit, the other is part of the name.
 */
function requirement(text: string, numbers: Number_[] = []): { direction: Direction; index: number; end: number } | null {
  const hits = [
    ...[...text.matchAll(MAX_ALL)].map((match) => ({ direction: 'MAX' as const, index: match.index ?? 0, end: (match.index ?? 0) + match[0].length })),
    ...[...text.matchAll(MIN_ALL)].map((match) => ({ direction: 'MIN' as const, index: match.index ?? 0, end: (match.index ?? 0) + match[0].length })),
  ].sort((a, b) => a.index - b.index);
  if (!hits.length) return null;
  const beside = hits.find((hit) => numbers.some((number) => (number.index >= hit.end && number.index - hit.end <= 12) || (number.index + number.text.length <= hit.index && hit.index - (number.index + number.text.length) <= 3)));
  return beside || hits[0];
}

function compliance(text: string): boolean | null {
  // "☒ Yes ☐ No": the ticked box decides.
  const yes = YES_MARK.test(text);
  const no = NO_MARK.test(text);
  if (yes && !no) return true;
  if (no && !yes) return false;
  const tickedYes = /[☒☑✓✔]\s*yes/i.test(text);
  const tickedNo = /[☒☑✓✔]\s*no\b/i.test(text);
  if (tickedYes !== tickedNo) return tickedYes;
  return null;
}

/* ------------------------------------------------------------ statements of a covenant */

interface Stated {
  name: string;
  metric: string | null;
  metricWords: string;
  direction: Direction | null;
  level: number | null;
  certified: number | null;
  unit: CertUnit | null;
  compliant: boolean | null;
  clause: string | null;
  where: CertPlace;
}

/** A covenant stated in one line of text, summary row or prose. Null when the line states none. */
export function covenantInText(text: string, scale: number, where: CertPlace): Stated | null {
  const metric = metricOf(text);
  if (!metric) return null;
  const numbers = numbersIn(text, scale);
  const need = requirement(text, numbers);
  if (!need || !numbers.length) return null;
  // The level is the figure right after the requirement ("not more than 5.00:1.00", "a maximum permitted
  // Total Leverage Ratio of 7.10 to 1.00"), or right before it ("a 5.00x maximum").
  const after = numbers.find((number) => number.index >= need.end && number.index - need.end <= 60);
  const before = [...numbers].reverse().find((number) => number.index + number.text.length <= need.index && need.index - (number.index + number.text.length) <= 3);
  const level = (after && after.index - need.end <= 12 ? after : null) || before || after || null;
  const others = numbers.filter((number) => number !== level && (!level || number.unit === level.unit));
  // The certified figure is the one stated before the requirement ("was 3.68 to 1.00, compared with a maximum
  // of ..."), or else the first after the level ("Max 7.10x 3.68x").
  const certified = level ? others.find((number) => number.index < need.index) || others.find((number) => number.index > level.index) || null : null;
  // A summary row may open with its section number: "6.12 Minimum Liquidity".
  const opening = text.match(/^\s*(\d{1,2}\.\d{1,2}(?:\([a-z0-9]+\))?)\s+/i);
  const clause = clauseOf(text) || (opening ? opening[1] : null);
  return {
    name: text.slice(0, Math.max(0, Math.min(need.index, ...(numbers.map((number) => number.index))))).replace(CLAUSE, '').replace(/^\(?[a-z]\)\s*/i, '').replace(/\s+\d+(\.\d+)?\s*(x|:1(\.0+)?)?\s*$/i, '').replace(/\s+(was|is|of|at|stood at)\s*$/i, '').replace(/^[\s.,;:]+/, '').replace(/^\d{1,2}\.\d{1,2}(?:\([a-z0-9]+\))?\s+/i, '').replace(/^(the|our|its)\s+/i, '').trim() || metric.phrase,
    metric: metric.code,
    metricWords: metric.phrase,
    direction: need.direction,
    level: level?.value ?? null,
    certified: certified?.value ?? null,
    unit: level?.unit ?? certified?.unit ?? null,
    compliant: compliance(text),
    clause,
    where,
  };
}

/* ------------------------------------------------------------ schedules */

/** A line id: "4", "10" or a letter, "E". */
const ID = String.raw`(?:\d{1,2}|[A-Z])`;
const SOURCE = new RegExp(String.raw`\b(schedule|annex|exhibit|appendix|attachment)\s+([0-9]{1,2}|[IVX]{1,5}|[A-Z])\s*,\s*line\s+(${ID})\b`, 'i');

function refsOf(label: string): { refs: string[]; operator: '+' | '÷' | null; from: CertComponent['from'] } {
  const source = label.match(SOURCE);
  const from = source ? { schedule: source[2].toUpperCase(), line: source[3].toUpperCase() } : null;
  const up = (id: string) => id.toUpperCase();
  const divide = label.match(new RegExp(String.raw`(?:lines?\s+)?\b(${ID})\s*(?:÷|\/|divided by|over)\s*(?:lines?\s+)?(${ID})\b`, 'i'));
  if (divide && (/\bline/i.test(label) || /[÷]/.test(label))) return { refs: [up(divide[1]), up(divide[2])], operator: '÷', from };
  const range = label.match(/lines?\s+(\d{1,2})\s*(?:to|through|-|–)\s*(\d{1,2})/i);
  if (range) {
    const refs: string[] = [];
    for (let n = Number(range[1]); n <= Number(range[2]); n += 1) refs.push(String(n));
    return { refs, operator: '+', from };
  }
  const letters = label.match(/lines?\s+([A-Z])\s*(?:to|through|-|–)\s*([A-Z])\b/);
  if (letters) {
    const refs: string[] = [];
    for (let code = letters[1].charCodeAt(0); code <= letters[2].charCodeAt(0); code += 1) refs.push(String.fromCharCode(code));
    return { refs, operator: '+', from };
  }
  // "(lines 1 + 2)", "(A + B + C + D)", "(L + M)"
  const sum = label.match(new RegExp(String.raw`\((?:lines?\s+)?(${ID}(?:\s*(?:\+|and|,)\s*${ID})+)\s*\)`, 'i'));
  if (sum) return { refs: sum[1].split(/\s*(?:\+|and|,)\s*/).filter(Boolean).map(up), operator: '+', from };
  // "(line 9)", "(line H)" names one line: the figure is that line's, not a sum.
  const single = from ? null : label.match(new RegExp(String.raw`\(\s*line\s+(${ID})\s*\)`, 'i'));
  return { refs: single ? [up(single[1])] : [], operator: null, from };
}

/** The schedule a table belongs to, such as "3" for a table under "SCHEDULE 3". */
function scheduleOf(table: ReadingTable): string | null {
  for (const text of [table.title, ...table.context]) {
    const match = text.match(/\b(?:schedule|annex|exhibit|appendix|attachment)\s+([0-9]{1,2}|[IVX]{1,5}|[A-Z])\b/i);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

/** The column a schedule's figures are taken from: the only one, or the one covering the test period. */
function figureColumn(table: ReadingTable): number {
  if (table.columns.length <= 1) return 0;
  const periods = table.columns.map((label) => readColumnPeriod(label, [table.title, ...table.context]));
  const ltm = periods.findIndex((period) => period.measure === 'LTM');
  if (ltm >= 0) return ltm;
  return table.columns.length - 1;
}

function measureOf(label: string, context: string, match: LineMatch | null, rollup: (code: string) => string | null, title = ''): Measure {
  // A schedule "at September 30, 2026" is of balances, whatever the page says about the test period.
  if (/\b(at|as of|as at)\s+[a-z]+\s+\d/i.test(title)) return 'POINT';
  if (/\b(at|as of|as at)\s+[a-z]+\s+\d|\boutstanding\b|\bbalance\b/i.test(label)) return 'POINT';
  if (match) {
    const kind = String(rollup(match.code) || '').toUpperCase();
    if (kind === 'PERIOD_END') return 'POINT';
  }
  if (/\b(at|as of|as at)\s+[a-z]+\s+\d/i.test(context) && !/test period|four (fiscal )?quarters|twelve months/i.test(context)) return 'POINT';
  if (/test period|four (fiscal )?quarters|twelve months|ltm|ttm/i.test(context)) return 'LTM';
  if (/\bquarter\b/i.test(context)) return 'QUARTER';
  return 'LTM';
}

export interface CertificateInputs {
  /** Every line of the document, for PDFs. */
  lines: PageLine[];
  /** Every table found in it, from page-tables or an outside reader. */
  tables: ReadingTable[];
  /** Spreadsheet certificates: rows with a covenant per row. */
  grids?: GridTable[];
  /** Matches a label to a statement field (statement-reading's labelMatcher). */
  match: (label: string, unit?: LineUnit) => LineMatch | null;
  /** A statement field's rollup, to tell balances from flows. */
  rollup: (code: string) => string | null;
  periodEnd?: string | null;
  documentScaleText?: string | null;
}

/* ------------------------------------------------------------ spreadsheets */

const HEADER = {
  covenant: /^(covenant|financial covenant|test|ratio|name|metric)$/i,
  certified: /\b(certified|actual|reported|calculated)\b|^(value|ratio value|result value)$/i,
  limit: /(limit|level|required|requirement level|threshold|covenant level|maximum|minimum|test level)/i,
  requirement: /^(requirement|direction|test type|type|condition)$/i,
  status: /(status|compliance|in compliance|result|complies)/i,
  date: /(test date|date|period end|as of)/i,
};

function covenantsFromGrid(grid: GridTable): Stated[] {
  const find = (pattern: RegExp, exclude: string[] = []) => grid.headers.find((header) => pattern.test(header.trim()) && !exclude.includes(header));
  const covenant = find(HEADER.covenant);
  if (!covenant) return [];
  const requirementColumn = find(HEADER.requirement);
  const certified = find(HEADER.certified, [covenant]);
  const limit = find(HEADER.limit, [covenant, certified || '', requirementColumn || '']);
  const status = find(HEADER.status, [covenant, certified || '', limit || '', requirementColumn || '']);
  const out: Stated[] = [];
  grid.rows.forEach((row, rowIndex) => {
    const name = String(row[covenant] ?? '').trim();
    const metric = metricOf(name);
    if (!metric) return;
    const value = (header?: string) => {
      if (!header) return null;
      const figure = readFigure(String(row[header] ?? '').trim());
      return figure?.value ?? null;
    };
    const unitText = `${row[certified || ''] ?? ''} ${row[limit || ''] ?? ''}`;
    const need = requirement(`${row[requirementColumn || ''] ?? ''} ${limit || ''} ${name}`);
    const location = grid.locations?.[rowIndex]?.[grid.headers.indexOf(covenant)] || null;
    out.push({
      name,
      metric: metric.code,
      metricWords: metric.phrase,
      direction: need?.direction ?? null,
      level: value(limit),
      certified: value(certified),
      unit: /x\b|:1/i.test(unitText) ? 'MULTIPLE' : /liquidity|cash|ebitda\b(?!.*ratio)/i.test(name) && !/ratio|leverage|coverage/i.test(name) ? 'CURRENCY' : 'MULTIPLE',
      compliant: status ? compliance(String(row[status] ?? '')) : null,
      clause: clauseOf(name),
      where: { page: location?.page ?? null, box: location ? { page: location.page, x: location.x, y: location.y, w: location.w, h: location.h } : null, tableId: grid.id },
    });
  });
  return out;
}

/* ------------------------------------------------------------ reading */

function sameCovenant(a: { metric: string | null; metricWords: string }, b: { metric: string | null; metricWords: string }): boolean {
  if (a.metric || b.metric) return a.metric === b.metric;
  return a.metricWords === b.metricWords;
}

const DATE_CUES = /\b(test period|financial statement date|quarter ended|fiscal quarter ended|period ended|quarters ended|as of|as at)\b/i;

/** Read a compliance certificate. */
export function readCertificate(input: CertificateInputs): CertificateReading {
  const findings: CertFinding[] = [];
  const allText = input.lines.map((line) => line.text).join('\n');
  const documentScale = scaleOf(input.documentScaleText || input.lines.map((line) => scaleTextOf(line.text)).find(Boolean) || null);

  // The date tested: the date most often given beside the words that name it.
  const dates = new Map<string, number>();
  for (const line of input.lines) {
    const cue = line.text.match(DATE_CUES);
    if (!cue) continue;
    const after = line.text.slice((cue.index ?? 0) + cue[0].length);
    const date = /[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}/i.test(after) ? findDate(after) : null;
    if (date) dates.set(date, (dates.get(date) || 0) + 1);
  }
  const testDate = [...dates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || input.periodEnd || null;

  const agreementMatch = allText.match(/((?:credit|loan|financing|facility|note purchase|indenture)[a-z ]{0,20}agreement)\s+dated\s+(?:as\s+of\s+)?([A-Z][a-z]+\s+\d{1,2},\s+\d{4})/i);
  const agreement = agreementMatch ? { name: agreementMatch[1].replace(/\s+/g, ' ').trim(), date: findDate(agreementMatch[2]) } : null;

  const declarations: CertDeclaration[] = input.lines
    .filter((line) => /[☒☐☑]/.test(line.text) && line.text.replace(/[☒☐☑]/g, '').trim().length > 12)
    .map((line) => ({ text: line.text.replace(/^[☒☐☑]\s*/, '').trim(), checked: /^[☒☑]/.test(line.text.trim()), where: { page: line.page, box: line.box } }));

  // Covenants stated in a line: summary rows and prose.
  const stated: Stated[] = [];
  input.lines.forEach((line, index) => {
    const scaleFor = (text: string) => (scaleOf(scaleTextOf(text)) > 1 ? scaleOf(scaleTextOf(text)) : documentScale > 1 && !/\$/.test(text) ? documentScale : 1);
    let found = covenantInText(line.text, scaleFor(line.text), { page: line.page, box: line.box });
    // A sentence that runs onto the next line: "... compared with a maximum permitted Total Leverage Ratio / of 7.10 to 1.00."
    const next = input.lines[index + 1];
    if (found && (found.level == null || found.certified == null) && next && next.page === line.page) {
      const text = `${line.text} ${next.text}`;
      const joined = covenantInText(text, scaleFor(text), { page: line.page, box: line.box });
      if (joined && joined.level != null && joined.certified != null) found = joined;
    }
    if (found) stated.push(found);
  });
  for (const grid of input.grids || []) stated.push(...covenantsFromGrid(grid));

  // Schedules: tables titled by a covenant. A table that holds several ("Part 1. Minimum Liquidity",
  // "Part 2. Interest Coverage Ratio") is cut at each heading that names one.
  type Section = { table: ReadingTable; title: string; metric: { code: string | null; phrase: string }; components: CertComponent[]; limit: { direction: Direction; level: number; unit: CertUnit } | null };
  const schedules: Section[] = [];
  for (const table of input.tables) {
    const titleMetric = metricOf(table.title) || (table.context[0] ? metricOf(table.context[0]) : null);
    const column = figureColumn(table);
    const scale = scaleOf(table.scaleText || input.documentScaleText || null);
    const context = [table.title, ...table.context].join(' · ');
    const sections: Section[] = [{ table, title: table.title, metric: titleMetric || { code: null, phrase: '' }, components: [], limit: null }];
    for (const row of table.rows) {
      const headingMetric = row.heading ? metricOf(row.label) : null;
      if (headingMetric) {
        sections.push({ table, title: row.label, metric: headingMetric, components: [], limit: null });
        continue;
      }
      if (row.heading) continue;
      const section = sections[sections.length - 1];
      const components = section.components;
      // "Minimum required 2.75 to 1.00", "Maximum permitted 7.10x": the section's limit, not a step of it.
      const limitWords = /^(?:the\s+)?(minimum|maximum)\s+(?:required|permitted|allowed)\b|^(?:covenant\s+)?(?:limit|level|requirement|threshold)\b(?!.*\b(?:on|of)\s+line\b)/i.exec(splitLineNumber(row.label).rest);
      if (limitWords && !/%/.test(row.label)) {
        const figure = readFigure(row.values[column] || row.values.find(Boolean) || '');
        if (figure?.value != null) {
          const unit: CertUnit = figure.unit === 'multiple' ? 'MULTIPLE' : figure.unit === 'percent' ? 'PERCENT' : 'CURRENCY';
          const direction: Direction = /min/i.test(limitWords[0]) ? 'MIN' : /max/i.test(limitWords[0]) ? 'MAX' : (section.metric.code ? (COVENANT_DIRECTION[section.metric.code] ?? 'MAX') : 'MAX');
          const raw = (row.values[column] || '').includes('$') || unit !== 'CURRENCY' ? figure.value : figure.value * scale;
          section.limit = { direction, level: raw, unit };
          continue;
        }
      }
      const printed = row.values[column] || row.values.find(Boolean) || '';
      const figure = readFigure(printed);
      const ratio = figure?.unit === 'multiple';
      const rawLabel = splitLineNumber(row.label).rest;
      const { refs, operator, from } = refsOf(row.label);
      const clean = cleanLabel(row.label);
      const unit: LineUnit = ratio ? 'multiple' : figure?.unit === 'percent' ? 'percent' : 'amount';
      const match = unit === 'amount' ? input.match(row.label, unit) : null;
      let amount = figure?.value ?? null;
      if (amount != null && !ratio && figure?.unit === 'amount') amount *= scale;
      const subtracted = /^(less|minus|deduct)\b/i.test(rawLabel) || (amount != null && amount < 0 && !ratio);
      components.push({
        lineNo: row.lineNo,
        label: row.label,
        clean,
        amount,
        printed,
        sign: subtracted ? 'SUBTRACT' : 'ADD',
        role: ratio || operator === '÷' ? 'ratio' : operator === '+' ? 'subtotal' : 'input',
        refs,
        operator,
        from,
        match,
        measure: measureOf(rawLabel, `${section.title} · ${context}`, match, input.rollup, section.title),
        where: { page: table.page, box: row.boxes[column] ?? row.labelBox, tableId: table.id },
      });
    }
    const tagged = scheduleOf(table);
    for (const section of sections) {
      if (!section.components.length) continue;
      if (section.metric.phrase || tagged) schedules.push(section);
    }
  }

  // A limit on an add-back written as a note: "Limit on line F: restructuring charges added back may not
  // exceed 10% of EBITDA (line E) for the Test Period".
  const noteCaps: CertCap[] = [];
  for (const line of input.lines) {
    if (!/\b(limit|cap|capped|may not exceed|not to exceed|limited to)\b/i.test(line.text)) continue;
    const percent = line.text.match(/(\d+(?:\.\d+)?)\s*%/);
    // Only a note that names the line it limits: "Limit on line F", or "line F ... may not exceed".
    const target = line.text.match(new RegExp(String.raw`\b(?:limit|cap)\s+on\s+line\s+(${ID})\b`, 'i'))
      || line.text.match(new RegExp(String.raw`\bline\s+(${ID})\b[^%]{0,80}?\b(?:may not exceed|not to exceed|limited to|capped at)\b`, 'i'));
    if (!percent || !target) continue;
    const lineNo = target[1].toUpperCase();
    const owner = schedules.find((section) => section.components.some((component) => component.lineNo?.toUpperCase() === lineNo && component.where.page === line.page))
      || schedules.find((section) => section.components.some((component) => component.lineNo?.toUpperCase() === lineNo));
    const component = owner?.components.find((one) => one.lineNo?.toUpperCase() === lineNo);
    if (!component) continue;
    noteCaps.push({ lineNo, label: component.clean, percent: Number(percent[1]), amount: null, base: line.text.slice(percent.index ?? 0).replace(/^[\d.]+\s*%\s*(of\s+)?/i, '').slice(0, 80), where: component.where });
  }

  // Caps on add-backs: "Limit: 10% of EBITDA ... (line 5)", applying to the line named just before it.
  const caps: CertCap[] = [...noteCaps];
  for (const schedule of schedules) {
    schedule.components.forEach((component, index) => {
      if (!/\b(limit|cap|capped|may not exceed|not to exceed)\b/i.test(component.label)) return;
      const percent = component.label.match(/(\d+(?:\.\d+)?)\s*%/);
      const target = [...schedule.components.slice(0, index)].reverse().find((other) => other.refs.length === 1 || other.match);
      const targetLine = target?.refs.length === 1 ? target.refs[0] : target?.lineNo ?? null;
      caps.push({
        lineNo: targetLine,
        label: target?.clean || component.clean,
        percent: percent ? Number(percent[1]) : null,
        amount: percent ? null : component.amount,
        base: component.clean.replace(/^limit:?\s*/i, ''),
        where: component.where,
      });
    });
  }

  // One covenant per metric: what its summary says, with its schedule's lines.
  const covenants: CertifiedCovenant[] = [];
  const add = (one: Stated) => {
    const existing = covenants.find((covenant) => sameCovenant(covenant, one));
    if (!existing) {
      covenants.push({ ...one, where: [one.where], components: [], numeratorLine: null, denominatorLine: null, arithmetic: [] });
      return;
    }
    existing.where.push(one.where);
    for (const key of ['direction', 'level', 'certified', 'unit', 'compliant', 'clause'] as const) {
      if (existing[key] == null && one[key] != null) (existing as any)[key] = one[key];
    }
    if (one.certified != null && existing.certified != null && Math.abs(one.certified - existing.certified) > Math.max(0.006, Math.abs(existing.certified) * 0.001)) {
      findings.push({
        kind: 'figures_disagree',
        severity: 'problem',
        title: `The certificate gives ${existing.name} two ways`,
        detail: `${existing.certified} in one place and ${one.certified} in another.`,
        metric: existing.metric,
        where: [existing.where[0], one.where],
      });
    }
  };
  for (const one of stated) add(one);
  for (const schedule of schedules) {
    if (!schedule.metric.phrase) continue;
    let covenant = covenants.find((item) => sameCovenant(item, { metric: schedule.metric.code, metricWords: schedule.metric.phrase }));
    if (!covenant) {
      covenant = {
        name: cleanLabel(schedule.title || schedule.table.title) || schedule.metric.phrase,
        metric: schedule.metric.code,
        metricWords: schedule.metric.phrase,
        direction: null,
        level: null,
        certified: null,
        unit: null,
        compliant: null,
        clause: clauseOf(schedule.table.title),
        where: [{ page: schedule.table.page, box: null, tableId: schedule.table.id }],
        components: [],
        numeratorLine: null,
        denominatorLine: null,
        arithmetic: [],
      };
      covenants.push(covenant);
    }
    covenant.components = schedule.components;
    if (schedule.limit) {
      if (covenant.level == null) covenant.level = schedule.limit.level;
      if (covenant.direction == null) covenant.direction = schedule.limit.direction;
      if (covenant.unit == null) covenant.unit = schedule.limit.unit;
    }
    const final = [...schedule.components].reverse().find((component) => component.role === 'ratio' || component.role === 'subtotal');
    // An amount covenant can end on a line that names one other: "Liquidity (line H)".
    const pointer = [...schedule.components].reverse().find((component) => component.refs.length === 1 && !component.operator);
    if (final?.operator === '÷' && final.refs.length === 2) {
      covenant.numeratorLine = final.refs[0];
      covenant.denominatorLine = final.refs[1];
    } else if (final) {
      covenant.numeratorLine = final.lineNo;
    } else if (pointer) {
      covenant.numeratorLine = pointer.refs[0];
    }
    if (covenant.certified == null && final?.amount != null) {
      covenant.certified = final.amount;
      covenant.unit = final.role === 'ratio' ? 'MULTIPLE' : 'CURRENCY';
    } else if (covenant.certified == null && !final && pointer?.amount != null) {
      // "Liquidity (line H) $66,781,732" is the figure certified when nothing else states it.
      covenant.certified = pointer.amount;
      covenant.unit = covenant.unit ?? 'CURRENCY';
    }
  }

  // The certificate's own arithmetic: each subtotal and ratio from the lines it names.
  const byLine = (components: CertComponent[], lineNo: string) => components.find((component) => component.lineNo === lineNo);
  for (const covenant of covenants) {
    const parts = covenant.components;
    const scale = Math.max(1, ...parts.map((part) => (part.amount != null && part.printed && Math.abs(part.amount) > Math.abs(readFigure(part.printed)?.value ?? 0) ? Math.round(Math.abs(part.amount / (readFigure(part.printed)?.value || 1))) : 1)));
    for (const part of parts) {
      if (!part.refs.length || !part.operator || part.amount == null || !part.lineNo) continue;
      const inputs = part.refs.map((ref) => byLine(parts, ref));
      if (inputs.some((one) => !one || one.amount == null)) continue;
      let computed: number;
      if (part.operator === '÷') computed = inputs[0]!.amount! / inputs[1]!.amount!;
      else computed = inputs.reduce((total, one) => total + one!.amount!, 0);
      const ties = part.operator === '÷' ? Math.abs(computed - part.amount) <= 0.0051 : Math.abs(computed - part.amount) <= scale * 0.5 * inputs.length + 1e-6;
      covenant.arithmetic.push({ line: part.lineNo, printed: part.amount, computed, ties });
      if (!ties) {
        findings.push({
          kind: 'arithmetic_differs',
          severity: 'problem',
          title: `${covenant.name}: line ${part.lineNo} does not follow from the lines it names`,
          detail: `The certificate prints ${part.printed}; lines ${part.refs.join(part.operator === '÷' ? ' ÷ ' : ' + ')} give ${part.operator === '÷' ? computed.toFixed(2) : Math.round(computed / scale).toLocaleString('en-US')}.`,
          metric: covenant.metric,
          where: [part.where],
        });
      }
    }
    // Compliance as the figures show it, against what the certificate ticks.
    if (covenant.level != null && covenant.certified != null && covenant.direction) {
      const passes = covenant.direction === 'MAX' ? covenant.certified <= covenant.level : covenant.certified >= covenant.level;
      if (covenant.compliant != null && covenant.compliant !== passes) {
        findings.push({
          kind: 'compliance_contradicts',
          severity: 'problem',
          title: `${covenant.name}: the certificate's figures and its answer disagree`,
          detail: `${covenant.certified} against a ${covenant.direction === 'MAX' ? 'maximum' : 'minimum'} of ${covenant.level} ${passes ? 'complies' : 'does not comply'}, but the certificate says it ${covenant.compliant ? 'complies' : 'does not'}.`,
          metric: covenant.metric,
          where: covenant.where,
        });
      }
      if (covenant.compliant == null) covenant.compliant = passes;
    }
    if (!covenant.metric) {
      findings.push({
        kind: 'covenant_not_in_model',
        severity: 'review',
        title: `The certificate certifies ${covenant.name}, which the platform does not test`,
        detail: 'No covenant metric in the data model holds it, so it cannot be set up or compared. It is kept in the reading for the reviewer.',
        metric: null,
        where: covenant.where,
      });
    }
  }

  const isCertificate = covenants.length > 0 && (/\bcompliance certificate\b|\bcertif(y|ies|ied)\b|\bcovenant\b/i.test(allText) || (input.grids || []).length > 0);
  if (!covenants.length) {
    findings.push({ kind: 'no_covenants', severity: 'review', title: 'No covenant was found in the file', detail: 'Nothing in it states a covenant with a limit.', where: [] });
  }

  return {
    isCertificate,
    schedules: schedules.map((schedule) => ({ tableId: schedule.table.id, tag: scheduleOf(schedule.table), title: schedule.title || schedule.table.title, metric: schedule.metric.code, components: schedule.components })),
    testDate,
    agreement,
    covenants,
    caps,
    declarations,
    findings,
  };
}

/* ------------------------------------------------------------ the lines a covenant is worked from */

export interface DefinitionLine {
  /** The statement field. */
  code: string;
  name: string;
  label: string;
  side: 'NUMERATOR' | 'DENOMINATOR';
  sign: 'ADD' | 'SUBTRACT';
  measure: Measure;
  amount: number | null;
  how: LineMatch['how'];
  cap: { percent: number | null; amount: number | null; base: string } | null;
  clause: string | null;
  where: CertPlace;
}

export interface Definition {
  lines: DefinitionLine[];
  /** Steps that could not be traced to a statement field, with their figure. */
  unmatched: Array<{ label: string; amount: number | null; side: 'NUMERATOR' | 'DENOMINATOR'; where: CertPlace }>;
  numerator: number | null;
  denominator: number | null;
}

/**
 * The statement lines a certified covenant is calculated from, by following its
 * schedule's references down to lines that are statement fields. A line that
 * names another schedule ("Schedule 3, line 10"), or that carries the same words
 * as a line with references elsewhere, is followed there.
 */
export function definitionOf(covenant: CertifiedCovenant, reading: CertificateReading): Definition {
  const lines: DefinitionLine[] = [];
  const unmatched: Definition['unmatched'] = [];
  const all = reading.schedules.flatMap((schedule) => schedule.components);
  const tagOf = new Map(reading.schedules.map((schedule) => [schedule.tableId, schedule.tag]));
  const sameLabelElsewhere = (component: CertComponent) =>
    all.find((other) => other !== component && other.clean.toLowerCase() === component.clean.toLowerCase() && (other.refs.length > 0 || other.from));
  const scheduleLine = (schedule: string, line: string, within: CertComponent[]) => {
    const tableId = within[0]?.where.tableId;
    return all.find((other) => other.lineNo === line && other.where.tableId !== tableId && other.where.tableId && tagOf.get(other.where.tableId) === schedule) || null;
  };

  const visit = (component: CertComponent, within: CertComponent[], side: Definition['unmatched'][number]['side'], sign: 1 | -1, depth: number) => {
    if (depth > 8) return;
    const ownSign: 1 | -1 = component.sign === 'SUBTRACT' ? -1 : 1;
    const signHere = (sign * ownSign) as 1 | -1;
    // A line that is a statement field is where the definition reads, even when the certificate also
    // shows how it is built ("EBITDA (lines 1 to 4)"): the field is that subtotal.
    if (component.match && component.match.how !== 'similar' && (component.operator !== '÷')) {
      const sameTable = (one: CertCap) => one.where.tableId === component.where.tableId;
      const cap = reading.caps.find((one) => sameTable(one) && one.lineNo && one.lineNo === component.lineNo)
        || reading.caps.find((one) => sameTable(one) && one.label.toLowerCase().startsWith(component.clean.toLowerCase()));
      lines.push({
        code: component.match.code,
        name: component.match.name,
        label: component.clean,
        side,
        sign: signHere === 1 ? 'ADD' : 'SUBTRACT',
        measure: component.measure,
        amount: component.amount == null ? null : Math.abs(component.amount),
        how: component.match.how,
        cap: cap ? { percent: cap.percent, amount: cap.amount, base: cap.base } : null,
        clause: component.label.match(/clause\s*\(([a-z0-9]+)\)/i)?.[1] ? `clause (${component.label.match(/clause\s*\(([a-z0-9]+)\)/i)![1]})` : null,
        where: component.where,
      });
      return;
    }
    if (component.refs.length && component.operator === '+') {
      for (const ref of component.refs) {
        const next = within.find((other) => other.lineNo === ref);
        if (next) visit(next, within, side, signHere, depth + 1);
      }
      return;
    }
    if (component.from) {
      const next = scheduleLine(component.from.schedule, component.from.line, within);
      if (next) {
        visit(next, all.filter((other) => other.where.tableId === next.where.tableId), side, signHere, depth + 1);
        return;
      }
    }
    const elsewhere = sameLabelElsewhere(component);
    if (elsewhere) {
      visit(elsewhere, all.filter((other) => other.where.tableId === elsewhere.where.tableId), side, signHere, depth + 1);
      return;
    }
    if (component.match) {
      // A similar-words match with nothing else to follow is still the best reading, and is reported as renamed.
      lines.push({
        code: component.match.code,
        name: component.match.name,
        label: component.clean,
        side,
        sign: signHere === 1 ? 'ADD' : 'SUBTRACT',
        measure: component.measure,
        amount: component.amount == null ? null : Math.abs(component.amount),
        how: component.match.how,
        cap: null,
        clause: null,
        where: component.where,
      });
      return;
    }
    unmatched.push({ label: component.clean, amount: component.amount, side, where: component.where });
  };

  const parts = covenant.components;
  const numerator = covenant.numeratorLine ? parts.find((part) => part.lineNo === covenant.numeratorLine) : null;
  const denominator = covenant.denominatorLine ? parts.find((part) => part.lineNo === covenant.denominatorLine) : null;
  if (numerator) visit(numerator, parts, 'NUMERATOR', 1, 0);
  if (denominator) visit(denominator, parts, 'DENOMINATOR', 1, 0);
  return { lines, unmatched, numerator: numerator?.amount ?? null, denominator: denominator?.amount ?? null };
}
