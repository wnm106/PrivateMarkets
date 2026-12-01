/**
 * Bind every example report's subjects: run the template's queries for each
 * subject through report_grid as a signed-in member, at the run's As Of date
 * and one knowledge instant, and record where each value came from. The whole
 * read happens in one READ ONLY transaction that is rolled back.
 *
 *   npx tsx src/examples/extract.ts      -> out/examples/data/<template>.<subject>.json
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DataQuerySpec } from '../../../../packages/graphql/src/lib/data-query-engine.ts';
import { runSpec, type Dates } from '../bind.ts';
import { signIn, withReader } from '../db.ts';
import { IC_DECK_QUERIES, INVESTOR_QUERIES, POSITION_QUERIES } from './queries.ts';

export const DATA_DIR = path.resolve(import.meta.dirname, '../../out/examples/data');

export interface Source { source: string; sourceCode: string; precedence: number | null; validFrom: string; knownFrom: string; manual: boolean; competing: number }
export interface BoundSubject {
  template: string;
  subject: { id: string; code: string; name: string; domain: string };
  dates: Dates;
  readAs: string;
  readAt: string;
  results: Record<string, { rows: Array<Record<string, any>>; total: number; summary: any; spec: DataQuerySpec }>;
  /** `${entityId}|${ATTRIBUTE}` -> the winning source of that value at the run's dates. */
  sources: Record<string, Source>;
  attributeNames: Record<string, string>;
}

const RUNS: Array<{ template: string; queries: DataQuerySpec[]; asOf: string; subjects: string[] }> = [
  { template: 'ic-deck', queries: IC_DECK_QUERIES, asOf: '2026-11-30', subjects: [] /* every deal with a memo: filled below */ },
  { template: 'positions', queries: POSITION_QUERIES, asOf: '2026-09-30', subjects: ['TRP-OHA-SPCF', 'HSCF2-FUND'] },
  { template: 'investor', queries: INVESTOR_QUERIES, asOf: '2026-09-30', subjects: ['HSCF2-FUND', 'HALY-FUND-MDL-ON'] },
];

fs.mkdirSync(DATA_DIR, { recursive: true });
const knowledgeDate = new Date().toISOString();

await withReader(async (q, who) => {
  // The IC deck's population: every deal that has an investment memo.
  RUNS[0].subjects = (await q(`
    SELECT DISTINCT d.entity_code FROM entity_instances.master_entities d
    JOIN entity_instances.entity_relationships r ON r.child_entity_id = d.id AND r.relationship_code = 'MEMO_POINT_DEAL' AND r.system_to >= '9999-01-01'
    WHERE d.client_id = $1 AND d.domain_code = 'DEAL' AND d.is_active ORDER BY 1`, [who.clientId])).map((r) => r.entity_code);
  const codes = RUNS.flatMap((r) => r.subjects);
  const subjects = new Map((await q(`SELECT id, entity_code, entity_name, domain_code FROM entity_instances.master_entities WHERE client_id = $1 AND entity_code = ANY($2)`, [who.clientId, codes])).map((r) => [r.entity_code, r]));
  const names = Object.fromEntries((await q(`SELECT attribute_code, attribute_name FROM metadata_register.attribute_register`)).map((r) => [r.attribute_code, r.attribute_name]));

  await signIn(q, who.userId);
  const bound: BoundSubject[] = [];
  for (const run of RUNS) {
    for (const code of run.subjects) {
      const s = subjects.get(code);
      if (!s) throw new Error(`No record ${code}`);
      const dates = { asOfDate: run.asOf, knowledgeDate };
      const results: BoundSubject['results'] = {};
      const t0 = performance.now();
      for (const spec of run.queries) {
        const r = await runSpec(q, spec, s.id, dates);
        results[spec.key] = { rows: r.rows, total: r.total, summary: r.summary, spec };
      }
      bound.push({
        template: run.template,
        subject: { id: s.id, code, name: s.entity_name, domain: s.domain_code },
        dates,
        readAs: 'signed-in member of the client (row security applies)',
        readAt: new Date().toISOString(),
        results,
        sources: {},
        attributeNames: names,
      });
      console.log(`${run.template} ${code}: ${Object.entries(results).map(([k, v]) => `${k} ${v.total}`).join(', ')} (${(performance.now() - t0).toFixed(0)} ms)`);
    }
  }

  // Sources for every bound value: which source won, its precedence, and when it was valid and known.
  // Read as the backend, but only for records the member's reads returned above.
  await q('RESET ROLE');
  for (const b of bound) {
    const pairs: Array<[string, string]> = [];
    for (const { rows } of Object.values(b.results))
      for (const row of rows)
        for (const [k, v] of Object.entries(row)) {
          if (v === null || v === undefined || k === 'entity_id' || k.endsWith('entity_id') || ['domain_code', 'entity_code', 'entity_name'].includes(k)) continue;
          const dot = k.indexOf('.');
          const entityId = dot < 0 ? row.entity_id : row[`${k.slice(0, dot)}.entity_id`];
          const attr = dot < 0 ? k : k.slice(dot + 1);
          if (entityId && !attr.startsWith('entity_')) pairs.push([entityId, attr]);
        }
    if (!pairs.length) continue;
    const rows = await q(`
      SELECT v.entity_id::text, a.attribute_code, coalesce(sr.source_name, sr.source_code, 'Unknown') source, sr.source_code, v.precedence_rank,
             v.valid_from::text, v.system_from::text, v.is_manual_override, coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(v.competing_values) = 'array' THEN v.competing_values END), 0) competing
      FROM unnest($1::uuid[], $2::text[]) AS p(entity_id, attribute_code)
      JOIN metadata_register.attribute_register a ON a.attribute_code = p.attribute_code
      JOIN golden_master.entity_attribute_values v ON v.entity_id = p.entity_id AND v.attribute_id = a.id
       AND v.valid_from <= $3::date AND v.valid_to > $3::date AND v.system_from <= $4::timestamptz AND v.system_to > $4::timestamptz
      LEFT JOIN entity_instances.source_registry sr ON sr.id = coalesce(v.golden_source_id, v.source_id)`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1]), b.dates.asOfDate, b.dates.knowledgeDate]);
    for (const r of rows)
      b.sources[`${r.entity_id}|${r.attribute_code}`] = { source: r.source, sourceCode: r.source_code, precedence: r.precedence_rank, validFrom: r.valid_from, knownFrom: r.system_from, manual: r.is_manual_override, competing: r.competing };
  }

  for (const b of bound) fs.writeFileSync(path.join(DATA_DIR, `${b.template}.${b.subject.code}.json`), JSON.stringify(b));
  console.log(`wrote ${bound.length} bound subjects to ${DATA_DIR}`);
});
