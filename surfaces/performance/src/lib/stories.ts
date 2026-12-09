/**
 * The story each tab tells, built from one window of the book. The tabs draw these and the
 * assistant is told them (publish.ts), so the two cannot disagree. Server-safe (no React).
 * Every return is a group the platform pooled; this file only ranks, shares and compares them.
 */
import type { Group } from './data';
import { STANDARD_PERIODS } from './adhoc';
import { fmtRate, fmtX } from './format';
import { attention, confidenceIssues, coverage, familyViews, FLAG_ORDER, netBasis, type FamilyView, type Issue } from './signals';
import { byValue, ctxFor, dealTree, fundLabel, fundOfShare, investorRows, latestStatement, latestStatementDate, vehicleDeals, type Ctx, type DealNode } from './view';

const has = (m: Group['gross']) => Boolean(m && m.legs);
const share = (part: number | null | undefined, whole: number | null | undefined) => (part != null && whole ? part / whole : null);
const median = (list: number[]) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
/** The pooled net figures to quote firm-wide: the book measured without the held-out families, when there are any. */
export interface NetScope { ctx: Ctx | null; heldOut: string[] }

// ---------- Overview ----------

export interface GainRow { group: Group; gainShare: number | null; valueShare: number | null }
export interface OverviewStory {
  issues: Issue[];
  total: Group;
  net: { group: Group | null; heldOut: string[]; range: [number, number] | null; statementEnd: string | null };
  coverage: ReturnType<typeof coverage>;
  families: Array<{ view: FamilyView; spread: number | null; reportedNet: number | null }>;
  gain: { total: number; deals: GainRow[]; others: { count: number; gain: number; value: number; gainShare: number | null; valueShare: number | null }; note: string | null };
  periods: { rows: Array<{ view: FamilyView; cells: Array<{ key: string; group: Group | undefined; ctx: Ctx | null }>; netItd: Group | undefined }>; note: string | null };
  concentration: { top: GainRow[]; others: { count: number; value: number; valueShare: number | null }; topShare: number | null; widest: { name: string; vehicles: number } | null };
  marksDown: { count: number; of: number; from: string | null; to: string } | null;
}

export const TOP_DEALS = 3;

export function overviewStory(ctx: Ctx, scope: NetScope): OverviewStory {
  const views = familyViews(ctx);
  const total = ctx.window.total;
  const tree = dealTree(ctx);
  const gainTotal = total.gross?.gain ?? 0;
  const valueTotal = total.gross?.closing ?? 0;

  const ranked = tree.map((d) => d.deal).sort((a, b) => (b.gross?.gain ?? 0) - (a.gross?.gain ?? 0));
  const deals = ranked.slice(0, TOP_DEALS).map((group) => ({ group, gainShare: share(group.gross?.gain, gainTotal), valueShare: share(group.gross?.closing, valueTotal) }));
  const rest = ranked.slice(TOP_DEALS);
  // Gain and value not on a deal (positions with no tranche) belong to "other" too, so the shares add to 100%.
  const otherGain = gainTotal - deals.reduce((s, d) => s + (d.group.gross?.gain ?? 0), 0);
  const otherValue = valueTotal - deals.reduce((s, d) => s + (d.group.gross?.closing ?? 0), 0);
  const lagging = deals.filter((d) => d.valueShare != null && d.gainShare != null).sort((a, b) => ((b.valueShare! - b.gainShare!) - (a.valueShare! - a.gainShare!)))[0];
  const lowestDpi = [...deals].sort((a, b) => (a.group.gross?.dpi ?? 9) - (b.group.gross?.dpi ?? 9))[0];
  const gainNote = lagging && lagging.valueShare! - lagging.gainShare! > 0.05
    ? `${lagging.group.label} is ${Math.round(lagging.valueShare! * 100)}% of value but ${Math.round(lagging.gainShare! * 100)}% of gain${lowestDpi === lagging ? ', with the lowest cash yield of the top deals' : ''}.`
    : null;

  const byValueDeals = tree.map((d) => d.deal);
  const top = byValueDeals.slice(0, TOP_DEALS).map((group) => ({ group, gainShare: share(group.gross?.gain, gainTotal), valueShare: share(group.gross?.closing, valueTotal) }));
  const topValue = top.reduce((s, d) => s + (d.group.gross?.closing ?? 0), 0);
  const widestNode = [...tree].sort((a, b) => b.vehicles.length - a.vehicles.length)[0];

  const ctxs = STANDARD_PERIODS.map((p) => ({ key: p.key, ctx: ctxFor(ctx.book, p.key) }));
  const periodRows = views.map((view) => ({
    view,
    cells: ctxs.map(({ key, ctx: c }) => ({ key, ctx: c, group: c?.group('FAMILY', view.family.key) })),
    netItd: ctxs.find((c) => c.key === 'ITD')?.ctx?.group('FAMILY', view.family.key),
  }));
  const ytd = periodRows.map((r) => ({ r, g: r.cells.find((c) => c.key === 'YTD')?.group })).filter((x) => x.g?.gross?.moic != null && x.g.gross.moic < 1);
  const noItd = periodRows.filter((r) => !has(r.cells.find((c) => c.key === 'ITD')?.group?.gross ?? null) && r.cells.some((c) => has(c.group?.gross ?? null)));
  const periodNote = [
    ytd.length ? `${ytd.map((x) => x.r.view.family.label).join(', ')} ${ytd.length === 1 ? 'is the only family' : 'are'} down YTD (${ytd.map((x) => fmtX(x.g!.gross!.moic)).join(', ')}).` : '',
    noItd.length ? `${noItd.map((r) => r.view.family.label).join(', ')} ${noItd.length === 1 ? 'has' : 'have'} no inception figures: check ${noItd.length === 1 ? 'its' : 'their'} opening balances.` : '',
  ].filter(Boolean).join(' ') || null;

  const netCtx = scope.heldOut.length ? scope.ctx : ctx;
  const netRates = views.filter((v) => !v.heldOut && v.family.net?.irr != null).map((v) => v.family.net!.irr!);

  return {
    issues: confidenceIssues(ctx),
    total,
    net: {
      group: netCtx ? netCtx.window.total : null,
      heldOut: scope.heldOut,
      range: netRates.length ? [Math.min(...netRates), Math.max(...netRates)] : null,
      statementEnd: latestStatementDate(ctx, total.accountIds),
    },
    coverage: coverage(ctx),
    families: views.map((view) => ({
      view,
      spread: view.family.gross?.irr != null && view.family.net?.irr != null ? view.family.net.irr - view.family.gross.irr : null,
      reportedNet: view.fund?.reportedNetIrr ?? null,
    })),
    gain: {
      total: gainTotal,
      deals,
      others: { count: rest.length, gain: otherGain, value: otherValue, gainShare: share(otherGain, gainTotal), valueShare: share(otherValue, valueTotal) },
      note: gainNote,
    },
    periods: { rows: periodRows, note: periodNote },
    concentration: {
      top,
      others: { count: Math.max(0, byValueDeals.length - TOP_DEALS), value: valueTotal - topValue, valueShare: share(valueTotal - topValue, valueTotal) },
      topShare: share(topValue, valueTotal),
      widest: widestNode ? { name: widestNode.deal.label, vehicles: widestNode.vehicles.length } : null,
    },
    marksDown: marksDown(ctx),
  };
}

/** Positions whose market value fell over the quarter to date: the QTD closing mark below its opening mark. */
export function marksDown(ctx: Ctx): OverviewStory['marksDown'] {
  const qtd = ctx.book.windows.find((w) => w.key === 'QTD');
  if (!qtd?.startDate) return null;
  let count = 0;
  let of = 0;
  for (const p of ctx.book.positions) {
    const open = p.marks.find((m) => m.date === qtd.startDate)?.value;
    const close = p.marks.find((m) => m.date === qtd.endDate)?.value;
    if (open == null || close == null) continue;
    of += 1;
    if (close < open) count += 1;
  }
  return { count, of, from: qtd.startDate, to: qtd.endDate };
}

// ---------- Portfolio ----------

export type PortfolioGroupBy = 'deal' | 'fund' | 'sector';
export interface PortfolioStory { deals: DealNode[]; total: Group; valueTotal: number; sectors: Group[]; noDeal: { count: number; value: number } }

export function portfolioStory(ctx: Ctx): PortfolioStory {
  const deals = dealTree(ctx);
  const onDeals = new Set(deals.flatMap((d) => d.deal.positionIds));
  const loose = ctx.window.groups.filter((g) => g.dimension === 'POSITION' && !onDeals.has(g.key));
  return {
    deals,
    total: ctx.window.total,
    valueTotal: ctx.window.total.gross?.closing ?? 0,
    sectors: ctx.window.groups.filter((g) => g.dimension === 'SECTOR').sort(byValue),
    noDeal: { count: loose.length, value: loose.reduce((s, g) => s + (g.gross?.closing ?? 0), 0) },
  };
}

/** A fund's share of a tranche matches the tranche when its IRR is within this of the tranche's. */
export const MATCH_TOLERANCE = 0.0005;

export interface DealStory {
  node: DealNode;
  valueShare: number | null;
  checks: Map<string, { matches: boolean; gap: number | null }>;
  comparison: string | null;
  matrix: { funds: Array<{ fundId: string; name: string }>; rows: Array<{ name: string; trancheId: string; cells: Array<Group | undefined> }> };
}

export function dealStory(ctx: Ctx, dealId: string): DealStory | null {
  const node = dealTree(ctx).find((d) => d.deal.key === dealId);
  if (!node) return null;
  const checks = new Map<string, { matches: boolean; gap: number | null }>();
  for (const t of node.tranches) {
    for (const f of t.funds) {
      const gap = f.gross?.irr != null && t.tranche.gross?.irr != null ? f.gross.irr - t.tranche.gross.irr : null;
      checks.set(f.key, { gap, matches: gap != null && Math.abs(gap) <= MATCH_TOLERANCE });
    }
  }
  let comparison: string | null = null;
  if (node.tranches.length >= 2) {
    const byIrr = [...node.tranches].sort((a, b) => (b.tranche.gross?.irr ?? -9) - (a.tranche.gross?.irr ?? -9));
    const hi = byIrr[0];
    const lo = byIrr[byIrr.length - 1];
    if ((hi.tranche.gross?.dpi ?? 0) < (lo.tranche.gross?.dpi ?? 0)) {
      comparison = `The ${hi.name} returns more (${fmtRate(hi.tranche.gross?.irr)}) but pays back less cash (${fmtX(hi.tranche.gross?.dpi)} DPI) than the ${lo.name} (${fmtRate(lo.tranche.gross?.irr)}, ${fmtX(lo.tranche.gross?.dpi)}).`;
    } else if (hi !== lo) {
      comparison = `The ${hi.name} returns the most (${fmtRate(hi.tranche.gross?.irr)}, ${fmtX(hi.tranche.gross?.dpi)} DPI); the ${lo.name} the least (${fmtRate(lo.tranche.gross?.irr)}).`;
    }
  }
  const funds = node.vehicles.map((v) => ({ fundId: fundOfShare(v.share), name: v.share.label }));
  const matrix = {
    funds,
    rows: node.tranches.map((t) => ({ name: t.name, trancheId: t.tranche.key, cells: funds.map((f) => t.funds.find((x) => fundOfShare(x) === f.fundId)) })),
  };
  return { node, valueShare: share(node.deal.gross?.closing, ctx.window.total.gross?.closing), checks, comparison, matrix };
}

// ---------- Funds ----------

export interface FundsStory {
  views: FamilyView[];
  attention: ReturnType<typeof attention>;
  total: Group;
  netTotal: Group | null;
  heldOut: string[];
  irrDots: Array<{ label: string; group: Group }>;
  irrMedian: number | null;
  spreadDots: Array<{ label: string; group: Group; spread: number }>;
  bases: Map<string, ReturnType<typeof netBasis>>;
}

export function fundsStory(ctx: Ctx, scope: NetScope): FundsStory {
  const views = familyViews(ctx);
  const vehicles = views.flatMap((v) => v.rows.map((group) => ({ label: v.rows.length > 1 ? `${v.family.label}: ${group.label}` : group.label, group })));
  const irrDots = vehicles.filter((v) => v.group.gross?.irr != null);
  const spreadDots = vehicles.filter((v) => v.group.gross?.irr != null && v.group.net?.irr != null).map((v) => ({ ...v, spread: v.group.net!.irr! - v.group.gross!.irr! }));
  const bases = new Map<string, ReturnType<typeof netBasis>>();
  for (const v of views) {
    bases.set(`FAMILY|${v.family.key}`, netBasis(ctx, v.family, v.rows.length > 1 ? v.rows : undefined));
    for (const r of v.rows) if (r !== v.family) bases.set(`FUND|${r.key}`, netBasis(ctx, r));
  }
  return {
    views,
    attention: attention(views),
    total: ctx.window.total,
    netTotal: scope.heldOut.length ? scope.ctx?.window.total ?? null : ctx.window.total,
    heldOut: scope.heldOut,
    irrDots,
    irrMedian: median(irrDots.map((d) => d.group.gross!.irr!)),
    spreadDots,
    bases,
  };
}

export { FLAG_ORDER };

export interface VehicleStory {
  fundId: string;
  group: Group;
  deals: ReturnType<typeof vehicleDeals>['deals'];
  loose: { count: number; paidIn: number; distributed: number; value: number; gain: number };
  statementEnd: string | null;
  notes: string[];
}

export function vehicleStory(ctx: Ctx, fundId: string): VehicleStory | null {
  const group = ctx.group('FUND', fundId) ?? ctx.group('FAMILY', fundId);
  if (!group) return null;
  const { deals, loose } = vehicleDeals(ctx, fundId);
  const sum = (k: 'paidIn' | 'distributed' | 'closing' | 'gain') => loose.reduce((s, g) => s + (g.gross?.[k] ?? 0), 0);
  const value = group.gross?.closing ?? 0;
  const gain = group.gross?.gain ?? 0;
  const notes: string[] = [];
  if (deals.length && value) {
    const top = deals[0];
    notes.push(`${top.name} is ${Math.round((share(top.share.gross?.closing, value) ?? 0) * 100)}% of the fund and ${Math.round((share(top.share.gross?.gain, gain) ?? 0) * 100)}% of its gain.`);
    const best = [...deals].filter((d) => d.share.gross?.moic != null).sort((a, b) => b.share.gross!.moic! - a.share.gross!.moic!)[0];
    if (best && best !== top) notes.push(`${best.name} earns the most per dollar (${fmtX(best.share.gross?.moic)}, ${fmtX(best.share.gross?.dpi)} DPI).`);
    const lag = deals.map((d) => ({ d, w: share(d.share.gross?.closing, value) ?? 0, g: share(d.share.gross?.gain, gain) ?? 0 })).sort((a, b) => (b.w - b.g) - (a.w - a.g))[0];
    if (lag && lag.w - lag.g > 0.05) notes.push(`${lag.d.name} is ${Math.round(lag.w * 100)}% of the fund but only ${Math.round(lag.g * 100)}% of the gain.`);
  }
  return {
    fundId,
    group,
    deals,
    loose: { count: loose.length, paidIn: sum('paidIn'), distributed: sum('distributed'), value: sum('closing'), gain: sum('gain') },
    statementEnd: latestStatementDate(ctx, group.accountIds),
    notes,
  };
}

// ---------- Investors ----------

export interface InvestorStory {
  rows: Array<ReturnType<typeof investorRows>[number] & { range: [number, number] | null; contributed: number | null; nav: number | null; unfunded: number | null; dates: string[]; heldOut: Set<string> }>;
  sameFund: Array<{ fundId: string; name: string; tiers: Array<{ irr: number; investors: string[] }> }>;
  freshness: Array<{ date: string | null; families: string[] }>;
  heldOut: string[];
}

export function investorStory(ctx: Ctx, heldOutFunds: Set<string>, heldOutNames: string[]): InvestorStory {
  const rows = investorRows(ctx).map((row) => {
    const counted = row.funds.filter((f) => !heldOutFunds.has(fundOfShare(f.group)));
    const rates = counted.map((f) => f.group.net?.irr).filter((v): v is number => v != null);
    const sum = (pick: (s: NonNullable<typeof row.funds[number]['latest']>) => number | null) => {
      const vals = row.funds.map((f) => (f.latest ? pick(f.latest) : null)).filter((v): v is number => v != null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    };
    return {
      ...row,
      range: rates.length ? [Math.min(...rates), Math.max(...rates)] as [number, number] : null,
      contributed: sum((s) => s.contributedItd),
      nav: sum((s) => s.closing),
      unfunded: sum((s) => s.unfunded),
      dates: [...new Set(row.funds.map((f) => f.latest?.periodEnd).filter((d): d is string => Boolean(d)))].sort(),
      heldOut: new Set(row.funds.filter((f) => heldOutFunds.has(fundOfShare(f.group))).map((f) => f.accountId)),
    };
  });

  // The same vehicle, investor by investor: where net differs, the spread is what LPs ask about.
  const byFund = new Map<string, Array<{ investor: string; irr: number }>>();
  for (const row of rows) for (const f of row.funds) {
    if (f.group.net?.irr == null) continue;
    const id = fundOfShare(f.group);
    byFund.set(id, [...(byFund.get(id) ?? []), { investor: row.investor.label, irr: f.group.net.irr }]);
  }
  const sameFund = [...byFund.entries()].map(([fundId, list]) => {
    const tiers = new Map<number, string[]>();
    for (const x of list) { const k = Math.round(x.irr * 1000) / 1000; tiers.set(k, [...(tiers.get(k) ?? []), x.investor]); }
    return { fundId, name: fundLabel(ctx, fundId), tiers: [...tiers.entries()].sort((a, b) => b[0] - a[0]).map(([irr, investors]) => ({ irr, investors })) };
  }).filter((f) => f.tiers.length > 1).sort((a, b) => (b.tiers[0].irr - b.tiers[b.tiers.length - 1].irr) - (a.tiers[0].irr - a.tiers[a.tiers.length - 1].irr));

  const fresh = new Map<string, string[]>();
  for (const v of familyViews(ctx)) {
    for (const r of v.rows) {
      const date = latestStatementDate(ctx, r.accountIds) ?? '';
      const name = v.rows.length > 1 ? `${v.family.label}: ${r.label}` : r.label;
      fresh.set(date, [...(fresh.get(date) ?? []), name]);
    }
  }
  const freshness = [...fresh.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : b[0].localeCompare(a[0]))).map(([date, families]) => ({ date: date || null, families }));
  return { rows, sameFund, freshness, heldOut: heldOutNames };
}

export { latestStatement };
