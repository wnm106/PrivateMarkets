/**
 * What the Overview is measured over: the whole firm, one fund family, or one fund. Server-safe
 * (no React): the page, its tree and the published data read the same scope.
 *
 * In the URL a scope is the path to it in the tree: `scope=<family id>` for a family (or a fund
 * with no vehicles), `scope=<family id>/<vehicle id>` for one vehicle of a family. A family that
 * also holds records itself lists them as the vehicle `<family id>/<family id>`.
 */
import type { Book } from './data';
import { familyViews, hasOwnVehicles } from './signals';
import type { Ctx } from './view';

export type ScopeLevel = 'firm' | 'family' | 'fund';

export interface OverviewScope {
  level: ScopeLevel;
  /** The URL value; null for the firm. */
  key: string | null;
  /** The family the scope sits in; null for the firm. */
  familyId: string | null;
  /** The vehicle chosen inside a family; null for a family or a fund with no vehicles. */
  vehicleId: string | null;
  /** What the page calls it: the family's or the fund's name. */
  name: string;
  /** "family" or "fund" in running text ("share of the family's gain"); "firm" for the firm. */
  noun: 'firm' | 'family' | 'fund';
}

export const FIRM_SCOPE: OverviewScope = { level: 'firm', key: null, familyId: null, vehicleId: null, name: 'All funds', noun: 'firm' };

/** The scope a URL value names, read against the firm-wide window. Anything it cannot find is the firm. */
export function resolveScope(ctx: Ctx, key: string | null | undefined): OverviewScope {
  if (!key) return FIRM_SCOPE;
  const [familyId, vehicleId] = key.split('/');
  const view = familyViews(ctx).find((v) => v.family.key === familyId);
  if (!view) return FIRM_SCOPE;
  if (!vehicleId) {
    return { level: hasOwnVehicles(view) ? 'family' : 'fund', key: familyId, familyId, vehicleId: null, name: view.family.label, noun: hasOwnVehicles(view) ? 'family' : 'fund' };
  }
  const vehicle = view.rows.find((r) => r.key === vehicleId && r.dimension === 'FUND');
  if (!vehicle) return { level: hasOwnVehicles(view) ? 'family' : 'fund', key: familyId, familyId, vehicleId: null, name: view.family.label, noun: hasOwnVehicles(view) ? 'family' : 'fund' };
  const own = vehicleId === familyId;
  const fund = ctx.fund.get(vehicleId);
  return { level: 'fund', key: `${familyId}/${vehicleId}`, familyId, vehicleId, name: own ? `${view.family.label} (held directly)` : `${view.family.label}: ${fund?.name ?? vehicle.label}`, noun: 'fund' };
}

/** The funds a scope's book is measured over: a family and every vehicle under it, or one vehicle. */
export function scopeFundIds(book: Book, scope: OverviewScope): string[] {
  if (scope.level === 'firm' || !scope.familyId) return book.funds.map((f) => f.id);
  if (scope.vehicleId) return [scope.vehicleId];
  const familyId = scope.familyId;
  return [...new Set([familyId, ...book.funds.filter((f) => f.familyId === familyId).map((f) => f.id)])];
}

export interface ScopeNode { key: string; label: string; vehicles: Array<{ key: string; label: string }> }

/** The tree beside the Overview: fund families, largest first, each with its vehicles. */
export function scopeTree(ctx: Ctx): ScopeNode[] {
  return familyViews(ctx).map((view) => ({
    key: view.family.key,
    label: view.family.label,
    vehicles: hasOwnVehicles(view)
      ? view.rows.map((r) => ({
        key: `${view.family.key}/${r.key}`,
        label: r.key === view.family.key ? `${view.family.label} (held directly)` : ctx.fund.get(r.key)?.name ?? r.label,
      }))
      : [],
  }));
}
