import { describe, expect, it } from 'vitest';
import type { PdfPageFragments } from '../import-intake/pdf-text';
import type { RegisterAttribute } from '../statement-book';
import { linesOfPage } from './page-lines';
import { readFigure, readPageTables } from './page-tables';
import { readColumnPeriod } from './periods';
import { metricOf } from './vocabulary';
import { cleanLabel, labelMatcher, readStatements, readingTableFromGrid, readingTableFromPage, type CatalogLine } from './statement-reading';
import { covenantInText, definitionOf, readCertificate } from './certificate-reading';
import { checkCovenants } from './covenant-check';
import { statementCode, statementLoadTable, statementName } from './load-table';

/* ------------------------------------------------------------ fixtures */

const line = (code: string, name: string, section: string, extra: Partial<CatalogLine> = {}): CatalogLine => ({
  code, name, section, derived: false, rollup: section === 'Balance sheet' ? 'PERIOD_END' : 'SUM', dataType: 'CURRENCY', displayFormat: null, aliases: [], ...extra,
});

const CATALOG: CatalogLine[] = [
  line('S_REVENUE', 'Revenue', 'Income statement'),
  line('S_COGS', 'Cost of revenue', 'Income statement'),
  line('S_GROSS', 'Gross profit', 'Income statement', { derived: true }),
  line('S_OPEX', 'Operating expenses', 'Income statement'),
  line('S_EBITDA', 'EBITDA', 'Income statement', { derived: true }),
  line('S_EBIT', 'Operating income (EBIT)', 'Income statement', { derived: true }),
  line('S_INTEREST', 'Interest expense', 'Income statement'),
  line('S_TAX', 'Income tax', 'Income statement'),
  line('S_GM', 'Gross margin', 'Income statement', { derived: true, rollup: 'NONE', dataType: 'NUMBER', displayFormat: 'ratio' }),
  line('S_CASH', 'Cash and equivalents', 'Balance sheet'),
  line('S_RESTRICTED', 'Restricted Cash', 'Covenant memo', { rollup: 'NONE' }),
  line('S_DEBT', 'Term loan', 'Balance sheet'),
  line('S_LC', 'Letters of Credit', 'Covenant memo', { rollup: 'NONE' }),
  line('S_CAPEX', 'Capital expenditures', 'Cash flow statement', { derived: true }),
  line('S_STOCK', 'Stock Compensation', 'Covenant memo', { rollup: 'NONE' }),
  line('S_SAVINGS', 'Run-Rate Cost Savings', 'Covenant memo', { rollup: 'NONE', aliases: ['Pro forma synergies'] }),
  line('S_END', 'Period end', 'Period', { dataType: 'DATE', rollup: 'NONE' }),
];

const formula = (value: unknown) => JSON.stringify(value);
const REGISTER: RegisterAttribute[] = CATALOG.map((entry) => ({
  attributeCode: entry.code,
  attributeName: entry.name,
  dataType: entry.dataType,
  displaySection: entry.section,
  displayGroup: 1,
  isVisible: true,
  derivationFormula: entry.code === 'S_GROSS'
    ? formula({ op: 'sub', args: [{ ref: 'S_REVENUE' }, { ref: 'S_COGS' }] })
    : entry.code === 'S_EBITDA'
      ? formula({ op: 'sub', args: [{ ref: 'S_GROSS' }, { ref: 'S_OPEX' }] })
      : entry.code === 'S_GM'
        ? formula({ op: 'div', args: [{ ref: 'S_GROSS' }, { ref: 'S_REVENUE' }] })
        : null,
  derivationDependencies: entry.code === 'S_GROSS' ? ['S_REVENUE', 'S_COGS'] : entry.code === 'S_EBITDA' ? ['S_GROSS', 'S_OPEX'] : entry.code === 'S_GM' ? ['S_GROSS', 'S_REVENUE'] : [],
  displayFormat: entry.displayFormat,
  validationRules: { statementLine: { rollup: entry.rollup, placement: 'grid' } },
  periodRollup: entry.rollup,
}));

/** A PDF page from rows of [x, text] at a baseline, each run 8.4pt high unless given. */
function page(number: number, rows: Array<{ y: number; runs: Array<[number, string, number?]> }>): PdfPageFragments {
  return {
    page: number,
    width: 612,
    height: 792,
    fragments: rows.flatMap((row) => row.runs.map(([x, text, h]) => ({ text, x, y: row.y - (h ?? 8.4), w: text.length * 4.2, h: h ?? 8.4 }))),
  };
}

/* ------------------------------------------------------------ figures and periods */

describe('figures and column headings', () => {
  it('reads figures the way packages print them', () => {
    expect(readFigure('(1,439)')).toEqual({ value: -1439, unit: 'amount' });
    expect(readFigure('$65,549,000')).toEqual({ value: 65549000, unit: 'amount' });
    expect(readFigure('–')).toEqual({ value: 0, unit: 'amount' });
    expect(readFigure('12.6%')).toEqual({ value: 12.6, unit: 'percent' });
    expect(readFigure('3.55:1.00')).toEqual({ value: 3.55, unit: 'multiple' });
    expect(readFigure('3.55x')).toEqual({ value: 3.55, unit: 'multiple' });
    expect(readFigure('n/a')).toEqual({ value: null, unit: 'none' });
    expect(readFigure('Revenue')).toBeNull();
  });

  it('reads a period from any common heading, with the words around the table', () => {
    const read = (label: string, context: string[] = []) => {
      const period = readColumnPeriod(label, context);
      return [period.end, period.measure, period.basis, period.change];
    };
    expect(read('Q3 2026')).toEqual(['2026-09-30', 'QUARTER', 'ACTUAL', false]);
    expect(read('3Q26')).toEqual(['2026-09-30', 'QUARTER', 'ACTUAL', false]);
    expect(read("Q4'25")).toEqual(['2025-12-31', 'QUARTER', 'ACTUAL', false]);
    expect(read('Q4 2026F')).toEqual(['2026-12-31', 'QUARTER', 'FORECAST', false]);
    expect(read('Sep 30, 2026')).toEqual(['2026-09-30', 'POINT', 'ACTUAL', false]);
    expect(read('9/30/2026')).toEqual(['2026-09-30', 'POINT', 'ACTUAL', false]);
    expect(read('2026', ['Three Months Ended September 30'])).toEqual(['2026-09-30', 'QUARTER', 'ACTUAL', false]);
    expect(read('YTD 2026', ['Nine months ended September 30'])).toEqual(['2026-09-30', 'YTD', 'ACTUAL', false]);
    expect(read('LTM Q3 2026')).toEqual(['2026-09-30', 'LTM', 'ACTUAL', false]);
    expect(read('FY 2026E')).toEqual(['2026-12-31', 'YEAR', 'FORECAST', false]);
    expect(read('Budget')).toEqual([null, 'UNKNOWN', 'BUDGET', false]);
    // Our underwritten case, from the underwriting model, is neither the borrower's budget nor its forecast.
    expect(read('Q4 2026 Underwritten')).toEqual(['2026-12-31', 'QUARTER', 'UNDERWRITTEN', false]);
    expect(read('IC case Q1 2027')[2]).toBe('UNDERWRITTEN');
    expect(read('Fav / (unfav)')[3]).toBe(true);
    expect(read('% chg')[3]).toBe(true);
    // "September 30" is a day, not the year 2030.
    expect(readColumnPeriod('Budget', ['Three months ended September 30']).end).toBeNull();
  });

  it('cleans a label for matching without losing its words', () => {
    expect(cleanLabel('4. Consolidated Adjusted EBITDA for the Test Period (Schedule 3, line 10)')).toBe('Consolidated Adjusted EBITDA');
    expect(cleanLabel('plus non-cash stock compensation (clause (v))')).toBe('non-cash stock compensation');
    expect(cleanLabel('Less: restricted cash')).toBe('restricted cash');
    expect(cleanLabel('Existing senior term loan, first lien SOFR + 6.25%')).toBe('Existing senior term loan, first lien');
  });
});

/* ------------------------------------------------------------ PDF pages */

describe('a PDF page', () => {
  it('keeps a label with its figures when one is set higher, and keeps a footnote mark apart', () => {
    const [first] = linesOfPage(page(1, [
      { y: 530, runs: [[58, 'Transaction costs']] },
      { y: 526, runs: [[123, '3', 7], [236, '220'], [485, '247']] },
    ]));
    expect(first.text).toBe('Transaction costs 220 247');
    expect(first.marks).toEqual(['3']);
  });

  it('finds a table from how its figures line up, with headings, a section and a scale', () => {
    const pdf = page(7, [
      { y: 60, runs: [[46, 'Consolidated balance sheet', 15]] },
      { y: 73, runs: [[46, 'USD in thousands · unaudited']] },
      { y: 123, runs: [[230, 'Sep 30, 2025'], [330, 'Sep 30, 2026']] },
      { y: 139, runs: [[50, 'Assets']] },
      { y: 156, runs: [[58, 'Cash and equivalents'], [262, '51,813'], [362, '74,487']] },
      { y: 172, runs: [[58, 'Restricted cash'], [266, '6,218'], [366, '8,938']] },
      { y: 188, runs: [[50, 'Liabilities']] },
      { y: 204, runs: [[58, 'Term loan'], [258, '216,746'], [358, '214,600']] },
    ]);
    const [table] = readPageTables(linesOfPage(pdf));
    expect(table.columns.map((column) => column.label)).toEqual(['Sep 30, 2025', 'Sep 30, 2026']);
    expect(table.scaleText).toBe('USD in thousands');
    expect(table.rows.filter((row) => !row.heading).map((row) => [row.label, row.section, ...row.values])).toEqual([
      ['Cash and equivalents', 'Assets', '51,813', '74,487'],
      ['Restricted cash', 'Assets', '6,218', '8,938'],
      ['Term loan', 'Liabilities', '216,746', '214,600'],
    ]);
    const reading = readStatements([readingTableFromPage(table)], CATALOG);
    const latest = reading.statements.find((statement) => statement.end === '2026-09-30')!;
    expect(latest.figures.S_CASH.value).toBe(74487000);
    expect(latest.figures.S_CASH.box?.page).toBe(7);
  });
});

/* ------------------------------------------------------------ any layout */

describe('statements in any layout', () => {
  it('reads periods across the top, in millions, with renamed lines, a line with no field, and its own totals checked', () => {
    // As an outside reader gives a table: a label column, then periods.
    const table = readingTableFromGrid({
      id: 'llama-0',
      name: 'Page 2 · Table 1',
      preamble: ['Consolidated Statements of Operations', '($ in millions)', 'Three Months Ended September 30'],
      headers: ['', '2026', '2025', '% Change'],
      rows: [
        { '': 'Net sales', '2026': '51.5', '2025': '45.8', '% Change': '12.6%' },
        { '': 'Cost of sales', '2026': '15.8', '2025': '14.0', '% Change': '12.5%' },
        { '': 'Gross profit', '2026': '36.0', '2025': '31.8', '% Change': '' },
        { '': 'Operating expenses', '2026': '20.6', '2025': '18.3', '% Change': '' },
        { '': 'Adjusted EBITDA', '2026': '16.1', '2025': '14.3', '% Change': '' },
        { '': 'Gross margin', '2026': '69.3%', '2025': '69.4%', '% Change': '' },
      ],
    });
    const reading = readStatements([table], CATALOG, { register: REGISTER });
    const q3 = reading.statements.find((statement) => statement.end === '2026-09-30' && statement.basis === 'ACTUAL')!;
    expect(q3.figures.S_REVENUE.value).toBeCloseTo(51_500_000);
    expect(q3.figures.S_REVENUE.how).toBe('synonym');
    expect(q3.figures.S_COGS.how).toBe('synonym');
    // Gross profit is the platform's to calculate: 51.5 - 15.8 is 35.7, not the 36.0 printed.
    expect(q3.figures.S_GROSS).toBeUndefined();
    const kinds = reading.findings.map((finding) => `${finding.kind}:${finding.label ?? finding.code ?? ''}`);
    expect(kinds).toContain('renamed:Net sales');
    expect(kinds).toContain('renamed:Cost of sales');
    expect(kinds).toContain('not_in_model:Adjusted EBITDA');
    expect(reading.findings.some((finding) => finding.kind === 'calculation_differs' && finding.code === 'S_GROSS')).toBe(true);
    // The change column is neither loaded nor checked.
    expect(reading.columns.find((column) => column.label === '% Change')?.use).toBe('skip');
  });

  it('reads one row per period, as a spreadsheet extract gives it, with a stored alias', () => {
    const table = readingTableFromGrid({
      id: 'csv',
      name: 'statements.csv',
      headers: ['Borrower', 'Period end', 'Revenue', 'Cost of revenue', 'Operating expenses', 'Pro forma synergies'],
      rows: [
        { Borrower: 'Acme', 'Period end': '2026-06-30', Revenue: '100', 'Cost of revenue': '40', 'Operating expenses': '30', 'Pro forma synergies': '2' },
        { Borrower: 'Acme', 'Period end': '2026-09-30', Revenue: '110', 'Cost of revenue': '44', 'Operating expenses': '31', 'Pro forma synergies': '3' },
      ],
    });
    const reading = readStatements([table], CATALOG);
    expect(reading.statements.map((statement) => statement.end)).toEqual(['2026-06-30', '2026-09-30']);
    expect(reading.statements[1].figures.S_REVENUE.value).toBe(110);
    expect(reading.statements[1].figures.S_SAVINGS.how).toBe('alias');
    expect(reading.findings.find((finding) => finding.kind === 'known_alias')?.codeName).toBe('Run-Rate Cost Savings');
  });

  it('keeps budget and forecast quarters apart from reported ones, and checks LTM against its quarters', () => {
    const table = readingTableFromGrid({
      id: 'trend',
      name: 'Quarterly trend',
      preamble: ['USD in thousands'],
      headers: ['Line', 'Q1 2026', 'Q2 2026', 'Q3 2026', 'Q4 2026', 'LTM Q4 2026', 'Q4 2026F', 'Budget'],
      rows: [
        { Line: 'Revenue', 'Q1 2026': '10', 'Q2 2026': '11', 'Q3 2026': '12', 'Q4 2026': '13', 'LTM Q4 2026': '47', 'Q4 2026F': '14', Budget: '15' },
        { Line: 'Interest expense', 'Q1 2026': '1', 'Q2 2026': '1', 'Q3 2026': '1', 'Q4 2026': '1', 'LTM Q4 2026': '7', 'Q4 2026F': '1', Budget: '1' },
      ],
    });
    const reading = readStatements([table], CATALOG);
    const at = (basis: string) => reading.statements.filter((statement) => statement.basis === basis).map((statement) => `${statement.end}:${statement.figures.S_REVENUE?.value}`);
    expect(at('ACTUAL')).toEqual(['2026-03-31:10000', '2026-06-30:11000', '2026-09-30:12000', '2026-12-31:13000']);
    expect(at('FORECAST')).toEqual(['2026-12-31:14000']);
    // A budget column with no date of its own covers the period of the column before it.
    expect(at('BUDGET')).toEqual(['2026-12-31:15000']);
    const sums = reading.checks.filter((check) => check.kind === 'sum');
    expect(sums.find((check) => check.code === 'S_REVENUE')?.ties).toBe(true);
    expect(sums.find((check) => check.code === 'S_INTEREST')?.ties).toBe(false);
    expect(reading.findings.some((finding) => finding.kind === 'sum_differs' && finding.code === 'S_INTEREST')).toBe(true);
  });

  it('reads a deduction printed in brackets as the line itself, and says when no scale is given', () => {
    const table = readingTableFromGrid({
      id: 'debt',
      name: 'Debt',
      headers: ['', 'Sep 30, 2026'],
      rows: [
        { '': 'Term loan', 'Sep 30, 2026': '214,600' },
        { '': 'Less restricted cash', 'Sep 30, 2026': '(8,938)' },
      ],
    });
    const reading = readStatements([table], CATALOG);
    expect(reading.statements[0].figures.S_RESTRICTED.value).toBe(8938);
    expect(reading.findings.some((finding) => finding.kind === 'scale_assumed')).toBe(true);
  });

  it('reads costs printed in parentheses on an income statement as positive costs, and leaves a loss negative', () => {
    const table = readingTableFromGrid({
      id: 'is',
      name: 'Consolidated statement of operations',
      headers: ['', 'Three months ended Sep 30, 2026', 'Three months ended Jun 30, 2026'],
      rows: [
        { '': 'Net revenues', 'Three months ended Sep 30, 2026': '42,100', 'Three months ended Jun 30, 2026': '40,050' },
        { '': 'Cost of goods sold', 'Three months ended Sep 30, 2026': '(11,418)', 'Three months ended Jun 30, 2026': '(10,900)' },
        { '': 'Interest expense', 'Three months ended Sep 30, 2026': '(4,210)', 'Three months ended Jun 30, 2026': '(4,180)' },
        { '': 'Income tax', 'Three months ended Sep 30, 2026': '(1,050)', 'Three months ended Jun 30, 2026': '(990)' },
        { '': 'Operating income (EBIT)', 'Three months ended Sep 30, 2026': '(2,500)', 'Three months ended Jun 30, 2026': '(1,200)' },
      ],
    });
    const reading = readStatements([table], CATALOG, { periodEnd: '2026-09-30', documentScaleText: 'in thousands' });
    const quarter = reading.statements.find((statement) => statement.end === '2026-09-30')!;
    expect(quarter.figures.S_COGS.value).toBe(11418000);
    expect(quarter.figures.S_INTEREST.value).toBe(4210000);
    expect(quarter.figures.S_TAX.value).toBe(1050000);
    // A result is not a cost: a loss stays negative.
    expect(reading.lines.find((one) => one.match?.code === 'S_EBIT')?.values[0]?.value).toBe(-2500000);
    const finding = reading.findings.find((one) => one.kind === 'costs_printed_negative');
    expect(finding?.title).toContain('3 cost lines');
  });

  it('does not take a qualified figure for the plain one', () => {
    const match = labelMatcher(CATALOG);
    expect(match('Adjusted EBITDA')).toBeNull();
    expect(match('LTM revenue')).toBeNull();
    expect(match('Operating income')?.code).toBe('S_EBIT');
    expect(match('Letters of credit outstanding')?.code).toBe('S_LC');
  });
});

/* ------------------------------------------------------------ certificates */

const noRollup = () => null;

describe('a compliance certificate in any layout', () => {
  it('reads a summary row, with the limit beside its words and the box that is ticked', () => {
    const stated = covenantInText('(a) Maximum Total Leverage Ratio 7.11(a) Not more than 5.00:1.00 3.55:1.00 ☒ Yes ☐ No', 1, { page: 1, box: null })!;
    expect([stated.metric, stated.direction, stated.level, stated.certified, stated.compliant, stated.clause]).toEqual(['TOTAL_LEVERAGE', 'MAX', 5, 3.55, true, '7.11(a)']);
  });

  it('reads prose, and names a covenant the platform does not test', () => {
    const prose = covenantInText('Total leverage was 3.55x against a 5.00x maximum.', 1, { page: 2, box: null })!;
    expect([prose.metric, prose.level, prose.certified]).toEqual(['TOTAL_LEVERAGE', 5, 3.55]);
    expect(metricOf('Senior Secured Leverage Ratio')?.code).toBeNull();
    expect(metricOf('Net Leverage Ratio')?.code).toBe('NET_LEVERAGE');
  });

  it('reads a spreadsheet certificate, and finds a covenant whose figures and answer disagree', () => {
    const reading = readCertificate({
      lines: [],
      tables: [],
      grids: [{
        id: 'cert.csv',
        name: 'cert.csv',
        headers: ['Borrower', 'Test date', 'Covenant', 'Certified value', 'Limit', 'Requirement', 'Status'],
        rows: [
          { Borrower: 'Acme', 'Test date': '2026-09-30', Covenant: 'Net Leverage Ratio', 'Certified value': '2.76', Limit: '3.25', Requirement: 'Not more than', Status: 'In compliance' },
          { Borrower: 'Acme', 'Test date': '2026-09-30', Covenant: 'Interest Coverage Ratio', 'Certified value': '1.50', Limit: '1.75', Requirement: 'Not less than', Status: 'In compliance' },
          { Borrower: 'Acme', 'Test date': '2026-09-30', Covenant: 'Senior Secured Leverage Ratio', 'Certified value': '2.10', Limit: '2.50', Requirement: 'Not more than', Status: 'In compliance' },
        ],
      }],
      match: labelMatcher(CATALOG),
      rollup: noRollup,
      periodEnd: '2026-09-30',
    });
    expect(reading.covenants.map((covenant) => [covenant.metric, covenant.direction, covenant.level, covenant.certified])).toEqual([
      ['NET_LEVERAGE', 'MAX', 3.25, 2.76],
      ['INTEREST_COVERAGE', 'MIN', 1.75, 1.5],
      [null, 'MAX', 2.5, 2.1],
    ]);
    expect(reading.findings.map((finding) => finding.kind)).toEqual(expect.arrayContaining(['compliance_contradicts', 'covenant_not_in_model']));
  });

  it('follows a schedule down to the statement lines, with its cap, and checks its arithmetic', () => {
    const schedule = (id: string, title: string, rows: Array<[string, string]>, context: string[] = ['Test Period: four fiscal quarters ended September 30, 2026 · USD in thousands']) =>
      readingTableFromGrid({ id, name: title, preamble: [title, ...context], headers: ['Line', 'Amount'], rows: rows.map(([label, amount]) => ({ Line: label, Amount: amount })) });
    const leverage = schedule('a', '(a) Total Leverage Ratio (Section 7.11(a))', [
      ['1. Term loan outstanding at September 30, 2026', '214,600'],
      ['2. Letters of credit outstanding at September 30, 2026', '6,438'],
      ['3. Consolidated Total Debt (lines 1 + 2)', '221,038'],
      ['4. Consolidated Adjusted EBITDA for the Test Period (Schedule 3, line 4)', '62,256'],
      ['5. Total Leverage Ratio (line 3 ÷ line 4)', '3.55:1.00'],
    ]);
    const ebitda = schedule('s3', 'CONSOLIDATED ADJUSTED EBITDA', [
      ['1. EBITDA', '58,002'],
      ['2. plus non-cash stock compensation (clause (v))', '1,263'],
      ['3. plus run-rate cost savings (clause (ix))', '1,578'],
      ['4. Consolidated Adjusted EBITDA (lines 1 to 3)', '62,256'],
      ['Run-rate cost savings added back for the Test Period (line 3)', '1,578'],
      ['Limit: 10% of EBITDA for the Test Period before this adjustment (line 1)', '5,800'],
    ], ['SCHEDULE 3', 'USD in thousands']);
    // The Adjusted EBITDA schedule adds up to 60,843, not 62,256: the certificate's arithmetic is checked.
    const reading = readCertificate({
      lines: [{ page: 1, text: 'Compliance Certificate. Maximum Total Leverage Ratio Not more than 5.00:1.00 3.55:1.00 ☒ Yes', cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 }],
      tables: [leverage, ebitda],
      match: labelMatcher(CATALOG),
      rollup: (code) => CATALOG.find((entry) => entry.code === code)?.rollup ?? null,
      documentScaleText: 'USD in thousands',
    });
    const covenant = reading.covenants.find((one) => one.metric === 'TOTAL_LEVERAGE')!;
    expect([covenant.level, covenant.certified, covenant.numeratorLine, covenant.denominatorLine]).toEqual([5, 3.55, '3', '4']);
    const definition = definitionOf(covenant, reading);
    expect(definition.lines.map((entry) => [entry.side, entry.code, entry.measure, entry.cap?.percent ?? null])).toEqual([
      ['NUMERATOR', 'S_DEBT', 'POINT', null],
      ['NUMERATOR', 'S_LC', 'POINT', null],
      ['DENOMINATOR', 'S_EBITDA', 'LTM', null],
      ['DENOMINATOR', 'S_STOCK', 'LTM', null],
      ['DENOMINATOR', 'S_SAVINGS', 'LTM', 10],
    ]);
    expect(reading.findings.some((finding) => finding.kind === 'arithmetic_differs')).toBe(false);
  });
});

/* ------------------------------------------------------------ covenants on file */

describe('the certificate against the covenants on file', () => {
  const certificate = readCertificate({
    lines: [
      { page: 1, text: '(a) Maximum Total Leverage Ratio Not more than 5.00:1.00 3.55:1.00 ☒ Yes', cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 },
      { page: 1, text: '(c) Minimum Fixed Charge Coverage Ratio Not less than 1.20:1.00 2.13:1.00 ☒ Yes', cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 },
      { page: 1, text: 'Test Period: four fiscal quarters ended September 30, 2026', cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 },
    ],
    tables: [
      readingTableFromGrid({ id: 'a', name: '(a) Total Leverage Ratio', preamble: ['(a) Total Leverage Ratio', 'Test Period · USD in thousands'], headers: ['Line', 'Amount'], rows: [
        { Line: '1. Term loan outstanding', Amount: '214,600' },
        { Line: '2. EBITDA', Amount: '60,000' },
        { Line: '3. Total Leverage Ratio (line 1 ÷ line 2)', Amount: '3.58:1.00' },
      ] }),
      readingTableFromGrid({ id: 'c', name: '(c) Fixed Charge Coverage Ratio', preamble: ['(c) Fixed Charge Coverage Ratio', 'Test Period · USD in thousands'], headers: ['Line', 'Amount'], rows: [
        { Line: '1. EBITDA', Amount: '60,000' },
        { Line: '2. Less: unfinanced capital expenditures', Amount: '(5,500)' },
        { Line: '3. Numerator (lines 1 + 2)', Amount: '54,500' },
        { Line: '4. Interest expense', Amount: '20,000' },
        { Line: '5. Fixed Charge Coverage Ratio (line 3 ÷ line 4)', Amount: '2.73:1.00' },
      ] }),
    ],
    match: labelMatcher(CATALOG),
    rollup: (code) => CATALOG.find((entry) => entry.code === code)?.rollup ?? null,
    documentScaleText: 'USD in thousands',
  });
  // The statements keep capital expenditures as a negative, so the certificate's "Less:" adds it.
  const values: Record<string, number> = { S_DEBT: 214_600_000, S_EBITDA: 60_000_000, S_CAPEX: -5_500_000, S_INTEREST: 20_000_000 };
  const check = checkCovenants({
    dealId: 'deal-1',
    certificate,
    onFile: [{ id: 'cov-lev', name: 'Maximum total leverage', metric: 'TOTAL_LEVERAGE', direction: 'MAX', level: 3.5, firstTest: '2022-12-31', active: false, lines: [{ code: 'S_DEBT', name: 'Term loan', side: 'NUMERATOR', sign: 'ADD', measure: 'POINT', capType: 'NONE', capValue: null, active: false }], calculated: null, numerator: null, denominator: null }],
    value: (code) => values[code] ?? null,
  });

  it('restates a covenant that is inactive and limited differently, and replaces it', () => {
    const leverage = check.comparisons.find((comparison) => comparison.metric === 'TOTAL_LEVERAGE')!;
    expect(leverage.differences.join(' ')).toMatch(/inactive/);
    expect(leverage.differences.join(' ')).toMatch(/3\.50x on file, 5\.00x/);
    expect(leverage.proposal).toMatchObject({ metric: 'TOTAL_LEVERAGE', direction: 'MAX', level: 5, firstTest: '2022-12-31', replaces: 'cov-lev', certificate: { testDate: '2026-09-30', value: 3.55 } });
    expect(check.findings.map((finding) => finding.kind)).toEqual(expect.arrayContaining(['covenant_inactive', 'level_differs', 'definition_differs']));
  });

  it('sets up a covenant that is not on file, with each line signed the way the statements keep it', () => {
    const fixed = check.comparisons.find((comparison) => comparison.metric === 'FIXED_CHARGE_COVERAGE')!;
    expect(fixed.proposal?.replaces).toBeNull();
    expect(fixed.proposal?.lines.map((entry) => `${entry.side} ${entry.sign} ${entry.statementLine}`)).toEqual([
      'NUMERATOR ADD S_EBITDA',
      'NUMERATOR ADD S_CAPEX',
      'DENOMINATOR ADD S_INTEREST',
    ]);
    // As defined, the platform would give what the certificate gives.
    expect(fixed.asDefined).toBeCloseTo(2.725, 3);
    expect(check.proposal?.covenants).toHaveLength(2);
  });
});

/* ------------------------------------------------------------ the table to load */

describe('the table the import loads', () => {
  it('puts reported quarters on the borrower and plans on statements of their own', () => {
    const reading = readStatements([readingTableFromGrid({
      id: 't', name: 't', preamble: ['USD in thousands'],
      headers: ['Line', 'Q3 2026', 'Q4 2026F'],
      rows: [{ Line: 'Revenue', 'Q3 2026': '51,528', 'Q4 2026F': '53,073' }],
    })], CATALOG);
    const codes = ['ISS-1-STMT-202606'];
    const table = statementLoadTable(reading, {
      issuer: { code: 'ISS-1', name: 'ISS-1' },
      recordFor: (end, basis) => ({ code: statementCode(codes, 'ISS-1', end, basis), name: end, existing: false }),
      catalog: CATALOG,
    });
    // Every row gives the statement's whole key: issuer, period end, period type and basis.
    expect(table.rows.map((row) => [row.Statement, row.Borrower, row['Plan of'], row['Period end'], row['Period type'], row.Basis, row.Revenue, row['As of']])).toEqual([
      ['ISS-1-STMT-202609', 'ISS-1', '', '2026-09-30', 'QUARTER', 'ACTUAL', '51528000', '2026-09-30'],
      ['ISS-1-STMT-202612-FORECAST', '', 'ISS-1', '2026-12-31', 'QUARTER', 'FORECAST', '53073000', '2026-12-31'],
    ]);
    expect(table.hints.find((hint) => hint.sourceColumn === 'Plan of')).toMatchObject({ role: 'parent', relationshipCode: 'STATEMENT_PLAN_ISSUER' });
    expect(table.hints.find((hint) => hint.sourceColumn === 'Period type')).toMatchObject({ role: 'attribute', attributeCode: 'STATEMENT_PERIOD_TYPE' });
    expect(table.hints.find((hint) => hint.sourceColumn === 'Basis')).toMatchObject({ role: 'attribute', attributeCode: 'STATEMENT_BASIS' });
    expect(table.hints.find((hint) => hint.sourceColumn === 'As of')?.role).toBe('as_of');
  });
});

describe('a twelve-month column', () => {
  it('loads as a statement of its own period type beside the quarter, and is still checked against its quarters', () => {
    const reading = readStatements([readingTableFromGrid({
      id: 't', name: 't', preamble: ['USD in thousands'],
      headers: ['Line', 'Q3 2026', 'LTM Q3 2026', 'FY 2025'],
      rows: [{ Line: 'Revenue', 'Q3 2026': '51,528', 'LTM Q3 2026': '190,000', 'FY 2025': '170,000' }],
    })], CATALOG);
    expect(reading.statements.map((statement) => statement.end)).toEqual(['2026-09-30']);
    expect((reading.twelveMonths || []).map((statement) => [statement.end, statement.periodType, statement.figures.S_REVENUE?.value])).toEqual([
      ['2025-12-31', 'YEAR', 170000000],
      ['2026-09-30', 'LTM', 190000000],
    ]);
    const codes = ['ISS-1-STMT-202606'];
    const table = statementLoadTable(reading, {
      issuer: { code: 'ISS-1', name: 'ISS-1' },
      recordFor: (end, basis, periodType) => ({ code: statementCode(codes, 'ISS-1', end, basis, periodType), name: end, existing: false }),
      catalog: CATALOG,
    });
    expect(table.rows.map((row) => [row.Statement, row['Period type'], row.Revenue])).toEqual([
      ['ISS-1-STMT-202512-YEAR', 'YEAR', '170000000'],
      ['ISS-1-STMT-202609', 'QUARTER', '51528000'],
      ['ISS-1-STMT-202609-LTM', 'LTM', '190000000'],
    ]);
  });
});

describe('the code a new statement gets', () => {
  it('names the period type and basis when they are not a reported quarter', () => {
    const codes = ['ISS-1-STMT-202606'];
    expect(statementCode(codes, 'ISS-1', '2026-09-30', 'ACTUAL')).toBe('ISS-1-STMT-202609');
    expect(statementCode(codes, 'ISS-1', '2026-09-30', 'FORECAST')).toBe('ISS-1-STMT-202609-FORECAST');
    expect(statementCode(codes, 'ISS-1', '2026-09-30', 'ACTUAL', 'LTM')).toBe('ISS-1-STMT-202609-LTM');
    expect(statementName('Brightwater Health', '2026-09-30', 'ACTUAL', 'LTM')).toBe('Brightwater Health LTM Sep 2026');
    expect(statementName('Brightwater Health', '2026-09-30', 'FORECAST')).toBe('Brightwater Health Sep 2026 forecast');
  });
});
