/**
 * The bind step of a report run (docs/REPORT_BUILDER.md): every query of a
 * definition, run from the subject record through `report_grid` as the caller, so
 * row security and tenancy apply to every read. A query with `per` runs once for
 * each row of the query it names, starting at that row's record.
 *
 * The run reads at one As Of date and one exact knowledge instant, both kept with
 * the run so it can be read again as it was.
 */
import { loadAccountingBook } from './accounting/read';
import { accountingTabs } from './accounting/tabs';
import { ACCOUNTING_READERS, isAccountingReader, readerPeriodStart } from './accounting/report-readers';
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

  const results: Record<string, DataRow[]> = {};
  // Reader queries read the subject's books: one load of the book for each basis and period asked for, shared by its readers.
  const readers = def.queries.filter((q) => q.reader && isAccountingReader(q.reader));
  const books = new Map<string, Promise<ReturnType<typeof accountingTabs> | null>>();
  await limited(readers, CONCURRENCY, async (q) => {
    const basis = q.basis || 'GAAP';
    const named = q.periodFrom && opts.params && typeof opts.params[q.periodFrom] === 'string' ? opts.params[q.periodFrom] : q.periodFrom;
    const from = readerPeriodStart(asOfDate, named);
    const key = `${basis}|${from}`;
    if (!books.has(key)) {
      reads.calls++;
      books.set(key, loadAccountingBook(supabase, subject.entity_id, basis, from, asOfDate).then((view) => accountingTabs(view)).catch((e) => {
        problems.push(`${q.key}: ${(e as Error).message}`);
        return null;
      }));
    }
    const tabs = await books.get(key)!;
    const reader = ACCOUNTING_READERS[q.reader!];
    const rows = tabs ? reader.rows(tabs).slice(0, Math.min(q.limit ?? MAX_QUERY_ROWS, MAX_QUERY_ROWS)) : [];
    for (const field of reader.fields) attributeNames[field.code] = attributeNames[field.code] || field.name;
    reads.rows += rows.length;
    results[q.key] = rows;
  });

  const top = def.queries.filter((q) => !q.per && !q.reader);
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

  const listLabels = await readListLabels(supabase, Object.keys(attributeNames), problems);
  reads.ms = Date.now() - started;
  return {
    data: {
      subject: { id: subject.entity_id, code: subject.entity_code, name: subject.entity_name, domain: subject.domain_code },
      dates: { asOfDate, knowledgeDate },
      params: opts.params,
      results,
      perRow,
      attributeNames,
      listLabels,
    },
    problems,
    reads,
  };
}

/**
 * The names of every value on the reference lists of the fields a report read: code to
 * name, and each name to itself, so a value saved as its name is shown as it is. A code
 * two lists name differently is left out, and shown as words.
 */
export async function readListLabels(supabase: any, attributeCodes: string[], problems: string[]): Promise<Record<string, string>> {
  if (!attributeCodes.length) return {};
  try {
    const { data: attrs, error } = await supabase.from('attribute_register').select('reference_list_code').in('attribute_code', attributeCodes).not('reference_list_code', 'is', null);
    if (error) throw new Error(error.message);
    const listCodes = [...new Set((attrs ?? []).map((a: { reference_list_code: string }) => a.reference_list_code))];
    if (!listCodes.length) return {};
    const lists = await supabase.schema('metadata_register').from('reference_lists').select('id').in('list_code', listCodes);
    if (lists.error) throw new Error(lists.error.message);
    const ids = (lists.data ?? []).map((l: { id: string }) => l.id);
    if (!ids.length) return {};
    const values = await supabase.schema('metadata_register').from('reference_list_values').select('value_code, value_label').in('list_id', ids);
    if (values.error) throw new Error(values.error.message);
    const out: Record<string, string> = {};
    const clash = new Set<string>();
    for (const v of (values.data ?? []) as Array<{ value_code: string; value_label: string | null }>) {
      if (!v.value_code || !v.value_label) continue;
      for (const key of [v.value_code, v.value_label]) {
        if (out[key] !== undefined && out[key] !== v.value_label) clash.add(key);
        out[key] = v.value_label;
      }
    }
    for (const key of clash) delete out[key];
    return out;
  } catch (e) {
    problems.push(`Reference list names could not be read, so listed values show as words: ${(e as Error).message}`);
    return {};
  }
}
