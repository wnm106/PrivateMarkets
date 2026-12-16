/**
 * Firm-wide performance: returns pooled across any set of positions or capital
 * accounts, over any window. The Performance surface and the assistant read it
 * through the `performanceBook` query; nothing else works these figures out.
 *
 * Gross (asset level) follows golden_master.performance_formula exactly, so a
 * pool of one deal's positions equals DEAL_IRR_ITD / DEAL_MOIC_ITD:
 *   - With a start date, each position opens with its MARKET_VALUE on that day,
 *     counted as money put in on that day. Inception to date has no opening.
 *   - Cash flows (CASHFLOW_INVESTOR_AMOUNT, signed from the investor's side:
 *     money out negative) dated after the start, through the end, are kept.
 *   - Each position closes with its MARKET_VALUE on the end date, counted as
 *     money back.
 *   - MOIC is money back over money put in. IRR is the XIRR of the pooled flows.
 *
 * Net (LP level) pools capital accounts: each quarterly statement's
 * contributions (money in) and distributions (money back) are dated at its
 * period end, and the latest statement's closing balance is the value. A
 * window opens with the closing balance of the last statement on or before
 * the start. When the earliest statement on file carries an opening balance
 * (the account's history before it is not on file), the account opens with
 * that balance at the start of that statement's quarter, counted as money put
 * in that day, so its figures run from the first statement on file rather than
 * reading the whole NAV as profit on one quarter's contributions.
 *
 * Amounts are dollars. Rates and multiples are decimals (0.12 is 12 percent).
 */
import { xirr } from './calc-engine';

export interface Flow {
  date: string;
  amount: number;
  /** The cash flow or capital account statement the amount is read from. */
  recordId?: string;
}

/** One position or capital account inside a window. */
export interface Leg {
  /** Value counted as money put in on its date (a window's opening value). */
  open?: { date: string; value: number; recordId?: string } | null;
  /** Value counted as money back on its date (the closing value). */
  close?: { date: string; value: number; recordId?: string } | null;
  /** Signed flows already inside the window. */
  flows: Flow[];
}

export interface Metrics {
  irr: number | null;
  /** Money back over money put in. For capital accounts this is TVPI. */
  moic: number | null;
  /** Distributions over money put in. */
  dpi: number | null;
  /** Closing value over money put in. */
  rvpi: number | null;
  /** Opening value plus money out. */
  paidIn: number;
  /** Money back before the closing value. */
  distributed: number;
  opening: number;
  closing: number;
  /** Distributions plus closing value less money put in. */
  gain: number;
  legs: number;
  /**
   * Legs left out because nothing was put in during the window: a value with no opening value
   * and no money out (cash flows with no investor amount, say). Counting such a value as money
   * back would show it all as profit.
   */
  excluded: number;
}

export interface Window {
  key: string;
  label: string;
  /** Null for inception to date. */
  start: string | null;
  end: string;
}

export const EMPTY_METRICS: Metrics = { irr: null, moic: null, dpi: null, rvpi: null, paidIn: 0, distributed: 0, opening: 0, closing: 0, gain: 0, legs: 0, excluded: 0 };

const ratio = (top: number, bottom: number) => (bottom > 0 ? top / bottom : null);

/** Whether anything was put into the leg during the window: an opening value or money out. */
export function hasCost(leg: Leg): boolean {
  return Boolean(leg.open && leg.open.value > 0) || leg.flows.some((flow) => flow.amount < 0);
}

/** One dated amount a return is solved from, signed from the investor's side: money in negative. */
export interface SolvedFlow {
  date: string;
  amount: number;
  kind: 'OPENING' | 'FLOW' | 'CLOSING';
  /** The record the amount is read from. Null for a position's market value, which the position holds. */
  recordId: string | null;
}

/**
 * The dated amounts one leg puts into a return: its opening value, its flows and its closing
 * value. Empty for a leg with nothing put in, which is not measured. `pool` solves exactly
 * these, so the cash flows shown to a person are the ones behind the figure.
 */
export function legFlows(leg: Leg): SolvedFlow[] {
  if (!hasCost(leg)) return [];
  const out: SolvedFlow[] = [];
  if (leg.open && leg.open.value) out.push({ date: leg.open.date, amount: -leg.open.value, kind: 'OPENING', recordId: leg.open.recordId ?? null });
  for (const flow of leg.flows) if (flow.amount) out.push({ date: flow.date, amount: flow.amount, kind: 'FLOW', recordId: flow.recordId ?? null });
  if (leg.close && leg.close.value) out.push({ date: leg.close.date, amount: leg.close.value, kind: 'CLOSING', recordId: leg.close.recordId ?? null });
  return out;
}

/**
 * Pool legs into one return. A leg that adds nothing (no opening, flows or closing) is not
 * counted. A leg with a value but nothing put in is left out and counted in `excluded`.
 */
export function pool(legs: Leg[]): Metrics {
  const dates: string[] = [];
  const amounts: number[] = [];
  let paidIn = 0;
  let distributed = 0;
  let opening = 0;
  let closing = 0;
  let counted = 0;
  let excluded = 0;
  for (const leg of legs) {
    if (!hasCost(leg)) {
      if (leg.flows.length || (leg.close && leg.close.value)) excluded += 1;
      continue;
    }
    const solved = legFlows(leg);
    for (const flow of solved) {
      dates.push(flow.date);
      amounts.push(flow.amount);
      if (flow.kind === 'CLOSING') closing += flow.amount;
      else if (flow.kind === 'OPENING') {
        paidIn -= flow.amount;
        opening -= flow.amount;
      } else if (flow.amount < 0) paidIn -= flow.amount;
      else distributed += flow.amount;
    }
    if (solved.length) counted += 1;
  }
  if (!counted) return { ...EMPTY_METRICS, excluded };
  const order = dates.map((date, index) => index).sort((a, b) => (dates[a] < dates[b] ? -1 : dates[a] > dates[b] ? 1 : a - b));
  return {
    irr: xirr(order.map((i) => dates[i]), order.map((i) => amounts[i])),
    moic: ratio(distributed + closing, paidIn),
    dpi: ratio(distributed, paidIn),
    rvpi: ratio(closing, paidIn),
    paidIn,
    distributed,
    opening,
    closing,
    gain: distributed + closing - paidIn,
    legs: counted,
    excluded,
  };
}

/** Flows inside a window: after the start (the start day carries the opening value), through the end. */
export function inWindow(flows: Flow[], window: Pick<Window, 'start' | 'end'>): Flow[] {
  return flows.filter((flow) => flow.date <= window.end && (window.start == null || flow.date > window.start));
}

/** A position as a leg: opening and closing MARKET_VALUE, and its cash flows, as the formula reads them. */
export function positionLeg(flows: Flow[], window: Pick<Window, 'start' | 'end'>, open: number | null, close: number | null): Leg {
  return {
    open: window.start != null && open ? { date: window.start, value: open } : null,
    close: close ? { date: window.end, value: close } : null,
    flows: inWindow(flows, window),
  };
}

/** One quarterly capital account statement for one investor in one fund. */
export interface Statement {
  /** The capital account record for this period. */
  recordId?: string;
  periodEnd: string;
  contributions: number;
  distributions: number;
  closing: number;
  /** The balance the statement opens with. On the earliest statement on file it stands in for the history before it. */
  opening?: number | null;
  commitment?: number | null;
  contributedItd?: number | null;
  distributedItd?: number | null;
  unfunded?: number | null;
}

/** An investor's statements in one fund as a leg for the window. */
export function accountLeg(statements: Statement[], window: Pick<Window, 'start' | 'end'>): Leg {
  const sorted = [...statements].filter((s) => s.periodEnd <= window.end).sort((a, b) => (a.periodEnd < b.periodEnd ? -1 : 1));
  const before = window.start == null ? null : [...sorted].reverse().find((s) => s.periodEnd <= window.start!) ?? null;
  const inside = sorted.filter((s) => window.start == null || s.periodEnd > window.start);
  // No statement inside the window: the account had no activity to measure in it.
  if (!inside.length) return { flows: [] };
  const last = inside[inside.length - 1];
  // The earliest statement on file opens with a balance: what came before it is not on file, so the account opens there.
  const first = sorted[0];
  const unopened = !before && first === inside[0] && first.opening ? { date: [quarterBefore(first.periodEnd), window.start ?? ''].sort()[1], value: first.opening, recordId: first.recordId } : null;
  const flows: Flow[] = [];
  for (const s of inside) {
    if (s.contributions) flows.push({ date: s.periodEnd, amount: -Math.abs(s.contributions), recordId: s.recordId });
    if (s.distributions) flows.push({ date: s.periodEnd, amount: Math.abs(s.distributions), recordId: s.recordId });
  }
  return {
    open: before && before.closing ? { date: before.periodEnd, value: before.closing, recordId: before.recordId } : unopened,
    close: last.closing ? { date: last.periodEnd, value: last.closing, recordId: last.recordId } : null,
    flows,
  };
}

/** The last day of the quarter before the one a statement's period end falls in: the day its opening balance is read. */
export function quarterBefore(periodEnd: string): string {
  const [y, m] = periodEnd.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, Math.floor((m - 1) / 3) * 3, 0)).toISOString().slice(0, 10);
}

/** The last statement date inside the window across the accounts: the day their net runs to. */
export function netEndDate(accounts: Array<Pick<BookAccount, 'statements'>>, window: Pick<Window, 'start' | 'end'>): string | null {
  let last: string | null = null;
  for (const a of accounts) for (const s of a.statements) {
    if (s.periodEnd <= window.end && (window.start == null || s.periodEnd > window.start) && (!last || s.periodEnd > last)) last = s.periodEnd;
  }
  return last;
}

/** The last day of the prior period, as golden_master.performance_window_start reads it. */
export function windowStart(token: string, end: string): string | null {
  const [y, m, d] = end.slice(0, 10).split('-').map(Number);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  switch (token.toUpperCase()) {
    case 'YTD': return iso(new Date(Date.UTC(y, 0, 0)));
    case 'QTD': return iso(new Date(Date.UTC(y, Math.floor((m - 1) / 3) * 3, 0)));
    case 'MTD': return iso(new Date(Date.UTC(y, m - 1, 0)));
    case 'LTM': return iso(new Date(Date.UTC(y - 1, m - 1, d)));
    default: return null;
  }
}

/** The standard windows ending on the end date. */
export function standardWindows(end: string): Window[] {
  return [
    { key: 'ITD', label: 'Inception to date', start: null, end },
    { key: 'LTM', label: 'Last 12 months', start: windowStart('LTM', end), end },
    { key: 'YTD', label: 'Year to date', start: windowStart('YTD', end), end },
    { key: 'QTD', label: 'Quarter to date', start: windowStart('QTD', end), end },
  ];
}

// ---------- the book ----------

export interface BookPosition {
  id: string;
  fundId: string;
  dealId: string | null;
  /** The deal tranche the position holds, when it is on one. */
  trancheId?: string | null;
  sector: string | null;
  flows: Flow[];
  /** MARKET_VALUE by date. */
  values: Record<string, number | null>;
}

export interface BookAccount {
  id: string;
  investorId: string;
  fundId: string;
  statements: Statement[];
}

export interface BookFilter {
  includeFundIds?: string[] | null;
  excludeFundIds?: string[] | null;
  includeDealIds?: string[] | null;
  excludeDealIds?: string[] | null;
  includeSectors?: string[] | null;
  excludeSectors?: string[] | null;
}

export type Dimension = 'TOTAL' | 'FAMILY' | 'FUND' | 'DEAL' | 'DEAL_FUND' | 'TRANCHE' | 'TRANCHE_FUND' | 'SECTOR' | 'SECTOR_DEAL' | 'SECTOR_TRANCHE' | 'POSITION' | 'INVESTOR' | 'INVESTOR_FUND';

export interface Group {
  dimension: Dimension;
  key: string;
  /** The record the row is about, when it is one. */
  entityId: string | null;
  parentKey: string | null;
  gross: Metrics | null;
  net: Metrics | null;
  /**
   * The last capital account statement date the group's net runs to, when it is before the
   * window's end. Null when net runs to the window's end, or there is no net.
   */
  netEndDate?: string | null;
  /**
   * Gross over the same dates as net: the window's start to netEndDate. Gross to net compares
   * net with this, so fees, expenses and carry are not mixed up with months net has not reached.
   * Null when netEndDate is null, or a position's value on that day was not read.
   */
  grossAtNetEnd?: Metrics | null;
  positionIds: string[];
  accountIds: string[];
}

/** The cash flows one position or account puts into a window's returns. A group's return solves its members' legs together. */
export interface SolvedLeg {
  basis: 'GROSS' | 'NET';
  /** The position's id, or the account's. */
  id: string;
  flows: SolvedFlow[];
}

export const NO_SECTOR = 'Unclassified';

const listed = (values?: string[] | null) => (values && values.length ? new Set(values) : null);

/** Whether a deal or sector filter is set. Capital accounts are not held by deal or sector, so net figures are left out then. */
export function filtersPositionsOnly(filter: BookFilter | null | undefined): boolean {
  return Boolean(filter?.includeDealIds?.length || filter?.excludeDealIds?.length || filter?.includeSectors?.length || filter?.excludeSectors?.length);
}

export function keepPosition(p: BookPosition, filter: BookFilter | null | undefined): boolean {
  if (!filter) return true;
  const inF = listed(filter.includeFundIds);
  const outF = listed(filter.excludeFundIds);
  const inD = listed(filter.includeDealIds);
  const outD = listed(filter.excludeDealIds);
  const inS = listed(filter.includeSectors);
  const outS = listed(filter.excludeSectors);
  const sector = p.sector || NO_SECTOR;
  if (inF && !inF.has(p.fundId)) return false;
  if (outF?.has(p.fundId)) return false;
  if (inD && !(p.dealId && inD.has(p.dealId))) return false;
  if (outD && p.dealId && outD.has(p.dealId)) return false;
  if (inS && !inS.has(sector)) return false;
  if (outS?.has(sector)) return false;
  return true;
}

export function keepAccount(a: BookAccount, filter: BookFilter | null | undefined): boolean {
  if (filtersPositionsOnly(filter)) return false;
  const inF = listed(filter?.includeFundIds);
  const outF = listed(filter?.excludeFundIds);
  if (inF && !inF.has(a.fundId)) return false;
  if (outF?.has(a.fundId)) return false;
  return true;
}

function legOf(p: BookPosition, window: Window): Leg {
  return positionLeg(p.flows, window, window.start ? p.values[window.start] ?? null : null, p.values[window.end] ?? null);
}

/**
 * Every grouping of the book for one window: the total, fund families and their
 * vehicles, deals and each deal's funds, deal tranches and each tranche's funds, sectors with their deals and
 * tranches, positions, investors and each
 * investor's funds. Each group pools its own legs; nothing is averaged.
 */
export function groupBook(input: {
  positions: BookPosition[];
  accounts: BookAccount[];
  /** Vehicle id to family id. A fund with no parent is its own family. */
  familyOf: (fundId: string) => string;
  window: Window;
  filter?: BookFilter | null;
}): { total: Group; groups: Group[]; legs: SolvedLeg[] } {
  const { window, familyOf } = input;
  const positions = input.positions.filter((p) => keepPosition(p, input.filter));
  const accounts = input.accounts.filter((a) => keepAccount(a, input.filter));
  const legs = new Map(positions.map((p) => [p.id, legOf(p, window)]));
  const accountLegs = new Map(accounts.map((a) => [a.id, accountLeg(a.statements, window)]));

  const buckets = new Map<string, { dimension: Dimension; key: string; entityId: string | null; parentKey: string | null; positionIds: string[]; accountIds: string[] }>();
  const add = (dimension: Dimension, key: string, entityId: string | null, parentKey: string | null, position?: string, account?: string) => {
    const id = `${dimension}|${key}`;
    let bucket = buckets.get(id);
    if (!bucket) { bucket = { dimension, key, entityId, parentKey, positionIds: [], accountIds: [] }; buckets.set(id, bucket); }
    if (position) bucket.positionIds.push(position);
    if (account) bucket.accountIds.push(account);
  };

  for (const p of positions) {
    const family = familyOf(p.fundId);
    add('FAMILY', family, family, null, p.id);
    add('FUND', p.fundId, p.fundId, `FAMILY|${family}`, p.id);
    if (p.dealId) {
      add('DEAL', p.dealId, p.dealId, null, p.id);
      add('DEAL_FUND', `${p.dealId}|${p.fundId}`, p.fundId, `DEAL|${p.dealId}`, p.id);
      if (p.trancheId) {
        // A tranche pools every fund that holds it; each fund's share of it is a child.
        add('TRANCHE', p.trancheId, p.trancheId, `DEAL|${p.dealId}`, p.id);
        add('TRANCHE_FUND', `${p.trancheId}|${p.fundId}`, p.fundId, `TRANCHE|${p.trancheId}`, p.id);
      }
    }
    const sector = p.sector || NO_SECTOR;
    add('SECTOR', sector, null, null, p.id);
    if (p.dealId) {
      // A deal's positions in one sector, and each tranche's, so a sector opens on its deals and their securities.
      add('SECTOR_DEAL', `${sector}|${p.dealId}`, p.dealId, `SECTOR|${sector}`, p.id);
      if (p.trancheId) add('SECTOR_TRANCHE', `${sector}|${p.trancheId}`, p.trancheId, `SECTOR_DEAL|${sector}|${p.dealId}`, p.id);
    }
    add('POSITION', p.id, p.id, `FUND|${p.fundId}`, p.id);
  }
  for (const a of accounts) {
    const family = familyOf(a.fundId);
    add('FAMILY', family, family, null, undefined, a.id);
    add('FUND', a.fundId, a.fundId, `FAMILY|${family}`, undefined, a.id);
    add('INVESTOR', a.investorId, a.investorId, null, undefined, a.id);
    add('INVESTOR_FUND', `${a.investorId}|${a.fundId}`, a.fundId, `INVESTOR|${a.investorId}`, undefined, a.id);
  }

  const grossOf = (ids: string[]) => (ids.length ? pool(ids.map((id) => legs.get(id)!)) : null);
  const netOf = (ids: string[]) => (ids.length ? pool(ids.map((id) => accountLegs.get(id)!)) : null);
  const positionById = new Map(positions.map((p) => [p.id, p]));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const matchedLegs = new Map<string, Map<string, Leg>>();
  /** Net's last statement date and gross over the same dates, when net stops before the window's end. */
  const matched = (positionIds: string[], accountIds: string[], net: Metrics | null): Pick<Group, 'netEndDate' | 'grossAtNetEnd'> => {
    const end = net?.legs ? netEndDate(accountIds.map((id) => accountById.get(id)!), window) : null;
    if (!end || end >= window.end) return { netEndDate: null, grossAtNetEnd: null };
    if (!positionIds.length || positionIds.some((id) => !(end in positionById.get(id)!.values))) return { netEndDate: end, grossAtNetEnd: null };
    let byId = matchedLegs.get(end);
    if (!byId) { byId = new Map(); matchedLegs.set(end, byId); }
    const at = { ...window, end };
    const legsAt = positionIds.map((id) => {
      if (!byId!.has(id)) byId!.set(id, legOf(positionById.get(id)!, at));
      return byId!.get(id)!;
    });
    return { netEndDate: end, grossAtNetEnd: pool(legsAt) };
  };
  const groups: Group[] = [...buckets.values()].map((b) => {
    const net = netOf(b.accountIds);
    return { ...b, gross: grossOf(b.positionIds), net, ...matched(b.positionIds, b.accountIds, net) };
  });
  const totalNet = netOf(accounts.map((a) => a.id));
  const total: Group = {
    dimension: 'TOTAL',
    key: 'TOTAL',
    entityId: null,
    parentKey: null,
    gross: grossOf(positions.map((p) => p.id)),
    net: totalNet,
    ...matched(positions.map((p) => p.id), accounts.map((a) => a.id), totalNet),
    positionIds: positions.map((p) => p.id),
    accountIds: accounts.map((a) => a.id),
  };
  const solved = (basis: SolvedLeg['basis'], byId: Map<string, Leg>): SolvedLeg[] =>
    [...byId].map(([id, leg]) => ({ basis, id, flows: legFlows(leg) })).filter((leg) => leg.flows.length);
  return { total, groups, legs: [...solved('GROSS', legs), ...solved('NET', accountLegs)] };
}
