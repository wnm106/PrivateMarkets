/**
 * Arranges one window of the book into the rows each tab draws. The tabs and the assistant's
 * payload both read these, so the screen and what the assistant is told cannot disagree.
 * Nothing here works out a return: every figure is a group the platform pooled.
 */
import type { Account, Book, Dimension, Fund, Group, Metrics, Position, Statement, WindowResult } from './data';

export interface Ctx {
  book: Book;
  window: WindowResult;
  group: (dimension: Dimension, key: string) => Group | undefined;
  fund: Map<string, Fund>;
  position: Map<string, Position>;
  account: Map<string, Account>;
  deal: Map<string, Book['deals'][number]>;
  tranche: Map<string, Book['tranches'][number]>;
  investor: Map<string, Book['investors'][number]>;
}

/** A fund's share of a deal, a tranche or an investor's account is named for the vehicle with its family in front. */
const SHARES = new Set<Dimension>(['DEAL_FUND', 'TRANCHE_FUND', 'INVESTOR_FUND']);

export function contextFor(book: Book, raw: WindowResult): Ctx {
  const funds = new Map(book.funds.map((f) => [f.id, f]));
  const named = (fundId: string, fallback: string) => {
    const fund = funds.get(fundId);
    const family = fund && fund.familyId !== fund.id ? funds.get(fund.familyId) : undefined;
    return fund ? (family ? `${family.name}: ${fund.name}` : fund.name) : fallback;
  };
  const window = { ...raw, groups: raw.groups.map((g) => (SHARES.has(g.dimension) && g.entityId ? { ...g, label: named(g.entityId, g.label) } : g)) };
  const groups = new Map(window.groups.map((g) => [`${g.dimension}|${g.key}`, g]));
  return {
    book,
    window,
    group: (dimension, key) => groups.get(`${dimension}|${key}`),
    fund: funds,
    position: new Map(book.positions.map((p) => [p.id, p])),
    account: new Map(book.accounts.map((a) => [a.id, a])),
    deal: new Map(book.deals.map((d) => [d.id, d])),
    tranche: new Map((book.tranches ?? []).map((t) => [t.id, t])),
    investor: new Map(book.investors.map((i) => [i.id, i])),
  };
}

const size = (g: Group) => (g.gross?.paidIn ?? 0) + (g.net?.paidIn ?? 0);
const bySize = (a: Group, b: Group) => size(b) - size(a) || a.label.localeCompare(b.label);
const of = (ctx: Ctx, dimension: Dimension) => ctx.window.groups.filter((g) => g.dimension === dimension);
const childrenOf = (ctx: Ctx, dimension: Dimension, parent: Group) => of(ctx, dimension).filter((g) => g.parentKey === `${parent.dimension}|${parent.key}`).sort(bySize);

export interface FamilyRow { family: Group; fund: Fund | undefined; vehicles: Group[] }
/** Fund families, largest first, each with its vehicles. A fund with no parent is a family of one. */
export function familyRows(ctx: Ctx): FamilyRow[] {
  return of(ctx, 'FAMILY').sort(bySize).map((family) => ({ family, fund: ctx.fund.get(family.key), vehicles: childrenOf(ctx, 'FUND', family) }));
}

export interface DealRow { deal: Group; sector: string | null; funds: Group[] }
export function dealRows(ctx: Ctx): DealRow[] {
  return of(ctx, 'DEAL').sort(bySize).map((deal) => ({ deal, sector: ctx.deal.get(deal.key)?.sector ?? null, funds: childrenOf(ctx, 'DEAL_FUND', deal) }));
}

export interface InvestorRow { investor: Group; type: string | null; funds: Array<{ group: Group; latest: Statement | null; accountId: string }>; commitment: number | null }
/** The statement on or before the window's end that carries the account's balances. */
export function latestStatement(account: Account | undefined, end: string): Statement | null {
  if (!account) return null;
  const list = account.statements.filter((s) => s.periodEnd <= end);
  return list[list.length - 1] ?? null;
}
export function investorRows(ctx: Ctx): InvestorRow[] {
  return of(ctx, 'INVESTOR').sort(bySize).map((investor) => {
    const funds = childrenOf(ctx, 'INVESTOR_FUND', investor).map((group) => {
      const accountId = group.accountIds[0];
      return { group, accountId, latest: latestStatement(ctx.account.get(accountId), ctx.window.endDate) };
    });
    const commitments = funds.map((f) => f.latest?.commitment).filter((v): v is number => v != null);
    return { investor, type: ctx.investor.get(investor.key)?.type ?? null, funds, commitment: commitments.length ? commitments.reduce((a, b) => a + b, 0) : null };
  });
}

export function positionRows(ctx: Ctx): Array<{ group: Group; position: Position }> {
  return of(ctx, 'POSITION').sort(bySize).map((group) => ({ group, position: ctx.position.get(group.key)! })).filter((row) => row.position);
}

export function sectorRows(ctx: Ctx): Group[] {
  return of(ctx, 'SECTOR').sort(bySize);
}

/**
 * Gross as gross to net reads it: over the same dates as net. Where net stops at an earlier LP
 * statement than the window's end, that is gross measured to the statement (null if it could not
 * be measured); otherwise the row's own gross.
 */
export function grossForNet(group: Group): Metrics | null {
  return group.netEndDate ? group.grossAtNetEnd ?? null : group.gross;
}

/**
 * The window and row a gross-to-net gross figure is read in: the window cut at the row's last LP
 * statement, with that gross as the row's gross, so its right-click solves the same cash flows.
 * Null when net runs to the window's end.
 */
export function atNetEnd(ctx: Ctx, group: Group): { ctx: Ctx; group: Group } | null {
  if (!group.netEndDate) return null;
  return { ctx: { ...ctx, window: { ...ctx.window, endDate: group.netEndDate } }, group: { ...group, gross: group.grossAtNetEnd ?? null } };
}

/**
 * Gross to net: net IRR less gross IRR over the same dates, when both are measured. Negative is
 * the drag of fees, expenses and carry.
 */
export function spread(group: Group): number | null {
  const gross = grossForNet(group);
  return gross?.irr != null && group.net?.irr != null ? group.net.irr - gross.irr : null;
}

/** The figures a row shows, for the assistant: rates and multiples rounded, amounts in dollars. */
export function metricsData(m: Metrics | null) {
  if (!m || !m.legs) return null;
  const r = (v: number | null, places: number) => (v == null ? null : Number(v.toFixed(places)));
  return { irr: r(m.irr, 4), multiple: r(m.moic, 3), dpi: r(m.dpi, 3), rvpi: r(m.rvpi, 3), paidIn: Math.round(m.paidIn), distributed: Math.round(m.distributed), value: Math.round(m.closing), gain: Math.round(m.gain), records: m.legs };
}

/** One window of the book by its key (ITD, LTM, YTD, QTD), or null when it was not measured. */
export function ctxFor(book: Book, key: string): Ctx | null {
  const w = book.windows.find((x) => x.key === key);
  return w ? contextFor(book, w) : null;
}

const value = (g: Group | undefined | null) => g?.gross?.closing ?? 0;
/** Largest value first, the order the mocks and the PM read in. */
/** Whether a row has anything measured in the window: at least one position with money put in. */
export const measured = (g: Group | null | undefined) => Boolean(g?.gross?.legs);
export const byValue = (a: Group, b: Group) => value(b) - value(a) || a.label.localeCompare(b.label);
const ofDim = (ctx: Ctx, dimension: Dimension) => ctx.window.groups.filter((g) => g.dimension === dimension);
/** The fund a DEAL_FUND, TRANCHE_FUND or INVESTOR_FUND group is about. */
export const fundOfShare = (g: Group) => g.key.slice(g.key.lastIndexOf('|') + 1);
/** The deal, tranche or investor a share group belongs to. */
export const ownerOfShare = (g: Group) => g.key.slice(0, g.key.lastIndexOf('|'));

export interface TrancheNode { tranche: Group; name: string; funds: Group[] }
export interface VehicleNode { share: Group; fund: Fund | undefined; instruments: Array<{ share: Group; name: string; trancheId: string }> }
export interface DealNode { deal: Group; sector: string | null; vehicles: VehicleNode[]; tranches: TrancheNode[]; families: number }

/** Every deal, largest value first: its vehicles (each with the tranches it holds) and its tranches (each with the funds that hold it). */
export function dealTree(ctx: Ctx): DealNode[] {
  const trancheFunds = ofDim(ctx, 'TRANCHE_FUND');
  return ofDim(ctx, 'DEAL').sort(byValue).map((deal) => {
    const tranches = ofDim(ctx, 'TRANCHE').filter((t) => t.parentKey === `DEAL|${deal.key}`).sort(byValue).map((tranche) => ({
      tranche,
      name: ctx.tranche.get(tranche.key)?.name || tranche.label,
      funds: trancheFunds.filter((f) => f.parentKey === `TRANCHE|${tranche.key}`).sort(byValue),
    }));
    const vehicles = ofDim(ctx, 'DEAL_FUND').filter((g) => g.parentKey === `DEAL|${deal.key}`).sort(byValue).map((share) => {
      const fundId = fundOfShare(share);
      const instruments = tranches.flatMap((t) => t.funds.filter((f) => fundOfShare(f) === fundId).map((f) => ({ share: f, name: t.name, trancheId: t.tranche.key })));
      return { share, fund: ctx.fund.get(fundId), instruments: instruments.sort((a, b) => byValue(a.share, b.share)) };
    });
    const families = new Set(vehicles.map((v) => v.fund?.familyId ?? fundOfShare(v.share))).size;
    return { deal, sector: dealSector(ctx, deal), vehicles, tranches, families };
  });
}

/** A deal's sector: its positions' issuer industry when they share one, else the deal's own DEAL_SECTOR. */
export function dealSector(ctx: Ctx, deal: Group): string | null {
  const sectors = new Set(deal.positionIds.map((id) => ctx.position.get(id)?.sector).filter(Boolean));
  if (sectors.size === 1) return [...sectors][0] as string;
  if (sectors.size > 1) return 'Mixed';
  return ctx.deal.get(deal.key)?.sector ?? null;
}

export interface FundDealNode { share: Group; dealId: string; name: string; sector: string | null; tranches: Array<{ share: Group; name: string }> }
/** One vehicle's deals, largest first, each with the tranches the vehicle holds, and its positions on no deal. */
export function vehicleDeals(ctx: Ctx, fundId: string): { deals: FundDealNode[]; loose: Group[] } {
  const trancheFunds = ofDim(ctx, 'TRANCHE_FUND').filter((g) => fundOfShare(g) === fundId);
  const deals = ofDim(ctx, 'DEAL_FUND').filter((g) => fundOfShare(g) === fundId).sort(byValue).map((share) => {
    const dealId = ownerOfShare(share);
    const deal = ctx.group('DEAL', dealId);
    const tranches = trancheFunds.filter((t) => ctx.tranche.get(ownerOfShare(t))?.dealId === dealId).sort(byValue)
      .map((t) => ({ share: t, name: ctx.tranche.get(ownerOfShare(t))?.name || t.label }));
    return { share, dealId, name: ctx.deal.get(dealId)?.name || deal?.label || share.label, sector: deal ? dealSector(ctx, deal) : null, tranches };
  });
  const loose = ofDim(ctx, 'POSITION').filter((g) => { const p = ctx.position.get(g.key); return p && p.fundId === fundId && !p.dealId; }).sort(byValue);
  return { deals, loose };
}

/** The latest statement date across some capital accounts, on or before the window's end. */
export function latestStatementDate(ctx: Ctx, accountIds: string[]): string | null {
  let latest: string | null = null;
  for (const id of accountIds) {
    const s = latestStatement(ctx.account.get(id), ctx.window.endDate);
    if (s && (!latest || s.periodEnd > latest)) latest = s.periodEnd;
  }
  return latest;
}

/** Each account's latest statement date, distinct, oldest first. */
export function statementDates(ctx: Ctx, accountIds: string[]): string[] {
  const dates = new Set<string>();
  for (const id of accountIds) { const s = latestStatement(ctx.account.get(id), ctx.window.endDate); if (s) dates.add(s.periodEnd); }
  return [...dates].sort();
}

/** A vehicle's name with its family's in front ("Cascade Credit Opportunities II: Main Fund"), so two "Main Fund"s read apart. */
export function fundLabel(ctx: Ctx, fundId: string, fallback = ''): string {
  const fund = ctx.fund.get(fundId);
  if (!fund) return fallback || fundId;
  const family = fund.familyId !== fund.id ? ctx.fund.get(fund.familyId) : undefined;
  return family ? `${family.name}: ${fund.name}` : fund.name;
}

/** A security's name read under its deal: "Project Cormorant: Term Loan" under Project Cormorant reads "Term Loan". */
export function securityName(name: string, dealName: string | null | undefined): string {
  const prefix = dealName ? `${dealName}: ` : '';
  return prefix && name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
}

/** One security row: a tranche pooled over the row it sits under (every fund, one fund or one sector). */
export interface SecurityRow { group: Group; trancheId: string | null; name: string }
/** A deal under a vehicle or a sector, with its securities. */
export interface DealSecurities { group: Group; dealId: string; name: string; sector: string | null; securities: SecurityRow[] }

/** Positions in a deal row that sit on no tranche, as rows of their own so the securities add up to the deal. */
function untranched(ctx: Ctx, group: Group, dealName: string): SecurityRow[] {
  return group.positionIds
    .filter((id) => !ctx.position.get(id)?.trancheId)
    .map((id) => ctx.group('POSITION', id))
    .filter((g): g is Group => measured(g))
    .sort(byValue)
    .map((g) => ({ group: g, trancheId: null, name: securityName(ctx.position.get(g.key)?.name || g.label, dealName) }));
}

/** Deal view: each deal's securities, each pooled across every fund that holds it. */
export function dealSecurities(ctx: Ctx, node: DealNode): SecurityRow[] {
  const name = ctx.deal.get(node.deal.key)?.name || node.deal.label;
  return [
    ...node.tranches.filter((t) => measured(t.tranche)).map((t) => ({ group: t.tranche, trancheId: t.tranche.key, name: securityName(t.name, name) })),
    ...untranched(ctx, node.deal, name),
  ];
}

/** Fund view: one vehicle's deals, largest first, each with the securities the vehicle holds; and its positions on no deal. */
export function vehicleDealSecurities(ctx: Ctx, fundId: string): { deals: DealSecurities[]; loose: Group[] } {
  const { deals, loose } = vehicleDeals(ctx, fundId);
  return {
    deals: deals.filter((d) => measured(d.share)).map((d) => ({
      group: d.share,
      dealId: d.dealId,
      name: d.name,
      sector: d.sector,
      securities: [
        ...d.tranches.filter((t) => measured(t.share)).map((t) => ({ group: t.share, trancheId: ownerOfShare(t.share), name: securityName(t.name, d.name) })),
        ...untranched(ctx, d.share, d.name),
      ],
    })),
    loose: loose.filter(measured),
  };
}

/** Sector view: one sector's deals, largest first, each with its securities in that sector; and its positions on no deal. */
export function sectorDealSecurities(ctx: Ctx, sector: string): { deals: DealSecurities[]; loose: Group[] } {
  const tranches = ofDim(ctx, 'SECTOR_TRANCHE');
  const deals = ofDim(ctx, 'SECTOR_DEAL').filter((g) => g.parentKey === `SECTOR|${sector}` && measured(g)).sort(byValue).map((group) => {
    const dealId = group.entityId || group.key.slice(sector.length + 1);
    const name = ctx.deal.get(dealId)?.name || group.label;
    const deal = ctx.group('DEAL', dealId);
    return {
      group,
      dealId,
      name,
      sector: deal ? dealSector(ctx, deal) : null,
      securities: [
        ...tranches.filter((t) => t.parentKey === `SECTOR_DEAL|${group.key}` && measured(t)).sort(byValue)
          .map((t) => ({ group: t, trancheId: t.entityId, name: securityName(ctx.tranche.get(t.entityId ?? '')?.name || t.label, name) })),
        ...untranched(ctx, group, name),
      ],
    };
  });
  const loose = ofDim(ctx, 'POSITION').filter((g) => { const p = ctx.position.get(g.key); return p && !p.dealId && (p.sector || 'Unclassified') === sector && measured(g); }).sort(byValue);
  return { deals, loose };
}

/** The vehicles a row's positions sit in, by name. */
export function vehiclesOf(ctx: Ctx, group: Group): string[] {
  return [...new Set(group.positionIds.map((id) => ctx.position.get(id)?.fundId).filter((id): id is string => Boolean(id)))].map((id) => fundLabel(ctx, id)).sort();
}

/** Vehicles with a measured position, largest value first: the top rows of Portfolio grouped by Fund. */
export function fundVehicles(ctx: Ctx): Group[] {
  return ofDim(ctx, 'FUND').filter((g) => g.gross?.legs).sort(byValue);
}
