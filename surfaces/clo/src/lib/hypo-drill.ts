/**
 * The positions behind a row of the Hypo tab: the holdings in a bucket or a test's group, and the trades
 * that land in it, each with its par before, the trade, and its par after. Pure.
 */
import type { Holding, Vehicle } from './data';
import type { Hypo, HypoLeg } from './hypo';

export interface DrillRow {
  key: string; name: string; issuer: string; securityId: string | null;
  before: number; trade: number; after: number; held: boolean;
  industry: string | null; rating: string | null;
}

export interface Membership { industry: string | null; rating: string | null; issuer: string | null; obligorGroup: string | null }

const NO_INDUSTRY = 'No Moody’s industry';
const UNRATED = 'Unrated';

/** A bucket of the industry split: its label as the split shows it. */
export const inIndustry = (label: string) => (m: Membership) => (m.industry || NO_INDUSTRY) === label;
export const inRating = (label: string) => (m: Membership) => (m.rating || UNRATED) === label;
/** A grouped test's group: an industry or an obligor group, as the Indenture drill reads it. */
export const inGroup = (group: string) => (m: Membership) => m.industry === group || m.obligorGroup === group || m.issuer === group;

const ofHolding = (h: Holding): Membership => ({ industry: h.industry, rating: h.ratingMoodys, issuer: h.issuer, obligorGroup: h.obligorGroup });
const ofLeg = (l: HypoLeg): Membership => ({ industry: l.industry, rating: l.ratingMoodys, issuer: l.issuer, obligorGroup: null });

/**
 * Holdings and scored trades that fall in a bucket, largest par after first. A trade in a security the CLO
 * holds joins that holding's row. A sale never takes a row below zero.
 */
export function positionsIn(v: Vehicle, hypo: Hypo | null, inBucket: (m: Membership) => boolean): DrillRow[] {
  const rows = new Map<string, DrillRow>();
  for (const h of v.holdings) {
    if (!inBucket(ofHolding(h))) continue;
    const key = h.securityId || h.positionId;
    const r = rows.get(key);
    if (r) { r.before += h.par; continue; }
    rows.set(key, { key, name: h.name, issuer: h.issuer, securityId: h.securityId, before: h.par, trade: 0, after: 0, held: true, industry: h.industry, rating: h.ratingMoodys });
  }
  for (const l of hypo?.legs ?? []) {
    if (!l.scored || l.par == null || !l.securityId) continue;
    const heldRow = rows.get(l.securityId);
    if (!heldRow && !inBucket(ofLeg(l))) continue;
    if (heldRow) { heldRow.trade += l.par; continue; }
    rows.set(l.securityId, { key: l.securityId, name: l.name || l.query || l.securityId, issuer: l.issuer || '', securityId: l.securityId, before: 0, trade: l.par, after: 0, held: false, industry: l.industry, rating: l.ratingMoodys });
  }
  for (const r of rows.values()) r.after = Math.max(0, r.before + r.trade);
  return [...rows.values()].sort((a, b) => b.after - a.after || b.before - a.before || a.name.localeCompare(b.name));
}
