/**
 * Three sample reports with made-up but realistically shaped data:
 *  1. A quarterly fund report (portrait document): one fund with 86 positions
 *     whose schedule spans pages, one with 11 that fits on one page.
 *  2. A deal deck: three slides for every deal, then a position table that
 *     continues over slides.
 *  3. A covenant schedule (landscape document) with long text that wraps in cells.
 */
import { layoutDeck, layoutDocument, S, SLIDE_W, style, ACCENT, BAND, MUTED, type Column, type DocSpec, type Row, type SlideSpec } from './layout.ts';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const INDUSTRIES = [
  'Software', 'Healthcare Providers & Services', 'Business Services', 'Insurance Brokerage', 'Specialty Chemicals',
  'Aerospace & Defense', 'Consumer Products', 'Transportation & Logistics', 'Financial Services', 'Education',
];
const NAME_A = ['Apex', 'Birch', 'Cobalt', 'Delta', 'Ember', 'Falcon', 'Granite', 'Harbor', 'Ion', 'Juniper', 'Keystone', 'Lumen', 'Meridian', 'Northwind', 'Orchid', 'Pinnacle', 'Quarry', 'Ridge', 'Summit', 'Tidal', 'Upland', 'Vantage', 'Willow', 'Xenon', 'Yardley', 'Zephyr'];
const NAME_B = ['Holdings', 'Group', 'Partners', 'Technologies', 'Health', 'Systems', 'Brands', 'Solutions', 'Industries', 'Logistics', 'Analytics', 'Services'];
const LIENS = ['First lien', 'First lien', 'First lien', 'Unitranche', 'Second lien'];

const money = (v: number) => (v < 0 ? `(${Math.abs(v).toFixed(1)})` : v.toFixed(1));
const pct = (v: number) => `${v.toFixed(2)}%`;

interface Position {
  issuer: string;
  industry: string;
  lien: string;
  spread: number;
  maturity: string;
  par: number;
  cost: number;
  fair: number;
}

function positions(count: number, seed: number): Position[] {
  const r = rng(seed);
  const out: Position[] = [];
  for (let i = 0; i < count; i++) {
    const par = 4 + r() * 38;
    const cost = par * (0.97 + r() * 0.025);
    const mark = 0.86 + r() * 0.15;
    out.push({
      issuer: `${NAME_A[Math.floor(r() * NAME_A.length)]} ${NAME_B[Math.floor(r() * NAME_B.length)]}${r() > 0.8 ? ', Inc. (Delayed Draw Term Loan)' : r() > 0.6 ? ' LLC' : ''}`,
      industry: INDUSTRIES[Math.floor(r() * (count > 20 ? INDUSTRIES.length : 4))],
      lien: LIENS[Math.floor(r() * LIENS.length)],
      spread: 450 + Math.round(r() * 30) * 10,
      maturity: `${['Mar', 'Jun', 'Sep', 'Dec'][Math.floor(r() * 4)]} ${2027 + Math.floor(r() * 6)}`,
      par,
      cost,
      fair: par * mark,
    });
  }
  return out;
}

function scheduleRows(list: Position[]): Row[] {
  const rows: Row[] = [];
  const byIndustry = new Map<string, Position[]>();
  for (const p of list) byIndustry.set(p.industry, [...(byIndustry.get(p.industry) ?? []), p]);
  let tPar = 0, tCost = 0, tFair = 0;
  for (const [industry, items] of [...byIndustry.entries()].sort()) {
    rows.push({ kind: 'group', cells: [industry, '', '', '', '', '', ''] });
    let par = 0, cost = 0, fair = 0;
    items.sort((a, b) => a.issuer.localeCompare(b.issuer)).forEach((p, i) => {
      rows.push({
        kind: 'data',
        cells: [p.issuer, p.lien, `S+${p.spread}`, p.maturity, money(p.par), money(p.cost), money(p.fair)],
        bind: [`POSITION_${i}.ISSUER`, 'LIEN', 'SPREAD', 'MATURITY', 'PAR', 'COST', 'FAIR_VALUE'],
      });
      par += p.par; cost += p.cost; fair += p.fair;
    });
    rows.push({ kind: 'subtotal', cells: [`Total ${industry}`, '', '', '', money(par), money(cost), money(fair)] });
    tPar += par; tCost += cost; tFair += fair;
  }
  rows.push({ kind: 'total', cells: ['Total investments', '', '', '', money(tPar), money(tCost), money(tFair)] });
  return rows;
}

const SCHEDULE_COLUMNS: Column[] = [
  { header: 'Issuer', width: 168, align: 'left' },
  { header: 'Lien', width: 62, align: 'left' },
  { header: 'Spread', width: 46, align: 'right' },
  { header: 'Maturity', width: 52, align: 'right' },
  { header: 'Par ($M)', width: 56, align: 'right' },
  { header: 'Cost ($M)', width: 60, align: 'right' },
  { header: 'Fair value ($M)', width: 60, align: 'right' },
];

export function fundReport(code: string, fundName: string, count: number, seed: number) {
  const list = positions(count, seed);
  const fair = list.reduce((s, p) => s + p.fair, 0);
  const nav = fair * 0.62;
  const spec: DocSpec = {
    code,
    title: 'Quarterly report to investors',
    subject: `${fundName} · Quarter ended 30 September 2026`,
    footer: 'As of 30 September 2026, known 14 October 2026. Source: administrator NAV and fund records.',
    width: 612,
    height: 792,
    margin: { top: 72, right: 54, bottom: 60, left: 54 },
    blocks: [
      { kind: 'heading', text: fundName, style: S.title },
      { kind: 'paragraph', text: 'Quarterly report to investors for the quarter ended 30 September 2026', style: { ...S.body, color: MUTED }, after: 12 },
      {
        kind: 'kpis',
        items: [
          { label: 'Net asset value', value: `$${nav.toFixed(1)}M`, bind: 'NAV' },
          { label: 'Investments at fair value', value: `$${fair.toFixed(1)}M`, bind: 'derived:SUM(FAIR_VALUE)' },
          { label: 'Positions', value: String(count), bind: 'derived:COUNT(positions)' },
          { label: 'Net IRR since inception', value: '11.4%', bind: 'NET_IRR' },
        ],
      },
      { kind: 'heading', text: 'The quarter in brief' },
      {
        kind: 'paragraph',
        text: `Net asset value rose 2.8% in the quarter to $${nav.toFixed(1)}M, as net investment income of $6.2M and unrealized gains of $3.9M more than covered distributions of $5.1M. The portfolio holds ${count} positions across ${new Set(list.map((p) => p.industry)).size} industries; the largest, Software, is 21.4% of fair value, inside the 25% concentration limit set in the limited partnership agreement. Weighted average spread on the floating-rate book was S+${(540).toFixed(0)}, unchanged from the prior quarter, and the weighted average mark moved from 96.1 to 96.8 as two names on the watchlist refinanced at par. Non-accruals were one position at 0.4% of fair value, against 0.9% a year ago.`,
      },
      {
        kind: 'paragraph',
        text: 'Deployment slowed to $41.0M of new commitments against $58.5M of repayments, the first quarter of net repayments since the fund began investing. We expect the pace of new commitments to pick up in the fourth quarter as sponsor activity returns; the pipeline holds eleven approved deals totalling $96.0M. The credit facility was drawn $112.0M of $175.0M at the quarter end, which leaves headroom of $63.0M for new commitments and the unfunded commitments to borrowers of $38.2M.',
      },
      { kind: 'heading', text: 'Schedule of investments' },
      { kind: 'table', caption: 'Investments by industry', columns: SCHEDULE_COLUMNS, rows: scheduleRows(list) },
      { kind: 'heading', text: 'Notes' },
      {
        kind: 'paragraph',
        text: 'Fair values are as reported by the administrator at the quarter end, determined under ASC 820 by the valuation committee with input from an independent valuation firm for every Level 3 position at least once a year. Spreads are over three-month SOFR. Totals may not add because of rounding; a column foots to its printed total. This report is confidential and is provided only to limited partners of the fund.',
        style: { ...S.body, size: 9, lineHeight: 12, color: MUTED },
      },
    ],
  };
  return { spec, ...layoutDocument(spec) };
}

export function covenantSchedule() {
  const r = rng(77);
  const tests = [
    ['Total net leverage ratio', 'Consolidated total debt less unrestricted cash up to $25.0M, divided by consolidated adjusted EBITDA for the last four fiscal quarters, with pro forma adjustments for acquisitions closed in the period.'],
    ['Interest coverage ratio', 'Consolidated adjusted EBITDA divided by cash interest expense for the last four fiscal quarters, excluding upfront fees and amortization of original issue discount.'],
    ['Minimum liquidity', 'Unrestricted cash and cash equivalents plus undrawn commitments under the revolving facility, tested on the last day of each month.'],
    ['Maximum capital expenditure', 'Capital expenditure in the fiscal year, with up to 50% of the unused amount carried forward to the next fiscal year only.'],
    ['Fixed charge coverage ratio', 'Adjusted EBITDA less unfinanced capital expenditure and cash taxes, divided by scheduled principal payments plus cash interest, tested only when availability under the revolver is below 12.5%.'],
  ];
  const columns: Column[] = [
    { header: 'Borrower', width: 128, align: 'left' },
    { header: 'Test', width: 110, align: 'left' },
    { header: 'Definition', width: 238, align: 'left' },
    { header: 'Required', width: 56, align: 'right' },
    { header: 'Actual', width: 52, align: 'right' },
    { header: 'Headroom', width: 54, align: 'right' },
    { header: 'Status', width: 46, align: 'left' },
  ];
  const rows: Row[] = [];
  for (let b = 0; b < 8; b++) {
    const borrower = `${NAME_A[(b * 7) % NAME_A.length]} ${NAME_B[(b * 5) % NAME_B.length]}`;
    rows.push({ kind: 'group', cells: [borrower, '', '', '', '', '', ''] });
    const n = 3 + Math.floor(r() * 3);
    for (let t = 0; t < n; t++) {
      const [name, def] = tests[(b + t) % tests.length];
      const req = 3 + r() * 3;
      const act = req * (0.6 + r() * 0.5);
      const head = (req - act) / req * 100;
      rows.push({
        kind: 'data',
        cells: [borrower, name, def, `${req.toFixed(2)}x`, `${act.toFixed(2)}x`, `${head.toFixed(1)}%`, head < 0 ? 'Breach' : head < 10 ? 'Watch' : 'Pass'],
        bind: ['BORROWER', 'COVENANT_TEST', 'COVENANT_DEFINITION', 'REQUIRED', 'ACTUAL', 'derived:HEADROOM', 'derived:STATUS'],
      });
    }
  }
  const spec: DocSpec = {
    code: 'covenant-schedule',
    title: 'Covenant compliance schedule',
    subject: 'Direct Lending Fund III · Tested 30 September 2026',
    footer: 'Actuals from borrower compliance certificates received by 14 November 2026. Headroom is (required − actual) / required.',
    width: 792,
    height: 612,
    margin: { top: 66, right: 54, bottom: 54, left: 54 },
    blocks: [
      { kind: 'heading', text: 'Covenant compliance at 30 September 2026', style: S.title },
      { kind: 'paragraph', text: 'Every financial covenant of every borrower in the fund, as tested on the latest compliance certificate. A test within 10% of its limit is on watch.', style: { ...S.body, color: MUTED } },
      { kind: 'table', caption: 'Financial covenants by borrower', columns, rows },
    ],
  };
  return { spec, ...layoutDocument(spec) };
}

export function dealDeck() {
  const r = rng(5);
  const deals = ['Project Lantern', 'Project Halyard', 'Project Copperline', 'Project Westgate'];
  const slides: SlideSpec[] = [];
  const body = style('regular', 14, 18);
  for (const deal of deals) {
    const size = 40 + Math.round(r() * 120);
    const lev = (3.5 + r() * 2.5).toFixed(1);
    slides.push({
      title: `${deal}: summary`,
      frames: [
        ...['Facility size', 'Our hold', 'Net leverage', 'Spread'].flatMap((label, i) => [
          { kind: 'rect' as const, x: 40 + i * 225, y: 84, w: 210, h: 70, fill: BAND },
          { kind: 'text' as const, x: 54 + i * 225, y: 94, w: 182, h: 14, text: label, style: S.kpiLabel },
          { kind: 'text' as const, x: 54 + i * 225, y: 112, w: 182, h: 30, text: [`$${size}.0M`, `$${(size * 0.35).toFixed(1)}M`, `${lev}x`, `S+${500 + Math.round(r() * 20) * 25}`][i], style: style('bold', 24, 28, ACCENT), bind: ['FACILITY_SIZE', 'TARGET_HOLD', 'NET_LEVERAGE', 'SPREAD'][i] },
        ]),
        {
          kind: 'text', x: 40, y: 176, w: 420, h: 300, style: body, bind: 'NARRATIVE',
          text: `${deal} is a ${INDUSTRIES[Math.floor(r() * 6)].toLowerCase()} business owned by a sponsor we have backed four times. The company grew revenue 14% last year with EBITDA margins of 23%, and the new facility refinances existing debt and funds two add-on acquisitions already under letter of intent. We propose to hold $${(size * 0.35).toFixed(1)}M across Funds II and III, within the single-name limit of each fund, at a net leverage of ${lev}x, which is below the median of our current book.`,
        },
        {
          kind: 'bars', x: 500, y: 190, w: 420, h: 200,
          items: ['FY2023', 'FY2024', 'FY2025', 'LTM Sep-26'].map((label, i) => {
            const v = 20 + i * 6 + r() * 5;
            return { label: `EBITDA ${label}`, value: v, display: `$${v.toFixed(1)}M`, bind: 'EBITDA' };
          }),
        },
      ],
    });
    slides.push({
      title: `${deal}: terms`,
      frames: [
        {
          kind: 'table', x: 40, y: 84, w: 460, h: 400,
          columns: [{ header: 'Term', width: 160, align: 'left' }, { header: 'Proposed', width: 300, align: 'left' }],
          rows: [
            ['Facility', `$${size}.0M first lien term loan and $${Math.round(size / 6)}.0M revolving facility`],
            ['Pricing', `S+${525}, 0.75% floor, OID 98.0`],
            ['Maturity', 'Term loan six years; revolver five years'],
            ['Amortization', '1% a year, with a 50% excess cash flow sweep stepping down with leverage'],
            ['Financial covenant', 'Total net leverage of 6.75x, stepping down to 5.50x over two years'],
            ['Call protection', '102 in year one, 101 in year two'],
            ['Incremental', 'Greater of $25.0M and 100% of EBITDA, with MFN protection of 50 basis points for 18 months'],
          ].map((cells) => ({ kind: 'data' as const, cells })),
        },
        {
          kind: 'text', x: 530, y: 84, w: 390, h: 400, style: body, bind: 'NARRATIVE',
          text: 'The terms are in line with the last three unitranche deals we closed for this sponsor. The covenant has 30% cushion to the sponsor case, and the incremental capacity is capped with MFN protection, so a later add-on cannot be priced above us without resetting our margin. We would accept a 25 basis point reduction in the margin in exchange for the second-year call protection if the sponsor asks for it.',
        },
      ],
    });
    slides.push({
      title: `${deal}: risks and mitigants`,
      frames: [
        {
          kind: 'text', x: 40, y: 84, w: 880, h: 400, style: body, bind: 'NARRATIVE',
          text: [
            '•  Customer concentration: the top ten customers are 38% of revenue. Mitigant: contracts average six years with a renewal rate of 94% over the last five years.',
            '•  Integration of two add-ons at once. Mitigant: the sponsor has hired an integration lead, and the add-ons are 18% of combined EBITDA, so the case holds without them.',
            '•  Labour cost inflation in the field workforce. Mitigant: 70% of contracts carry price escalators tied to the employment cost index.',
            '•  Refinancing risk at maturity. Mitigant: free cash flow conversion of 55% would pay down 40% of the term loan by maturity under the sponsor case.',
          ].join('\n'),
        },
      ],
    });
  }
  const list = positions(46, 9);
  slides.push({
    title: 'Fund III positions after these deals',
    frames: [
      {
        kind: 'table', x: 40, y: 84, w: 880, h: 420,
        columns: [
          { header: 'Issuer', width: 300, align: 'left' },
          { header: 'Industry', width: 200, align: 'left' },
          { header: 'Lien', width: 100, align: 'left' },
          { header: 'Spread', width: 80, align: 'right' },
          { header: 'Par ($M)', width: 100, align: 'right' },
          { header: 'Fair value ($M)', width: 100, align: 'right' },
        ],
        rows: list.map((p) => ({ kind: 'data' as const, cells: [p.issuer, p.industry, p.lien, `S+${p.spread}`, money(p.par), money(p.fair)] })),
      },
    ],
  });
  void SLIDE_W;
  return { spec: null, ...layoutDeck('deal-deck', slides) };
}

export function allReports() {
  return [
    fundReport('fund-a', 'Direct Lending Fund III', 86, 11),
    fundReport('fund-b', 'Senior Credit Opportunities Fund I', 11, 23),
    covenantSchedule(),
    dealDeck(),
  ];
}
