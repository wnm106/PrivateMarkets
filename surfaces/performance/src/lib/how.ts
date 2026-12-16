/**
 * How each figure is worked out, in words, with the records behind it. Shown when a person
 * right-clicks a figure with no attribute of its own. The numbers come from the groups the
 * platform pooled; nothing is recomputed here.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { Derivation, DerivationTable, BindTarget, CashFlow, TableCell } from '../components/common';
import type { Group, Metrics, Statement } from './data';
import { ATTR, loadLegs } from './data';
import { fmtBps, fmtDay, fmtRate, fmtUsd, fmtX } from './format';
import type { Ctx } from './view';
import { atNetEnd, fundLabel, latestStatement } from './view';

export type MetricKey = 'irr' | 'moic' | 'dpi' | 'rvpi' | 'paidIn' | 'distributed' | 'closing' | 'gain' | 'legs';
export type Basis = 'gross' | 'net';

/** One position's cash flows, or one account's statements, behind a figure. The cap only guards against a runaway list. */
const LISTED_FLOWS = 2000;
/** Positions or accounts listed under a pooled figure. The sources panel scrolls. */
const LISTED = 500;

export const METRIC_NAME: Record<Basis, Record<MetricKey, string>> = {
  gross: { irr: 'Gross IRR', moic: 'Gross MOIC', dpi: 'Gross DPI', rvpi: 'Gross RVPI', paidIn: 'Paid in', distributed: 'Distributed', closing: 'Value', gain: 'Gain', legs: 'Positions measured' },
  net: { irr: 'Net IRR', moic: 'TVPI', dpi: 'DPI', rvpi: 'RVPI', paidIn: 'Contributed', distributed: 'Distributed', closing: 'NAV', gain: 'Gain', legs: 'Capital accounts' },
};

export function fmtMetric(key: MetricKey, m: Metrics | null): string {
  if (!m || !m.legs) return '—';
  switch (key) {
    case 'irr': return fmtRate(m.irr);
    case 'moic': case 'dpi': case 'rvpi': return fmtX(m[key]);
    case 'legs': return String(m.legs);
    default: return fmtUsd(m[key]);
  }
}

function windowWords(ctx: Ctx): string {
  const w = ctx.window;
  return w.startDate ? `from ${fmtDay(w.startDate)} to ${fmtDay(w.endDate)}` : `from inception to ${fmtDay(w.endDate)}`;
}

function grossFormula(key: MetricKey, ctx: Ctx, legs: number): string {
  const w = ctx.window;
  const open = w.startDate ? ` Each position opens with its market value on ${fmtDay(w.startDate)}, counted as money put in that day.` : '';
  const base = `${legs} position${legs === 1 ? '' : 's'} pooled ${windowWords(ctx)}.${open} Cash flows are the investor amounts on each cash flow record (money out negative). Each position closes with its market value on ${fmtDay(w.endDate)}.`;
  switch (key) {
    case 'irr': return `XIRR of every pooled cash flow, the opening values and the closing values, by date. ${base}`;
    case 'moic': return `Money back (distributions plus closing value) over money put in (opening value plus money out). ${base}`;
    case 'dpi': return `Distributions over money put in. ${base}`;
    case 'rvpi': return `Closing value over money put in. ${base}`;
    case 'paidIn': return `Opening value plus every cash flow out. ${base}`;
    case 'distributed': return `Every cash flow back to the investor before the closing value. ${base}`;
    case 'closing': return `Market value of each position on ${fmtDay(w.endDate)}, added up.`;
    case 'gain': return `Distributions plus closing value, less money put in. ${base}`;
    default: return `Positions in this row with a cash flow or a deal tranche, ${windowWords(ctx)}.`;
  }
}

/**
 * The statement an account opens on when its history before it is not on file: the earliest
 * statement held carries an opening balance, and no statement sits on or before the window's start.
 */
export function openedOnFile(account: { statements: Statement[] } | undefined, w: Ctx['window']): Statement | null {
  if (!account) return null;
  const held = account.statements.filter((s) => s.periodEnd <= w.endDate).sort((a, b) => (a.periodEnd < b.periodEnd ? -1 : 1));
  const first = held[0];
  if (!first || !first.opening) return null;
  return !w.startDate || first.periodEnd > w.startDate ? first : null;
}

function netFormula(key: MetricKey, ctx: Ctx, legs: number, group?: Group): string {
  const w = ctx.window;
  const open = w.startDate ? ` Each account opens with its closing balance on the last statement on or before ${fmtDay(w.startDate)}.` : '';
  const opened = (group?.accountIds ?? []).map((id) => openedOnFile(ctx.account.get(id), w)).filter((s): s is Statement => Boolean(s));
  const firstDate = opened.length ? opened.map((s) => s.periodEnd).sort()[0] : null;
  const history = opened.length
    ? ` ${opened.length === legs ? (legs === 1 ? 'This account\'s' : 'These accounts\'') : `${opened.length} of these accounts'`} earliest statement on file (${fmtDay(firstDate)}) opens with a balance, and the statements before it are not on file. ${opened.length === 1 ? 'It opens' : 'Each opens'} with that opening balance at the start of the statement's quarter, counted as money put in that day, so ${opened.length === 1 ? 'its' : 'their'} figures run from the first statement on file, not from inception. Contributed to date on the statement is shown with it but not used: when the earlier contributions were made is not on file.`
    : '';
  const base = `${legs} capital account${legs === 1 ? '' : 's'} pooled ${windowWords(ctx)}. Each quarterly statement's contributions and distributions are dated at its period end; the NAV is the closing balance on the last statement on or before ${fmtDay(w.endDate)}.${open}${history}`;
  switch (key) {
    case 'irr': return `XIRR of the pooled contributions (money in), distributions and closing NAV (money back), by date. ${base}`;
    case 'moic': return `Total value to paid in: distributions plus NAV, over contributions. ${base}`;
    case 'dpi': return `Distributions over contributions. ${base}`;
    case 'rvpi': return `NAV over contributions. ${base}`;
    case 'paidIn': return `Contributions on the statements in the window, plus any opening balance. ${base}`;
    case 'distributed': return `Distributions on the statements in the window. ${base}`;
    case 'closing': return `Closing balance on each account's last statement, added up. ${base}`;
    case 'gain': return `Distributions plus NAV, less contributions. ${base}`;
    default: return `Capital accounts in this row, ${windowWords(ctx)}.`;
  }
}

const onPosition = (id: string, name: string, code: string, label: string): BindTarget => ({ entityId: id, entityName: name, domainCode: 'POSITION', code, name: label });
const onFlow = (id: string, name: string): BindTarget => ({ entityId: id, entityName: name, domainCode: 'CASH_FLOW', code: ATTR.flowAmount, name: 'Investor amount' });
export const onStatement = (s: Statement, code: string, label: string): BindTarget | undefined => (s.recordId ? { entityId: s.recordId, entityName: s.recordName, domainCode: 'CAPITAL_ACCOUNT', code, name: label } : undefined);

function markOn(ctx: Ctx, positionId: string, date: string | null): number | null {
  if (!date) return null;
  return ctx.position.get(positionId)?.marks.find((m) => m.date === date)?.value ?? null;
}

/** The records behind a gross figure. One position lists its own cash flows and marks; a pool lists its positions. */
function grossRows(ctx: Ctx, group: Group): Pick<Derivation, 'rows' | 'more'> {
  const w = ctx.window;
  if (group.positionIds.length === 1) {
    const p = ctx.position.get(group.positionIds[0]);
    if (!p) return {};
    const rows: NonNullable<Derivation['rows']> = [];
    const open = markOn(ctx, p.id, w.startDate);
    if (w.startDate && open) rows.push({ label: 'Opening market value', sub: fmtDay(w.startDate), value: fmtUsd(open), bind: onPosition(p.id, p.name, ATTR.marketValue, 'Market value') });
    const flows = p.flows.filter((f) => f.date <= w.endDate && (!w.startDate || f.date > w.startDate));
    for (const f of flows.slice(0, LISTED_FLOWS)) rows.push({ label: f.type || 'Cash flow', sub: fmtDay(f.date), value: fmtUsd(f.amount), bind: onFlow(f.id, `${p.name} · ${f.type || 'cash flow'}`) });
    const close = markOn(ctx, p.id, w.endDate);
    rows.push({ label: 'Closing market value', sub: fmtDay(w.endDate), value: close != null ? fmtUsd(close) : 'none recorded', bind: close != null ? onPosition(p.id, p.name, ATTR.marketValue, 'Market value') : undefined });
    return { rows, more: flows.length > LISTED_FLOWS ? flows.length - LISTED_FLOWS : undefined };
  }
  return {};
}

/** What a multiple is made of, for one row or a pool: in, back, and left. */
interface Parts { paidIn: number; distributed: number; closing: number }

/** The column each figure adds beside its three parts; the parts' own figures need none. */
const RATIO: Partial<Record<MetricKey, { label: Record<Basis, string>; of: (t: Parts) => number | null; words: Record<Basis, string>; usd?: boolean }>> = {
  moic: { label: { gross: 'MOIC', net: 'TVPI' }, of: (t) => (t.paidIn ? (t.distributed + t.closing) / t.paidIn : null), words: { gross: '(Distributed plus value) over in.', net: '(Distributed plus NAV) over contributed.' } },
  dpi: { label: { gross: 'DPI', net: 'DPI' }, of: (t) => (t.paidIn ? t.distributed / t.paidIn : null), words: { gross: 'Distributed over in.', net: 'Distributed over contributed.' } },
  rvpi: { label: { gross: 'RVPI', net: 'RVPI' }, of: (t) => (t.paidIn ? t.closing / t.paidIn : null), words: { gross: 'Value over in.', net: 'NAV over contributed.' } },
  gain: { label: { gross: 'Gain', net: 'Gain' }, of: (t) => t.distributed + t.closing - t.paidIn, words: { gross: 'Distributed plus value, less in.', net: 'Distributed plus NAV, less contributed.' }, usd: true },
};

const PART_KEYS: Array<keyof Parts> = ['paidIn', 'distributed', 'closing'];
const PART_LABEL: Record<Basis, Record<keyof Parts, string>> = {
  gross: { paidIn: 'In', distributed: 'Distributed', closing: 'Value' },
  net: { paidIn: 'Contributed', distributed: 'Distributed', closing: 'NAV' },
};

/** One security (or capital account) under its deal (or vehicle): its parts and how each is worked out. */
interface Member {
  label: string;
  sub?: string;
  entityId?: string;
  domainCode?: string;
  parts: Parts;
  /** How the member's own figure is worked out, read from its own pooled group. */
  how: (key: MetricKey) => Derivation;
  /** The attribute its closing value is read from, when one record holds it. */
  closingBind?: BindTarget;
}

interface Cluster { label: string; entityId?: string; domainCode?: string; members: Member[] }

const add = (members: Array<{ parts: Parts }>): Parts => members.reduce((t, m) => ({ paidIn: t.paidIn + m.parts.paidIn, distributed: t.distributed + m.parts.distributed, closing: t.closing + m.parts.closing }), { paidIn: 0, distributed: 0, closing: 0 });
const byIn = (a: { parts: Parts; label: string }, b: { parts: Parts; label: string }) => b.parts.paidIn - a.parts.paidIn || a.label.localeCompare(b.label);

/**
 * The parts of a pooled figure side by side: what went in, what came back and what is left, deal by
 * deal with each security under its deal, and a total that ties to the figure.
 */
function partsTable(opts: { title: string; basis: Basis; key: MetricKey; heading: string; clusters: Cluster[]; total: Metrics; totalHow: (key: MetricKey) => Derivation }): DerivationTable {
  const { basis, key, title } = opts;
  const ratio = RATIO[key];
  const labels = PART_LABEL[basis];
  const ratioCell = (t: Parts, name: string, shown?: number | null): TableCell => {
    const v = shown !== undefined ? shown : ratio!.of(t);
    const value = ratio!.usd ? fmtUsd(v) : fmtX(v);
    return {
      value,
      amount: v,
      how: () => ({
        title: `${name} · ${ratio!.label[basis]}`,
        value,
        formula: ratio!.words[basis],
        rows: PART_KEYS.map((k) => ({ label: labels[k], value: fmtUsd(t[k]) })),
      }),
    };
  };
  const rows: DerivationTable['rows'] = [];
  const clusters = opts.clusters.map((c) => ({ ...c, parts: add(c.members), members: [...c.members].sort(byIn) })).sort(byIn);
  for (const c of clusters) {
    rows.push({
      label: c.label,
      entityId: c.entityId,
      domainCode: c.domainCode,
      cells: [
        ...PART_KEYS.map((k): TableCell => ({
          value: fmtUsd(c.parts[k]),
          amount: c.parts[k],
          how: () => ({
            title: `${c.label} · ${labels[k]}`,
            value: fmtUsd(c.parts[k]),
            formula: `${labels[k]} of each ${basis === 'gross' ? 'security' : 'capital account'} below, added up, ${title}.`,
            rows: c.members.map((m) => ({ label: m.label, sub: m.sub, value: fmtUsd(m.parts[k]), how: () => m.how(k) })),
          }),
        })),
        ...(ratio ? [ratioCell(c.parts, c.label)] : []),
      ],
    });
    for (const m of c.members) {
      rows.push({
        label: m.label,
        sub: m.sub,
        level: 1,
        entityId: m.entityId,
        domainCode: m.domainCode,
        cells: [
          ...PART_KEYS.map((k): TableCell => (k === 'closing' && m.closingBind
            ? { value: fmtUsd(m.parts[k]), amount: m.parts[k], bind: m.closingBind }
            : { value: fmtUsd(m.parts[k]), amount: m.parts[k], how: () => m.how(k) })),
          ...(ratio ? [{ ...ratioCell(m.parts, m.label), how: () => m.how(key) }] : []),
        ],
      });
    }
  }
  const t = opts.total;
  rows.push({
    label: 'Total',
    total: true,
    cells: [
      ...PART_KEYS.map((k): TableCell => ({ value: fmtUsd(t[k]), amount: t[k], how: () => opts.totalHow(k) })),
      ...(ratio ? [ratioCell(t, 'Total', key === 'gain' ? t.gain : t[key as 'moic' | 'dpi' | 'rvpi'])] : []),
    ],
  });
  return { label: opts.heading, columns: [...PART_KEYS.map((k) => labels[k]), ...(ratio ? [ratio.label[basis]] : [])], rows };
}

/** A security's name under its deal: the deal's name taken off the front. */
function underDeal(name: string, deal: string | undefined): string {
  if (!deal || !name.startsWith(deal)) return name;
  return name.slice(deal.length).replace(/^[\s:·–-]+/, '') || name;
}

/** A pooled gross figure as a table: each deal, each security (one fund's position) under it, and the total. */
function grossTable(ctx: Ctx, group: Group, key: MetricKey): DerivationTable | undefined {
  const w = ctx.window;
  const clusters = new Map<string, Cluster>();
  for (const id of group.positionIds) {
    const p = ctx.position.get(id);
    const own = ctx.group('POSITION', id);
    const m = own?.gross;
    if (!p || !own || !m || !m.legs) continue;
    const deal = p.dealId ? ctx.deal.get(p.dealId) : undefined;
    const tranche = p.trancheId ? ctx.tranche.get(p.trancheId) : undefined;
    const cKey = deal?.id ?? '';
    if (!clusters.has(cKey)) clusters.set(cKey, { label: deal?.name ?? 'Positions on no deal', entityId: deal?.id, domainCode: deal ? 'DEAL' : undefined, members: [] });
    const security = underDeal(tranche?.name ?? p.name.split(': ')[0] ?? p.name, deal?.name);
    const close = markOn(ctx, p.id, w.endDate);
    clusters.get(cKey)!.members.push({
      label: security,
      sub: ctx.fund.get(p.fundId)?.name ?? fundLabel(ctx, p.fundId),
      entityId: p.id,
      domainCode: 'POSITION',
      parts: { paidIn: m.paidIn, distributed: m.distributed, closing: m.closing },
      how: (k) => metricHow(ctx, own, 'gross', k),
      closingBind: close != null ? onPosition(p.id, p.name, ATTR.marketValue, 'Market value') : undefined,
    });
  }
  if (!clusters.size || !group.gross) return undefined;
  return partsTable({
    title: windowWords(ctx),
    basis: 'gross',
    key,
    heading: 'Deal / security',
    clusters: [...clusters.values()],
    total: group.gross,
    totalHow: (k) => metricHow(ctx, group, 'gross', k),
  });
}

/** The records behind a net figure: one account's statements, or each account's latest balance. */
function netRows(ctx: Ctx, group: Group, key: MetricKey): Pick<Derivation, 'rows' | 'more'> {
  const w = ctx.window;
  if (group.accountIds.length === 1) {
    const a = ctx.account.get(group.accountIds[0]);
    if (!a) return {};
    const inside = a.statements.filter((s) => s.periodEnd <= w.endDate && (!w.startDate || s.periodEnd > w.startDate));
    const rows: NonNullable<Derivation['rows']> = [];
    const first = key === 'closing' ? null : openedOnFile(a, w);
    if (first) {
      rows.push({ label: first.recordName, sub: 'Opening balance (earlier statements not on file)', value: fmtUsd(first.opening), bind: onStatement(first, ATTR.opening, 'Opening balance') });
      if (first.contributedItd != null) rows.push({ label: first.recordName, sub: 'Contributed to date, for reference (not used)', value: fmtUsd(first.contributedItd), bind: onStatement(first, ATTR.contributedItd, 'Contributed to date') });
    }
    for (const s of inside.slice(-LISTED_FLOWS)) {
      if (key === 'closing') continue;
      rows.push({ label: s.recordName, sub: 'Contributions', value: fmtUsd(s.contributions), bind: onStatement(s, ATTR.contributions, 'Contributions') });
      if (s.distributions) rows.push({ label: s.recordName, sub: 'Distributions', value: fmtUsd(s.distributions), bind: onStatement(s, ATTR.distributions, 'Distributions') });
    }
    const last = latestStatement(a, w.endDate);
    if (last) rows.push({ label: last.recordName, sub: 'Closing balance (NAV)', value: fmtUsd(last.closing), bind: onStatement(last, ATTR.closing, 'Closing balance') });
    return { rows, more: inside.length > LISTED_FLOWS ? inside.length - LISTED_FLOWS : undefined };
  }
  return {};
}

/** A pooled net figure as a table: each vehicle, each investor's capital account under it, and the total. */
function netTable(ctx: Ctx, group: Group, key: MetricKey): DerivationTable | undefined {
  const w = ctx.window;
  const clusters = new Map<string, Cluster>();
  for (const id of group.accountIds) {
    const a = ctx.account.get(id);
    const own = ctx.group('INVESTOR_FUND', id);
    const m = own?.net;
    if (!a || !own || !m || !m.legs) continue;
    if (!clusters.has(a.fundId)) clusters.set(a.fundId, { label: fundLabel(ctx, a.fundId, 'Fund'), entityId: a.fundId, domainCode: 'FUND', members: [] });
    const last = latestStatement(a, w.endDate);
    clusters.get(a.fundId)!.members.push({
      label: ctx.investor.get(a.investorId)?.name || 'Investor',
      sub: last ? `NAV at ${fmtDay(last.periodEnd)}` : 'No statement',
      parts: { paidIn: m.paidIn, distributed: m.distributed, closing: m.closing },
      how: (k) => metricHow(ctx, own, 'net', k),
      closingBind: last ? onStatement(last, ATTR.closing, 'Closing balance') : undefined,
    });
  }
  if (!clusters.size || !group.net) return undefined;
  return partsTable({
    title: windowWords(ctx),
    basis: 'net',
    key,
    heading: 'Vehicle / investor',
    clusters: [...clusters.values()],
    total: group.net,
    totalHow: (k) => metricHow(ctx, group, 'net', k),
  });
}

/** A flow type code as words: PIK_INTEREST reads "Pik interest". */
const words = (code: string) => code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()).replace(/\b(pik|oid)\b/gi, (w) => w.toUpperCase());

/** The cash flows behind a group's IRR: its members' legs as the platform solved them, each tied to its record. */
async function irrFlows(host: SurfaceHost, ctx: Ctx, group: Group, basis: Basis): Promise<CashFlow[]> {
  const ids = basis === 'gross' ? group.positionIds : group.accountIds;
  const funds = ids.map((id) => (basis === 'gross' ? ctx.position.get(id)?.fundId : ctx.account.get(id)?.fundId)).filter((id): id is string => Boolean(id));
  const legs = await loadLegs(host, ctx.book, ctx.window, [...new Set(funds)], ids);
  const side = basis === 'gross' ? 'GROSS' : 'NET';
  const asOfDate = ctx.window.endDate;
  const types = new Map(basis === 'gross' ? group.positionIds.flatMap((id) => (ctx.position.get(id)?.flows ?? []).map((f) => [f.id, f.type] as const)) : []);
  return legs.filter((leg) => leg.basis === side).flatMap((leg): CashFlow[] => {
    if (basis === 'gross') {
      const name = ctx.position.get(leg.id)?.name || 'Position';
      return leg.flows.map((f) => {
        const base = { date: f.date, amount: f.amount, sub: name };
        if (f.kind !== 'FLOW') {
          const label = f.kind === 'OPENING' ? 'Opening market value' : 'Closing market value';
          // A market value is the position's, read on the window's own date.
          return { ...base, label, bind: { ...onPosition(leg.id, name, ATTR.marketValue, 'Market value'), asOfDate: f.date } };
        }
        const label = words((f.recordId && types.get(f.recordId)) || 'Cash flow');
        if (!f.recordId) return { ...base, label };
        const record = `${name} · ${label}`;
        return {
          ...base,
          label,
          bind: { ...onFlow(f.recordId, record), asOfDate },
          dateBind: { entityId: f.recordId, entityName: record, domainCode: 'CASH_FLOW', code: ATTR.flowDate, name: 'Cash flow date', asOfDate },
        };
      });
    }
    const statements = new Map((ctx.account.get(leg.id)?.statements ?? []).map((s) => [s.recordId, s]));
    return leg.flows.map((f) => {
      const s = f.recordId ? statements.get(f.recordId) : undefined;
      // An opening dated before its own statement is that statement's opening balance: the earlier history is not on file.
      const own = f.kind === 'OPENING' && s && s.periodEnd > f.date;
      const [label, code] = own ? ['Opening balance (earlier statements not on file)', ATTR.opening]
        : f.kind === 'OPENING' ? ['Opening NAV', ATTR.closing]
        : f.kind === 'CLOSING' ? ['Closing NAV', ATTR.closing]
          : f.amount < 0 ? ['Contributions', ATTR.contributions] : ['Distributions', ATTR.distributions];
      const bind = s ? onStatement(s, code, label) : undefined;
      const dateBind = s ? onStatement(s, ATTR.periodEnd, 'Period end') : undefined;
      return { date: f.date, amount: f.amount, label, sub: s?.recordName, bind: bind && { ...bind, asOfDate }, dateBind: dateBind && { ...dateBind, asOfDate } };
    });
  });
}

export function metricHow(ctx: Ctx, group: Group, basis: Basis, key: MetricKey): Derivation {
  const m = basis === 'gross' ? group.gross : group.net;
  const legs = m?.legs ?? 0;
  return {
    title: `${group.label} · ${METRIC_NAME[basis][key]}`,
    value: fmtMetric(key, m),
    formula: basis === 'gross' ? grossFormula(key, ctx, legs) : netFormula(key, ctx, legs, group),
    // A rate is shown with every cash flow it is solved from; the other figures with their records.
    ...(key === 'irr' ? { load: (host: SurfaceHost) => irrFlows(host, ctx, group, basis) } : partsOf(ctx, group, basis, key)),
  };
}

/**
 * A figure's records. One position or account lists its own flows or statements. A pool sets its
 * parts side by side, by deal or vehicle, with a total; a multiple also lists every dated cash
 * flow, so the figure can be redone in Excel.
 */
function partsOf(ctx: Ctx, group: Group, basis: Basis, key: MetricKey): Partial<Derivation> {
  const single = basis === 'gross' ? group.positionIds.length === 1 : group.accountIds.length === 1;
  const flows = key === 'moic' ? { load: (host: SurfaceHost) => irrFlows(host, ctx, group, basis), solve: 'MOIC' as const } : {};
  if (single) return { ...(basis === 'gross' ? grossRows(ctx, group) : netRows(ctx, group, key)), ...flows };
  const table = basis === 'gross' ? grossTable(ctx, group, key) : netTable(ctx, group, key);
  return { table, ...flows };
}

export function spreadHow(ctx: Ctx, group: Group, value: number | null): Derivation {
  const matched = atNetEnd(ctx, group);
  const grossRow = matched
    ? { label: `Gross IRR to ${fmtDay(group.netEndDate)}`, value: fmtRate(group.grossAtNetEnd?.irr), how: () => metricHow(matched.ctx, matched.group, 'gross', 'irr') }
    : { label: 'Gross IRR', value: fmtRate(group.gross?.irr), how: () => metricHow(ctx, group, 'gross', 'irr') };
  const dates = matched
    ? ` Net runs to the last LP statement, ${fmtDay(group.netEndDate)}, so gross is measured over the same dates: each position closes with its market value on ${fmtDay(group.netEndDate)}. Gross to ${fmtDay(ctx.window.endDate)} is shown for reference and is not used here.`
    : '';
  return {
    title: `${group.label} · Gross to net`,
    value: fmtBps(value),
    formula: `Net IRR (capital accounts) less gross IRR (positions) over the same dates, ${windowWords(matched ? matched.ctx : ctx)}. Negative is the drag of fees, expenses, carry and cash held between the assets and the investors.${dates}`,
    rows: [
      grossRow,
      { label: 'Net IRR', value: fmtRate(group.net?.irr), how: () => metricHow(ctx, group, 'net', 'irr') },
      ...(matched ? [{ label: `Gross IRR to ${fmtDay(ctx.window.endDate)}`, value: fmtRate(group.gross?.irr), how: () => metricHow(ctx, group, 'gross', 'irr') }] : []),
    ],
  };
}

export function countHow(title: string, formula: string, value: string, rows?: Derivation['rows']): Derivation {
  return { title, value, formula, rows };
}
