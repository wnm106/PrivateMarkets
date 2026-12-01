/**
 * The bind step: run a template's data queries (DataQuerySpec, the same spec
 * narratives and dashboards use) through public.report_grid as the signed-in
 * member, and keep, for every value, where it came from.
 */
import { specToGridRequest, type DataQuerySpec } from '../../../packages/graphql/src/lib/data-query-engine.ts';
import { signIn, withReader } from './db.ts';

export interface Dates { asOfDate: string; knowledgeDate: string }
export type Rows = Array<Record<string, any>>;
export interface QueryRun { rows: Rows; total: number; summary: Record<string, any> | null; columns: any[] }
export type Q = (sql: string, params?: unknown[]) => Promise<any[]>;

export async function runSpec(q: Q, spec: DataQuerySpec, contextId: string | null, dates: Dates, params: Record<string, any> = {}): Promise<QueryRun> {
  const rows: Rows = [];
  let total = 0;
  let summary = null;
  let columns: any[] = [];
  for (let offset = 0; ; offset += 500) {
    const request = { ...specToGridRequest({ ...spec, limit: 500 }, contextId, params, dates.asOfDate, dates.knowledgeDate), offset };
    const [{ grid }] = await q('SELECT public.report_grid($1::jsonb) AS grid', [JSON.stringify(request)]);
    rows.push(...(grid.rows ?? []));
    total = grid.total ?? rows.length;
    summary = summary ?? grid.summary ?? null;
    columns = grid.columns ?? columns;
    if (rows.length >= total || !(grid.rows ?? []).length) break;
  }
  return { rows, total, summary, columns };
}

/** Open a read-only, signed-in session and hand back a query runner. */
export async function session<T>(fn: (q: Q, run: (spec: DataQuerySpec, contextId: string | null, dates: Dates) => Promise<QueryRun>) => Promise<T>): Promise<T> {
  return withReader(async (q, who) => {
    await signIn(q, who.userId);
    return fn(q, (spec, ctx, dates) => runSpec(q, spec, ctx, dates));
  });
}
