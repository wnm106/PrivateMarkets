/**
 * The bind step of a report run (docs/REPORT_BUILDER.md): every query of a
 * definition, run from the subject record through `report_grid` as the caller, so
 * row security and tenancy apply to every read. A query with `per` runs once for
 * each row of the query it names, starting at that row's record.
 *
 * The run reads at one As Of date and one exact knowledge instant, both kept with
 * the run so it can be read again as it was.
 */
import { runGrid, specToGridRequest, MAX_ROW_LIMIT, type DataQuerySpec } from './data-query-engine';
import { knowledgeInstant } from './temporal-attributes';
import type { BoundData, DataRow } from './report-engine/bindings';
import type { ReportDefinition } from './report-engine/definition';

/** Bumped when the engine would lay out the same definition and data differently. Kept with each run. */
export const REPORT_ENGINE_VERSION = '1.0';

/** No query of a report reads more rows than this; a larger one is cut and the run says so. */
export const MAX_QUERY_ROWS = 5000;
const CONCURRENCY = 6;

export interface BindOptions {
  asOfDate: string;
  knowledgeDate?: string | null;
  params?: Record<string, unknown>;
}

export interface BindResult {
  data: BoundData;
  problems: string[];
  /** Grid calls made, and how long the reads took. */
  reads: { calls: number; rows: number; ms: number };
}

export class ReportAccessError extends Error {}

async function limited<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export async function bindReport(supabase: any, def: ReportDefinition, subjectId: string, opts: BindOptions): Promise<BindResult> {
  const started = Date.now();
  const problems: string[] = [];
  const reads = { calls: 0, rows: 0, ms: 0 };

  const { data: subject, error } = await supabase
    .from('entity_master')
    .select('entity_id, entity_code, entity_name, domain_code')
    .eq('entity_id', subjectId)
    .maybeSingle();
  if (error) throw new Error(`The record could not be read: ${error.message}`);
  if (!subject) throw new ReportAccessError('The record could not be found, or you cannot read it.');
  const domains = [def.domainCode, ...(def.exposedDomains ?? [])];
  if (!domains.includes(subject.domain_code)) {
    throw new ReportAccessError(`${def.name} is for ${domains.join(' or ')} records; ${subject.entity_name} is a ${subject.domain_code}.`);
  }

  const asOfDate = opts.asOfDate;
  const knowledgeDate = knowledgeInstant(opts.knowledgeDate);
  const params = { ...(opts.params ?? {}), entityId: subject.entity_id, entityCode: subject.entity_code, asOfDate };
  const attributeNames: Record<string, string> = {};

  const read = async (spec: DataQuerySpec, contextId: string): Promise<DataRow[]> => {
    const rows: DataRow[] = [];
    const limit = Math.min(spec.limit ?? MAX_QUERY_ROWS, MAX_QUERY_ROWS);
    try {
      for (let offset = 0; rows.length < limit; offset += MAX_ROW_LIMIT) {
        const request = { ...specToGridRequest({ ...spec, limit: Math.min(MAX_ROW_LIMIT, limit - rows.length) }, contextId, params, asOfDate, knowledgeDate), offset };
        reads.calls++;
        const grid = await runGrid(supabase, request);
        for (const c of grid.columns ?? []) if (c.code && c.name) attributeNames[c.code.includes('.') ? c.code.slice(c.code.indexOf('.') + 1) : c.code] = c.name;
        rows.push(...(grid.rows ?? []));
        if (!grid.rows?.length || rows.length >= (grid.total ?? 0)) {
          if ((grid.total ?? 0) > limit) problems.push(`${spec.key}: ${grid.total} rows, cut to ${limit}.`);
          break;
        }
      }
    } catch (e) {
      problems.push(`${spec.key}: ${(e as Error).message}`);
    }
    reads.rows += rows.length;
    return rows;
  };

  const top = def.queries.filter((q) => !q.per);
  const results: Record<string, DataRow[]> = {};
  await limited(top, CONCURRENCY, async (q) => {
    results[q.key] = await read(q, subject.entity_id);
  });

  const perRow: Record<string, Record<string, DataRow[]>> = {};
  for (const q of def.queries.filter((x) => x.per)) {
    const parents = results[q.per!] ?? [];
    perRow[q.key] = {};
    await limited(parents, CONCURRENCY, async (row) => {
      perRow[q.key][row.entity_id] = await read(q, row.entity_id);
    });
  }

  reads.ms = Date.now() - started;
  return {
    data: {
      subject: { id: subject.entity_id, code: subject.entity_code, name: subject.entity_name, domain: subject.domain_code },
      dates: { asOfDate, knowledgeDate },
      params: opts.params,
      results,
      perRow,
      attributeNames,
    },
    problems,
    reads,
  };
}
