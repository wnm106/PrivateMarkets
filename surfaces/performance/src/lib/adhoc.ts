/**
 * The ad hoc tab's selection and its rows: what a selection asks the book for, and the rows
 * it shows per period. Server-safe (no React): the tab and its published data both read it.
 */
import type { Book, Dimension, Filter, Group, WindowInput } from './data';
import { contextFor, type Ctx } from './view';

export type Mode = 'all' | 'only' | 'except';
export interface Pick { mode: Mode; values: string[] }
export interface CustomPeriod { key: string; label: string; start: string; end: string }
export interface AdhocSpec {
  funds: Pick;
  deals: Pick;
  sectors: Pick;
  periods: string[];
  custom: CustomPeriod[];
  groupBy: Extract<Dimension, 'FAMILY' | 'FUND' | 'DEAL' | 'SECTOR' | 'POSITION'>;
  /** The figures shown in each period. They change the table only, not what is measured. */
  measures: MeasureKey[];
}

export type MeasureKey = 'paidIn' | 'grossIrr' | 'moic' | 'netIrr' | 'gain' | 'dpi';
export const MEASURES: Array<{ key: MeasureKey; label: string; basis: 'gross' | 'net'; metric: 'paidIn' | 'irr' | 'moic' | 'gain' | 'dpi' }> = [
  { key: 'paidIn', label: 'Start + in', basis: 'gross', metric: 'paidIn' },
  { key: 'grossIrr', label: 'Gross IRR', basis: 'gross', metric: 'irr' },
  { key: 'moic', label: 'MOIC', basis: 'gross', metric: 'moic' },
  { key: 'netIrr', label: 'Net IRR', basis: 'net', metric: 'irr' },
  { key: 'gain', label: 'Gain $', basis: 'gross', metric: 'gain' },
  { key: 'dpi', label: 'DPI', basis: 'gross', metric: 'dpi' },
];

export const STANDARD_PERIODS = [
  { key: 'ITD', label: 'Inception to date' },
  { key: 'LTM', label: 'Last 12 months' },
  { key: 'YTD', label: 'Year to date' },
  { key: 'QTD', label: 'Quarter to date' },
];

export const GROUP_BY: Array<{ key: AdhocSpec['groupBy']; label: string }> = [
  { key: 'FAMILY', label: 'Fund family' },
  { key: 'FUND', label: 'Fund vehicle' },
  { key: 'DEAL', label: 'Deal' },
  { key: 'SECTOR', label: 'Industry' },
  { key: 'POSITION', label: 'Position' },
];

export const DEFAULT_SPEC: AdhocSpec = {
  funds: { mode: 'all', values: [] },
  deals: { mode: 'all', values: [] },
  sectors: { mode: 'all', values: [] },
  periods: STANDARD_PERIODS.map((p) => p.key),
  custom: [],
  groupBy: 'FAMILY',
  measures: ['paidIn', 'grossIrr', 'netIrr'],
};

const pickFilter = (pick: Pick): { include?: string[]; exclude?: string[] } => (
  pick.mode === 'only' && pick.values.length ? { include: pick.values } : pick.mode === 'except' && pick.values.length ? { exclude: pick.values } : {}
);

/** The query a spec asks for: the filter, and the periods in the order shown. */
export function specRequest(spec: AdhocSpec, asOf: string): { filter: Filter | null; windows: WindowInput[] } {
  const f = pickFilter(spec.funds);
  const d = pickFilter(spec.deals);
  const s = pickFilter(spec.sectors);
  const filter: Filter = {
    ...(f.include ? { includeFundIds: f.include } : {}), ...(f.exclude ? { excludeFundIds: f.exclude } : {}),
    ...(d.include ? { includeDealIds: d.include } : {}), ...(d.exclude ? { excludeDealIds: d.exclude } : {}),
    ...(s.include ? { includeSectors: s.include } : {}), ...(s.exclude ? { excludeSectors: s.exclude } : {}),
  };
  const standard = STANDARD_PERIODS.filter((p) => spec.periods.includes(p.key)).map((p) => ({ key: p.key, label: p.label, startDate: startOf(p.key, asOf), endDate: asOf }));
  const custom = spec.custom.filter((c) => c.end).map((c) => ({ key: c.key, label: c.label, startDate: c.start || null, endDate: c.end }));
  return { filter: Object.keys(filter).length ? filter : null, windows: [...standard, ...custom] };
}

/** The day before a standard period starts (the formula's opening day). */
function startOf(key: string, asOf: string): string | null {
  const [y, m, d] = asOf.split('-').map(Number);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  if (key === 'YTD') return iso(new Date(Date.UTC(y, 0, 0)));
  if (key === 'QTD') return iso(new Date(Date.UTC(y, Math.floor((m - 1) / 3) * 3, 0)));
  if (key === 'LTM') return iso(new Date(Date.UTC(y - 1, m - 1, d)));
  return null;
}

/** What a spec asks the book for. Rows and measures only arrange the answer. */
export const queryKey = (spec: AdhocSpec) => JSON.stringify({ funds: spec.funds, deals: spec.deals, sectors: spec.sectors, periods: spec.periods, custom: spec.custom });
export const isDefaultSpec = (spec: AdhocSpec) => queryKey(spec) === queryKey(DEFAULT_SPEC);

/** One row of the comparison: a group and its figures in each period. */
export interface AdhocRow { key: string; label: string; entityId: string | null; cells: Array<{ ctx: Ctx; group: Group | undefined }> }

export function adhocRows(book: Book, groupBy: AdhocSpec['groupBy']): { total: AdhocRow; rows: AdhocRow[]; ctxs: Ctx[] } {
  const ctxs = book.windows.map((w) => contextFor(book, w));
  const keys = new Map<string, { label: string; entityId: string | null; size: number }>();
  ctxs.forEach((ctx, i) => {
    for (const g of ctx.window.groups.filter((x) => x.dimension === groupBy)) {
      const seen = keys.get(g.key);
      const size = i === 0 ? (g.gross?.paidIn ?? 0) + (g.net?.paidIn ?? 0) : 0;
      keys.set(g.key, { label: g.label, entityId: g.entityId, size: (seen?.size ?? 0) + size });
    }
  });
  const rows = [...keys.entries()].sort((a, b) => b[1].size - a[1].size || a[1].label.localeCompare(b[1].label))
    .map(([key, info]) => ({ key, label: info.label, entityId: info.entityId, cells: ctxs.map((ctx) => ({ ctx, group: ctx.group(groupBy, key) })) }));
  const total = { key: 'TOTAL', label: 'Selection total', entityId: null, cells: ctxs.map((ctx) => ({ ctx, group: ctx.window.total })) };
  return { total, rows, ctxs };
}
