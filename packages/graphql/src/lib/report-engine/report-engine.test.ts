import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildDocument, renderDocument, validateDefinition, type BoundData, type ReportDefinition, HOUSE_THEME, PAGE_SIZES, TypeSetter, formatValue, Evaluator, Binder, niceTicks, themeFor, moveBand, insertBand, newBand, BLOCK_PALETTE, addTreeField, fieldFormula, outline, deckTheme, blankDeck, newFrame, addFrame, slideOf, stampWorkbook } from './index';
import { readReportStamp } from '../report-workbook-stamp';
import investorReport from './templates/FUND_INVESTOR_REPORT.json';
import icDeck from './templates/IC_DECK.json';
import JSZip from 'jszip';
import { officeNumberFormat, writePptx } from './pptx';
import { writeXlsx } from './xlsx';
import ExcelJS from 'exceljs';
import backingBook from './templates/FUND_BACKING_BOOK.json';
import tearSheet from './templates/COMPANY_TEAR_SHEET.json';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { definitionsInSeed, SEED_FILE, shippedTemplates } from './template-seed';
import { FONT_FILES, familiesFor, fontFile, houseFonts, reportFonts } from './fonts-node';
import { FONT_FAMILIES } from './fonts';

// The font files load asynchronously (fonts-node.ts); the layout suites share one load.
const HOUSE_FONTS = await houseFonts();
const ALL_FONTS = await reportFonts();
const TEAR_SHEET_FONTS = await reportFonts(familiesFor((tearSheet as unknown as ReportDefinition).theme));
import { writePdf } from './pdf';

// A small fund. The grid leaves out fields with no value, as report_grid does.
const positions = Array.from({ length: 60 }, (_, i) => ({
  entity_id: `pos-${i}`,
  entity_name: `Position ${i}`,
  MARKET_VALUE: 1_000_000 + i * 10_000,
  ...(i % 3 ? { COST_BASIS: 1_000_000 } : {}),
  'iss.entity_id': `iss-${i}`,
  'iss.entity_name': `Issuer ${String(i).padStart(2, '0')}`,
  ...(i < 50 ? { 'iss.MOODYS_INDUSTRY_CODE': ['HIGH_TECH', 'SERVICES_BUSINESS', 'RETAIL'][i % 3] } : {}),
  ...(i === 59 ? { 'iss.MOODYS_INDUSTRY_CODE': 'AEROSPACE_DEFENSE' } : {}),
}));

const data: BoundData = {
  subject: { id: 'fund-1', code: 'FUND-1', name: 'Example Credit Fund', domain: 'FUND' },
  dates: { asOfDate: '2026-09-30', knowledgeDate: '2026-11-30T17:00:00Z' },
  results: {
    fund: [{ entity_id: 'fund-1', entity_name: 'Example Credit Fund', NAV: 70_000_000 }],
    statement: [{ entity_id: 'st-1', entity_name: 'Q3 statement', NAV_CH_BEGINNING: 60_000_000, NAV_CH_FLOWS: 8_000_000, NAV_CH_ENDING: 68_000_000, NAV_BS_NET_ASSETS: 68_000_000 }],
    positions,
    activity: [],
    deals: [{ entity_id: 'deal-1', entity_name: 'Deal One' }, { entity_id: 'deal-2', entity_name: 'Deal Two' }],
  },
  perRow: { tranches: { 'deal-1': [{ entity_id: 't1', entity_name: 'Term loan', TRANCHE_SIZE: 50_000_000 }], 'deal-2': [] } },
  sources: { 'st-1|NAV_BS_NET_ASSETS': { source: 'Fund administrator', precedence: 60, validFrom: '2026-09-30', knownFrom: '2026-10-29', manual: false, competing: 0 } },
  attributeNames: { NAV_BS_NET_ASSETS: 'Net assets', MARKET_VALUE: 'Market value' },
};

const def: ReportDefinition = {
  code: 'EXAMPLE_FUND_REPORT',
  name: 'Example fund report',
  domainCode: 'FUND',
  canvas: 'document',
  page: { ...PAGE_SIZES.LETTER, margin: { top: 72, right: 54, bottom: 60, left: 54 } },
  queries: [
    { key: 'fund', start: 'CONTEXT', includeAnchor: true, select: ['NAV'] },
    { key: 'statement', start: 'CONTEXT', select: ['NAV_CH_BEGINNING', 'NAV_CH_FLOWS', 'NAV_CH_ENDING', 'NAV_BS_NET_ASSETS'] },
    { key: 'positions', start: 'CONTEXT', select: ['MARKET_VALUE', 'COST_BASIS', 'iss.entity_name', 'iss.MOODYS_INDUSTRY_CODE'] },
    { key: 'activity', start: 'CONTEXT', select: ['ACTIVITY_AMOUNT'] },
    { key: 'deals', start: 'CONTEXT', select: [] },
    { key: 'tranches', start: 'CONTEXT', per: 'deals', select: ['TRANCHE_SIZE'] },
  ],
  names: [
    { name: 'NET_ASSETS', label: 'Net assets', formula: 'COALESCE(statement.NAV_BS_NET_ASSETS, fund.NAV)', format: 'usd_m' },
    { name: 'INVESTED', label: 'Investments at fair value', formula: 'SUM(positions.MARKET_VALUE)', format: 'usd_m' },
  ],
  checks: [
    { key: 'bridge', label: 'beginning net assets plus flows equals ending net assets', formula: 'statement.NAV_CH_BEGINNING + statement.NAV_CH_FLOWS - statement.NAV_CH_ENDING', format: 'usd_m' },
  ],
  body: [
    { kind: 'heading', text: '{{ SUBJECT_NAME }}', level: 1 },
    {
      kind: 'kpis',
      items: [
        { label: 'Net assets', value: 'NET_ASSETS', format: 'usd_m' },
        { label: 'Invested', value: 'INVESTED', format: 'usd_m' },
        { label: 'Positions', value: 'COUNT(positions)', format: 'int' },
      ],
    },
    { kind: 'paragraph', text: 'Net assets {{ IF(statement.NAV_CH_ENDING >= statement.NAV_CH_BEGINNING, "rose", "fell") }} to {{ statement.NAV_CH_ENDING | usd_m }}.' },
    { kind: 'check', key: 'bridge' },
    { kind: 'when', test: 'COUNT(activity) > 0', then: [{ kind: 'paragraph', text: 'There was activity.' }], otherwise: [{ kind: 'paragraph', text: 'No capital activity this quarter.', tone: 'muted' }] },
    { kind: 'bars', caption: 'Fair value by industry', from: 'positions', group: 'iss.MOODYS_INDUSTRY_CODE', groupFormat: 'words', value: 'SUM(MARKET_VALUE)', format: 'usd_m', top: 3 },
    { kind: 'table', caption: 'Capital activity', from: 'activity', columns: [{ header: 'Amount', width: 100, value: 'ACTIVITY_AMOUNT' }], empty: 'No capital calls or distributions are recorded.' },
    {
      kind: 'table',
      caption: 'Schedule of investments',
      from: 'positions',
      groupBy: { value: 'iss.MOODYS_INDUSTRY_CODE', format: 'words', sortBy: 'SUM(MARKET_VALUE)' },
      sort: [{ by: 'iss.entity_name' }],
      columns: [
        { header: 'Issuer', width: 220, value: 'iss.entity_name' },
        { header: 'Cost ($000s)', width: 90, align: 'right', value: 'COST_BASIS', format: 'k', total: 'SUM(COST_BASIS)' },
        { header: 'Fair value ($000s)', width: 100, align: 'right', value: 'MARKET_VALUE', format: 'k', total: 'SUM(MARKET_VALUE)' },
        { header: 'Unused', width: 50, align: 'right', value: 'UNFUNDED', format: 'k' },
        { header: '% of net assets', width: 44, align: 'right', value: 'MARKET_VALUE / NET_ASSETS', format: 'ratio_pct:2', total: 'SUM(MARKET_VALUE) / NET_ASSETS' },
      ],
      total: { label: 'Total investments' },
      empty: 'The fund holds no positions.',
      hideEmptyColumns: true,
    },
    { kind: 'repeat', over: 'deals', body: [{ kind: 'paragraph', text: '{{ entity_name }}: {{ COUNT(tranches) | int }} tranche(s), {{ SUM(tranches.TRANCHE_SIZE) | usd_m }}.' }] },
  ],
};
def.queries[2].select!.push('UNFUNDED');

describe('shipped templates', () => {
  it('the investor report definition is valid', () => {
    expect(validateDefinition(investorReport as ReportDefinition)).toEqual([]);
  });

  it('every shipped template is valid and the seed file carries exactly them', () => {
    const shipped = shippedTemplates();
    for (const t of shipped) expect(validateDefinition(t), t.code).toEqual([]);
    expect(definitionsInSeed(readFileSync(SEED_FILE, 'utf8'))).toEqual(shipped);
  });
});

describe('formulas', () => {
  it('takes the latest of a set of dates, and reads codes as words', () => {
    const d: BoundData = { ...data, results: { ...data.results, accounts: [{ entity_id: 'a', PERIOD: '2026-03-31' }, { entity_id: 'b', PERIOD: '2026-06-30' }] } };
    const withAccounts: ReportDefinition = { ...def, queries: [...def.queries, { key: 'accounts', start: 'CONTEXT', select: ['PERIOD'] }] };
    const ev = new Evaluator(withAccounts, d, new Binder(d));
    expect(ev.evaluate('MAX(accounts.PERIOD)').value).toBe('2026-06-30');
    expect(ev.evaluate('MIN(accounts.PERIOD)').value).toBe('2026-03-31');
    expect(ev.evaluate('WORDS("SERVICES_BUSINESS")').value).toBe('Services business');
    expect(ev.evaluate('NOT(ISBLANK(statement.NAV_CH_ENDING)) AND COUNT(activity) = 0').value).toBe(true);
  });

  it('shows a value on a reference list by its list name, in WORDS and in the words format', () => {
    const listLabels = { SERVICES_BUSINESS: 'Services: Business', 'Services: Business': 'Services: Business', HIGH_TECH: 'High Tech Industries' };
    const d: BoundData = { ...data, listLabels };
    const ev = new Evaluator(def, d, new Binder(d));
    expect(ev.evaluate('WORDS("SERVICES_BUSINESS")').value).toBe('Services: Business');
    expect(ev.evaluate('WORDS("Services: Business")').value).toBe('Services: Business');
    expect(ev.evaluate('WORDS("NOT_ON_A_LIST")').value).toBe('Not on a list');
    const out = buildDocument({ ...def, body: [{ kind: 'bars', caption: 'Fair value by industry', from: 'positions', group: 'iss.MOODYS_INDUSTRY_CODE', groupFormat: 'words', value: 'SUM(MARKET_VALUE)', format: 'usd_m', top: 3 }] }, d);
    const bars = out.spec.blocks.find((b) => b.kind === 'bars') as { items: Array<{ label: string }> };
    expect(bars.items.map((i) => i.label)).toEqual(expect.arrayContaining(['High Tech Industries', 'Services: Business', 'Retail']));
    expect(formatValue('RETAIL', 'words', undefined, listLabels)).toBe('Retail');
  });
});

describe('report definition', () => {
  it('is valid, and invalid definitions say what is wrong', () => {
    expect(validateDefinition(def)).toEqual([]);
    const bad = { ...def, code: 'bad code', body: [{ kind: 'table', caption: 'x', from: 'nope', columns: [{ header: 'A', width: 10, value: 'SUM(' }], empty: '' }] } as any;
    const problems = validateDefinition(bad);
    expect(problems.some((p) => p.startsWith('code'))).toBe(true);
    expect(problems.some((p) => p.includes('"nope", which is not a query'))).toBe(true);
    expect(problems.some((p) => p.includes('does not read'))).toBe(true);
    expect(problems.some((p) => p.includes('empty'))).toBe(true);
  });
});

describe('interpreting a definition', () => {
  const built = buildDocument(def, data);
  const kpis = built.spec.blocks.find((b) => b.kind === 'kpis') as any;
  const binding = (key: string) => built.bindings[key];

  it('works out named formulas, aggregates and text fields', () => {
    expect(built.problems).toEqual([]);
    expect(kpis.items.map((i: any) => i.value)).toEqual(['$68.0M', formatValue(positions.reduce((s, p) => s + p.MARKET_VALUE, 0), 'usd_m'), '60']);
    const para = built.spec.blocks.find((b) => b.kind === 'paragraph') as any;
    expect(para.text).toBe('Net assets rose to $68.0M.');
  });

  it('binds a record field to its record and source, and a worked-out figure to its formula and inputs', () => {
    const na = binding(kpis.items[0].bind);
    // NET_ASSETS is COALESCE(statement..., fund.NAV): worked out, with the statement's value as an input.
    expect(na.kind).toBe('derived');
    const input = (na as any).inputs.map(binding).find((b: any) => b.kind === 'attr' && b.attribute === 'NAV_BS_NET_ASSETS');
    expect(input.source.source).toBe('Fund administrator');
    expect(input.entityName).toBe('Q3 statement');
    const invested = binding(kpis.items[1].bind) as any;
    expect(invested.kind).toBe('derived');
    expect(invested.rows).toBe(60);
    expect(invested.inputs).toHaveLength(60);
  });

  it('runs checks and conditions', () => {
    expect(built.checks).toHaveLength(1);
    expect(built.checks[0].ties).toBe(true);
    const texts = built.spec.blocks.filter((b) => b.kind === 'paragraph').map((b: any) => b.text);
    expect(texts).toContain('Check: beginning net assets plus flows equals ending net assets; it ties.');
    expect(texts).toContain('No capital activity this quarter.');
  });

  it('groups, sorts groups by total, subtotals only groups of more than one, and leaves blanks Unclassified', () => {
    const table = built.spec.blocks.find((b) => b.kind === 'table' && b.caption === 'Schedule of investments') as any;
    const groups = table.rows.filter((r: any) => r.kind === 'group').map((r: any) => r.cells[0]);
    expect(groups).toContain('Unclassified');
    expect(groups).toContain('Aerospace defense');
    const subtotals = table.rows.filter((r: any) => r.kind === 'subtotal').map((r: any) => r.cells[0]);
    expect(subtotals).not.toContain('Total Aerospace defense');
    expect(table.rows[table.rows.length - 1].cells[0]).toBe('Total investments');
    // A missing field is blank, and still bound to its record.
    const missing = table.rows.find((r: any) => r.kind === 'data' && r.cells[1] === 'n/a');
    expect(binding(missing.bind[1]).kind).toBe('attr');
  });

  it('shows the largest groups in a chart and the rest together', () => {
    const bars = built.spec.blocks.find((b) => b.kind === 'bars') as any;
    expect(bars.items).toHaveLength(4);
    expect(bars.items[3].label).toBe('2 others');
  });

  it('prints a chart with nothing to draw as one quiet line', () => {
    const blank: BoundData = { ...data, results: { ...data.results, positions: positions.map(({ MARKET_VALUE, ...rest }) => rest) } };
    const out = buildDocument({ ...def, body: [{ kind: 'bars', caption: 'Fair value by industry', from: 'positions', group: 'iss.MOODYS_INDUSTRY_CODE', value: 'SUM(MARKET_VALUE)', format: 'usd_m', empty: 'No fair values are on file to chart.' }] }, blank);
    expect(out.spec.blocks).toEqual([{ kind: 'table', caption: 'Fair value by industry', columns: [], rows: [], empty: 'No fair values are on file to chart.', at: '/body/0' }]);
  });

  it('repeats a band for each row, with the row as the subject of its own queries', () => {
    const texts = built.spec.blocks.filter((b) => b.kind === 'paragraph').map((b: any) => b.text);
    expect(texts).toContain('Deal One: 1 tranche(s), $50.0M.');
    expect(texts).toContain('Deal Two: 0 tranche(s), n/a.');
  });
});

describe('the report fonts', () => {
  it('are the bytes of the installed package, for every slug the families name', async () => {
    const need = createRequire(import.meta.url);
    expect(Object.keys(FONT_FILES)).toHaveLength(15);
    for (const family of FONT_FAMILIES) for (const slug of Object.values(family.files)) expect(FONT_FILES[slug], slug).toBeTruthy();
    for (const [slug, source] of Object.entries(FONT_FILES)) {
      expect(Buffer.from(await fontFile(slug)).equals(readFileSync(need.resolve(source))), slug).toBe(true);
    }
  });

  it('are loaded only for the families a theme uses', async () => {
    expect(familiesFor(undefined)).toEqual(['Inter']);
    expect(familiesFor({ family: 'Carlito', styles: { title: { family: 'Source Serif 4' } } })).toEqual(['Inter', 'Carlito', 'Source Serif 4']);
    expect((await reportFonts(['Carlito'])).map((f) => f.family)).toEqual(['Inter', 'Carlito']);
  });
});

describe('laying out', () => {
  const ts = new TypeSetter(HOUSE_FONTS);
  const out = renderDocument(def, data, ts, HOUSE_THEME);
  const texts = (page: number) => out.report.pages[page].boxes.filter((b) => b.kind === 'text').map((b: any) => b.source);

  it('continues a long table with its header and a marked caption', () => {
    expect(out.report.pages.length).toBeGreaterThan(1);
    expect(out.events.tableContinued).toBeGreaterThan(0);
    expect(texts(1)).toContain('Schedule of investments (continued)');
    expect(texts(out.report.pages.length - 1)).toContain(`Page ${out.report.pages.length} of ${out.report.pages.length}`);
  });

  it('prints an empty table as one quiet line, and leaves out a column with no values', () => {
    const all = out.report.pages.flatMap((p) => p.boxes.filter((b) => b.kind === 'text').map((b: any) => b.source));
    expect(all).toContain('No capital calls or distributions are recorded.');
    expect(all).not.toContain('Amount');
    expect(all).not.toContain('Unused');
  });

  it('never starts a page with a total alone', () => {
    for (const p of out.report.pages) {
      const body = p.boxes.filter((b) => b.kind === 'text' && b.y > 72 && b.y < 720).map((b: any) => b.source);
      const head = body.indexOf('% of net assets');
      if (head >= 0) expect(body[head + 1]).not.toBe('Total investments');
    }
  });

  it('keeps every text at 9pt or more', () => {
    for (const p of out.report.pages) for (const b of p.boxes) if (b.kind === 'text') expect(b.style.size).toBeGreaterThanOrEqual(9);
  });

  it('writes a PDF with the same pages', async () => {
    const bytes = await writePdf(out.report, ts.files, { title: def.name });
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(out.report.pages.length);
  });
});

describe('charts', () => {
  const ts = new TypeSetter(ALL_FONTS);
  const chartDef = (body: ReportDefinition['body']): ReportDefinition => ({ ...def, body });

  it('groups rows into categories, keeps the largest and folds the rest, with every bar bound', () => {
    const d = chartDef([{ kind: 'chart', type: 'column', caption: 'Fair value by industry', from: 'positions', category: 'iss.MOODYS_INDUSTRY_CODE', categoryFormat: 'words', series: [{ label: 'Fair value', value: 'SUM(MARKET_VALUE)', format: 'usd_m' }], top: 3 }]);
    const built = buildDocument(d, data);
    const c = built.spec.blocks[0] as any;
    expect(c.kind).toBe('chart');
    expect(c.categories).toHaveLength(4);
    expect(c.categories[3]).toBe('2 others');
    expect(c.series[0].points.every((p: any) => built.bindings[p.bind])).toBe(true);
    const out = renderDocument(d, data, ts, HOUSE_THEME);
    const bars = out.report.pages[0].boxes.filter((b) => b.kind === 'rect' && (b as any).bind);
    expect(bars).toHaveLength(4);
    for (const b of out.report.pages[0].boxes) if (b.kind !== 'path' && b.y > 72 && b.y < 700) expect(b.block).toBe('/body/0');
  });

  it('stacks series and draws a line with a path per series', () => {
    const series = [
      { label: 'Fair value', value: 'SUM(MARKET_VALUE)', format: 'usd_m' },
      { label: 'Cost', value: 'SUM(COST_BASIS)', format: 'usd_m' },
    ];
    const stacked = renderDocument(chartDef([{ kind: 'chart', type: 'bar', caption: 'Stacked', from: 'positions', category: 'iss.MOODYS_INDUSTRY_CODE', series, stack: 'stacked' }]), data, ts, HOUSE_THEME);
    expect(stacked.report.pages[0].boxes.filter((b) => b.kind === 'rect' && (b as any).bind).length).toBeGreaterThanOrEqual(8);
    const line = renderDocument(chartDef([{ kind: 'chart', type: 'line', caption: 'Line', from: 'positions', category: 'iss.MOODYS_INDUSTRY_CODE', series }]), data, ts, HOUSE_THEME);
    expect(line.report.pages[0].boxes.filter((b) => b.kind === 'path')).toHaveLength(2);
  });

  it('draws a waterfall from its start through each change to its total', () => {
    const d = chartDef([
      {
        kind: 'chart',
        type: 'waterfall',
        caption: 'NAV bridge',
        steps: [
          { label: 'Beginning', value: 'statement.NAV_CH_BEGINNING', format: 'usd_m', kind: 'start' },
          { label: 'Flows', value: 'statement.NAV_CH_FLOWS', format: 'usd_m' },
          { label: 'Ending', value: 'statement.NAV_CH_ENDING', format: 'usd_m', kind: 'total' },
        ],
      },
    ]);
    const out = renderDocument(d, data, ts, HOUSE_THEME);
    const texts = out.report.pages[0].boxes.filter((b) => b.kind === 'text').map((b: any) => b.source);
    expect(texts).toEqual(expect.arrayContaining(['$60.0M', '$8.0M', '$68.0M']));
    expect(out.report.pages[0].boxes.filter((b) => b.kind === 'path' && b.dash)).toHaveLength(2);
  });

  it('picks round ticks that include zero', () => {
    expect(niceTicks(0, 68_000_000)).toEqual([0, 20_000_000, 40_000_000, 60_000_000, 80_000_000]);
    expect(niceTicks(-3, 7)).toContain(0);
  });
});

describe('themes and fonts', () => {
  const ts = new TypeSetter(ALL_FONTS);

  it('applies a template theme, never below the minimum size', () => {
    const t = themeFor({ family: 'Source Serif 4', colors: { accent: '7A1F3D' }, styles: { body: { size: 6 }, title: { size: 28, weight: 'bold' } } });
    expect(t.styles.body.size).toBe(9);
    expect(t.styles.title.size).toBe(28);
    expect(t.styles.title.family).toBe('Source Serif 4');
    expect(t.styles.h2.color).toBe('7A1F3D');
  });

  it('measures each family with its own files and writes them into the PDF', async () => {
    const serif = { font: 'regular' as const, size: 12, lineHeight: 15, color: '000000', align: 'left' as const, family: 'Source Serif 4' };
    expect(ts.measure('Net asset value', 'regular', 12, 'Source Serif 4')).not.toBeCloseTo(ts.measure('Net asset value', 'regular', 12), 1);
    expect(ts.breakLines('A line that is long enough to wrap in a narrow box', serif, 120).length).toBeGreaterThan(1);
    const out = renderDocument({ ...def, theme: { family: 'IBM Plex Mono' } }, data, ts, HOUSE_THEME);
    const bytes = await writePdf(out.report, ts.families, { title: 'Mono' });
    expect(Buffer.from(bytes).toString('latin1')).toContain('IBMPlexMono');
  });

  it('refuses a font that is not shipped and a size below the minimum', () => {
    const problems = validateDefinition({ ...def, theme: { family: 'Comic Sans', styles: { body: { size: 7 } } } });
    expect(problems.join(' ')).toMatch(/Comic Sans/);
    expect(problems.join(' ')).toMatch(/between 9 and 72pt/);
  });
});

describe('designer edits', () => {
  it('moves a band into a repeat and back, keeping pointers right', () => {
    const d: ReportDefinition = { ...def, body: [{ kind: 'heading', text: 'A' }, { kind: 'repeat', over: 'deals', body: [{ kind: 'heading', text: 'B' }] }, { kind: 'heading', text: 'C' }] };
    const moved = moveBand(d, '/body/0', '/body/1/body', 1);
    expect(moved.pointer).toBe('/body/0/body/1');
    expect((moved.def.body[0] as any).body.map((b: any) => b.text)).toEqual(['B', 'A']);
    const back = moveBand(moved.def, '/body/0/body/0', '/body', 2);
    expect(back.def.body.map((b: any) => b.text ?? b.kind)).toEqual(['repeat', 'C', 'B']);
    expect(moveBand(d, '/body/1', '/body/1/body', 0).def).toBe(d);
  });

  it('makes every palette block lay out against the definition', () => {
    for (const p of BLOCK_PALETTE) {
      const band = newBand(p.kind, def, p.chart);
      const next = insertBand(def, '/body', 0, band);
      const problems = validateDefinition(next).filter((x) => x.startsWith('body[0]'));
      if (p.kind !== 'check') expect(problems).toEqual([]);
    }
  });

  it('adds a field from the entity tree to a matching query, or a new one with lookups', () => {
    const hop = { direction: 'UP' as const, relationshipCode: 'POSITION_FUND', domainCode: 'POSITION', label: 'Positions' };
    const sec = { direction: 'DOWN' as const, relationshipCode: 'POSITION_SECURITY', domainCode: 'SECURITY', label: 'Security' };
    const base: ReportDefinition = { ...def, queries: [{ key: 'fund', start: 'CONTEXT', includeAnchor: true, path: [], select: ['NAV'] }] };
    const a = addTreeField(base, 'FUND', [hop, sec], { code: 'COUPON_RATE', label: 'Coupon' });
    const q = a.def.queries.find((x) => x.key === 'positions')!;
    expect(q.path).toEqual([{ direction: 'UP', relationshipCode: 'POSITION_FUND', domainCode: 'POSITION' }]);
    expect(q.lookups?.[0].alias).toBe('sec');
    expect(q.select).toEqual(['entity_id', 'entity_name', 'sec.entity_id', 'sec.COUPON_RATE']);
    expect(a.choice.ref).toBe('positions.sec.COUPON_RATE');
    expect(fieldFormula(a.choice, 'positions')).toBe('sec.COUPON_RATE');
    expect(fieldFormula(a.choice, undefined, { total: true })).toBe('SUM(positions.sec.COUPON_RATE)');
    const b = addTreeField(a.def, 'FUND', [hop], { code: 'MARKET_VALUE', label: 'Market value' });
    expect(b.def.queries).toHaveLength(2);
    const c = addTreeField(b.def, 'FUND', [], { code: 'FUND_NET_IRR', label: 'Net IRR' });
    expect(c.choice.ref).toBe('fund.FUND_NET_IRR');
  });

  it('lists the outline with containers', () => {
    const d: ReportDefinition = { ...def, body: [{ kind: 'when', test: '1', then: [{ kind: 'pagebreak' }] }] };
    const o = outline(d);
    expect(o.map((n) => n.pointer)).toEqual(['/body/0', '/body/0/then/0']);
    expect(o[0].containers.map((c) => c.pointer)).toEqual(['/body/0/then', '/body/0/otherwise']);
  });
});

describe('decks', () => {
  const ts = new TypeSetter(ALL_FONTS);
  const deck = icDeck as unknown as ReportDefinition;
  const risks = Array.from({ length: 30 }, (_, i) => ({
    entity_id: `mp-r${i}`,
    MEMO_POINT_KIND: 'RISK',
    MEMO_POINT_ORDER: i,
    MEMO_POINT_TITLE: `Risk ${i + 1}`,
    MEMO_POINT_BODY: 'The borrower depends on a few large customers; contracts renew annually and two came up for renewal this year, both renewed on better terms. '.repeat(1 + (i % 2)),
  }));
  const dealData: BoundData = {
    subject: { id: 'deal-1', code: 'PROJECT-HALYARD', name: 'Project Halyard', domain: 'DEAL' },
    dates: { asOfDate: '2026-09-30', knowledgeDate: '2026-11-30T17:00:00Z' },
    results: {
      deal: [{ entity_id: 'deal-1', entity_name: 'Project Halyard', DEAL_FACILITY_SIZE: 250_000_000, DEAL_TARGET_HOLD: 60_000_000, DEAL_LEVERAGE_TOTAL: 4.8, DEAL_NET_IRR: 11.2, DEAL_PRICING_SUMMARY: 'S + 575', DEAL_STAGE: 'IC_REVIEW', DEAL_IC_DATE: '2026-10-15' }],
      issuer: [{ entity_id: 'iss-1', entity_name: 'Halyard Software' }],
      sponsor: [{ entity_id: 'sp-1', entity_name: 'Harbor Partners', SPONSOR_NAME: 'Harbor Partners' }],
      tranches: [
        { entity_id: 't1', entity_name: 'Term loan', TRANCHE_SIZE: 200_000_000, TRANCHE_HOLD_AMOUNT: 50_000_000, TRANCHE_HOLD_PCT: 25, TRANCHE_RANK: 1 },
        { entity_id: 't2', entity_name: 'Revolver', TRANCHE_SIZE: 50_000_000, TRANCHE_HOLD_AMOUNT: 10_000_000, TRANCHE_HOLD_PCT: 20, TRANCHE_RANK: 2 },
      ],
      memo: [{ entity_id: 'mp-t', MEMO_POINT_KIND: 'THESIS', MEMO_POINT_ORDER: 0, MEMO_POINT_BODY: 'Recurring revenue with high retention.' }, ...risks],
      covenants: [{ entity_id: 'c1', entity_name: 'Net leverage', COVENANT_DIRECTION: 'MAX', COVENANT_LEVEL: 6, COVENANT_CURRENT: 4.8 }],
      approvals: [],
      openItems: [],
      funding: [
        { entity_id: 'f1', 'fund.entity_id': 'fund-1', 'fund.entity_name': 'Fund I', FUNDING_CASH_AMOUNT: 30_000_000, FUNDING_LINE_AMOUNT: 10_000_000, FUNDING_CALL_AMOUNT: 0 },
        { entity_id: 'f2', 'fund.entity_id': 'fund-2', 'fund.entity_name': 'Fund II', FUNDING_CASH_AMOUNT: 15_000_000, FUNDING_LINE_AMOUNT: 0, FUNDING_CALL_AMOUNT: 5_000_000 },
      ],
      financials: ['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'].map((d, i) => ({ entity_id: `st-${i}`, STATEMENT_END: d, STATEMENT_REVENUE: 40_000_000 + i * 2_000_000, STATEMENT_COGS: 10_000_000, STATEMENT_SM: 5_000_000, STATEMENT_RD: 4_000_000, STATEMENT_GA: 3_000_000, STATEMENT_COV_NET_LEVERAGE: 4.8 })),
    },
  };
  const out = renderDocument(deck, dealData, ts, HOUSE_THEME);

  it('is a valid deck, and a slide is refused in a document', () => {
    expect(validateDefinition(deck)).toEqual([]);
    expect(validateDefinition({ ...def, body: [{ kind: 'slide', title: 'x', frames: [] }] }).join(' ')).toMatch(/Slides belong to decks/);
    expect(validateDefinition({ ...deck, body: [{ kind: 'heading', text: 'x' }] }).join(' ')).toMatch(/A deck holds slides/);
  });

  it('lays out slides at 16:9 with every frame where the definition puts it', () => {
    expect(out.report.canvas).toBe('deck');
    for (const p of out.report.pages) expect([p.width, p.height]).toEqual([960, 540]);
    const summary = out.report.pages[1];
    expect(summary.frames?.map((f) => [f.x, f.y, f.w, f.h])).toContainEqual([40, 84, 880, 76]);
    const texts = summary.boxes.filter((b) => b.kind === 'text').map((b: any) => b.source);
    expect(texts).toEqual(expect.arrayContaining(['Project Halyard: summary', '$250.0M', '4.8x', 'Halyard Software']));
  });

  it('continues a long risks table onto more slides, titled (continued)', () => {
    const titles = out.report.pages.map((p) => (p.boxes.find((b) => b.kind === 'text' && (b as any).style.size >= 24) as any)?.source);
    expect(titles).toContain('Project Halyard: key risks and mitigants (continued)');
    expect(out.events.tableContinued).toBeGreaterThan(0);
  });

  it('keeps every text at 9pt or more and binds every figure', () => {
    for (const p of out.report.pages) for (const b of p.boxes) if (b.kind === 'text') expect(b.style.size).toBeGreaterThanOrEqual(9);
    const money = out.report.pages.flatMap((p) => p.boxes.filter((b) => b.kind === 'text' && /^\$[\d.,]+M$/.test((b as any).source)));
    expect(money.length).toBeGreaterThan(3);
    for (const b of money) expect(out.bindings[(b as any).bind]).toBeTruthy();
  });

  it('lists its charts for a native writer, and ties the funding check', () => {
    const charts = out.report.pages.flatMap((p) => p.charts ?? []);
    expect(charts.map((c) => c.chart.type).sort()).toEqual(['bar', 'column', 'column']);
    expect(out.checks.find((c) => c.key === 'FUNDING_TIES_HOLD')?.ties).toBe(true);
  });

  it('writes a PowerPoint file with one slide per page, native charts and no kerning', async () => {
    const bytes = await writePptx(out.report, ts.families, deckTheme(HOUSE_THEME), { title: 'IC deck' });
    const zip = await JSZip.loadAsync(bytes);
    const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    expect(slides).toHaveLength(out.report.pages.length);
    expect(Object.keys(zip.files).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n))).toHaveLength(3);
    const xml = await zip.file('ppt/slides/slide2.xml')!.async('string');
    expect(xml).toContain('$250.0M');
    expect(xml).not.toMatch(/kern="[1-9]/);
    const pdf = await PDFDocument.load(await writePdf(out.report, ts.families, { title: 'IC deck' }));
    expect(pdf.getPageCount()).toBe(out.report.pages.length);
  });

  it('formats Office number codes from report formats', () => {
    expect(officeNumberFormat('usd_m')).toBe('"$"#,##0.0,,"M";("$"#,##0.0,,"M")');
    expect(officeNumberFormat('ratio_pct:0')).toBe('0%');
    expect(officeNumberFormat('x:1')).toBe('0.0"x"');
  });

  it('adds, snaps and finds frames', () => {
    const blank = blankDeck('NEW_DECK', 'New deck', 'DEAL');
    expect(validateDefinition(blank)).toEqual([]);
    const f = newFrame('chart', blank, { x: 950, y: 530 }, 'line');
    expect(f.x + f.w).toBeLessThanOrEqual(960);
    expect(f.y + f.h).toBeLessThanOrEqual(540);
    expect(f.x % 4).toBe(0);
    const added = addFrame(blank, '/body/1', f);
    expect(added.pointer).toBe('/body/1/frames/1');
    expect(slideOf(added.def, `${added.pointer}/block/series/0/value`)).toBe('/body/1');
    expect(outline(added.def).filter((n) => n.frame).map((n) => n.pointer)).toEqual(['/body/1/frames/0', '/body/1/frames/1']);
    expect(validateDefinition(added.def)).toEqual([]);
  });
});

describe('workbooks', () => {
  const ts = new TypeSetter(ALL_FONTS);
  const book: ReportDefinition = {
    ...def,
    canvas: 'workbook',
    body: [
      {
        kind: 'sheet',
        name: '{{ SUBJECT_CODE }} positions',
        blocks: [
          { kind: 'heading', text: '{{ SUBJECT_NAME }}', level: 1 },
          { kind: 'kpis', items: [{ label: 'Net assets', value: 'statement.NAV_BS_NET_ASSETS', format: 'usd_m' }, { label: 'As of', value: 'AS_OF', format: 'date' }] },
          {
            kind: 'table',
            caption: 'Positions by industry',
            from: 'positions',
            groupBy: { value: 'iss.MOODYS_INDUSTRY_CODE', format: 'words', subtotals: 'always' },
            columns: [
              { header: 'Position', width: 200, value: 'entity_name' },
              { header: 'Fair value', width: 100, align: 'right', value: 'MARKET_VALUE', format: 'usd_m', total: 'SUM(MARKET_VALUE)' },
              { header: 'Cost', width: 100, align: 'right', value: 'COST_BASIS', format: 'usd_m', total: 'SUM(COST_BASIS)' },
              { header: 'Gain', width: 100, align: 'right', value: 'MARKET_VALUE - COST_BASIS', format: 'usd_m', total: 'SUM(MARKET_VALUE) - SUM(COST_BASIS)' },
            ],
            total: { label: 'Total' },
            empty: 'No positions.',
          },
        ],
      },
      { kind: 'repeat', over: 'deals', body: [{ kind: 'sheet', name: '{{ entity_name }}', blocks: [{ kind: 'paragraph', text: 'Deal {{ entity_name }}.' }] }] },
    ],
  };

  it('validates sheets, takes charts but not waterfalls on a sheet, and refuses blocks loose in a workbook', () => {
    expect(validateDefinition(book)).toEqual([]);
    expect(validateDefinition(backingBook as unknown as ReportDefinition)).toEqual([]);
    expect(validateDefinition({ ...book, body: [{ kind: 'heading', text: 'x' }] }).join(' ')).toMatch(/A workbook holds sheets/);
    expect(validateDefinition({ ...book, body: [{ kind: 'sheet', name: 'S', blocks: [{ kind: 'chart', type: 'column', caption: 'c', from: 'positions', category: 'entity_name', series: [{ label: 's', value: 'SUM(MARKET_VALUE)' }] }] }] })).toEqual([]);
    expect(validateDefinition({ ...book, body: [{ kind: 'sheet', name: 'S', blocks: [{ kind: 'chart', type: 'waterfall', caption: 'c', steps: [{ label: 'a', value: '1' }] }] }] }).join(' ')).toMatch(/Excel waterfalls are not written/);
    expect(validateDefinition({ ...def, body: [{ kind: 'sheet', name: 'S', blocks: [] }] }).join(' ')).toMatch(/Sheets belong to workbooks/);
    expect(validateDefinition({ ...book, body: [{ kind: 'sheet', name: 'a/b', blocks: [] }] }).join(' ')).toMatch(/cannot hold/);
  });

  const out = renderDocument(book, data, ts, HOUSE_THEME);
  const wb = out.workbook!;

  it('builds one sheet per sheet band, one per row inside a repeat, with legal names', () => {
    expect(wb.sheets.map((s) => s.name)).toEqual(['FUND-1 positions', 'Deal One', 'Deal Two']);
  });

  it('keeps raw values with Excel formats, and writes live formulas for worked-out columns and totals', () => {
    const s = wb.sheets[0];
    const at = (r: number, c: number) => s.cells.find((x) => x.r === r && x.c === c);
    const nav = s.cells.find((x) => x.style === 'kpiValue' && typeof x.v === 'number')!;
    expect(nav.v).toBe(68_000_000);
    expect(nav.numFmt).toContain(',,"M"');
    expect(s.cells.find((x) => x.style === 'kpiValue' && x.v instanceof Date)).toBeTruthy();
    const gain = s.cells.find((x) => x.style === 'cell' && x.c === 4 && x.f)!;
    expect(gain.f).toBe(`(B${gain.r}-C${gain.r})`);
    expect(gain.v).toBe((at(gain.r, 2)!.v as number) - ((at(gain.r, 3)!.v as number) ?? 0));
    const subtotal = s.cells.find((x) => x.style === 'subtotal' && x.c === 2)!;
    expect(subtotal.f).toMatch(/^SUBTOTAL\(9,B\d+:B\d+\)$/);
    const total = s.cells.find((x) => x.style === 'total' && x.c === 2)!;
    expect(total.f).toMatch(/^SUBTOTAL\(9,B\d+:B\d+\)$/);
    expect(total.v).toBe(positions.reduce((t, p) => t + p.MARKET_VALUE, 0));
    // A total worked out from two columns' totals is one too.
    expect(s.cells.find((x) => x.style === 'total' && x.c === 4)!.f).toMatch(/^\(SUBTOTAL\(9,B\d+:B\d+\)-SUBTOTAL\(9,C\d+:C\d+\)\)$/);
    expect(s.freezeRow).toBeGreaterThan(0);
    expect(wb.formulas).toBeGreaterThan(60);
  });

  it('writes =TAP for record figures when the template asks', () => {
    const tapped = renderDocument({ ...book, tap: true }, data, ts, HOUSE_THEME).workbook!;
    const nav = tapped.sheets[0].cells.find((x) => x.style === 'kpiValue' && typeof x.v === 'number')!;
    expect(nav.f).toBe(`TAPESTRAI.TAP("NAV_BS_NET_ASSETS","Q3 statement",'Live settings'!$B$4,'Live settings'!$B$6)`);
    // Every =TAP reads its date from one cell, kept on a settings sheet the PDF leaves out.
    expect(tapped.names).toEqual([]);
    const settings = tapped.sheets[tapped.sheets.length - 1];
    expect(settings.settings).toBe(true);
    expect(settings.cells.find((c) => c.r === 4 && c.c === 2)!.v).toEqual(new Date(Date.UTC(2026, 8, 30)));
    expect(tapped.tapped).toBeGreaterThan(0);
  });

  it('draws the sheets as pages with every figure bound, and writes an .xlsx Excel reads back', async () => {
    expect(out.report.canvas).toBe('workbook');
    const texts = out.report.pages.flatMap((p) => p.boxes.filter((b) => b.kind === 'text')) as any[];
    expect(texts.map((t) => t.source)).toEqual(expect.arrayContaining(['FUND-1 positions', 'Positions by industry', '$68.0M']));
    for (const t of texts) if (/^\(?\$[\d.,]+M\)?$/.test(t.source)) expect(out.bindings[t.bind]).toBeTruthy();
    const bytes = await writeXlsx(wb, HOUSE_THEME, { title: 'Book' });
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(read.worksheets.map((w) => w.name)).toEqual(['FUND-1 positions', 'Deal One', 'Deal Two']);
    const total = wb.sheets[0].cells.find((x) => x.style === 'total' && x.c === 2)!;
    const cell = read.worksheets[0].getCell(total.r, 2).value as { formula: string; result: number };
    expect(cell.formula).toBe(total.f);
    expect(cell.result).toBe(total.v);
  });
});

describe('the company tear sheet', () => {
  const def = tearSheet as unknown as ReportDefinition;
  const ts = new TypeSetter(TEAR_SHEET_FONTS);
  // Eight quarters, latest first as the query orders them; covenant limits from the fourth.
  const quarters = Array.from({ length: 8 }, (_, i) => {
    const q = 7 - i;
    const end = ['2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'][q];
    const revenue = 30_000_000 + q * 1_000_000;
    return {
      entity_id: `st-${q}`,
      entity_name: `Q${q}`,
      STATEMENT_END: end,
      STATEMENT_REVENUE: revenue,
      STATEMENT_COGS: revenue * 0.3,
      STATEMENT_SM: 5_000_000,
      STATEMENT_RD: 4_000_000,
      STATEMENT_GA: 3_000_000,
      STATEMENT_INTEREST: 3_500_000,
      STATEMENT_DEBT: 150_000_000,
      STATEMENT_CASH: 40_000_000 + q * 1_000_000,
      STATEMENT_COV_NET_LEVERAGE: 3.4 - q * 0.05,
      STATEMENT_COV_INTEREST_COVERAGE: 2.9,
      STATEMENT_COV_LIQUIDITY: 30_000_000,
      ...(q >= 3 ? { STATEMENT_COV_NET_LEVERAGE_LIMIT: 3.25, STATEMENT_COV_INTEREST_COVERAGE_LIMIT: 1.75, STATEMENT_COV_LIQUIDITY_LIMIT: 7_000_000 } : {}),
    };
  });
  // Three securities held by nine, six and four funds: the positions table then fills its page exactly.
  const positions = [9, 6, 4].flatMap((n, s) =>
    Array.from({ length: n }, (_, i) => ({
      entity_id: `pos-${s}-${i}`,
      entity_name: `Position ${s}-${i}`,
      'fund.entity_id': `fund-${i}`,
      'fund.entity_name': `Fund ${i}`,
      'sec.entity_id': `sec-${s}`,
      'sec.entity_name': ['Term loan', 'Delayed draw term loan', 'Warrant'][s],
      FUNDED_PAR_AMOUNT: 10_000_000 - i * 500_000,
      UNFUNDED_COMMITMENT_AMOUNT: s === 1 ? 2_000_000 : 0,
      MARKET_VALUE: (10_000_000 - i * 500_000) * 0.99,
    })),
  );
  const data: BoundData = {
    subject: { id: 'iss-1', code: 'ISS-1', name: 'Example Software', domain: 'ISSUER' },
    dates: { asOfDate: '2026-11-30', knowledgeDate: '2026-12-06T12:00:00Z' },
    results: {
      company: [{ entity_id: 'iss-1', entity_name: 'Example Software', SECTOR: 'Vertical software' }],
      deal: [{ entity_id: 'deal-1', entity_name: 'Project Example', 'sp.entity_id': 'sp-1', 'sp.entity_name': 'Example Sponsor', DEAL_DESCRIPTION: 'Sponsor-backed unitranche', DEAL_STRATEGY: 'DIRECT_LENDING', DEAL_TARGET_CLOSE_DATE: '2025-06-12', DEAL_MATURITY_DATE: '2032-11-30', DEAL_PRICING_SUMMARY: 'SOFR + 575', DEAL_ALL_IN_YIELD: 10.55, DEAL_LEVERAGE_TOTAL: 4.8, SERVICING_RATING: 'R2', SERVICING_MARK: 99.8 }],
      tranches: [
        { entity_id: 't-1', entity_name: 'Term loan', TRANCHE_SENIORITY: '1st lien', TRANCHE_PRICING: 'SOFR + 575', TRANCHE_SIZE: 150_000_000, TRANCHE_HOLD_AMOUNT: 90_000_000 },
        { entity_id: 't-2', entity_name: 'Delayed draw term loan', TRANCHE_SENIORITY: '1st lien', TRANCHE_PRICING: 'SOFR + 575', TRANCHE_SIZE: 50_000_000, TRANCHE_HOLD_AMOUNT: 30_000_000 },
      ],
      financials: quarters,
      ltm: quarters.slice(0, 4),
      positions,
    },
  };
  const out = renderDocument(def, data, ts, HOUSE_THEME);
  const wb = out.workbook!;
  // The same template fixed to its record, as a workbook without followRecord is: =TAP on each record, figures worked out over the cells.
  const fixed = renderDocument({ ...def, followRecord: false }, data, ts, HOUSE_THEME).workbook!;
  const pageTitles = out.report.pages.map((p) => (p.boxes.find((b) => b.kind === 'text') as any).source as string);

  it('is a valid workbook on the company record type, offered as a starter', () => {
    expect(validateDefinition(def)).toEqual([]);
    expect(def.domainCode).toBe('ISSUER');
    expect(wb.sheets.map((s) => s.name)).toEqual(['Tear sheet', 'Financials', 'Positions', 'Live settings']);
    expect(out.problems).toEqual([]);
  });

  it('fits the tear sheet on one page and never ends a sheet on an empty page', () => {
    expect(pageTitles.filter((t) => t.startsWith('Tear sheet'))).toEqual(['Tear sheet']);
    for (const p of out.report.pages) expect(p.boxes.filter((b) => b.kind === 'text' && b.block !== '/footer').length).toBeGreaterThan(1);
  });

  it('works out the last twelve months, the cushions and the checks', () => {
    const kpi = (label: string) => {
      const s = wb.sheets[0];
      const head = s.cells.find((c) => c.style === 'kpiLabel' && c.v === label)!;
      return s.cells.find((c) => c.style === 'kpiValue' && c.c === head.c && c.r === head.r + 1)!.v as number;
    };
    expect(kpi('LTM revenue')).toBe(quarters.slice(0, 4).reduce((t, q) => t + q.STATEMENT_REVENUE, 0));
    expect(kpi('Leverage cushion')).toBeCloseTo(1 - quarters[0].STATEMENT_COV_NET_LEVERAGE / 3.25, 10);
    expect(kpi('Our fair value')).toBeCloseTo(positions.reduce((t, p) => t + p.MARKET_VALUE, 0), 2);
    expect(out.checks.map((c) => [c.key, c.ties])).toEqual([['hold_within_facility', true], ['ltm_quarters', true]]);
  });

  it('follows its Record cell: each figure reads a query row by number for the record named on Live settings', async () => {
    const F = (query: string, field: string, n: number) => `TAPESTRAI.ROWFIELD("${query}","${field}",${n},'Live settings'!$B$5,'Live settings'!$B$4,'Live settings'!$B$12,'Live settings'!$B$6)`;
    const tear = wb.sheets[0];
    const at = (sheet: typeof tear, r: number, c: number) => sheet.cells.find((x) => x.r === r && x.c === c)!;
    // The record the workbook reads, and the template whose queries it names, where the formulas point.
    const settings = structuredClone(wb);
    stampWorkbook(settings, { templateId: '11111111-2222-3333-4444-555555555555', subject: { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', name: 'Example Software', domain: 'ISSUER' } });
    const live = settings.sheets.find((x) => x.name === 'Live settings')!;
    expect([at(live, 5, 1).v, at(live, 5, 2).v, at(live, 12, 1).v, at(live, 12, 2).v]).toEqual(['Record', 'Example Software', 'Template id', '11111111-2222-3333-4444-555555555555']);
    expect(at(tear, 1, 1).f).toBe(`'Live settings'!$B$5`);
    // Facilities: this record's two rows, then four kept blank for a record with more; the total covers all six.
    const facility = tear.cells.filter((x) => x.c === 1 && x.f?.includes('"tranches","entity_name"'));
    expect(facility.map((x) => x.f)).toEqual([1, 2, 3, 4, 5, 6].map((n) => F('tranches', 'entity_name', n)));
    expect(facility.map((x) => !!x.spare)).toEqual([false, false, true, true, true, true]);
    const first = facility[0].r;
    expect(at(tear, first + 2, 6).f).toBe(`IFERROR((E${first + 2}/D${first + 2}),"")`);
    expect(at(tear, first + 6, 4).f).toBe(`SUBTOTAL(9,D${first}:D${first + 5})`);
    expect(at(tear, first + 7, 1).f).toMatch(/^IF\(IFERROR\(TAPESTRAI\.ROWCOUNT\("tranches",.*\)>6,"Showing 6 of "/);
    // Cards and the Statement read the record's rows directly.
    const card = (label: string) => {
      const head = tear.cells.find((c) => c.style === 'kpiLabel' && c.v === label)!;
      return tear.cells.find((c) => c.style === 'kpiValue' && c.c === head.c && c.r === head.r + 1)!;
    };
    expect(card('LTM revenue').f).toBe(`SUM(TAPESTRAI.ALLROWS("ltm","STATEMENT_REVENUE",'Live settings'!$B$5,'Live settings'!$B$4,'Live settings'!$B$12,FALSE,'Live settings'!$B$6))`);
    expect(card('Net leverage').f).toBe(F('financials', 'STATEMENT_COV_NET_LEVERAGE', 1));
    expect(tear.cells.find((x) => x.style === 'cell' && x.v === 'Project Example')!.f).toBe(F('deal', 'entity_name', 1));
    // Quarters run oldest first, so the latest quarter is the query's first row, at the bottom.
    const fin = wb.sheets[1];
    const quarters = fin.cells.filter((x) => x.c === 2 && x.f?.includes('"STATEMENT_REVENUE"') && x.style === 'cell').slice(0, 8);
    expect(quarters.map((x) => x.f)).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map((n) => F('financials', 'STATEMENT_REVENUE', n)));
    expect(at(fin, quarters[0].r, 1).f).toMatch(/^IF\(TAPESTRAI\.ROWFIELD\("financials","STATEMENT_END",8,.*"Q"&INT\(\(MONTH\(/);
    expect(at(fin, 1, 1).f).toMatch(/^"Quarterly results to "&IF\(MAX\(TAPESTRAI\.ALLROWS\("financials","STATEMENT_END"/);
    // A table with its own filter, or with groups, keeps the run's records and says so.
    const notes = wb.sheets.flatMap((x) => x.cells).filter((x) => x.style === 'note' && String(x.v).includes('does not follow the Record cell'));
    expect(notes.length).toBe(2);
    expect(wb.sheets[2].cells.find((x) => x.c === 2 && x.style === 'cell')!.f).toMatch(/^TAPESTRAI\.TAP\(/);
    // In the file, each function is stored under the name Excel saves it as.
    const bytes = await writeXlsx(wb, themeFor(def.theme, HOUSE_THEME), { title: 'Tear sheet' });
    const sheet1 = await (await JSZip.loadAsync(bytes)).file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheet1).toContain('_xldudf_TAPESTRAI_ROWFIELD(&quot;tranches&quot;');
    expect(sheet1).toContain('SUM(_xldudf_TAPESTRAI_ALLROWS(');
    expect(sheet1).not.toMatch(/TAPESTRAI\.(ROWFIELD|ALLROWS|ROWCOUNT)/);
  });

  it('without followRecord, reads record figures with =TAP and writes gross profit, EBITDA, cushions and totals as live Excel formulas over them', async () => {
    const fin = fixed.sheets[1];
    const gross = fin.cells.find((c) => c.c === 4 && c.style === 'cell' && c.f)!;
    expect(gross.f).toBe(`(B${gross.r}-C${gross.r})`);
    // Revenue is read from the record live through the add-in; gross profit is worked out over that cell.
    expect(fin.cells.find((c) => c.c === 2 && c.r === gross.r)!.f).toBe(`TAPESTRAI.TAP("STATEMENT_REVENUE","Q0",'Live settings'!$B$4,'Live settings'!$B$6)`);
    expect(fixed.tapped).toBeGreaterThan(100);
    const ebitda = fin.cells.find((c) => c.c === 8 && c.r === gross.r)!;
    expect(ebitda.f).toMatch(/^\(\(\(\(B\d+-C\d+\)-E\d+\)-F\d+\)-G\d+\)$/);
    expect(ebitda.v).toBeCloseTo(quarters[7].STATEMENT_REVENUE * 0.7 - 12_000_000, 2);
    // Covenant tests start at the first quarter with limits.
    expect(fin.cells.filter((c) => c.c === 4 && c.style === 'cell' && /^\(1-/.test(c.f ?? '')).length).toBe(5);
    const total = fixed.sheets[2].cells.find((c) => c.style === 'total' && c.c === 4)!;
    expect(total.f).toMatch(/^SUBTOTAL\(9,D\d+:D\d+\)$/);
    const bytes = await writeXlsx(fixed, themeFor(def.theme, HOUSE_THEME), { title: 'Tear sheet' });
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(read.worksheets.map((w) => w.name)).toEqual(['Tear sheet', 'Financials', 'Positions', 'Live settings']);
    // In the file, =TAPESTRAI.TAP is stored under the name Excel saves it as, reading the As of cell directly.
    const sheet2 = await (await JSZip.loadAsync(bytes)).file('xl/worksheets/sheet2.xml')!.async('string');
    expect(sheet2).toContain(`<f>_xldudf_TAPESTRAI_TAP(&quot;STATEMENT_REVENUE&quot;,&quot;Q0&quot;,&apos;Live settings&apos;!$B$4,&apos;Live settings&apos;!$B$6)</f>`);
    expect(sheet2).not.toContain('TAPESTRAI.TAP');
  });

  it('records its template and record on Live settings, so the add-in can run it for another record', async () => {
    const copy: typeof wb = structuredClone(wb);
    stampWorkbook(copy, { templateId: '11111111-2222-3333-4444-555555555555', subject: { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', name: 'Example Software', domain: 'ISSUER' } });
    const bytes = await writeXlsx(copy, themeFor(def.theme, HOUSE_THEME), { title: 'Tear sheet' });
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const settings = read.getWorksheet('Live settings')!;
    const values: unknown[][] = [];
    for (let r = 1; r <= 40; r++) values.push([settings.getCell(r, 1).value, settings.getCell(r, 2).value]);
    // ExcelJS reads the As of back as a Date; Excel hands the add-in a serial number.
    values[3][1] = 46356;
    expect(readReportStamp(values)).toEqual({
      reportName: 'Company tear sheet',
      templateId: '11111111-2222-3333-4444-555555555555',
      recordId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      recordName: 'Example Software',
      recordType: 'ISSUER',
      sheets: ['Tear sheet', 'Financials', 'Positions', 'Live settings'],
      asOf: '2026-11-30',
      // The run read at a past Known, so the Known cell every =TAP reads holds it.
      known: '2026-12-06',
    });
    expect(settings.getCell('A6').value).toBe('Known');
    // The As of cell every =TAP reads has not moved.
    expect(settings.getCell('A4').value).toBe('As of');
    expect(readReportStamp([['Template id', 'not an id']])).toBeNull();
  });

  it('reads a record by its code in =TAP, so two positions with one name do not leave the cell #N/A', () => {
    const twins = [0, 1].map((i) => ({ entity_id: `twin-${i}`, entity_code: `POS-TWIN-${i}`, entity_name: 'Project X: Fund A', 'fund.entity_id': 'f-1', 'fund.entity_name': 'Fund A', 'sec.entity_id': 's-1', 'sec.entity_name': 'Term loan', FUNDED_PAR_AMOUNT: 1_000_000 * (i + 1), UNFUNDED_COMMITMENT_AMOUNT: 0, MARKET_VALUE: 990_000 * (i + 1) }));
    const book = renderDocument(def, { ...data, results: { ...data.results, positions: twins } }, ts, HOUSE_THEME).workbook!;
    const taps = book.sheets[2].cells.filter((c) => c.style === 'cell' && c.c === 2).map((c) => c.f);
    expect(taps).toEqual([`TAPESTRAI.TAP("FUNDED_PAR_AMOUNT","POS-TWIN-1",'Live settings'!$B$4,'Live settings'!$B$6)`, `TAPESTRAI.TAP("FUNDED_PAR_AMOUNT","POS-TWIN-0",'Live settings'!$B$4,'Live settings'!$B$6)`]);
  });

  it('leaves proposed (hypothetical) positions out of our positions', () => {
    const q = def.queries.find((x) => x.key === 'positions')!;
    expect(q.filters).toEqual([{ field: 'POSITION_IS_HYPOTHETICAL', op: 'neq', value: true }]);
  });

  it('without followRecord, keeps every figure live: cards, statement lines and shares are formulas over the cells they come from', () => {
    for (const sheet of fixed.sheets) expect(sheet.cells.filter((c) => typeof c.v === 'number' && !c.f).map((c) => `${sheet.name}!${c.r},${c.c} ${c.display}`)).toEqual([]);
    const tear = fixed.sheets[0];
    const card = (label: string) => {
      const head = tear.cells.find((c) => c.style === 'kpiLabel' && c.v === label)!;
      return tear.cells.find((c) => c.style === 'kpiValue' && c.c === head.c && c.r === head.r + 1)!;
    };
    // LTM revenue adds the four latest quarters' cells on Financials.
    expect(card('LTM revenue').f).toMatch(/^SUM\('Financials'!B\d+:B\d+\)$/);
    expect(card('Our fair value').f).toMatch(/^SUM\('Positions'!D/);
    expect(card('Net debt').f).toMatch(/^\('Financials'!B\d+-'Financials'!C\d+\)$/);
    expect(card('Leverage cushion').f).toMatch(/^\(1-\('Financials'!B\d+\/'Financials'!C\d+\)\)$/);
    // A share of a named total reads the row's cell over the total's cells.
    const share = fixed.sheets[2].cells.find((c) => c.c === 5 && c.style === 'cell')!;
    expect(share.f).toMatch(new RegExp(`^\\(D${share.r}\\/\\(SUM\\(D`));
  });

  it('puts the quarterly chart beside Company and deal, in the PDF and as a native Excel chart', async () => {
    const [ch] = wb.sheets[0].charts;
    expect(ch.chart.categories).toEqual(['Q4 2024', 'Q1 2025', 'Q2 2025', 'Q3 2025', 'Q4 2025', 'Q1 2026', 'Q2 2026', 'Q3 2026']);
    expect(ch.chart.series.map((s) => s.label)).toEqual(['Revenue', 'EBITDA']);
    expect(ch.c1).toBe(3);
    const lines = wb.sheets[0].cells.filter((c) => c.style === 'label');
    expect(ch.r1).toBe(Math.min(...lines.map((c) => c.r)));
    // The Statement's caption keeps to its own columns, so the chart's caption fits beside it.
    const caption = wb.sheets[0].cells.find((c) => c.v === 'Revenue and EBITDA by quarter')!;
    expect(caption.r).toBe(ch.r1 - 1);
    expect(wb.sheets[0].merges.some((m) => m[0] === caption.r && m[1] === 1 && m[3] >= 3)).toBe(false);
    // Every bar is bound and drawn on the tear sheet's one page.
    const bars = out.report.pages[0].boxes.filter((b) => b.kind === 'rect' && (b as any).bind);
    expect(bars.length).toBe(16);
    const bytes = await writeXlsx(wb, themeFor(def.theme, HOUSE_THEME), { title: 'Tear sheet' });
    const zip = await JSZip.loadAsync(bytes);
    const chartXml = await zip.file('xl/charts/chart1.xml')!.async('string');
    expect(chartXml).toContain('<c:barDir val="col"/>');
    expect(chartXml).toContain('<c:v>Q3 2026</c:v>');
    expect(chartXml).toContain(`<c:v>${quarters[0].STATEMENT_REVENUE}</c:v>`);
    // The chart reads the Financials table's cells, so it follows them when =TAP refreshes.
    expect(ch.categoryRef).toMatch(/^'Financials'!\$A\$\d+:\$A\$\d+$/);
    expect(ch.seriesRefs).toEqual([expect.stringMatching(/^'Financials'!\$B\$/), expect.stringMatching(/^'Financials'!\$H\$/)]);
    expect(chartXml).toContain(`<c:f>${ch.seriesRefs![0]}</c:f>`);
    expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('<drawing r:id="rIdTapChart1"/>');
    expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('/xl/drawings/drawing1.xml');
    // exceljs still reads the file.
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(read.worksheets).toHaveLength(4);
  });
});

describe('the Known cell on Live settings', () => {
  it('holds the day a run read its knowledge at, and is blank when it read what Tapestrai knows now', async () => {
    const { knownDay } = await import('./workbook-model');
    expect(knownDay('2026-12-06T23:59:59.999Z')).toBe('2026-12-06');
    expect(knownDay('9999-12-31T00:00:00.000Z')).toBeNull();
    expect(knownDay(null)).toBeNull();
  });
});
