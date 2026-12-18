/**
 * The records in one group of the data quality review plan, with each one's
 * failing value. A rule group's come from the dashboard read the plan was built
 * from; a missing-value group's from dq_availability_detail. Shared by the
 * reviewer's plan tools and the full pass, so both see the same records.
 */
import { findingKeyOf, type PlanGroup } from './dq-review-plan';

type Row = Record<string, any>;

export interface MemberRow {
  id: string;
  code: string | null;
  name: string | null;
  domainCode: string | null;
  /** The failing value; null for a missing one. */
  value: string | null;
}

/** How many missing-value groups are read at once. */
const MISSING_AT_ONCE = 4;

export async function groupMembers(
  supabase: any,
  dashboard: Row,
  group: Pick<PlanGroup, 'kind' | 'ruleCode' | 'domainCode' | 'attributeCode'> & { key?: string },
  asOf: string | null,
  entityIds: readonly string[] = [],
): Promise<MemberRow[]> {
  const only = entityIds.length > 0 ? new Set(entityIds.map(String)) : null;
  if (group.kind === 'PATTERN') {
    // A data pattern's records are the ones its profile found, kept with the finding (dashboard.patterns, read with them).
    const findingKey = findingKeyOf(group.key || '');
    const finding = ((dashboard.patterns as Row[] | undefined) || []).find((row) => String(row.key || '').toUpperCase() === findingKey);
    return ((finding?.members as Row[] | undefined) || [])
      .filter((row) => row.id && (!only || only.has(String(row.id))))
      .map((row) => ({ id: String(row.id), code: row.code ?? null, name: row.name ?? null, domainCode: group.domainCode ?? null, value: row.value === null || row.value === undefined ? null : String(row.value) }));
  }
  if (group.kind === 'RULE') {
    const rule = ((dashboard.quality as Row[] | undefined) || []).find((row) => String(row.ruleCode || '').toUpperCase() === group.ruleCode?.toUpperCase());
    return ((rule?.failingEntities as Row[] | undefined) || [])
      .filter((row) => (!group.domainCode || !row.domainCode || row.domainCode === group.domainCode) && (!only || only.has(String(row.id))))
      .map((row) => ({ id: String(row.id), code: row.entityCode ?? null, name: row.entityName ?? null, domainCode: row.domainCode ?? null, value: row.actualValue === null || row.actualValue === undefined ? null : String(row.actualValue) }));
  }
  const { data, error } = await supabase.rpc('dq_availability_detail', {
    p_attribute_code: group.attributeCode,
    p_domain_code: group.domainCode,
    p_from_date: null,
    p_to_date: asOf,
    p_knowledge_date: null,
    // One record's page reads that record alone.
    p_entity_id: only && only.size === 1 ? [...only][0] : null,
  });
  if (error) throw error;
  return (((data as Row | null)?.missingEntities as Row[] | undefined) || [])
    .filter((row) => !only || only.has(String(row.id)))
    .map((row) => ({ id: String(row.id), code: row.entityCode ?? null, name: row.entityName ?? null, domainCode: row.domainCode ?? null, value: null }));
}

/** Every group's records, a few missing-value reads at a time. */
export async function allGroupMembers(supabase: any, dashboard: Row, groups: readonly PlanGroup[], asOf: string | null, entityIds: readonly string[] = []): Promise<Map<string, MemberRow[]>> {
  const out = new Map<string, MemberRow[]>();
  for (const group of groups.filter((candidate) => candidate.kind === 'RULE' || candidate.kind === 'PATTERN')) out.set(group.key, await groupMembers(supabase, dashboard, group, asOf, entityIds));
  const missing = groups.filter((candidate) => candidate.kind === 'MISSING');
  for (let start = 0; start < missing.length; start += MISSING_AT_ONCE) {
    const batch = missing.slice(start, start + MISSING_AT_ONCE);
    const rows = await Promise.all(batch.map((group) => groupMembers(supabase, dashboard, group, asOf, entityIds)));
    batch.forEach((group, index) => out.set(group.key, rows[index]));
  }
  return out;
}
