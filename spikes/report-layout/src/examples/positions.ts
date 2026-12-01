/**
 * Fund positions report (schedule of investments). Belongs to FUND. Landscape;
 * the schedule flows over as many pages as the fund needs: twelve for a fund
 * with 390 positions, one for a fund with 13.
 */
import { MUTED, S, type Column, type DocBlock, type DocSpec, type Row } from '../layout.ts';
import { Binder, $m, date, k, NA, num, pct, sum, wavg, words } from './bindings.ts';
import type { BoundSubject } from './extract.ts';

/** A borrower's industry is its issuer's Moody's industry; the sector where none is set; never guessed. */
export const industryOf = (p: Record<string, any>) => (p['iss.MOODYS_INDUSTRY_CODE'] ? words(p['iss.MOODYS_INDUSTRY_CODE']) : p['iss.SECTOR'] ? String(p['iss.SECTOR']) : 'Unclassified');
const industryField = (p: Record<string, any>) => (p['iss.MOODYS_INDUSTRY_CODE'] ? 'iss.MOODYS_INDUSTRY_CODE' : p['iss.SECTOR'] ? 'iss.SECTOR' : null);

/** "Acme Inc. (First Lien Debt, S + 5.00%, due 2029)" -> "First Lien Debt". */
function investment(p: Record<string, any>): string {
  const name = String(p['sec.entity_name'] ?? '');
  const inner = name.match(/\(([^,)]+)/)?.[1];
  if (inner) return inner.trim();
  if (p['sec.INSTRUMENT_TYPE']) return words(p['sec.INSTRUMENT_TYPE']);
  const issuer = String(p['iss.entity_name'] ?? '');
  const rest = name.startsWith(issuer) ? name.slice(issuer.length).trim() : name;
  return rest || 'Loan';
}

function coupon(p: Record<string, any>): { text: string; field: string | null } {
  if (p.POSITION_COUPON) return { text: String(p.POSITION_COUPON), field: 'POSITION_COUPON' };
  if (num(p['sec.SPREAD_BPS']) !== null && String(p['sec.IS_FIXED_RATE']) !== 'true') return { text: `S + ${(num(p['sec.SPREAD_BPS'])! / 100).toFixed(2)}%`, field: 'sec.SPREAD_BPS' };
  if (num(p['sec.COUPON_RATE']) !== null) return { text: pct(p['sec.COUPON_RATE'], 2), field: 'sec.COUPON_RATE' };
  return { text: NA, field: null };
}

export function positionsReport(bound: BoundSubject): { spec: DocSpec; bindings: Binder['all'] } {
  const b = new Binder(bound);
  const r = bound.results;
  const fund = r.fund.rows[0] ?? {};
  const stmt = r.statement.rows[0];
  const list = r.positions.rows;
  const netAssets = num(stmt?.NAV_BS_NET_ASSETS) ?? num(fund.NAV);
  const naKey = stmt?.NAV_BS_NET_ASSETS != null ? b.attr(stmt, 'NAV_BS_NET_ASSETS', $m(stmt.NAV_BS_NET_ASSETS)) : fund.NAV != null ? b.attr(fund, 'NAV', $m(fund.NAV)) : '';
  const naNote = stmt?.NAV_BS_NET_ASSETS != null ? `net assets of ${$m(netAssets)} from the NAV statement for ${date(stmt.STATEMENT_PERIOD_END)}` : fund.NAV != null ? `the fund's recorded NAV of ${$m(netAssets)}` : 'no net assets on file';

  const fv = sum(list, 'MARKET_VALUE');
  const cost = sum(list, 'COST_BASIS');
  const par = sum(list, 'FUNDED_PAR_AMOUNT');
  const floating = list.filter((p) => String(p['sec.IS_FIXED_RATE']) !== 'true' && num(p['sec.SPREAD_BPS']) !== null);
  const spread = wavg(floating, 'sec.SPREAD_BPS', 'MARKET_VALUE');
  const mvKeys = list.map((p) => b.attr(p, 'MARKET_VALUE', k(p.MARKET_VALUE)));
  const fvKey = b.derived('Investments at fair value', 'Sum of fair value over every position', mvKeys, fv, $m(fv), list.length);
  const costKey = b.derived('Investments at cost', 'Sum of cost over every position', list.map((p) => b.attr(p, 'COST_BASIS', k(p.COST_BASIS))), cost, $m(cost), list.length);
  const spreadKey = b.derived('Weighted average spread', 'Spread weighted by fair value, floating-rate positions only', floating.map((p) => b.attr(p, 'sec.SPREAD_BPS', String(p['sec.SPREAD_BPS']))), spread, spread === null ? NA : `S + ${(spread / 100).toFixed(2)}%`, floating.length);
  const coverKey = b.derived('Fair value as a share of cost', 'Investments at fair value ÷ investments at cost', [fvKey, costKey], cost ? fv / cost : null, pct(cost ? (fv / cost) * 100 : null, 1));
  const shareKey = b.derived('Investments as a share of net assets', 'Investments at fair value ÷ net assets', [fvKey, naKey], netAssets ? fv / netAssets : null, pct(netAssets ? (fv / netAssets) * 100 : null, 1));

  // Group by industry, largest first; issuers alphabetical inside.
  const groups = new Map<string, Array<Record<string, any>>>();
  for (const p of list) groups.set(industryOf(p), [...(groups.get(industryOf(p)) ?? []), p]);
  const ordered = [...groups.entries()].sort((a, c) => sum(c[1], 'MARKET_VALUE') - sum(a[1], 'MARKET_VALUE'));

  const cols: Column[] = [
    { header: 'Issuer', width: 150, align: 'left' },
    { header: 'Investment', width: 118, align: 'left' },
    { header: 'Lien', width: 62, align: 'left' },
    { header: 'Coupon', width: 98, align: 'left' },
    { header: 'Maturity', width: 62, align: 'right' },
    { header: 'Par ($000s)', width: 58, align: 'right' },
    { header: 'Cost ($000s)', width: 58, align: 'right' },
    { header: 'Fair value ($000s)', width: 64, align: 'right' },
    { header: '% of net assets', width: 42, align: 'right' },
  ];
  const share = (v: number | null) => pct(v !== null && netAssets ? (v / netAssets) * 100 : null, 2);
  const rows: Row[] = [];
  const groupKeys: string[] = [];
  for (const [industry, items] of ordered) {
    const firstField = industryField(items[0]);
    rows.push({ kind: 'group', cells: [industry, '', '', '', '', '', '', '', ''], bind: [firstField ? b.attr(items[0], firstField, industry) : (undefined as any)] });
    const keys: string[] = [];
    for (const p of items.sort((a, c) => String(a['iss.entity_name'] ?? '').localeCompare(String(c['iss.entity_name'] ?? '')))) {
      const mv = b.attr(p, 'MARKET_VALUE', k(p.MARKET_VALUE));
      keys.push(mv);
      const cp = coupon(p);
      rows.push({
        kind: 'data',
        cells: [String(p['iss.entity_name'] ?? p.entity_name ?? ''), investment(p), words(p['sec.LIEN_PRIORITY']), cp.text, p['sec.MATURITY_DATE'] ? date(p['sec.MATURITY_DATE']) : NA, k(p.FUNDED_PAR_AMOUNT), k(p.COST_BASIS), k(p.MARKET_VALUE), share(num(p.MARKET_VALUE))],
        bind: [
          b.attr(p, 'iss.entity_name', String(p['iss.entity_name'] ?? '')),
          b.attr(p, 'sec.entity_name', investment(p)),
          p['sec.LIEN_PRIORITY'] ? b.attr(p, 'sec.LIEN_PRIORITY', words(p['sec.LIEN_PRIORITY'])) : (undefined as any),
          cp.field ? b.attr(p, cp.field, cp.text) : (undefined as any),
          p['sec.MATURITY_DATE'] ? b.attr(p, 'sec.MATURITY_DATE', date(p['sec.MATURITY_DATE'])) : (undefined as any),
          b.attr(p, 'FUNDED_PAR_AMOUNT', k(p.FUNDED_PAR_AMOUNT)),
          b.attr(p, 'COST_BASIS', k(p.COST_BASIS)),
          mv,
          b.derived(`${p['iss.entity_name']} share of net assets`, 'Fair value ÷ net assets', [mv, naKey], netAssets ? (num(p.MARKET_VALUE) ?? 0) / netAssets : null, share(num(p.MARKET_VALUE))),
        ],
      });
    }
    const gfv = sum(items, 'MARKET_VALUE');
    const gKey = b.derived(`Total ${industry}`, `Sum of fair value over the ${items.length} positions in ${industry}`, keys, gfv, k(gfv), items.length);
    groupKeys.push(gKey);
    // A subtotal over one position only repeats it.
    if (items.length > 1) rows.push({
      kind: 'subtotal',
      cells: [`Total ${industry}`, '', '', '', '', k(sum(items, 'FUNDED_PAR_AMOUNT')), k(sum(items, 'COST_BASIS')), k(gfv), share(gfv)],
      bind: [undefined as any, undefined as any, undefined as any, undefined as any, undefined as any,
        b.derived(`Par, ${industry}`, 'Sum of par', [], sum(items, 'FUNDED_PAR_AMOUNT'), k(sum(items, 'FUNDED_PAR_AMOUNT')), items.length),
        b.derived(`Cost, ${industry}`, 'Sum of cost', [], sum(items, 'COST_BASIS'), k(sum(items, 'COST_BASIS')), items.length),
        gKey, b.derived(`${industry} share of net assets`, 'Industry fair value ÷ net assets', [gKey, naKey], netAssets ? gfv / netAssets : null, share(gfv))],
    });
  }
  rows.push({
    kind: 'total',
    cells: ['Total investments', '', '', '', '', k(par), k(cost), k(fv), share(fv)],
    bind: [undefined as any, undefined as any, undefined as any, undefined as any, undefined as any,
      b.derived('Total par', 'Sum of par over every position', [], par, k(par), list.length), costKey, fvKey, shareKey],
  });

  const top = ordered.slice(0, 12);
  const rest = ordered.slice(12);
  const bars = top.map(([industry, items], i) => ({ label: industry, value: sum(items, 'MARKET_VALUE') / 1e6, display: $m(sum(items, 'MARKET_VALUE')), bind: groupKeys[i] }));
  if (rest.length) {
    const other = rest.reduce((s, [, items]) => s + sum(items, 'MARKET_VALUE'), 0);
    bars.push({ label: `${rest.length} other industries`, value: other / 1e6, display: $m(other), bind: b.derived('Other industries', 'Sum of fair value over the remaining industries', groupKeys.slice(12), other, $m(other)) });
  }
  const unclassified = groups.get('Unclassified')?.length ?? 0;

  const blocks: DocBlock[] = [
    { kind: 'heading', text: String(fund.entity_name ?? bound.subject.name), style: S.title },
    { kind: 'paragraph', text: `Schedule of investments as of ${date(bound.dates.asOfDate)}. Percentages are of ${naNote}.`, style: { ...S.body, color: MUTED }, after: 12 },
    {
      kind: 'kpis',
      items: [
        { label: 'Investments at fair value', value: $m(fv), bind: fvKey },
        { label: 'Positions', value: String(list.length), bind: b.derived('Positions', 'Count of positions the fund holds', [], list.length, String(list.length), list.length) },
        { label: 'Weighted average spread', value: spread === null ? NA : `S + ${(spread / 100).toFixed(2)}%`, bind: spreadKey },
        { label: 'Fair value to cost', value: pct(cost ? (fv / cost) * 100 : null, 1), bind: coverKey },
        { label: 'Share of net assets', value: pct(netAssets ? (fv / netAssets) * 100 : null, 1), bind: shareKey },
      ],
    },
    { kind: 'bars', caption: 'Fair value by industry', items: bars, labelWidth: 210 },
    ...(unclassified
      ? [{ kind: 'paragraph', text: `${unclassified} positions have no industry on their issuer and are shown as Unclassified; the report does not assign one.`, style: { ...S.body, size: 9, lineHeight: 12, color: MUTED } } as DocBlock]
      : []),
    { kind: 'pagebreak' },
    { kind: 'table', caption: 'Schedule of investments by industry', columns: cols, rows, hideEmpty: true },
  ];
  return {
    bindings: b.all,
    spec: {
      code: `positions-${bound.subject.code}`,
      title: 'Schedule of investments',
      subject: `${fund.entity_name ?? bound.subject.name} · As of ${date(bound.dates.asOfDate)}`,
      footer: `As of ${date(bound.dates.asOfDate)}, known ${date(bound.dates.knowledgeDate)}. Fair value, cost and par in thousands. Industry is the issuer's Moody's industry.`,
      width: 792,
      height: 612,
      margin: { top: 56, right: 40, bottom: 44, left: 40 },
      blocks,
    },
  };
}
