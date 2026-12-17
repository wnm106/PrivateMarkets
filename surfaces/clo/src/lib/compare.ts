/**
 * The comparison across every CLO, worked out once so the screen and what the assistant is told
 * agree. Each composition view splits every CLO's book the way the Collateral tab does, then lines
 * the splits up: one row per bucket any CLO holds, one cell per CLO, the share of its collateral par.
 * No test is re-scored here; every figure is a sum or a share of values cloBook returned.
 */
import type { Vehicle } from './data';
import { RATING_ORDER, SPREAD_ORDER, byIndustry, byMaturityYear, byRating, bySpread, type Bucket } from './view';

/** The menu over the comparison: the engine's measures, then four splits of the book. */
export const COMPARE_VIEWS = ['measures', 'industry', 'rating', 'maturity', 'spread'] as const;
export type CompareView = (typeof COMPARE_VIEWS)[number];
export const COMPARE_VIEW_LABEL: Record<CompareView, string> = {
  measures: 'Measures', industry: 'Industry', rating: 'Moody’s rating', maturity: 'Maturity', spread: 'Spread',
};
export type CompositionView = Exclude<CompareView, 'measures'>;

const SPLIT: Record<CompositionView, (v: Vehicle) => Bucket[]> = { industry: byIndustry, rating: byRating, maturity: byMaturityYear, spread: bySpread };

export const COMPOSITION_NOTE: Record<CompositionView, string> = {
  industry: 'Funded par by the Moody’s industry of each obligor, as a share of each CLO’s collateral par. Largest first, by the share across the CLOs.',
  rating: 'Funded par by Moody’s facility rating, as a share of each CLO’s collateral par, best rating first.',
  maturity: 'Funded par by the year each loan matures, as a share of each CLO’s collateral par.',
  spread: 'Funded par by spread over the benchmark, in 50 bps bands, as a share of each CLO’s collateral par. Fixed-rate loans have no spread and are listed apart.',
};

export interface CompareRow { key: string; label: string; cells: Array<Bucket | null> }

/** Where a bucket sits in a view whose order is its own (rating, year, band); null for a view ordered by size. */
function position(view: CompositionView, key: string): number | string | null {
  if (view === 'rating') { const i = RATING_ORDER.indexOf(key); return i < 0 ? RATING_ORDER.length : i; }
  if (view === 'spread') return SPREAD_ORDER.indexOf(key);
  if (view === 'maturity') return key;
  return null;
}

/** One row per bucket any of the CLOs holds, one cell per CLO in the order given (null where a CLO holds none). */
export function compareRows(vehicles: readonly Vehicle[], view: CompositionView): CompareRow[] {
  const splits = vehicles.map((v) => new Map(SPLIT[view](v).map((b) => [b.key, b])));
  const rows = new Map<string, CompareRow>();
  splits.forEach((m, i) => {
    for (const b of m.values()) {
      const row = rows.get(b.key) ?? { key: b.key, label: b.label, cells: vehicles.map(() => null) };
      row.cells[i] = b;
      rows.set(b.key, row);
    }
  });
  const size = (r: CompareRow) => r.cells.reduce((s, c) => s + (c?.pct ?? 0), 0);
  return [...rows.values()].sort((a, b) => {
    const pa = position(view, a.key), pb = position(view, b.key);
    if (pa == null || pb == null) return size(b) - size(a);
    return typeof pa === 'number' && typeof pb === 'number' ? pa - pb : String(pa).localeCompare(String(pb));
  });
}
