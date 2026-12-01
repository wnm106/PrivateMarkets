/**
 * IRR and MOIC over a period, solved by golden_master.period_returns as the caller.
 *
 * Each figure reads every cash flow behind it, and a signed-in statement stops after 8 seconds.
 * So each record's figure is its own statement: a large deal asked for all at once passes that
 * limit, while each of its figures alone is well inside it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEntities } from './fund-surface';

export interface PeriodReturn {
  entityId: string;
  attributeCode: string;
  startDate: string | null;
  endDate: string;
  value: number | null;
}

/** Statements in flight at once. More run no sooner on the database and each takes longer. */
const AT_ONCE = 2;

export async function loadPeriodReturns(
  supabase: SupabaseClient,
  args: { entityIds: string[]; attributeCodes: string[]; startDate: string | null; endDate: string },
): Promise<PeriodReturn[]> {
  if (!args.entityIds.length || !args.attributeCodes.length) return [];
  const [records, definitions] = await Promise.all([
    loadEntities(supabase, [...new Set(args.entityIds)]),
    supabase.from('calc_definitions').select('attribute_code, domain_code').in('attribute_code', args.attributeCodes),
  ]);
  if (definitions.error) throw new Error(definitions.error.message);
  // Only a record's own entity type has the figure, as period_returns joins them.
  const jobs = records.flatMap((record) => (definitions.data || [])
    .filter((definition) => definition.domain_code === record.domain_code)
    .map((definition) => ({ entityId: record.id, attributeCode: definition.attribute_code as string })));

  const out: PeriodReturn[] = [];
  let next = 0;
  let failed = false;
  const work = async () => {
    while (next < jobs.length && !failed) {
      const job = jobs[next];
      next += 1;
      const { data, error } = await supabase.schema('golden_master').rpc('period_returns', {
        p_entity_ids: [job.entityId],
        p_attribute_codes: [job.attributeCode],
        p_start: args.startDate,
        p_end: args.endDate,
      });
      if (error) {
        failed = true;
        throw new Error(error.message);
      }
      for (const row of (data || []) as Array<{ entity_id: string; attribute_code: string; value: number | string | null }>) {
        out.push({
          entityId: row.entity_id,
          attributeCode: row.attribute_code,
          startDate: args.startDate,
          endDate: args.endDate,
          value: row.value == null ? null : Number(row.value),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return out;
}
