import type { Actor } from './workflow/engine';

/**
 * What was recorded in a brief's window, for the kinds of record a persona
 * watches. Read with query_data as the person, so their grants apply and the
 * reads go through the platform's value readers:
 *
 *   touched  values received in the window, by kind of record (records, values)
 *   new      records known now that were not known when the window opened
 *            (the same count at two knowledge times)
 *   names    the records with the most values received, for the analyst to open
 *
 * A received value may be the same value delivered again, so "touched" is
 * activity, not proof of change. "new" is.
 */

export interface ChangeTools {
  run(name: string, args: Record<string, unknown>, actor: Actor, need: 'read'): Promise<unknown>;
}

export interface DomainChange {
  domain: string;
  records: number;
  values: number;
  /** Records known now and not at the start of the window. Null when it could not be counted. */
  added: number | null;
  /** The records with the most values received, by name. */
  names: Array<{ name: string; id: string; values: number }>;
}

export interface ChangeScan {
  since: string;
  until: string;
  domains: DomainChange[];
  problems: string[];
}

const DOMAINS_LISTED = 8;
const NAMES_PER_DOMAIN = 12;

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  const rows = result && typeof result === 'object' ? (result as Record<string, unknown>).rows : null;
  return Array.isArray(rows) ? (rows.filter((row) => row && typeof row === 'object') as Array<Record<string, unknown>>) : [];
}

function errorOf(result: unknown): string | null {
  const error = result && typeof result === 'object' ? (result as Record<string, unknown>).error : null;
  return typeof error === 'string' && error ? error : null;
}

/** matchedEntities of the one dataset an entity query returns. */
export function matchedOf(result: unknown): number | null {
  const datasets = result && typeof result === 'object' ? (result as Record<string, unknown>).datasets : null;
  if (!datasets || typeof datasets !== 'object') return null;
  for (const dataset of Object.values(datasets as Record<string, unknown>)) {
    const matched = dataset && typeof dataset === 'object' ? Number((dataset as Record<string, unknown>).matchedEntities) : NaN;
    if (Number.isFinite(matched)) return matched;
  }
  return null;
}

/** The attribute codes in the given display sections, so only changes the reader cares about are counted. Null when they could not be read. */
export async function sectionCodes(tools: ChangeTools, actor: Actor, sections: string[]): Promise<string[] | null> {
  if (sections.length === 0) return null;
  try {
    const result = (await tools.run('get_attribute_metadata', { displaySections: sections }, actor, 'read')) as { attributes?: Array<{ attribute_code?: string }> };
    const codes = (result?.attributes || []).map((row) => String(row.attribute_code || '')).filter(Boolean);
    return codes.length > 0 ? [...new Set(codes)] : null;
  } catch {
    return null;
  }
}

export async function scanChanges(tools: ChangeTools, actor: Actor, domains: string[], since: Date, until: Date, sections: string[] = []): Promise<ChangeScan> {
  const scan: ChangeScan = { since: since.toISOString(), until: until.toISOString(), domains: [], problems: [] };
  if (domains.length === 0) return scan;
  const query = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    tools.run('query_data', { query: JSON.stringify(body), ...extra }, actor, 'read');
  // Only the fields in the reader's focus sections: an edited contract or memo is not counted.
  const codes = await sectionCodes(tools, actor, sections);
  const scope = codes ? { attributeCodes: codes } : {};
  const received = { field: 'received_at', op: 'gte', value: scan.since };

  let byDomain: Array<Record<string, unknown>> = [];
  try {
    const result = await query({
      grain: 'value',
      ...scope,
      filters: [received, { field: 'domain_code', op: 'in', value: domains }],
      groupBy: ['domain_code'],
      metrics: [
        { alias: 'values', agg: 'COUNT' },
        { alias: 'records', agg: 'COUNT_DISTINCT', field: 'entity_id' },
      ],
    });
    const problem = errorOf(result);
    if (problem) scan.problems.push(`What was received could not be read: ${problem}`);
    byDomain = rowsOf(result);
  } catch (error) {
    scan.problems.push(`What was received could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }

  const touched = byDomain
    .map((row) => ({ domain: String(row.domain_code || ''), records: Number(row.records) || 0, values: Number(row.values) || 0 }))
    .filter((row) => row.domain && row.records > 0)
    // The persona's own order: what it cares about first.
    .sort((a, b) => domains.indexOf(a.domain) - domains.indexOf(b.domain))
    .slice(0, DOMAINS_LISTED);

  scan.domains = await Promise.all(
    touched.map(async (row): Promise<DomainChange> => {
      const count = (knowledgeDate?: string) =>
        query({ grain: 'entity', key: 'n', start: 'DOMAIN', domainCode: row.domain, limit: 1 }, knowledgeDate ? { knowledgeDate } : {}).then(matchedOf, () => null);
      const [now, before, names] = await Promise.all([
        count(),
        count(scan.since),
        query({
          grain: 'value',
          ...scope,
          filters: [received, { field: 'domain_code', op: 'eq', value: row.domain }],
          groupBy: ['entity_name', 'entity_id'],
          metrics: [{ alias: 'values', agg: 'COUNT' }],
          orderBy: [{ field: 'values', dir: 'desc' }],
          limit: NAMES_PER_DOMAIN,
        }).then(rowsOf, () => []),
      ]);
      return {
        ...row,
        added: now !== null && before !== null ? Math.max(0, now - before) : null,
        names: names
          .slice(0, NAMES_PER_DOMAIN)
          .map((name) => ({ name: String(name.entity_name || ''), id: String(name.entity_id || ''), values: Number(name.values) || 0 }))
          .filter((name) => name.name),
      };
    }),
  );
  return scan;
}

/** The scan as the analyst reads it. */
export function scanText(scan: ChangeScan): string {
  const lines = [`# What was recorded from ${scan.since.slice(0, 10)} to ${scan.until.slice(0, 10)}`];
  if (scan.domains.length === 0) lines.push('Nothing was recorded in the window for the kinds of record this brief watches.');
  for (const domain of scan.domains) {
    const added = domain.added === null ? '' : domain.added > 0 ? `, ${domain.added} new record${domain.added === 1 ? '' : 's'}` : ', no new records';
    lines.push(`- ${domain.domain}: ${domain.records} record${domain.records === 1 ? '' : 's'} received values (${domain.values} values)${added}.`);
    if (domain.names.length > 0) lines.push(`  Most activity: ${domain.names.map((name) => `${name.name} [${name.id}]`).join('; ')}`);
  }
  for (const problem of scan.problems) lines.push(`- ${problem}`);
  lines.push('', 'Received values include values delivered again unchanged. Before calling something new or changed, open it and compare with the prior period (compare_asof, get_temporal_history, or query_data with knowledgeDate set to the window start).');
  return lines.join('\n');
}
