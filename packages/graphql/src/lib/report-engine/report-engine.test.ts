import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildDocument, renderDocument, validateDefinition, type BoundData, type ReportDefinition, HOUSE_THEME, PAGE_SIZES, TypeSetter, formatValue, Evaluator, Binder } from './index';
import investorReport from './templates/FUND_INVESTOR_REPORT.json';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { definitionsInSeed, SEED_FILE, shippedTemplates } from './template-seed';
import { HOUSE_FONT_FILES, houseFontFile, houseFonts, type HouseWeight } from './fonts-node';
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
    expect(out.spec.blocks).toEqual([{ kind: 'table', caption: 'Fair value by industry', columns: [], rows: [], empty: 'No fair values are on file to chart.' }]);
  });

  it('repeats a band for each row, with the row as the subject of its own queries', () => {
    const texts = built.spec.blocks.filter((b) => b.kind === 'paragraph').map((b: any) => b.text);
    expect(texts).toContain('Deal One: 1 tranche(s), $50.0M.');
    expect(texts).toContain('Deal Two: 0 tranche(s), n/a.');
  });
});

describe('the packed fonts', () => {
  it('are the bytes of the installed package (run scripts/embed-house-fonts.mjs when this fails)', () => {
    const need = createRequire(import.meta.url);
    for (const [weight, source] of Object.entries(HOUSE_FONT_FILES)) {
      expect(Buffer.from(houseFontFile(weight as HouseWeight)).equals(readFileSync(need.resolve(source))), weight).toBe(true);
    }
  });
});

describe('laying out', () => {
  const ts = new TypeSetter(houseFonts());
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
