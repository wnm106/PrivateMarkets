/**
 * The Overrides tab's rows, worked out once for the tab and for the assistant: each override in force with the
 * global value it replaces and the holdings it moves in this CLO.
 */
import type { Holding, Vehicle } from './data';
import type { OverridesData, PortfolioOverride } from './overrides';

export interface OverrideRow extends PortfolioOverride {
  /** What the other CLOs read: the global value, as the holdings carry it. Null when this CLO holds nothing of the issuer. */
  globalValue: string | null;
  holdings: Holding[];
  par: number;
}

export function overrideRows(v: Vehicle, data: OverridesData | null): OverrideRow[] {
  if (!data) return [];
  return data.overrides.map((o) => {
    const holdings = v.holdings.filter((h) => h.issuerId === o.entityId).sort((a, b) => b.par - a.par);
    return { ...o, globalValue: holdings.find((h) => h.overrides[o.attributeCode])?.overrides[o.attributeCode].globalValue ?? null, holdings, par: holdings.reduce((n, h) => n + h.par, 0) };
  });
}

/** The CLO's issuers a manager can reclassify, with what each reads now, largest first. */
export function issuerChoices(v: Vehicle): Array<{ issuerId: string; issuer: string; par: number; industry: string | null; overridden: boolean }> {
  const byIssuer = new Map<string, { issuerId: string; issuer: string; par: number; industry: string | null; overridden: boolean }>();
  for (const h of v.holdings) {
    if (!h.issuerId) continue;
    const row = byIssuer.get(h.issuerId) ?? { issuerId: h.issuerId, issuer: h.issuer, par: 0, industry: h.industry, overridden: Object.keys(h.overrides).length > 0 };
    row.par += h.par;
    byIssuer.set(h.issuerId, row);
  }
  return [...byIssuer.values()].sort((a, b) => b.par - a.par || a.issuer.localeCompare(b.issuer));
}

/** What the Overrides tab tells the assistant, from the rows the tab draws. */
export function overridesStory(v: Vehicle, data: OverridesData): Record<string, unknown> {
  const rows = overrideRows(v, data);
  return {
    openToOverride: data.attributes.map((a) => ({ attribute: a.name, values: a.options.length ? a.options.length : 'free text' })),
    overrides: rows.map((o) => ({
      issuer: o.entityName, attribute: o.attributeName, globalValue: o.globalValue, thisCloReads: o.valueLabel,
      from: o.validFrom, until: o.validTo, reason: o.reason, setBy: o.by, knownFrom: o.since.slice(0, 10),
      holdingsMoved: o.holdings.length, parMoved: Math.round(o.par),
    })),
    count: rows.length, parMovedTotal: Math.round(rows.reduce((n, o) => n + o.par, 0)),
    ...(rows.length ? {} : { note: 'This CLO has no overrides: every value it reads is the global one.' }),
  };
}
