/**
 * Investment Committee review deck. Belongs to DEAL; one deck per deal, run
 * across every deal with an investment memo. Six slides, the third and fifth
 * continuing onto more slides when a deal has more rows than fit.
 */
import { ACCENT, BAND, MUTED, S, SLIDE_TABLE, style, tableHeight, text, type Column, type Frame, type Row, type SlideSpec } from '../layout.ts';
import { Binder, $m, date, m, NA, num, pct, quarter, words, x } from './bindings.ts';
import type { BoundSubject } from './extract.ts';

const L = 40;
const W = 880;
const TOP = 84;
const body = style('regular', 14, 18);
const label = style('bold', 13, 16, ACCENT);

/** Text frames one under another, each measured, with a gap between. */
function stack(items: Array<{ text: string; bind?: string; style?: typeof body }>, x0: number, y0: number, w: number, gap = 8): { frames: Frame[]; bottom: number } {
  const frames: Frame[] = [];
  let y = y0;
  for (const it of items) {
    const st = it.style ?? body;
    const h = text(it.text, st, x0, y, w).h;
    frames.push({ kind: 'text', x: x0, y, w, h, text: it.text, style: st, bind: it.bind });
    y += h + gap;
  }
  return { frames, bottom: y };
}

function kpiCards(cards: Array<{ label: string; value: string; bind: string }>, y: number): Frame[] {
  const gap = 10;
  const w = (W - gap * (cards.length - 1)) / cards.length;
  return cards.flatMap((c, i) => {
    const x0 = L + i * (w + gap);
    return [
      { kind: 'rect', x: x0, y, w, h: 70, fill: BAND } as Frame,
      { kind: 'text', x: x0 + 14, y: y + 10, w: w - 28, h: 14, text: c.label, style: S.kpiLabel } as Frame,
      { kind: 'text', x: x0 + 14, y: y + 28, w: w - 28, h: 30, text: c.value, style: style('bold', 22, 26, ACCENT), bind: c.bind } as Frame,
    ];
  });
}

export function icDeck(bound: BoundSubject): { slides: SlideSpec[]; bindings: Binder['all'] } {
  const b = new Binder(bound);
  const r = bound.results;
  const deal = r.deal.rows[0] ?? {};
  const issuer = r.issuer.rows[0];
  const sponsor = r.sponsor.rows[0];
  const name = deal.entity_name ?? bound.subject.name;
  const footer = `Investment Committee · ${name} · Confidential · Data as of ${date(bound.dates.asOfDate)}, known ${date(bound.dates.knowledgeDate)}`;
  const a = (row: any, f: string, fmt: (v: unknown) => string) => ({ value: row ? fmt(row[f]) : NA, bind: row && row[f] != null ? b.attr(row, f, fmt(row[f])) : undefined });

  const slides: SlideSpec[] = [];

  // 1. Summary ---------------------------------------------------------------
  const facts: Array<[string, { value: string; bind?: string }]> = [
    ['Borrower', a(issuer, 'entity_name', (v) => String(v ?? NA))],
    ['Sponsor', a(sponsor, 'SPONSOR_NAME', (v) => String(v ?? NA))],
    ['Sector', a(deal, 'DEAL_SECTOR', (v) => String(v ?? NA))],
    ['Strategy', a(deal, 'DEAL_STRATEGY', words)],
    ['Stage', a(deal, 'DEAL_STAGE', words)],
    ['IC date', a(deal, 'DEAL_IC_DATE', date)],
    ['Target close', a(deal, 'DEAL_TARGET_CLOSE_DATE', date)],
    ['Maturity', a(deal, 'DEAL_MATURITY_DATE', date)],
    ['Deal team', a(deal, 'DEAL_TEAM', (v) => String(v ?? NA))],
  ];
  const factCols: Column[] = [{ header: 'Deal', width: 130, align: 'left' }, { header: '', width: 280, align: 'left' }];
  const factRows: Row[] = facts.map(([k, v]) => ({ kind: 'data', cells: [k, v.value], bind: [undefined as any, v.bind as any] }));
  const desc = a(deal, 'DEAL_DESCRIPTION', (v) => String(v ?? 'No description recorded.'));
  slides.push({
    title: `${name}: Investment Committee review`,
    footer,
    frames: [
      ...kpiCards(
        [
          { label: 'Facility size', ...a(deal, 'DEAL_FACILITY_SIZE', $m) },
          { label: 'Our target hold', ...a(deal, 'DEAL_TARGET_HOLD', $m) },
          { label: 'Pricing', ...a(deal, 'DEAL_PRICING_SUMMARY', (v) => String(v ?? NA)) },
          { label: 'Total leverage', ...a(deal, 'DEAL_LEVERAGE_TOTAL', (v) => x(v, 1)) },
        ].map((c) => ({ label: c.label, value: c.value, bind: c.bind! })),
        TOP,
      ),
      { kind: 'text', x: L, y: 176, w: 440, h: 18, text: 'The deal', style: label },
      { kind: 'text', x: L, y: 198, w: 440, h: 290, text: desc.value, style: body, bind: desc.bind },
      { kind: 'table', x: 510, y: 176, w: 410, h: 320, columns: factCols, rows: factRows, continues: false },
    ],
  });

  // 2. Thesis and returns ---------------------------------------------------
  const memo = r.memo.rows;
  const thesis = memo.filter((p) => p.MEMO_POINT_KIND === 'THESIS').sort((p, q) => (num(p.MEMO_POINT_ORDER) ?? 0) - (num(q.MEMO_POINT_ORDER) ?? 0));
  const thesisStack = stack(
    thesis.map((p) => ({ text: `•  ${p.MEMO_POINT_BODY}`, bind: b.attr(p, 'MEMO_POINT_BODY', String(p.MEMO_POINT_BODY)) })),
    L, TOP + 22, 470, 10,
  );
  const returns: Array<[string, string, (v: unknown) => string]> = [
    ['Gross IRR', 'DEAL_GROSS_IRR', (v) => pct(v, 1)],
    ['Net IRR', 'DEAL_NET_IRR', (v) => pct(v, 1)],
    ['Gross MOIC', 'DEAL_GROSS_MOIC', (v) => x(v, 2)],
    ['Net MOIC', 'DEAL_NET_MOIC', (v) => x(v, 2)],
    ['All-in yield', 'DEAL_ALL_IN_YIELD', (v) => pct(v, 2)],
    ['Cash yield', 'DEAL_CASH_YIELD', (v) => pct(v, 2)],
    ['Weighted spread', 'DEAL_WEIGHTED_SPREAD', (v) => pct(v, 2)],
    ['Gross to net spread', 'DEAL_GROSS_TO_NET_SPREAD_BPS', (v) => (num(v) === null ? NA : `${v} bps`)],
    ['Weighted average life', 'DEAL_WAL_YEARS', (v) => (num(v) === null ? NA : `${num(v)!.toFixed(1)} years`)],
    ['OID price', 'DEAL_OID_PRICE', (v) => (num(v) === null ? NA : num(v)!.toFixed(1))],
  ];
  slides.push({
    title: `${name}: investment thesis and returns`,
    footer,
    frames: [
      { kind: 'text', x: L, y: TOP, w: 470, h: 18, text: 'Why we like it', style: label },
      ...(thesisStack.frames.length ? thesisStack.frames : [{ kind: 'text', x: L, y: TOP + 22, w: 470, h: 18, text: 'No thesis recorded on the memo.', style: { ...body, color: MUTED } } as Frame]),
      { kind: 'text', x: 560, y: TOP, w: 360, h: 18, text: 'Underwritten returns', style: label },
      {
        kind: 'table', x: 560, y: TOP + 22, w: 360, h: 380, continues: false,
        columns: [{ header: 'Measure', width: 220, align: 'left' }, { header: 'Model', width: 140, align: 'right' }],
        rows: returns.map(([k, f, fmt]) => {
          const v = a(deal, f, fmt);
          return { kind: 'data', cells: [k, v.value], bind: [undefined as any, v.bind as any] };
        }),
      },
    ],
  });

  // 3. Risks (continues when a deal has more than fit) -----------------------
  const risks = memo.filter((p) => p.MEMO_POINT_KIND === 'RISK').sort((p, q) => (num(p.MEMO_POINT_ORDER) ?? 0) - (num(q.MEMO_POINT_ORDER) ?? 0));
  slides.push({
    title: `${name}: key risks and mitigants`,
    footer,
    frames: [
      {
        kind: 'table', x: L, y: TOP, w: W, h: 410, empty: 'No risks recorded on the memo.',
        columns: [{ header: 'Risk', width: 230, align: 'left' }, { header: 'Assessment and mitigant', width: 650, align: 'left' }],
        rows: risks.map((p) => ({
          kind: 'data',
          cells: [String(p.MEMO_POINT_TITLE ?? p.entity_name ?? ''), String(p.MEMO_POINT_BODY ?? '')],
          bind: [b.attr(p, 'MEMO_POINT_TITLE', String(p.MEMO_POINT_TITLE ?? '')), b.attr(p, 'MEMO_POINT_BODY', String(p.MEMO_POINT_BODY ?? ''))],
        })),
      },
    ],
  });

  // 4. Borrower financials: two levels down the tree (deal > borrower > statements)
  const asOf = bound.dates.asOfDate;
  const actual = r.financials.rows.filter((s) => String(s.STATEMENT_END) <= asOf).slice(-8);
  const ebitdaOf = (s: any) => {
    const parts = ['STATEMENT_REVENUE', 'STATEMENT_COGS', 'STATEMENT_SM', 'STATEMENT_RD', 'STATEMENT_GA'].map((f) => num(s[f]));
    if (parts.some((p) => p === null)) return null;
    return parts[0]! - parts[1]! - parts[2]! - parts[3]! - parts[4]!;
  };
  const quarters = actual.map((s) => {
    const ebitda = ebitdaOf(s);
    const inputs = ['STATEMENT_REVENUE', 'STATEMENT_COGS', 'STATEMENT_SM', 'STATEMENT_RD', 'STATEMENT_GA'].map((f) => b.attr(s, f, m(s[f])));
    const eKey = b.derived(`EBITDA, ${quarter(s.STATEMENT_END)}`, 'Revenue − cost of goods sold − sales and marketing − research and development − general and administrative', inputs, ebitda, m(ebitda));
    const rev = num(s.STATEMENT_REVENUE);
    const margin = ebitda !== null && rev ? (ebitda / rev) * 100 : null;
    const mKey = b.derived(`EBITDA margin, ${quarter(s.STATEMENT_END)}`, 'EBITDA ÷ revenue', [eKey, inputs[0]], margin, pct(margin, 1));
    return { s, ebitda, eKey, margin, mKey, revKey: inputs[0] };
  });
  const last4 = quarters.slice(-4);
  const ltmRev = last4.reduce((t, q) => t + (num(q.s.STATEMENT_REVENUE) ?? 0), 0);
  const ltmE = last4.reduce((t, q) => t + (q.ebitda ?? 0), 0);
  const ltmKey = b.derived(
    'Last twelve months',
    'Sum of the last four quarters of revenue and of EBITDA; margin = EBITDA ÷ revenue',
    last4.flatMap((q) => [q.revKey, q.eKey]),
    { revenue: ltmRev, ebitda: ltmE },
    `${$m(ltmRev)} revenue, ${$m(ltmE)} EBITDA`,
  );
  const finCols: Column[] = [
    { header: 'Quarter', width: 76, align: 'left' },
    { header: 'Revenue ($M)', width: 72, align: 'right' },
    { header: 'EBITDA ($M)', width: 70, align: 'right' },
    { header: 'Margin', width: 62, align: 'right' },
    { header: 'Net leverage', width: 70, align: 'right' },
    { header: 'Interest cover', width: 70, align: 'right' },
  ];
  const borrower = issuer?.entity_name ?? 'the borrower';
  slides.push({
    title: `${name}: ${borrower} financials`,
    footer,
    frames: quarters.length
      ? [
          { kind: 'text', x: L, y: TOP, w: 420, h: 18, text: 'Quarterly EBITDA ($M)', style: label },
          {
            kind: 'bars', x: L, y: TOP + 26, w: 420, h: 8 * 26, labelWidth: 80,
            items: quarters.map((q) => ({ label: quarter(q.s.STATEMENT_END), value: q.ebitda ?? 0, display: m(q.ebitda), bind: q.eKey })),
          },
          {
            kind: 'text', x: L, y: TOP + 26 + quarters.length * 26 + 14, w: 420, h: 40, style: body, bind: ltmKey,
            text: `Last twelve months to ${quarter(last4[last4.length - 1].s.STATEMENT_END)}: ${$m(ltmRev)} of revenue and ${$m(ltmE)} of EBITDA, a margin of ${pct(ltmRev ? (ltmE / ltmRev) * 100 : null, 1)}.`,
          },
          {
            kind: 'table', x: 500, y: TOP, w: 420, h: 410, continues: false, columns: finCols,
            rows: quarters.map((q) => ({
              kind: 'data',
              cells: [quarter(q.s.STATEMENT_END), m(q.s.STATEMENT_REVENUE), m(q.ebitda), pct(q.margin, 1), x(q.s.STATEMENT_COV_NET_LEVERAGE, 2), x(q.s.STATEMENT_COV_INTEREST_COVERAGE, 2)],
              bind: [
                b.attr(q.s, 'STATEMENT_END', quarter(q.s.STATEMENT_END)), q.revKey, q.eKey, q.mKey,
                q.s.STATEMENT_COV_NET_LEVERAGE != null ? b.attr(q.s, 'STATEMENT_COV_NET_LEVERAGE', x(q.s.STATEMENT_COV_NET_LEVERAGE, 2)) : (undefined as any),
                q.s.STATEMENT_COV_INTEREST_COVERAGE != null ? b.attr(q.s, 'STATEMENT_COV_INTEREST_COVERAGE', x(q.s.STATEMENT_COV_INTEREST_COVERAGE, 2)) : (undefined as any),
              ],
            })),
          },
        ]
      : [{ kind: 'text', x: L, y: TOP, w: W, h: 20, text: `No financial statements are on file for ${borrower}.`, style: { ...body, color: MUTED } }],
  });

  // 5. Structure and terms ---------------------------------------------------
  const trCols: Column[] = [
    { header: 'Tranche', width: 230, align: 'left' },
    { header: 'Seniority', width: 150, align: 'left' },
    { header: 'Size ($M)', width: 76, align: 'right' },
    { header: 'Our hold ($M)', width: 92, align: 'right' },
    { header: 'Hold', width: 56, align: 'right' },
    { header: 'Pricing', width: 106, align: 'left' },
    { header: 'Call protection', width: 170, align: 'left' },
  ];
  const short = (s: unknown) => String(s ?? '').replace(`${name}: `, '');
  const trRows: Row[] = r.tranches.rows.map((t) => ({
    kind: 'data',
    cells: [short(t.entity_name), String(t.TRANCHE_SENIORITY ?? NA), m(t.TRANCHE_SIZE), m(t.TRANCHE_HOLD_AMOUNT), pct(t.TRANCHE_HOLD_PCT, 0), String(t.TRANCHE_PRICING ?? NA), String(t.TRANCHE_CALL_PROTECTION ?? NA)],
    bind: [undefined as any, b.attr(t, 'TRANCHE_SENIORITY', String(t.TRANCHE_SENIORITY ?? NA)), b.attr(t, 'TRANCHE_SIZE', m(t.TRANCHE_SIZE)), b.attr(t, 'TRANCHE_HOLD_AMOUNT', m(t.TRANCHE_HOLD_AMOUNT)), b.attr(t, 'TRANCHE_HOLD_PCT', pct(t.TRANCHE_HOLD_PCT, 0)), b.attr(t, 'TRANCHE_PRICING', String(t.TRANCHE_PRICING ?? NA)), b.attr(t, 'TRANCHE_CALL_PROTECTION', String(t.TRANCHE_CALL_PROTECTION ?? NA))],
  }));
  const totalSize = r.tranches.rows.reduce((s, t) => s + (num(t.TRANCHE_SIZE) ?? 0), 0);
  const totalHold = r.tranches.rows.reduce((s, t) => s + (num(t.TRANCHE_HOLD_AMOUNT) ?? 0), 0);
  if (trRows.length > 1) {
    const sizeKey = b.derived('Total facility', 'Sum of tranche sizes', trRows.map((row) => row.bind![2]), totalSize, m(totalSize), trRows.length);
    const holdKey = b.derived('Total hold', 'Sum of our hold in each tranche', trRows.map((row) => row.bind![3]), totalHold, m(totalHold), trRows.length);
    const share = totalSize ? (totalHold / totalSize) * 100 : null;
    trRows.push({
      kind: 'total',
      cells: ['Total', '', m(totalSize), m(totalHold), pct(share, 0), '', ''],
      bind: [undefined as any, undefined as any, sizeKey, holdKey, b.derived('Hold share of facility', 'Total hold ÷ total facility', [holdKey, sizeKey], share, pct(share, 0)), undefined as any, undefined as any],
    });
  }
  const fmtLevel = (unit: unknown, v: unknown) => (unit === 'CURRENCY' ? $m(v) : unit === 'PERCENT' ? pct(v, 1) : x(v, 2));
  const covRows: Row[] = r.covenants.rows.map((c) => {
    const level = num(c.COVENANT_LEVEL);
    const cur = num(c.COVENANT_CURRENT);
    const head = level && cur !== null ? ((c.COVENANT_DIRECTION === 'MIN' ? cur - level : level - cur) / Math.abs(level)) * 100 : null;
    const lk = b.attr(c, 'COVENANT_LEVEL', fmtLevel(c.COVENANT_UNIT, level));
    const ck = b.attr(c, 'COVENANT_CURRENT', fmtLevel(c.COVENANT_UNIT, cur));
    return {
      kind: 'data',
      cells: [String(c.entity_name ?? ''), words(c.COVENANT_METRIC), c.COVENANT_DIRECTION === 'MIN' ? 'Minimum' : 'Maximum', fmtLevel(c.COVENANT_UNIT, level), fmtLevel(c.COVENANT_UNIT, cur), pct(head, 1), date(c.COVENANT_FIRST_TEST)],
      bind: [undefined as any, b.attr(c, 'COVENANT_METRIC', words(c.COVENANT_METRIC)), b.attr(c, 'COVENANT_DIRECTION', String(c.COVENANT_DIRECTION)), lk, ck,
        b.derived(`Headroom, ${c.entity_name}`, c.COVENANT_DIRECTION === 'MIN' ? '(current − level) ÷ level' : '(level − current) ÷ level', [lk, ck], head, pct(head, 1)),
        c.COVENANT_FIRST_TEST ? b.attr(c, 'COVENANT_FIRST_TEST', date(c.COVENANT_FIRST_TEST)) : (undefined as any)],
    } as Row;
  });
  const covCols: Column[] = [
    { header: 'Covenant', width: 220, align: 'left' },
    { header: 'Metric', width: 150, align: 'left' },
    { header: 'Test', width: 90, align: 'left' },
    { header: 'Level', width: 100, align: 'right' },
    { header: 'Current', width: 100, align: 'right' },
    { header: 'Headroom', width: 100, align: 'right' },
    { header: 'First test', width: 120, align: 'right' },
  ];
  const trH = tableHeight(trCols, trRows, SLIDE_TABLE);
  slides.push({
    title: `${name}: structure and terms`,
    footer,
    frames: [
      { kind: 'table', x: L, y: TOP, w: W, h: trH, columns: trCols, rows: trRows, continues: false, empty: 'No tranches recorded.' },
      { kind: 'text', x: L, y: TOP + trH + 22, w: W, h: 18, text: 'Financial covenants', style: label },
      { kind: 'table', x: L, y: TOP + trH + 44, w: W, h: 480 - (TOP + trH + 44), columns: covCols, rows: covRows, continues: false, empty: 'No financial covenants are recorded on this deal.' },
    ],
  });

  // 6. Allocation, approvals and open items ----------------------------------
  const fundCols: Column[] = [
    { header: 'Fund', width: 200, align: 'left' },
    { header: 'Cash ($M)', width: 72, align: 'right' },
    { header: 'Line ($M)', width: 72, align: 'right' },
    { header: 'Call ($M)', width: 64, align: 'right' },
    { header: 'Total ($M)', width: 72, align: 'right' },
  ];
  const fundRows: Row[] = r.funding.rows.map((f) => {
    const parts = ['FUNDING_CASH_AMOUNT', 'FUNDING_LINE_AMOUNT', 'FUNDING_CALL_AMOUNT'].map((k) => b.attr(f, k, m(f[k])));
    const total = ['FUNDING_CASH_AMOUNT', 'FUNDING_LINE_AMOUNT', 'FUNDING_CALL_AMOUNT'].reduce((s, k) => s + (num(f[k]) ?? 0), 0);
    return {
      kind: 'data',
      cells: [String(f['fund.entity_name'] ?? NA), m(f.FUNDING_CASH_AMOUNT), m(f.FUNDING_LINE_AMOUNT), m(f.FUNDING_CALL_AMOUNT), m(total)],
      bind: [b.attr(f, 'fund.entity_name', String(f['fund.entity_name'] ?? NA)), ...parts, b.derived(`Funding, ${f['fund.entity_name']}`, 'Cash + credit line + capital call', parts, total, m(total))],
    } as Row;
  });
  const fh = tableHeight(fundCols, fundRows, SLIDE_TABLE);
  const decision = (v: unknown) => words(v);
  slides.push({
    title: `${name}: funding, approvals and open items`,
    footer,
    frames: [
      { kind: 'text', x: L, y: TOP, w: 480, h: 18, text: 'Funding plan by fund', style: label },
      { kind: 'table', x: L, y: TOP + 22, w: 480, h: fh, columns: fundCols, rows: fundRows, continues: false, empty: 'No funding plan is recorded yet.' },
      { kind: 'text', x: L, y: TOP + 22 + fh + 22, w: 480, h: 18, text: 'Open items', style: label },
      {
        kind: 'table', x: L, y: TOP + 22 + fh + 44, w: 480, h: 480 - (TOP + 22 + fh + 44), continues: false, empty: 'No open items.',
        columns: [{ header: 'Item', width: 370, align: 'left' }, { header: 'Status', width: 110, align: 'left' }],
        rows: r.openItems.rows.map((o) => ({ kind: 'data', cells: [String(o.OPEN_ITEM_TITLE ?? ''), words(o.OPEN_ITEM_STATUS)], bind: [b.attr(o, 'OPEN_ITEM_TITLE', String(o.OPEN_ITEM_TITLE ?? '')), b.attr(o, 'OPEN_ITEM_STATUS', words(o.OPEN_ITEM_STATUS))] })),
      },
      { kind: 'text', x: 550, y: TOP, w: 370, h: 18, text: 'Investment Committee', style: label },
      {
        kind: 'table', x: 550, y: TOP + 22, w: 370, h: 300, continues: false, empty: 'No committee members assigned.',
        columns: [{ header: 'Member', width: 140, align: 'left' }, { header: 'Role', width: 70, align: 'left' }, { header: 'Decision', width: 80, align: 'left' }, { header: 'Date', width: 80, align: 'right' }],
        rows: r.approvals.rows.map((p) => ({
          kind: 'data',
          cells: [String(p.APPROVAL_MEMBER ?? ''), words(p.APPROVAL_ROLE), decision(p.APPROVAL_DECISION), p.APPROVAL_DATE ? date(p.APPROVAL_DATE) : '—'],
          bind: [b.attr(p, 'APPROVAL_MEMBER', String(p.APPROVAL_MEMBER ?? '')), b.attr(p, 'APPROVAL_ROLE', words(p.APPROVAL_ROLE)), b.attr(p, 'APPROVAL_DECISION', decision(p.APPROVAL_DECISION)), p.APPROVAL_DATE ? b.attr(p, 'APPROVAL_DATE', date(p.APPROVAL_DATE)) : (undefined as any)],
        })),
      },
    ],
  });

  void m;
  return { slides, bindings: b.all };
}
