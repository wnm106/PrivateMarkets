import { describe, expect, it } from 'vitest';
import { readStatements, readingTableFromGrid, type CatalogLine } from './statement-reading';
import { fingerprintOf, figurePaths, headingKeyOf, layoutSimilarity, mapReading, rankMaps, rulesChanged, shapeText, tableKeyOf, withRule, type ExtractionRules } from './extraction-map';

const line = (code: string, name: string, section: string, extra: Partial<CatalogLine> = {}): CatalogLine => ({
  code, name, section, derived: false, rollup: section === 'Balance sheet' ? 'PERIOD_END' : 'SUM', dataType: 'CURRENCY', displayFormat: null, aliases: [], ...extra,
});

const CATALOG: CatalogLine[] = [
  line('S_REVENUE', 'Revenue', 'Income statement'),
  line('S_COGS', 'Cost of revenue', 'Income statement'),
  line('S_OPEX', 'Operating expenses', 'Income statement'),
  line('S_EBITDA', 'EBITDA', 'Income statement', { derived: true }),
  line('S_ADJ', 'Covenant EBITDA', 'Covenant memo', { rollup: 'NONE' }),
  line('S_CASH', 'Cash and equivalents', 'Balance sheet'),
];

/** The same borrower's quarterly income statement, for the quarter given. */
function income(quarter: '2026-09-30' | '2026-12-31') {
  const [month, year] = quarter === '2026-09-30' ? ['September 30', '2026'] : ['December 31', '2026'];
  return readingTableFromGrid({
    id: `inc-${quarter}`,
    name: 'Page 2 · Table 1',
    preamble: ['Consolidated Statements of Operations', '($ in millions)', `Three Months Ended ${month}`],
    headers: ['', year, String(Number(year) - 1), '% Change'],
    rows: [
      { '': 'Net sales', [year]: '51.5', [String(Number(year) - 1)]: '45.8', '% Change': '12.6%' },
      { '': 'Cost of sales', [year]: '15.8', [String(Number(year) - 1)]: '14.0', '% Change': '12.5%' },
      { '': 'Operating expenses', [year]: '20.6', [String(Number(year) - 1)]: '18.3', '% Change': '' },
      { '': 'Adjusted EBITDA', [year]: '16.1', [String(Number(year) - 1)]: '14.3', '% Change': '' },
      { '': 'Management fees', [year]: '0.4', [String(Number(year) - 1)]: '0.4', '% Change': '' },
    ],
  });
}

describe('keys', () => {
  it('takes dates and figures out of wording, so next quarter has the same key', () => {
    expect(shapeText('Three months ended Sep 30, 2026')).toBe(shapeText('Three months ended December 31, 2026'));
    expect(headingKeyOf('Q3 2026')).toBe(headingKeyOf('Q4 2026'));
    expect(headingKeyOf('3Q26 Budget')).toBe('# budget');
    expect(tableKeyOf({ title: 'Consolidated Statements of Operations' })).toBe('consolidated statements of operations');
  });
});

describe('a map read over a file', () => {
  it('applies a person\'s choices over the reader\'s: a line to a field, a line left out, a column not used', () => {
    const table = income('2026-09-30');
    const plain = readStatements([table], CATALOG);
    expect(plain.findings.some((finding) => finding.kind === 'not_in_model' && finding.label === 'Adjusted EBITDA')).toBe(true);

    const key = tableKeyOf(table);
    const rules: ExtractionRules = {
      lines: [
        { table: key, label: 'adjusted ebitda', code: 'S_ADJ' },
        { table: null, label: 'management fees', code: null },
      ],
      columns: [{ table: key, index: table.columns.indexOf('2025'), heading: headingKeyOf('2025'), use: 'skip' }],
    };
    const reading = readStatements([table], CATALOG, { rules });
    const q3 = reading.statements.find((statement) => statement.end === '2026-09-30')!;
    expect(q3.figures.S_ADJ.value).toBeCloseTo(16_100_000);
    expect(q3.figures.S_ADJ.how).toBe('map');
    // Left out on purpose: not loaded, and no longer reported as missing a field.
    expect(reading.findings.some((finding) => finding.kind === 'not_in_model' && finding.label === 'Management fees')).toBe(false);
    expect(reading.lines.find((one) => one.clean === 'Management fees')?.leftOut).toBe(true);
    // The prior-year column is skipped, so no 2025 statement is read.
    expect(reading.statements.some((statement) => statement.end.startsWith('2025'))).toBe(false);
    expect(reading.columns.find((column) => column.label === '2025')?.why).toMatch(/extraction map/);

    const map = mapReading(reading, [table], rules);
    expect(map.counts.overrides).toBe(3);
    expect(map.lines.find((one) => one.clean === 'Adjusted EBITDA')).toMatchObject({ code: 'S_ADJ', overridden: true, loads: 1 });
    expect(map.lines.find((one) => one.clean === 'Management fees')).toMatchObject({ code: null, leftOut: true });
    expect(map.counts.unplaced).toBe(0);
  });

  it('skips a whole table, and reads another scale or sign when told', () => {
    const table = income('2026-09-30');
    const key = tableKeyOf(table);
    const skipped = readStatements([table], CATALOG, { rules: { tables: [{ key, skip: true }] } });
    expect(skipped.statements).toHaveLength(0);
    expect(skipped.tables[0].skipped).toBe(true);

    const thousands = readStatements([table], CATALOG, { rules: { tables: [{ key, scaleText: '$ in thousands' }], lines: [{ table: key, label: 'cost of sales', code: 'S_COGS', flip: true }] } });
    const q3 = thousands.statements.find((statement) => statement.end === '2026-09-30')!;
    expect(q3.figures.S_REVENUE.value).toBeCloseTo(51_500);
    expect(q3.figures.S_COGS.value).toBeCloseTo(-15_800);
  });

  it('draws each figure\'s path from the file to the field it loads', () => {
    const table = income('2026-09-30');
    const reading = readStatements([table], CATALOG);
    const paths = figurePaths(reading, [table], new Map([['S_REVENUE', 'Revenue']]));
    const revenue = paths.find((path) => path.code === 'S_REVENUE' && path.statementEnd === '2026-09-30')!;
    expect(revenue).toMatchObject({ line: 'Net sales', name: 'Revenue', column: '2026', basis: 'ACTUAL', how: 'synonym', table: 'consolidated statements of operations' });
  });
});

describe('finding the map for a file', () => {
  it('knows next quarter\'s file of the same layout, and prefers the borrower\'s own map', () => {
    const september = fingerprintOf([income('2026-09-30')]);
    const december = fingerprintOf([income('2026-12-31')]);
    expect(layoutSimilarity(september, december)).toBe(1);
    const other = fingerprintOf([readingTableFromGrid({ id: 'x', name: 'Rent roll', preamble: ['Rent roll'], headers: ['Unit', 'Rent'], rows: [{ Unit: 'A', Rent: '10' }] })]);
    expect(layoutSimilarity(september, other)).toBeLessThan(0.2);

    const maps = [
      { id: 'client', name: 'Client map', issuerId: 'other-borrower', fingerprint: september, version: 3 },
      { id: 'own', name: 'Own map', issuerId: 'borrower', fingerprint: september, version: 1 },
      { id: 'rent', name: 'Rent roll', issuerId: 'borrower', fingerprint: other, version: 1 },
    ];
    const { best, ranked } = rankMaps(maps, december, 'borrower');
    expect(best?.map.id).toBe('own');
    // A layout with nothing in common is not offered.
    expect(ranked.map((choice) => choice.map.id)).toEqual(['own', 'client']);
    expect(rankMaps(maps, other, 'nobody').best?.map.id).toBe('rent');
  });
});

describe('changing a map', () => {
  it('replaces an override for the same line and says what changed', () => {
    let rules = withRule(null, { kind: 'line', rule: { table: 't', label: 'net sales', code: 'S_REVENUE' } });
    rules = withRule(rules, { kind: 'line', rule: { table: 't', label: 'net sales', code: 'S_ADJ' } });
    expect(rules.lines).toEqual([{ table: 't', label: 'net sales', code: 'S_ADJ' }]);
    const after = withRule(rules, { kind: 'table', rule: { key: 'rent roll', skip: true } });
    expect(rulesChanged(rules, after)).toEqual(['Table "rent roll": skipped']);
    expect(rulesChanged({ lines: [{ table: 't', label: 'net sales', code: 'S_REVENUE' }] }, rules)).toEqual(['Line "net sales" in "t": to S_REVENUE → to S_ADJ']);
    expect(rulesChanged(rules, withRule(rules, { kind: 'clear-line', table: 't', label: 'net sales' }))).toEqual(['Line "net sales" in "t": back to the reader\'s own choice']);
  });
});
