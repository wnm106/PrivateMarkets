/**
 * Layouts beyond the first package: side-by-side tables, wrapped labels,
 * running heads, periods down the side, movements, forecast sheets, rounded
 * pages, and certificates with lettered lines, limit rows and a cap in a note.
 */

import { describe, expect, it } from 'vitest';
import type { PdfPageFragments } from '../import-intake/pdf-text';
import { linesOfPage } from './page-lines';
import { readFigure, readPageTables } from './page-tables';
import { readColumnPeriod } from './periods';
import { labelMatcher, readStatements, readingTableFromGrid, readingTableFromPage, type CatalogLine } from './statement-reading';
import { definitionOf, readCertificate } from './certificate-reading';
import { checkCovenants } from './covenant-check';
import { compareWithFile } from './on-file';
import { statementLoadTable } from './load-table';
import { linesOfPage as linesOf } from './page-lines';
import { nameFromFileName, namesInDocument } from './statement-reading';

const line = (code: string, name: string, section: string, extra: Partial<CatalogLine> = {}): CatalogLine => ({
  code, name, section, derived: false, rollup: section === 'Balance sheet' ? 'PERIOD_END' : 'SUM', dataType: 'CURRENCY', displayFormat: null, aliases: [], ...extra,
});

const CATALOG: CatalogLine[] = [
  line('S_REVENUE', 'Revenue', 'Income statement'),
  line('S_COGS', 'Cost of revenue', 'Income statement'),
  line('S_SM', 'Sales and marketing', 'Income statement'),
  line('S_EBITDA', 'EBITDA', 'Income statement', { derived: true }),
  line('S_INTEREST', 'Interest expense', 'Income statement'),
  line('S_RESTRUCTURING', 'Restructuring charges', 'Covenant memo', { rollup: 'NONE' }),
  line('S_CASH', 'Cash and equivalents', 'Balance sheet'),
  line('S_AR', 'Accounts receivable', 'Balance sheet'),
  line('S_PREPAID', 'Prepaid expenses', 'Balance sheet'),
  line('S_DEBT', 'Term loan', 'Balance sheet'),
  line('S_LC', 'Letters of Credit', 'Covenant memo', { rollup: 'NONE' }),
  line('S_CF_AR', 'Change in accounts receivable', 'Cash flow statement'),
  line('S_BEGIN', 'Beginning cash', 'Cash flow statement', { rollup: 'NONE' }),
  line('S_SAVINGS', 'Run-Rate Cost Savings', 'Covenant memo', { rollup: 'NONE' }),
];

const rollup = (code: string) => CATALOG.find((entry) => entry.code === code)?.rollup ?? null;

function page(number: number, rows: Array<{ y: number; runs: Array<[number, string, number?]> }>): PdfPageFragments {
  return {
    page: number,
    width: 792,
    height: 612,
    fragments: rows.flatMap((row) => row.runs.map(([x, text, h]) => ({ text, x, y: row.y - (h ?? 8.4), w: text.length * 4.2, h: h ?? 8.4 }))),
  };
}

describe('statement layouts', () => {
  it('reads figures written "to 1.00", and two-digit years', () => {
    expect(readFigure('2.81 to 1.00')).toEqual({ value: 2.81, unit: 'multiple' });
    expect(readColumnPeriod('9/30/26').end).toBe('2026-09-30');
    expect(readColumnPeriod('Third quarter 2026').end).toBe('2026-09-30');
  });

  it('splits two tables printed side by side, joins a wrapped label, and leaves out a running head', () => {
    const head = { y: 30, runs: [[600, 'Cormorant Supply · 3Q26 review', 7.5] as [number, string, number]] };
    const filler = (n: number) => page(n, [head, { y: 300, runs: [[40, `Narrative on page ${n}`]] }]);
    const sheet = page(4, [
      head,
      { y: 98, runs: [[40, 'Assets'], [222, '9/30/26'], [285, '6/30/26'], [413, 'Liabilities'], [596, '9/30/26'], [658, '6/30/26']] },
      { y: 134, runs: [[40, 'Cash and cash equivalents'], [228, '66,782'], [290, '61,451'], [413, 'Trade payables'], [606, '9,840'], [668, '9,553']] },
      { y: 151, runs: [[40, 'Trade receivables'], [228, '13,859'], [290, '13,455'], [413, 'Term debt'], [597, '192,400'], [659, '192,881']] },
      { y: 168, runs: [[40, 'Prepaid expenses and other current'], [232, '6,144'], [295, '5,965'], [413, 'Accrued expenses'], [606, '4,943'], [668, '4,799']] },
      { y: 180, runs: [[40, 'assets']] },
      { y: 197, runs: [[40, 'Total current assets'], [228, '86,785'], [290, '80,871'], [413, 'Total liabilities'], [597, '221,088'], [659, '220,734']] },
    ]);
    const tables = readPageTables([filler(1), filler(2), filler(3), sheet].flatMap((one) => linesOfPage(one)));
    const onPage = tables.filter((table) => table.page === 4);
    expect(onPage).toHaveLength(2);
    for (const table of onPage) expect(table.columns.map((column) => column.label)).toEqual(['9/30/26', '6/30/26']);
    const figures = (index: number) => onPage[index].rows.filter((row) => !row.heading).map((row) => `${row.label}: ${row.values.join(' ')}`);
    expect(figures(0)).toEqual([
      'Cash and cash equivalents: 66,782 61,451',
      'Trade receivables: 13,859 13,455',
      'Prepaid expenses and other current assets: 6,144 5,965',
      'Total current assets: 86,785 80,871',
    ]);
    expect(figures(1).map((row) => row.split(':')[0])).toEqual(['Trade payables', 'Term debt', 'Accrued expenses', 'Total liabilities']);
  });

  it('turns a table with its periods down the side', () => {
    const table = readingTableFromPage({
      id: 't', page: 7, title: 'Quarterly detail', context: [], scaleText: 'USD in thousands', notes: [], box: { page: 7, x: 0, y: 0, w: 1, h: 1 },
      columns: [{ label: 'Net sales', box: null }, { label: 'Cost of goods sold', box: null }],
      rows: [
        { label: '6/30/2026', lineNo: null, section: '', heading: false, values: ['44,852', '13,725'], boxes: [null, null], labelBox: null, marks: [] },
        { label: '9/30/2026', lineNo: null, section: '', heading: false, values: ['46,197', '14,136'], boxes: [null, null], labelBox: null, marks: [] },
      ],
    });
    const reading = readStatements([table], CATALOG);
    const september = reading.statements.find((statement) => statement.end === '2026-09-30')!;
    expect(september.figures.S_REVENUE?.value).toBe(46_197_000);
    expect(september.figures.S_COGS?.value).toBe(14_136_000);
  });

  it('matches renamed lines by their words, and keeps movements and opening balances apart from balances', () => {
    const match = labelMatcher(CATALOG);
    expect(match('Sales, net')?.code).toBe('S_REVENUE');
    expect(match('Selling and marketing expense')?.code).toBe('S_SM');
    expect(match('Term debt outstanding')?.code).toBe('S_DEBT');
    expect(match('Pro forma cost savings')?.code).toBe('S_SAVINGS');
    expect(match('(Increase) decrease in trade receivables')?.code).toBe('S_CF_AR');
    expect(match('(Increase) decrease in prepaid expenses')?.code).not.toBe('S_PREPAID');
    expect(match('Cash at beginning of period')?.code).toBe('S_BEGIN');
  });

  it('keeps a forecast sheet as forecast', () => {
    const forecast = readingTableFromGrid({ id: 'f', name: 'Quarterly Forecast', headers: ['Line', 'Q4 2026'], rows: [{ Line: 'Revenue', 'Q4 2026': '48000000' }] });
    expect(readStatements([forecast], CATALOG).statements.map((statement) => statement.basis)).toEqual(['FORECAST']);
  });

  it('takes the finer figure when a rounded page repeats it', () => {
    const millions = readingTableFromGrid({ id: 'm', name: 'Highlights', preamble: ['($ in millions)'], headers: ['Line', 'Q3 2026'], rows: [{ Line: 'Net sales', 'Q3 2026': '46.2' }] });
    const thousands = readingTableFromGrid({ id: 'k', name: 'Income statement', preamble: ['USD in thousands'], headers: ['Line', 'Q3 2026'], rows: [{ Line: 'Net sales', 'Q3 2026': '46,197' }] });
    const reading = readStatements([millions, thousands], CATALOG);
    expect(reading.statements[0].figures.S_REVENUE?.value).toBe(46_197_000);
    expect(reading.findings.filter((finding) => finding.kind === 'conflict')).toEqual([]);
  });
});

describe('certificate layouts', () => {
  it('reads lettered lines, covenants in parts of one annex, limits in rows and a cap given in a note', () => {
    const rows: Array<[string, string]> = [
      ['Part 1. Total Leverage Ratio (Section 6.10)', ''],
      ['A. Term debt outstanding at September 30, 2026', '$192,400,000'],
      ['B. Letters of credit outstanding at September 30, 2026', '$5,772,000'],
      ['C. Total debt (A + B)', '$198,172,000'],
      ['D. EBITDA for the Test Period', '$52,000,000'],
      ['E. Restructuring charges for the Test Period', '$1,829,698'],
      ['F. Consolidated EBITDA (D + E)', '$53,829,698'],
      ['G. Total Leverage Ratio (line C ÷ line F)', '3.68 to 1.00'],
      ['Maximum permitted', '7.10 to 1.00'],
      ['Part 2. Interest Coverage Ratio (Section 6.11)', ''],
      ['H. Interest expense for the Test Period', '$18,512,000'],
      ['I. Interest Coverage Ratio (line D ÷ line H)', '2.81 to 1.00'],
      ['Minimum required', '2.75 to 1.00'],
      ['Part 3. Minimum Liquidity (Section 6.12)', ''],
      ['J. Cash and cash equivalents at September 30, 2026', '$66,781,732'],
      ['K. Liquidity (line J)', '$66,781,732'],
      ['Minimum required', '$7,000,000'],
    ];
    const annex = readingTableFromPage({
      id: 'annex', page: 2, title: 'Annex II — Financial Covenant Calculations', context: ['Amounts in US dollars'], scaleText: null, notes: [],
      box: { page: 2, x: 0, y: 0, w: 1, h: 1 },
      columns: [{ label: 'Amount', box: null }],
      rows: rows.map(([text, amount]) => {
        const lettered = /^([A-Z])\.\s+(.*)$/.exec(text);
        return {
          label: lettered ? lettered[2] : text, lineNo: lettered ? lettered[1] : null, section: '', heading: !amount,
          values: [amount], boxes: [null], labelBox: null, marks: [],
        };
      }),
    });
    const at2 = (text: string) => ({ page: 2, text, cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 });
    const reading = readCertificate({
      lines: [at2('Limit on line E: restructuring charges added back may not exceed 10% of EBITDA (line D).')],
      tables: [annex],
      match: labelMatcher(CATALOG),
      rollup,
      periodEnd: '2026-09-30',
    });
    const of = (metric: string) => reading.covenants.find((covenant) => covenant.metric === metric)!;

    const leverage = of('TOTAL_LEVERAGE');
    expect([leverage.direction, leverage.level, leverage.certified, leverage.numeratorLine, leverage.denominatorLine]).toEqual(['MAX', 7.1, 3.68, 'C', 'F']);
    expect(definitionOf(leverage, reading).lines.map((entry) => `${entry.side} ${entry.code} ${entry.cap?.percent ?? ''}`.trim())).toEqual([
      'NUMERATOR S_DEBT',
      'NUMERATOR S_LC',
      'DENOMINATOR S_EBITDA',
      'DENOMINATOR S_RESTRUCTURING 10',
    ]);

    const coverage = of('INTEREST_COVERAGE');
    expect([coverage.direction, coverage.level, coverage.certified, coverage.numeratorLine, coverage.denominatorLine]).toEqual(['MIN', 2.75, 2.81, 'D', 'H']);

    // "Part 3" is not a limit of 3: the limit is the row that says so.
    const liquidity = of('LIQUIDITY');
    expect([liquidity.direction, liquidity.level, liquidity.certified, liquidity.numeratorLine]).toEqual(['MIN', 7_000_000, 66_781_732, 'J']);
  });
});

describe('against what is on file', () => {
  const thousands = readingTableFromGrid({
    id: 'k', name: 'Balance sheet', preamble: ['USD in thousands'], headers: ['Line', 'Dec 31, 2025', 'Sep 30, 2026'],
    rows: [
      { Line: 'Cash and cash equivalents', 'Dec 31, 2025': '50,120', 'Sep 30, 2026': '66,782' },
      { Line: 'Trade receivables', 'Dec 31, 2025': '12,000', 'Sep 30, 2026': '13,859' },
      { Line: 'Prepaid expenses', 'Dec 31, 2025': '', 'Sep 30, 2026': '6,144' },
    ],
  });
  const reading = readStatements([thousands], CATALOG);
  const held = [
    { code: 'STMT-202512', end: '2025-12-30', basis: 'ACTUAL' as const, stored: { S_CASH: 50_120_000, S_AR: 11_500_000 } },
    { code: 'STMT-202609', end: '2026-09-30', basis: 'ACTUAL' as const, stored: { S_CASH: 66_781_731.84, S_AR: 13_859_200 } },
  ];
  const compared = compareWithFile(reading, held, CATALOG);

  it('loads every figure, and says which match, which are the stored figure rounded and which restate it', () => {
    // 50,120 thousand is the 50,120,000 stored: the same figure, received again.
    expect(compared.same).toBe(1);
    // 66,782 thousand is 66,781,731.84 rounded, and 13,859 thousand is 13,859,200 rounded.
    expect(compared.rounded.map((one) => [one.statement, one.code, one.stored, one.read])).toEqual([
      ['STMT-202609', 'S_CASH', 66_781_731.84, 66_782_000],
      ['STMT-202609', 'S_AR', 13_859_200, 13_859_000],
    ]);
    expect(compared.restated.map((one) => [one.statement, one.code, one.stored, one.read])).toEqual([['STMT-202512', 'S_AR', 11_500_000, 12_000_000]]);
    expect(compared.added).toBe(1);
    // Nothing is taken out of the load.
    expect(compared.reading.statements).toEqual(reading.statements);
    expect(compared.reading.findings.map((finding) => finding.kind)).toEqual(expect.arrayContaining(['restated', 'matches_file', 'rounded_on_file', 'period_end_on_file']));
  });

  it('loads a quarter the file dates a day apart onto the same statement, with the date in the file, and says so', () => {
    expect(compared.redated).toEqual([{ statement: 'STMT-202512', read: '2025-12-31', stored: '2025-12-30' }]);
    expect(compared.reading.statements.map((statement) => statement.end)).toEqual(['2025-12-31', '2026-09-30']);
  });
});

describe('the borrower a file is about', () => {
  it('reads a name set in spaced-out letters, and falls back to the file name', () => {
    const cover = page(1, [
      { y: 90, runs: [[259, 'C O R M O R A N T'], [370, 'S U P P L Y']] },
      { y: 150, runs: [[259, 'Quarterly Business Review']] },
    ]);
    const second = page(2, [{ y: 40, runs: [[40, 'Results for the quarter']] }]);
    expect(namesInDocument([cover, second].flatMap((one) => linesOf(one)))).toContain('Cormorant Supply');
    expect(nameFromFileName('Cormorant_Supply_3Q26_Financial_Data.xlsx')).toBe('Cormorant Supply');
    expect(nameFromFileName('acme-corp-financials.xlsx')).toBe('Acme Corp');
    expect(nameFromFileName('2026Q3 package.pdf')).toBeNull();
  });
});

describe('headroom', () => {
  it('puts a covenant that passes inside the watch cushion on watch', () => {
    const certificate = readCertificate({
      lines: [{ page: 1, text: 'Section 6.11. The Interest Coverage Ratio was 2.81 to 1.00, compared with a minimum required Interest Coverage Ratio of 2.75 to 1.00.', cells: [], marks: [], box: { page: 1, x: 0, y: 0, w: 1, h: 1 }, size: 9 }],
      tables: [],
      match: labelMatcher(CATALOG),
      rollup,
      periodEnd: '2026-09-30',
    });
    const check = checkCovenants({
      dealId: 'deal',
      certificate,
      onFile: [{ id: 'cov', name: 'Minimum interest coverage', metric: 'INTEREST_COVERAGE', direction: 'MIN', level: 2.75, firstTest: '2025-03-31', active: true, lines: [], calculated: 2.80899, numerator: null, denominator: null }],
      value: () => null,
      testDate: '2026-09-30',
    });
    const coverage = check.comparisons.find((comparison) => comparison.metric === 'INTEREST_COVERAGE')!;
    expect(coverage.status).toBe('WATCH');
    expect(coverage.cushion).toBeCloseTo(0.021, 3);
    expect(check.findings.find((finding) => finding.kind === 'on_watch')?.title).toMatch(/2\.1% headroom/);
  });
});

describe('forecast quarters', () => {
  it('follows the reported quarters with the forecast for the quarters after them, never over a reported one', async () => {
    const { withForecastQuarters } = await import('../statement-book');
    const period = (end: string, entityId: string) => ({ end, values: {}, entityId });
    const shown = withForecastQuarters(
      [period('2026-06-30', 'jun'), period('2026-09-30', 'sep')],
      [period('2026-09-30', 'sep-fc'), period('2027-03-30', 'mar-fc'), period('2026-12-30', 'dec-fc')],
      '2026-12-01',
    );
    expect(shown.map((one) => one.entityId)).toEqual(['jun', 'sep', 'dec-fc', 'mar-fc']);
    // A forecast quarter that has ended is waiting for its report, not a projection.
    expect(withForecastQuarters([period('2026-09-30', 'sep')], [period('2026-12-30', 'dec-fc')], '2027-01-15').map((one) => one.entityId)).toEqual(['sep']);
  });
});

describe('lines the platform calculates', () => {
  it('loads them as the borrower reported them, beside the fields it stores', () => {
    const catalog = [...CATALOG, line('S_GROSS', 'Gross profit', 'Income statement', { derived: true })];
    const table = readingTableFromGrid({
      id: 'is', name: 'Income statement', preamble: ['USD in thousands'], headers: ['Line', 'Q3 2026'],
      rows: [{ Line: 'Net sales', 'Q3 2026': '46,197' }, { Line: 'Cost of goods sold', 'Q3 2026': '14,136' }, { Line: 'Gross profit', 'Q3 2026': '32,061' }],
    });
    const reading = readStatements([table], catalog);
    expect(Object.keys(reading.statements[0].calculated)).toEqual(['S_GROSS']);
    const load = statementLoadTable(reading, { issuer: { code: 'ISS', name: 'ISS' }, recordFor: (end) => ({ code: `ISS-${end}`, name: end, existing: true }), catalog });
    expect(load.rows[0]['Gross profit']).toBe('32061000');
    expect(load.hints.find((hint) => hint.attributeCode === 'S_GROSS')?.reason).toMatch(/calculation is the value in use whenever it works out/);
  });
});
