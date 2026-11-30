/**
 * The drift series and the opportunity columns, as the Drift and Opportunities tabs draw them.
 * Server-safe: no React, so the tabs' story can be built on the server from the same functions.
 */
import type { Drift, Kpi, MetricChange, Opportunity, Vehicle } from './data';
import { juniorOc, kpiKey } from './view';

export interface Series { key: string; label: string; metric: Kpi['metric']; direction: 'MAX' | 'MIN'; values: Array<Kpi | null> }

/** One line per measure across the points, in the order of the latest point. */
export function driftSeries(drift: Drift): Series[] {
  const last = drift.points[drift.points.length - 1];
  if (!last) return [];
  return last.kpis.map((k) => ({
    key: kpiKey(k), label: k.label, metric: k.metric, direction: k.direction,
    values: drift.points.map((p) => p.kpis.find((x) => kpiKey(x) === kpiKey(k)) ?? null),
  }));
}

/** The change from the first point to the last, signed so that positive is better. */
export function improvement(s: Series): number | null {
  const first = s.values.find((v) => v?.value != null)?.value;
  const last = [...s.values].reverse().find((v) => v?.value != null)?.value;
  if (first == null || last == null) return null;
  return s.direction === 'MIN' ? last - first : first - last;
}

/** The measures shown as columns, by what the engine tags them. The junior OC is picked per CLO. */
export function opportunityColumns(v: Vehicle): Array<{ key: string; label: string; pick: (o: Opportunity) => MetricChange | undefined }> {
  const junior = juniorOc(v);
  const by = (metric: string, rank: number | null = null) => (o: Opportunity) => o.score?.changes.find((c) => c.metric === metric && (rank == null || c.rank === rank));
  return [
    { key: 'WARF', label: 'WARF', pick: by('WARF') },
    { key: 'WAS', label: 'WAS', pick: by('WAS') },
    { key: 'WAL', label: 'WAL', pick: by('WAL') },
    { key: 'CCC', label: 'CCC', pick: by('CCC') },
    { key: 'DIVERSITY', label: 'Diversity', pick: by('DIVERSITY') },
    ...(junior ? [{ key: 'OC', label: junior.label, pick: by('OC', junior.rank) }] : []),
  ];
}
