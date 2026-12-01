/**
 * Fund investor report (quarterly report to limited partners). Belongs to FUND.
 * The statements come from the fund's NAV statement; a section whose data the
 * fund does not have says so in one line instead of printing empty tables.
 */
import { MUTED, S, type Column, type DocBlock, type DocSpec, type Row } from '../layout.ts';
import { Binder, $m, date, m, NA, num, pct, quarter, sum, words } from './bindings.ts';
import { industryOf } from './positions.ts';
import type { BoundSubject } from './extract.ts';

const note = (t: string): DocBlock => ({ kind: 'paragraph', text: t, style: { ...S.body, color: MUTED } });
const small = { ...S.body, size: 9, lineHeight: 12, color: MUTED };

export function investorReport(bound: BoundSubject): { spec: DocSpec; bindings: Binder['all'] } {
  const b = new Binder(bound);
  const r = bound.results;
  const fund = r.fund.rows[0] ?? {};
  const st = r.statement.rows[0] ?? null;
  const name = String(fund.entity_name ?? bound.subject.name);
  const period = st?.STATEMENT_PERIOD_END ? String(st.STATEMENT_PERIOD_END) : bound.dates.asOfDate;
  const has = (f: string) => st && st[f] !== null && st[f] !== undefined;
  const line = (f: string) => (has(f) ? { v: num(st[f]), key: b.attr(st, f, m(st[f])) } : { v: null, key: '' });

  // Statements: each a table of lines from the NAV statement, with a tie-out.
  type L = { label: string; field: string; kind?: Row['kind'] };
  const statement = (caption: string, lines: L[], tie?: { from: string[]; minus?: string[]; to: string; text: string }): DocBlock[] => {
    if (!lines.some((l) => has(l.field))) return [];
    const rows: Row[] = lines.map((l) => {
      const x = line(l.field);
      return { kind: l.kind ?? 'data', cells: [l.label, x.v === null ? NA : m(x.v)], bind: [undefined as any, x.key] };
    });
    const out: DocBlock[] = [{ kind: 'table', caption, columns: [{ header: '', width: 380, align: 'left' }, { header: `${quarter(period)} ($M)`, width: 124, align: 'right' }], rows }];
    if (tie && tie.from.every(has) && has(tie.to)) {
      const total = tie.from.reduce((s, f) => s + num(st[f])!, 0) - (tie.minus ?? []).reduce((s, f) => s + (num(st[f]) ?? 0), 0);
      const diff = total - num(st[tie.to])!;
      const ok = Math.abs(diff) < 50_000;
      const key = b.derived(`Check: ${caption}`, tie.text, [...tie.from, ...(tie.minus ?? []), tie.to].map((f) => line(f).key), diff, ok ? 'ties' : `off by ${$m(diff, 2)}`);
      out.push({ kind: 'paragraph', text: ok ? `Check: ${tie.text}; it ties.` : `Check: ${tie.text}; it is off by ${$m(diff, 2)}.`, style: small, after: 14, bind: key });
    }
    return out;
  };

  const changes = statement(
    'Statement of changes in net assets',
    [
      { label: 'Net assets, beginning of period', field: 'NAV_CH_BEGINNING' },
      { label: 'Capital contributions', field: 'NAV_CH_CONTRIBUTIONS' },
      { label: 'Distributions', field: 'NAV_CH_DISTRIBUTIONS' },
      { label: 'Net investment income', field: 'NAV_CH_NET_INVESTMENT_INCOME' },
      { label: 'Net realized gain (loss)', field: 'NAV_CH_REALIZED' },
      { label: 'Net change in unrealized appreciation', field: 'NAV_CH_UNREALIZED' },
      { label: 'Net assets, end of period', field: 'NAV_CH_ENDING', kind: 'total' },
    ],
    { from: ['NAV_CH_BEGINNING', 'NAV_CH_CONTRIBUTIONS', 'NAV_CH_DISTRIBUTIONS', 'NAV_CH_NET_INVESTMENT_INCOME', 'NAV_CH_REALIZED', 'NAV_CH_UNREALIZED'], to: 'NAV_CH_ENDING', text: 'beginning net assets plus each movement equals ending net assets' },
  );
  const operations = statement(
    'Statement of operations',
    [
      { label: 'Cash interest', field: 'NAV_OP_CASH_INTEREST' },
      { label: 'Payment-in-kind interest', field: 'NAV_OP_PIK' },
      { label: 'Fee income', field: 'NAV_OP_FEE_INCOME' },
      { label: 'Total investment income', field: 'NAV_OP_TOTAL_INCOME', kind: 'subtotal' },
      { label: 'Management fee', field: 'NAV_OP_MGMT_FEE' },
      { label: 'Interest on the credit facility', field: 'NAV_OP_FACILITY_INTEREST' },
      { label: 'Professional fees', field: 'NAV_OP_PROFESSIONAL' },
      { label: 'Other expenses', field: 'NAV_OP_OTHER' },
      { label: 'Total expenses', field: 'NAV_OP_TOTAL_EXPENSES', kind: 'subtotal' },
      { label: 'Net investment income', field: 'NAV_OP_NET_INVESTMENT_INCOME', kind: 'subtotal' },
      { label: 'Net realized gain (loss)', field: 'NAV_OP_REALIZED' },
      { label: 'Net change in unrealized appreciation', field: 'NAV_OP_UNREALIZED' },
      { label: 'Net increase in net assets from operations', field: 'NAV_OP_NET_INCREASE', kind: 'total' },
    ],
    { from: ['NAV_OP_TOTAL_INCOME'], minus: ['NAV_OP_TOTAL_EXPENSES'], to: 'NAV_OP_NET_INVESTMENT_INCOME', text: 'total investment income less total expenses equals net investment income' },
  );
  const balance = statement(
    'Statement of assets and liabilities',
    [
      { label: 'Investments at fair value', field: 'NAV_BS_INVESTMENTS' },
      { label: 'Cash and cash equivalents', field: 'NAV_BS_CASH' },
      { label: 'Interest and other receivables', field: 'NAV_BS_RECEIVABLE' },
      { label: 'Total assets', field: 'NAV_BS_TOTAL_ASSETS', kind: 'subtotal' },
      { label: 'Credit facility', field: 'NAV_BS_FACILITY' },
      { label: 'Management fee payable', field: 'NAV_BS_ACCRUED_FEE' },
      { label: 'Accrued expenses', field: 'NAV_BS_ACCRUED_EXPENSES' },
      { label: 'Total liabilities', field: 'NAV_BS_TOTAL_LIABILITIES', kind: 'subtotal' },
      { label: 'Net assets', field: 'NAV_BS_NET_ASSETS', kind: 'total' },
    ],
    { from: ['NAV_BS_TOTAL_ASSETS'], minus: ['NAV_BS_TOTAL_LIABILITIES'], to: 'NAV_BS_NET_ASSETS', text: 'total assets less total liabilities equals net assets' },
  );
  const detailed = changes.length + operations.length + balance.length > 0;

  // Headline figures.
  const commitments = r.commitments.rows;
  const committed = sum(commitments, 'COMMITMENT_AMOUNT');
  const commitKeys = commitments.map((c) => b.attr(c, 'COMMITMENT_AMOUNT', m(c.COMMITMENT_AMOUNT)));
  const committedKey = b.derived('Total commitments', 'Sum of every investor commitment to the fund', commitKeys, committed, $m(committed), commitments.length);
  const na = line('NAV_BS_NET_ASSETS');
  const naFallback = na.v ?? num(fund.NAV);
  const naKey = na.key || (fund.NAV != null ? b.attr(fund, 'NAV', $m(fund.NAV)) : '');
  const nii = line('NAV_OP_NET_INVESTMENT_INCOME');
  const irrKey = fund.FUND_NET_IRR != null ? b.attr(fund, 'FUND_NET_IRR', pct(fund.FUND_NET_IRR, 1)) : '';

  // The quarter in brief: a sentence whose every figure is a field.
  let brief: DocBlock;
  if (has('NAV_CH_BEGINNING') && has('NAV_CH_ENDING')) {
    const f = (x: string) => num(st[x]) ?? 0;
    const rose = f('NAV_CH_ENDING') >= f('NAV_CH_BEGINNING');
    const fields = ['NAV_CH_BEGINNING', 'NAV_CH_ENDING', 'NAV_CH_CONTRIBUTIONS', 'NAV_CH_NET_INVESTMENT_INCOME', 'NAV_CH_DISTRIBUTIONS', 'NAV_CH_REALIZED', 'NAV_CH_UNREALIZED'];
    const textOut = `Net assets ${rose ? 'rose' : 'fell'} from ${$m(f('NAV_CH_BEGINNING'))} to ${$m(f('NAV_CH_ENDING'))} in the quarter. Capital contributions of ${$m(f('NAV_CH_CONTRIBUTIONS'))} and net investment income of ${$m(f('NAV_CH_NET_INVESTMENT_INCOME'))} more than covered distributions of ${$m(Math.abs(f('NAV_CH_DISTRIBUTIONS')))}. Net realized gains were ${$m(f('NAV_CH_REALIZED'))} and the change in unrealized appreciation was ${$m(f('NAV_CH_UNREALIZED'))}. Investors have committed ${$m(committed)} to the fund across ${commitments.length} commitments.`;
    brief = {
      kind: 'paragraph',
      text: textOut,
      bind: b.derived('The quarter in brief', 'A sentence written from the statement of changes in net assets and the commitments; each figure in it is one of these inputs', [...fields.map((x) => line(x).key), committedKey], null, 'Text quoting 8 figures'),
    };
  } else {
    brief = note(`The fund's NAV statement for ${date(period)} reports net assets of ${$m(naFallback)} but not the movements in the quarter, so this report does not describe them. Investors have committed ${$m(committed)} across ${commitments.length} commitments.`);
  }

  // Portfolio.
  const holdings = r.holdings.rows;
  const hv = sum(holdings, 'MARKET_VALUE');
  const bySector = new Map<string, Array<Record<string, any>>>();
  for (const h of holdings) bySector.set(industryOf(h), [...(bySector.get(industryOf(h)) ?? []), h]);
  const sectors = [...bySector.entries()].sort((a, c) => sum(c[1], 'MARKET_VALUE') - sum(a[1], 'MARKET_VALUE'));
  const share = (v: number | null) => pct(v !== null && naFallback ? (v / naFallback) * 100 : null, 1);
  const topRows: Row[] = holdings.slice(0, 10).map((h) => {
    const mv = b.attr(h, 'MARKET_VALUE', m(h.MARKET_VALUE));
    return {
      kind: 'data',
      cells: [String(h['iss.entity_name'] ?? h.entity_name ?? ''), industryOf(h), words(h['sec.LIEN_PRIORITY']), m(h.MARKET_VALUE), share(num(h.MARKET_VALUE))],
      bind: [b.attr(h, 'iss.entity_name', String(h['iss.entity_name'] ?? '')), undefined as any, h['sec.LIEN_PRIORITY'] ? b.attr(h, 'sec.LIEN_PRIORITY', words(h['sec.LIEN_PRIORITY'])) : (undefined as any), mv,
        b.derived(`${h['iss.entity_name']} share of net assets`, 'Fair value ÷ net assets', [mv, naKey], naFallback ? (num(h.MARKET_VALUE) ?? 0) / naFallback : null, share(num(h.MARKET_VALUE)))],
    };
  });

  // Investors.
  const cmtRows: Row[] = commitments.map((c, i) => ({
    kind: 'data',
    cells: [String(c['inv.entity_name'] ?? ''), words(c['inv.INVESTOR_TYPE']), date(c.COMMITMENT_DATE), m(c.COMMITMENT_AMOUNT), pct(committed ? ((num(c.COMMITMENT_AMOUNT) ?? 0) / committed) * 100 : null, 1), words(c.COMMITMENT_STATUS)],
    bind: [b.attr(c, 'inv.entity_name', String(c['inv.entity_name'] ?? '')), c['inv.INVESTOR_TYPE'] ? b.attr(c, 'inv.INVESTOR_TYPE', words(c['inv.INVESTOR_TYPE'])) : (undefined as any), b.attr(c, 'COMMITMENT_DATE', date(c.COMMITMENT_DATE)), commitKeys[i],
      b.derived(`${c['inv.entity_name']} share of commitments`, 'Commitment ÷ total commitments', [commitKeys[i], committedKey], committed ? (num(c.COMMITMENT_AMOUNT) ?? 0) / committed : null, pct(committed ? ((num(c.COMMITMENT_AMOUNT) ?? 0) / committed) * 100 : null, 1)),
      b.attr(c, 'COMMITMENT_STATUS', words(c.COMMITMENT_STATUS))],
  }));
  if (cmtRows.length) cmtRows.push({ kind: 'total', cells: ['Total commitments', '', '', m(committed), '100.0%', ''], bind: [undefined as any, undefined as any, undefined as any, committedKey, undefined as any, undefined as any] });

  const activity = r.activity.rows;
  const actRows: Row[] = activity.map((a) => ({
    kind: 'data',
    cells: [date(a.ACTIVITY_DATE), words(a.ACTIVITY_KIND), m(a.ACTIVITY_AMOUNT), words(a.ACTIVITY_STATUS), String(a.ACTIVITY_NOTICE ?? '')],
    bind: [b.attr(a, 'ACTIVITY_DATE', date(a.ACTIVITY_DATE)), b.attr(a, 'ACTIVITY_KIND', words(a.ACTIVITY_KIND)), b.attr(a, 'ACTIVITY_AMOUNT', m(a.ACTIVITY_AMOUNT)), b.attr(a, 'ACTIVITY_STATUS', words(a.ACTIVITY_STATUS)), a.ACTIVITY_NOTICE ? b.attr(a, 'ACTIVITY_NOTICE', String(a.ACTIVITY_NOTICE)) : (undefined as any)],
  }));

  // Partners' capital: the latest period on file, one row per investor.
  const accounts = r.capitalAccounts.rows;
  const latest = accounts.reduce((mx, a) => (String(a.CAPACCT_PERIOD_END) > mx ? String(a.CAPACCT_PERIOD_END) : mx), '');
  const current = accounts.filter((a) => String(a.CAPACCT_PERIOD_END) === latest).sort((a, c) => (num(c.CAPACCT_CLOSING) ?? 0) - (num(a.CAPACCT_CLOSING) ?? 0));
  const capFields = ['CAPACCT_COMMITMENT', 'CAPACCT_OPENING', 'CAPACCT_CONTRIBUTIONS', 'CAPACCT_DISTRIBUTIONS', 'CAPACCT_PNL', 'CAPACCT_MGMT_FEE', 'CAPACCT_CLOSING', 'CAPACCT_UNFUNDED'];
  const capRows: Row[] = current.map((a) => ({
    kind: 'data',
    cells: [String(a['inv.entity_name'] ?? ''), ...capFields.map((f) => m(a[f], 2)), pct(a.CAPACCT_OWNERSHIP_PCT, 2)],
    bind: [b.attr(a, 'inv.entity_name', String(a['inv.entity_name'] ?? '')), ...capFields.map((f) => b.attr(a, f, m(a[f], 2))), b.attr(a, 'CAPACCT_OWNERSHIP_PCT', pct(a.CAPACCT_OWNERSHIP_PCT, 2))],
  }));
  if (capRows.length)
    capRows.push({
      kind: 'total',
      cells: ['Total', ...capFields.map((f) => m(sum(current, f), 2)), pct(sum(current, 'CAPACCT_OWNERSHIP_PCT'), 2)],
      bind: [undefined as any, ...capFields.map((f, i) => b.derived(`Total ${bound.attributeNames[f] ?? f}`, `Sum over the ${current.length} investors`, capRows.map((row) => row.bind![i + 1]), sum(current, f), m(sum(current, f), 2), current.length)), undefined as any],
    });
  const capCols: Column[] = [
    { header: 'Investor', width: 104, align: 'left' },
    { header: 'Commit.', width: 46, align: 'right' },
    { header: 'Opening', width: 46, align: 'right' },
    { header: 'Paid in', width: 44, align: 'right' },
    { header: 'Paid out', width: 46, align: 'right' },
    { header: 'Income', width: 42, align: 'right' },
    { header: 'Fees', width: 38, align: 'right' },
    { header: 'Closing', width: 46, align: 'right' },
    { header: 'Unfunded', width: 52, align: 'right' },
    { header: 'Share', width: 40, align: 'right' },
  ];

  const blocks: DocBlock[] = [
    { kind: 'heading', text: name, style: S.title },
    { kind: 'paragraph', text: `Report to investors for the quarter ended ${date(period)}`, style: { ...S.body, color: MUTED }, after: 12 },
    {
      kind: 'kpis',
      items: [
        { label: 'Net assets', value: $m(naFallback), bind: naKey },
        { label: 'Total commitments', value: commitments.length ? $m(committed) : NA, bind: committedKey },
        { label: 'Net investment income', value: nii.v === null ? NA : $m(nii.v), bind: nii.key },
        { label: 'Net IRR since inception', value: fund.FUND_NET_IRR != null ? pct(fund.FUND_NET_IRR, 1) : NA, bind: irrKey },
      ],
    },
    { kind: 'heading', text: 'The quarter in brief' },
    brief,
    { kind: 'heading', text: 'Financial statements' },
    ...(detailed ? [...changes, ...operations, ...balance] : [note(`The detailed statements are not available: the NAV statement on file for ${date(period)} carries only the headline net assets.`)]),
    { kind: 'pagebreak' },
    { kind: 'heading', text: 'Portfolio' },
    ...(holdings.length
      ? [
          { kind: 'paragraph', text: `${holdings.length} positions with a fair value of ${$m(hv)}, ${share(hv)} of net assets.` } as DocBlock,
          { kind: 'bars', caption: 'Fair value by industry', labelWidth: 200, items: sectors.map(([s, items]) => ({ label: s, value: sum(items, 'MARKET_VALUE'), display: $m(sum(items, 'MARKET_VALUE')), bind: b.derived(`Fair value, ${s}`, `Sum of fair value over the ${items.length} positions in ${s}`, items.map((h) => b.attr(h, 'MARKET_VALUE', m(h.MARKET_VALUE))), sum(items, 'MARKET_VALUE'), $m(sum(items, 'MARKET_VALUE')), items.length) })) } as DocBlock,
          {
            kind: 'table', caption: 'Largest holdings', rows: topRows, hideEmpty: true,
            columns: [{ header: 'Issuer', width: 170, align: 'left' }, { header: 'Industry', width: 140, align: 'left' }, { header: 'Lien', width: 70, align: 'left' }, { header: 'Fair value ($M)', width: 64, align: 'right' }, { header: '% of net assets', width: 60, align: 'right' }],
          } as DocBlock,
        ]
      : [note('The fund holds no positions at this date.')]),
    { kind: 'heading', text: 'Investors and capital' },
    {
      kind: 'table', caption: 'Commitments by investor', rows: cmtRows, empty: 'No investor commitments are recorded for this fund.',
      columns: [{ header: 'Investor', width: 150, align: 'left' }, { header: 'Type', width: 90, align: 'left' }, { header: 'Committed on', width: 78, align: 'right' }, { header: 'Commitment ($M)', width: 66, align: 'right' }, { header: 'Share', width: 50, align: 'right' }, { header: 'Status', width: 70, align: 'left' }],
    },
    {
      kind: 'table', caption: 'Capital calls and distributions', rows: actRows, empty: 'No capital calls or distributions are recorded for this fund.',
      columns: [{ header: 'Date', width: 74, align: 'right' }, { header: 'Kind', width: 96, align: 'left' }, { header: 'Amount ($M)', width: 64, align: 'right' }, { header: 'Status', width: 70, align: 'left' }, { header: 'Notice', width: 200, align: 'left' }],
    },
    ...(capRows.length
      ? [{ kind: 'table', caption: `Partners' capital, ${quarter(latest)} ($M)`, rows: capRows, columns: capCols } as DocBlock]
      : [note("Partners' capital accounts are not kept for this fund in the platform.")]),
    { kind: 'heading', text: 'Notes' },
    {
      kind: 'paragraph', style: small,
      text: `Figures are from the fund's records in the platform as of ${date(bound.dates.asOfDate)}, as known on ${date(bound.dates.knowledgeDate)}. Statement figures are from the fund's NAV statement for ${date(period)}. Amounts are in millions of dollars and are rounded only for display; a column foots to its printed total. A borrower's industry is its issuer's Moody's industry; where none is recorded, its sector.`,
    },
  ];

  return {
    bindings: b.all,
    spec: {
      code: `investor-${bound.subject.code}`,
      title: 'Report to investors',
      subject: `${name} · ${quarter(period)}`,
      footer: `Confidential. For the investors of ${name} only. As of ${date(bound.dates.asOfDate)}.`,
      width: 612,
      height: 792,
      margin: { top: 72, right: 54, bottom: 60, left: 54 },
      blocks,
    },
  };
}
