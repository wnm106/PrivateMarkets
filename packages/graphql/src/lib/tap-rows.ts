/**
 * The rows behind the add-in's table functions (docs/EXCEL_ADDIN.md, "Tables that follow
 * a record"): one query of a published report template, run for a record, at a date.
 * The template's queries are the curated paths (company to deals to tranches, company to
 * reported quarters), so a workbook names a query rather than spelling a path out.
 *
 * Every read is the caller's own, so row security applies. Each distinct
 * (template, query, record, date) is read once per call.
 */
import { formatValue } from './report-engine/format';
import { runGrid, specToGridRequest, type DataQuerySpec } from './data-query-engine';
import { knowledgeInstant } from './temporal-attributes';

export interface TapRowsRequest {
  templateId: string;
  query: string;
  /** The record's code, or its name. */
  record: string;
  asOfDate?: string | null;
}

export interface TapRowsResult {
  ok: boolean;
  /** 'value' for a request that cannot be right (a missing argument, an unknown query), 'na' otherwise. */
  error: string | null;
  message: string | null;
  /** The query's rows, numbers and ISO dates raw, coded values the template prints as words as those words. */
  rows: Array<Record<string, unknown>> | null;
  /** How many rows the query matched, which can be more than it returned. */
  total: number;
  /** The fields each row can have: the query's select. */
  fields: string[] | null;
  recordName: string | null;
}

/** Most rows one query returns to Excel. */
export const MAX_TAP_ROWS = 500;
/** Most distinct queries in one call. */
export const MAX_TAP_ROW_REQUESTS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Formats whose words come from the value's reference list: Excel gets the words. Quarters and dates stay dates. */
const TEXT_FORMATS = /^words/;

interface Template {
  domains: string[];
  queries: DataQuerySpec[];
  /** Each query's field formats, from the template's columns, lines and cards that show the field bare. */
  formats: Map<string, Map<string, string>>;
}

const fail = (error: 'value' | 'na', message: string): TapRowsResult => ({ ok: false, error, message, rows: null, total: 0, fields: null, recordName: null });

/** For each query, the format the template gives each field it shows bare (`TRANCHE_SIZE`, `deal.DEAL_STRATEGY`). */
export function fieldFormats(definition: any): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const keys = new Set<string>((definition?.queries ?? []).map((q: any) => q.key));
  const note = (query: string, field: string, format: unknown) => {
    if (typeof format !== 'string' || !format) return;
    let m = out.get(query);
    if (!m) out.set(query, (m = new Map()));
    if (!m.has(field)) m.set(field, format);
  };
  const walk = (node: any, from: string | null) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, from));
    const here = typeof node.from === 'string' && keys.has(node.from) ? node.from : from;
    if (typeof node.value === 'string') {
      const v = node.value.trim();
      const dot = v.indexOf('.');
      if (dot > 0 && keys.has(v.slice(0, dot)) && /^[\w.]+$/.test(v)) note(v.slice(0, dot), v.slice(dot + 1), node.format);
      else if (here && /^[A-Za-z_][\w.]*$/.test(v)) note(here, v, node.format);
    }
    if (typeof node.category === 'string' && here) note(here, node.category, node.categoryFormat);
    for (const [k, child] of Object.entries(node)) if (k !== 'queries' && typeof child === 'object') walk(child, here);
  };
  walk(definition?.body, null);
  return out;
}

/** A field's value as Excel should get it: a coded value the template prints as words, as those words. */
export function cellValue(value: unknown, format: string | undefined): unknown {
  if (value === null || value === undefined || value === '') return null;
  if (format && TEXT_FORMATS.test(format)) return formatValue(value, format, '');
  return value;
}

async function loadTemplate(supabase: any, id: string): Promise<Template | string> {
  if (!UUID.test(id)) return 'The template id is not an id. Point at the Template id cell on Live settings.';
  const { data, error } = await supabase.from('report_templates').select('domain_code, exposed_domains, definition').eq('id', id).maybeSingle();
  if (error) return `The report template could not be read: ${error.message}`;
  if (!data?.definition) return 'No such report template, or you cannot read it.';
  return {
    domains: [data.domain_code, ...(data.exposed_domains ?? [])],
    queries: data.definition.queries ?? [],
    formats: fieldFormats(data.definition),
  };
}

async function findRecord(supabase: any, record: string, domains: string[]): Promise<{ id: string; code: string; name: string } | string> {
  const pick = (rows: any[] | null) => (rows ?? []).filter((r) => domains.includes(r.domain_code));
  for (const column of ['entity_code', 'entity_name']) {
    const { data, error } = await supabase
      .from('entity_master')
      .select('entity_id, entity_code, entity_name, domain_code')
      .ilike(column, record.replace(/[\\%_]/g, (c) => `\\${c}`))
      .eq('is_active', true)
      .limit(5);
    if (error) return `The record could not be read: ${error.message}`;
    const found = pick(data);
    if (found.length === 1) return { id: found[0].entity_id, code: found[0].entity_code, name: found[0].entity_name };
    if (found.length > 1) return `More than one ${domains[0].toLowerCase()} is called "${record}". Use its code: ${found.map((r) => r.entity_code).join(', ')}.`;
  }
  return `No ${domains.join(' or ').toLowerCase()} record is "${record}".`;
}

export async function resolveTapRows(supabase: any, requests: TapRowsRequest[], knowledgeDate?: string | null): Promise<TapRowsResult[]> {
  if (requests.length > MAX_TAP_ROW_REQUESTS) throw new Error(`At most ${MAX_TAP_ROW_REQUESTS} table requests at a time.`);
  const kd = knowledgeInstant(knowledgeDate ?? undefined);
  const templates = new Map<string, Promise<Template | string>>();
  const records = new Map<string, Promise<{ id: string; code: string; name: string } | string>>();
  const today = new Date().toISOString().slice(0, 10);

  return Promise.all(requests.map(async (req): Promise<TapRowsResult> => {
    const record = String(req.record ?? '').trim();
    const query = String(req.query ?? '').trim();
    if (!record) return fail('value', 'Pick a record.');
    if (!query) return fail('value', 'Name one of the template’s queries.');
    const asOf = req.asOfDate ? String(req.asOfDate).slice(0, 10) : today;
    if (!DATE.test(asOf)) return fail('value', 'As of must be a date.');
    if (!templates.has(req.templateId)) templates.set(req.templateId, loadTemplate(supabase, String(req.templateId ?? '')));
    const template = await templates.get(req.templateId)!;
    if (typeof template === 'string') return fail('value', template);
    const spec = template.queries.find((q) => q.key === query);
    if (!spec) return fail('value', `The template has no query "${query}". It has ${template.queries.map((q) => q.key).join(', ')}.`);
    if ((spec as any).per) return fail('value', `"${query}" runs once for each row of another query, so it cannot be read on its own.`);
    const recordKey = `${req.templateId}|${record.toLowerCase()}`;
    if (!records.has(recordKey)) records.set(recordKey, findRecord(supabase, record, template.domains));
    const found = await records.get(recordKey)!;
    if (typeof found === 'string') return fail('na', found);
    try {
      const params = { entityId: found.id, entityCode: found.code, asOfDate: asOf };
      const limit = Math.min(spec.limit ?? MAX_TAP_ROWS, MAX_TAP_ROWS);
      const grid = await runGrid(supabase, specToGridRequest({ ...spec, limit }, found.id, params, asOf, kd));
      const formats = template.formats.get(query) ?? new Map<string, string>();
      const rows = (grid.rows ?? []).map((row: Record<string, unknown>) => {
        const out: Record<string, unknown> = {};
        for (const [field, value] of Object.entries(row)) out[field] = cellValue(value, formats.get(field));
        return out;
      });
      const fields = [...new Set(['entity_code', 'entity_name', ...(spec.select ?? []), ...rows.flatMap((row: Record<string, unknown>) => Object.keys(row))])];
      return { ok: true, error: null, message: null, rows, total: grid.total ?? rows.length, fields, recordName: found.name };
    } catch (e) {
      return fail('na', (e as Error).message || 'The rows could not be read.');
    }
  }));
}
