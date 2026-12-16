/**
 * What could mislead a reader of the figures: flags on fund families and vehicles, the basis
 * each net figure is measured on, and the data-confidence issues the Overview opens with.
 * Server-safe (no React): the tabs and their published data both read it. Nothing here works
 * out a return; it compares the groups the platform pooled.
 */
import type { Fund, Group } from './data';
import { familyRows, latestStatementDate, spread, statementDates, type Ctx, type FamilyRow } from './view';
import { fmtDay, fmtX } from './format';

/** A net TVPI above this reads as a data question (NAV far above contributions), not a result. */
export const IMPLAUSIBLE_TVPI = 3;

export type FlagKey = 'noAccounts' | 'netAboveGross' | 'positionsNotLoaded' | 'implausibleTvpi' | 'vintageMissing';

export const FLAG_INFO: Record<FlagKey, { label: string; detail: string }> = {
  noAccounts: { label: 'No capital accounts loaded', detail: 'Positions are measured gross, but no capital account statement is held for the vehicle, so there is no net figure.' },
  netAboveGross: { label: 'Net above gross', detail: 'Net IRR is above gross IRR over the same dates (gross measured to the last LP statement). Fees, expenses and carry cannot explain it: check the statements against the positions.' },
  positionsNotLoaded: { label: 'Positions not loaded', detail: 'Capital accounts are held, but no position of the vehicle has a cash flow or a deal tranche, so there is no gross figure.' },
  implausibleTvpi: { label: 'Implausible TVPI', detail: `Net TVPI is above ${IMPLAUSIBLE_TVPI}x: NAV is far above the contributions on file. It is held out of pooled net figures until the contribution history is checked.` },
  vintageMissing: { label: 'Vintage missing', detail: 'The fund has no FUND_VINTAGE.' },
};
export const FLAG_ORDER: FlagKey[] = ['noAccounts', 'netAboveGross', 'positionsNotLoaded', 'implausibleTvpi', 'vintageMissing'];

const has = (m: Group['gross']) => Boolean(m && m.legs);

/** The flags on one family or vehicle row. Vintage is checked on the family's own fund. */
export function rowFlags(group: Group, fund?: Fund, family = false): FlagKey[] {
  const flags: FlagKey[] = [];
  const gross = has(group.gross);
  const net = has(group.net);
  if (gross && !net) flags.push('noAccounts');
  if (gross && net && (spread(group) ?? 0) > 0) flags.push('netAboveGross');
  if (net && !gross) flags.push('positionsNotLoaded');
  if (net && group.net!.moic != null && group.net!.moic > IMPLAUSIBLE_TVPI) flags.push('implausibleTvpi');
  if (family && fund && !fund.vintage) flags.push('vintageMissing');
  return flags;
}

/** A family's vehicles as rows: the family itself when it has no separate vehicle. */
export function vehiclesOf(row: FamilyRow): Group[] {
  const own = row.vehicles.length === 1 && row.vehicles[0].key === row.family.key;
  return own || !row.vehicles.length ? [row.family] : row.vehicles;
}
export const hasOwnVehicles = (row: FamilyRow) => vehiclesOf(row)[0] !== row.family;

export interface Basis { text: string; tone: 'ok' | 'warn' | 'plain' }

/** What a net figure is measured on: the statement date, or why there is none. */
export function netBasis(ctx: Ctx, group: Group, vehicles?: Group[]): Basis {
  const gross = has(group.gross);
  const net = has(group.net);
  if (!net) return { text: gross ? 'No capital accounts' : 'Nothing measured', tone: gross ? 'warn' : 'plain' };
  if (!gross) return { text: 'Positions not loaded', tone: 'warn' };
  if (vehicles && vehicles.length > 1) {
    const measured = vehicles.filter((v) => has(v.net));
    if (measured.length < vehicles.filter((v) => has(v.gross)).length) return { text: `${measured.length} of ${vehicles.length} vehicles`, tone: 'plain' };
    const dates = statementDates(ctx, group.accountIds);
    if (dates.length > 1) return { text: 'Dates differ', tone: 'warn' };
  }
  const date = latestStatementDate(ctx, group.accountIds);
  return { text: date ? `LP stmts ${fmtDay(date).replace(/ \d{4}$/, '')}` : 'LP stmts', tone: 'plain' };
}

export interface FamilyView extends FamilyRow { rows: Group[]; flags: FlagKey[]; vehicleFlags: Map<string, FlagKey[]>; heldOut: boolean }

/** Every family with its vehicle rows and their flags. A family is held out of pooled net when any of its rows reads an implausible TVPI. */
export function familyViews(ctx: Ctx): FamilyView[] {
  return familyRows(ctx).map((row) => {
    const rows = vehiclesOf(row);
    const flags = rowFlags(row.family, row.fund, true);
    const vehicleFlags = new Map(rows.map((v) => [v.key, v === row.family ? flags : rowFlags(v, ctx.fund.get(v.key))]));
    const heldOut = flags.includes('implausibleTvpi') || [...vehicleFlags.values()].some((f) => f.includes('implausibleTvpi'));
    return { ...row, rows, flags, vehicleFlags, heldOut };
  });
}

/** The funds to leave out of pooled net figures: every fund of a held-out family. */
export function heldOutFundIds(ctx: Ctx): string[] {
  const families = new Set(familyViews(ctx).filter((f) => f.heldOut).map((f) => f.family.key));
  return ctx.book.funds.filter((f) => families.has(f.familyId) || families.has(f.id)).map((f) => f.id);
}

/** How many vehicles carry each flag, and how many carry any. */
export function attention(views: FamilyView[]): { counts: Record<FlagKey, number>; flagged: number; vehicles: number } {
  const counts = Object.fromEntries(FLAG_ORDER.map((k) => [k, 0])) as Record<FlagKey, number>;
  let flagged = 0;
  let vehicles = 0;
  for (const view of views) {
    for (const v of view.rows) {
      vehicles += 1;
      const own = new Set(view.vehicleFlags.get(v.key) ?? []);
      // A family's vintage and its held-out TVPI count once, on its first vehicle.
      if (v === view.rows[0]) for (const f of view.flags) own.add(f);
      for (const f of own) counts[f] += 1;
      if (own.size) flagged += 1;
    }
  }
  return { counts, flagged, vehicles };
}

export interface Issue { key: string; title: string; detail: string; tab: 'overview' | 'portfolio' | 'funds' | 'investors' | 'explore' }

const names = (list: string[]) => (list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`);

/** What affects the page's figures, most serious first. */
export function confidenceIssues(ctx: Ctx): Issue[] {
  const views = familyViews(ctx);
  const issues: Issue[] = [];
  for (const v of views.filter((x) => x.heldOut)) {
    const tvpi = v.family.net?.moic;
    issues.push({ key: `held-${v.family.key}`, tab: 'funds', title: `${v.family.label} held out of pooled net`, detail: `TVPI ${fmtX(tvpi)}: NAV far above contributions on file.` });
  }
  const statementEnd = latestStatementDate(ctx, ctx.window.total.accountIds);
  if (statementEnd && statementEnd < ctx.window.endDate && has(ctx.window.total.gross)) {
    issues.push({ key: 'dates', tab: 'funds', title: `Net runs to ${fmtDay(statementEnd)}`, detail: `The last LP statements are dated ${fmtDay(statementEnd)}; gross runs to ${fmtDay(ctx.window.endDate)}. Gross to net measures gross to the same statement date.` });
  }
  const noAccounts = views.filter((v) => has(v.family.gross) && !has(v.family.net)).map((v) => v.family.label);
  if (noAccounts.length) issues.push({ key: 'no-accounts', tab: 'funds', title: `${names(noAccounts)} ${noAccounts.length === 1 ? 'has' : 'have'} no capital accounts`, detail: 'Gross only: no net figure until LP statements are loaded.' });
  const left = (ctx.window.total.gross?.excluded ?? 0) + ctx.book.unmeasuredPositions;
  if (left) issues.push({ key: 'unmeasured', tab: 'portfolio', title: `${left.toLocaleString('en-US')} positions not measured`, detail: [ctx.book.unmeasuredPositions ? `${ctx.book.unmeasuredPositions.toLocaleString('en-US')} have no cash flow or deal tranche.` : '', ctx.window.total.gross?.excluded ? `${ctx.window.total.gross.excluded.toLocaleString('en-US')} have a value but nothing put in during the period.` : ''].filter(Boolean).join(' ') });
  return issues;
}

/** Positions measured, and every position of these funds. */
export function coverage(ctx: Ctx): { measured: number; total: number; excluded: number; unmeasured: number } {
  const measured = ctx.window.total.gross?.legs ?? 0;
  const excluded = ctx.window.total.gross?.excluded ?? 0;
  // Positions the book carries (on a tranche) with no cash flow or value in the window count as unmeasured too.
  const idle = Math.max(0, ctx.window.total.positionIds.length - measured - excluded);
  const unmeasured = ctx.book.unmeasuredPositions + idle;
  return { measured, excluded, unmeasured, total: measured + excluded + unmeasured };
}
