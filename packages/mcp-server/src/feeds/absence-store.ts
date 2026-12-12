import type { SupabaseClient } from '@supabase/supabase-js';
import { coerceAttributeValue, dayBefore } from './values';
import {
  type AbsenceCandidate,
  type AbsenceChange,
  type AbsencePlan,
  type AbsencePolicy,
  type AbsenceScope,
  type AbsentRecord,
  type HeldLink,
  type HeldValue,
  changesFor,
  choosePolicy,
  guard,
  planDomain,
  readScope,
} from './absence';

/**
 * Reading and writing for records a load does not name (absence.ts holds the rules).
 *
 * Every write goes through the paths a load already uses: a value is ended or
 * changed with golden_master.apply_value_changes (supersede_value), a new value
 * row carries the batch's id, and a link is ended with
 * entity_instances.revise_relationship. Each is journaled on the batch, so
 * load_batch_revert takes it back, and a question asked as of an earlier Known
 * date still gets the answer known then.
 */

const OPEN_SYSTEM_TO = '9999-12-31 23:59:59';
const CHUNK = 150;

export type AbsenceState = 'PLANNED' | 'APPLIED' | 'HELD' | 'KEPT' | 'REVERTED';

export interface AbsenceJournalEntry {
  kind: 'VALUE_SUPERSEDE' | 'LINK_REVISE';
  targetId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

async function pageRows<T = any>(fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await fetchPage(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    const data = (page.data || []) as T[];
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

function chunks<T>(list: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let offset = 0; offset < list.length; offset += size) out.push(list.slice(offset, offset + size));
  return out;
}

const day = (value: unknown) => String(value).slice(0, 10);

/** True when the absence tables are not on this database yet: loads then run as before. */
export function absenceMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === '42703' || error.code === 'PGRST205' || error.code === 'PGRST204'
    || /load_absence_policies|load_batch_absences|absence_scope|absence/.test(error.message || '') && /does not exist|could not find|schema cache/i.test(error.message || '');
}

export async function readAbsenceScope(db: SupabaseClient, clientId: string, mapCode: string): Promise<AbsenceScope | null> {
  const rows = await db.schema('entity_instances').from('feed_maps')
    .select('client_id, absence_scope')
    .eq('map_code', mapCode)
    .or(`client_id.eq.${clientId},client_id.is.null`);
  if (rows.error) {
    if (absenceMissing(rows.error)) return null;
    throw new Error(rows.error.message);
  }
  const list = (rows.data || []) as { client_id: string | null; absence_scope: unknown }[];
  const own = list.find((row) => row.client_id === clientId) || list.find((row) => !row.client_id);
  return own ? readScope(own.absence_scope) : null;
}

function policyFrom(row: any): AbsencePolicy {
  return {
    domainCode: String(row.domain_code),
    clientId: row.client_id || null,
    zeroAttributes: (row.zero_attribute_codes || []).map(String),
    endAttributes: (row.end_attribute_codes || []).map(String),
    endLinks: (row.end_link_codes || []).map(String),
    status: row.status_attribute_code
      ? { attributeCode: String(row.status_attribute_code), closedValue: String(row.status_closed_value), openValue: row.status_open_value ?? null }
      : null,
    description: row.description ?? null,
  };
}

/** Every policy a client sees: its own and the shared ones. */
export async function listAbsencePolicies(db: SupabaseClient, clientId: string): Promise<AbsencePolicy[]> {
  const rows = await db.schema('entity_instances').from('load_absence_policies')
    .select('domain_code, client_id, zero_attribute_codes, end_attribute_codes, end_link_codes, status_attribute_code, status_closed_value, status_open_value, description')
    .eq('is_active', true)
    .or(`client_id.eq.${clientId},client_id.is.null`);
  if (rows.error) {
    if (absenceMissing(rows.error)) return [];
    throw new Error(rows.error.message);
  }
  return (rows.data || []).map(policyFrom);
}

export async function readAbsencePolicy(db: SupabaseClient, clientId: string, domainCode: string): Promise<AbsencePolicy | null> {
  return choosePolicy(await listAbsencePolicies(db, clientId), clientId, domainCode);
}

/** The last promoted load of the same map: its row count, the partitions it named and its As Of. */
export async function previousLoad(db: SupabaseClient, clientId: string, mapCode: string, excludeBatchId?: string | null): Promise<{ rowCount: number | null; partitions: string[] | null; newestAsOf: string | null }> {
  let query = db.schema('entity_instances').from('load_batches')
    .select('id, as_of_date, result, absence, promoted_at')
    .eq('client_id', clientId).eq('map_code', mapCode).eq('status', 'PROMOTED')
    .order('promoted_at', { ascending: false }).limit(20);
  if (excludeBatchId) query = query.neq('id', excludeBatchId);
  const rows = await query;
  if (rows.error) {
    if (absenceMissing(rows.error)) return { rowCount: null, partitions: null, newestAsOf: null };
    throw new Error(rows.error.message);
  }
  const list = (rows.data || []) as any[];
  const last = list[0];
  const newestAsOf = list.reduce<string | null>((max, row) => (!max || day(row.as_of_date) > max ? day(row.as_of_date) : max), null);
  const rowCount = Number(last?.result?.rowCount);
  const partitions = Array.isArray(last?.absence?.partitionCodes) ? (last.absence.partitionCodes as unknown[]).map(String) : null;
  return { rowCount: Number.isFinite(rowCount) && rowCount > 0 ? rowCount : null, partitions, newestAsOf };
}

export interface CandidateQuery {
  clientId: string;
  domainCode: string;
  /** The link that ties a record of the type to its partition, and which end the partition is. */
  relationshipCode: string;
  partitionIsParent: boolean;
  partitions: Map<string, string>;
  sourceId: string;
  asOf: string;
  /** Link types the policy ends, read for each candidate. */
  linkCodes: string[];
  /** Only these records, when applying held closures. */
  onlyIds?: string[];
}

/** Records of the type under the partitions, with what they hold from this source on the As Of date. */
export async function readCandidates(db: SupabaseClient, query: CandidateQuery): Promise<AbsenceCandidate[]> {
  const partitionIds = [...query.partitions.keys()];
  if (partitionIds.length === 0) return [];
  const own = query.partitionIsParent ? 'child_entity_id' : 'parent_entity_id';
  const other = query.partitionIsParent ? 'parent_entity_id' : 'child_entity_id';
  const partitionOf = new Map<string, string>();
  for (const part of chunks(partitionIds)) {
    const links = await pageRows<any>((from, to) => db.schema('entity_instances').from('entity_relationships')
      .select(`id, ${own}, ${other}`)
      .eq('relationship_code', query.relationshipCode)
      .in(other, part)
      .eq('system_to', OPEN_SYSTEM_TO)
      .lte('valid_from', query.asOf)
      .gte('valid_to', query.asOf)
      .order('id')
      .range(from, to));
    for (const link of links) {
      if (!partitionOf.has(link[own])) partitionOf.set(link[own], link[other]);
    }
  }
  let ids = [...partitionOf.keys()];
  if (query.onlyIds) {
    const wanted = new Set(query.onlyIds);
    ids = ids.filter((id) => wanted.has(id));
  }
  if (ids.length === 0) return [];

  const records = new Map<string, { code: string; name: string }>();
  for (const part of chunks(ids)) {
    const found = await db.schema('entity_instances').from('master_entities')
      .select('id, entity_code, entity_name')
      .in('id', part).eq('domain_code', query.domainCode).eq('client_id', query.clientId).eq('is_active', true);
    if (found.error) throw new Error(found.error.message);
    for (const row of (found.data || []) as any[]) records.set(row.id, { code: row.entity_code, name: row.entity_name });
  }
  const recordIds = [...records.keys()];

  const values = new Map<string, HeldValue[]>();
  const attributeIds = new Set<string>();
  const rawValues: any[] = [];
  for (const part of chunks(recordIds)) {
    rawValues.push(...await pageRows<any>((from, to) => db.schema('golden_master').from('entity_attribute_values')
      .select('id, entity_id, attribute_id, valid_from, valid_to, golden_value, golden_value_numeric')
      .in('entity_id', part)
      .eq('source_id', query.sourceId)
      .eq('system_to', OPEN_SYSTEM_TO)
      .lte('valid_from', query.asOf)
      .gte('valid_to', query.asOf)
      .order('id')
      .range(from, to)));
  }
  for (const row of rawValues) attributeIds.add(row.attribute_id);
  const codeOf = await attributeCodes(db, [...attributeIds]);
  for (const row of rawValues) {
    const list = values.get(row.entity_id) || [];
    list.push({
      id: row.id,
      attributeCode: codeOf.get(row.attribute_id) || row.attribute_id,
      validFrom: day(row.valid_from),
      validTo: day(row.valid_to),
      value: row.golden_value ?? null,
      numeric: row.golden_value_numeric ?? null,
    });
    values.set(row.entity_id, list);
  }

  const links = new Map<string, HeldLink[]>();
  const linkCodes = [...new Set([query.relationshipCode, ...query.linkCodes])];
  for (const part of chunks(recordIds)) {
    for (const side of ['child_entity_id', 'parent_entity_id'] as const) {
      const found = await pageRows<any>((from, to) => db.schema('entity_instances').from('entity_relationships')
        .select('id, parent_entity_id, child_entity_id, relationship_code, valid_from, valid_to, metadata')
        .in(side, part)
        .in('relationship_code', linkCodes)
        .eq('system_to', OPEN_SYSTEM_TO)
        .lte('valid_from', query.asOf)
        .gte('valid_to', query.asOf)
        .order('id')
        .range(from, to));
      for (const row of found) {
        const entityId = row[side];
        const list = links.get(entityId) || [];
        if (!list.some((link) => link.id === row.id)) {
          list.push({ id: row.id, relationshipCode: row.relationship_code, validFrom: day(row.valid_from), validTo: day(row.valid_to), feedMap: row.metadata?.feed_map ?? null });
        }
        links.set(entityId, list);
      }
    }
  }

  return recordIds.map((entityId) => {
    const partitionId = partitionOf.get(entityId)!;
    return {
      entityId,
      code: records.get(entityId)!.code,
      name: records.get(entityId)!.name,
      partitionId,
      partitionCode: query.partitions.get(partitionId) || partitionId,
      values: values.get(entityId) || [],
      links: links.get(entityId) || [],
    };
  });
}

async function attributeCodes(db: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunks(ids, 200)) {
    const found = await db.schema('metadata_register').from('attribute_register').select('id, attribute_code').in('id', part);
    if (found.error) throw new Error(found.error.message);
    for (const row of (found.data || []) as any[]) out.set(row.id, row.attribute_code);
  }
  return out;
}

async function attributesByCode(db: SupabaseClient, codes: string[]): Promise<Map<string, { id: string; dataType: string }>> {
  const out = new Map<string, { id: string; dataType: string }>();
  if (codes.length === 0) return out;
  const found = await db.schema('metadata_register').from('attribute_register').select('id, attribute_code, data_type').in('attribute_code', codes);
  if (found.error) throw new Error(found.error.message);
  for (const row of (found.data || []) as any[]) out.set(row.attribute_code, { id: row.id, dataType: row.data_type });
  return out;
}

export interface WriteContext {
  clientId: string;
  sourceId: string;
  precedenceRank: number;
  asOf: string;
  batchId: string | null;
  actorId: string | null;
  mapCode: string;
}

const VALUE_COLUMNS = 'id, entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, golden_value_numeric, golden_value_date, valid_from, valid_to, precedence_rank, metadata, period_grain, statement_basis';

/**
 * Close the records: what each one's changes say, as of the file's As Of, known
 * from now. Returns the journal entries to keep on the batch and any errors.
 * A change whose row is no longer current is skipped: something wrote it since
 * the plan was made, and the newer knowledge wins.
 */
export async function writeAbsences(db: SupabaseClient, records: AbsentRecord[], context: WriteContext): Promise<{ journal: AbsenceJournalEntry[]; errors: string[]; written: number }> {
  const journal: AbsenceJournalEntry[] = [];
  const errors: string[] = [];
  let written = 0;
  if (records.length === 0) return { journal, errors, written };
  const ended = dayBefore(context.asOf);
  const now = new Date().toISOString();
  const metadata = { absent_from_load: true, feed_map: context.mapCode };

  const statusCodes = [...new Set(records.flatMap((record) => record.changes.filter((change) => change.kind === 'STATUS').map((change) => change.attributeCode)))];
  const zeroCodes = [...new Set(records.flatMap((record) => record.changes.filter((change) => change.kind === 'ZERO').map((change) => change.attributeCode)))];
  const meta = await attributesByCode(db, [...statusCodes, ...zeroCodes]);

  const valueIds = records.flatMap((record) => record.changes.flatMap((change) => ('valueId' in change && change.valueId ? [change.valueId] : [])));
  const rows = new Map<string, any>();
  for (const part of chunks(valueIds)) {
    const found = await db.schema('golden_master').from('entity_attribute_values').select(VALUE_COLUMNS).in('id', part).eq('system_to', OPEN_SYSTEM_TO);
    if (found.error) throw new Error(found.error.message);
    for (const row of (found.data || []) as any[]) rows.set(row.id, row);
  }

  type Item = { change: { op: 'supersede'; id: string; patch: Record<string, unknown> }; before: Record<string, unknown>; after: Record<string, unknown> };
  const supersedes: Item[] = [];
  const inserts: Record<string, unknown>[] = [];
  const coerce = (attributeCode: string, raw: string) => {
    const type = meta.get(attributeCode)?.dataType || 'STRING';
    const coerced = coerceAttributeValue(raw, type);
    if (!coerced || 'error' in coerced) return { golden_value: raw, golden_value_numeric: null, golden_value_date: null };
    return { golden_value: coerced.golden_value, golden_value_numeric: coerced.golden_value_numeric, golden_value_date: coerced.golden_value_date };
  };
  const newRow = (entityId: string, attributeId: string, value: Record<string, unknown>, validTo: string, like?: any) => ({
    entity_id: entityId,
    client_id: context.clientId,
    attribute_id: attributeId,
    source_id: context.sourceId,
    golden_source_id: context.sourceId,
    ...value,
    valid_from: context.asOf,
    valid_to: validTo,
    last_received_at: now,
    precedence_rank: like?.precedence_rank ?? context.precedenceRank,
    metadata,
    ...(like?.period_grain ? { period_grain: like.period_grain } : {}),
    ...(like?.statement_basis ? { statement_basis: like.statement_basis } : {}),
    ...(context.batchId ? { load_batch_id: context.batchId } : {}),
    ...(context.actorId ? { created_by: context.actorId, updated_by: context.actorId } : {}),
  });
  /** Set a held value to a new one from the As Of date: in place when it starts then, else end it and write the new one after. */
  const replaceFromAsOf = (row: any, value: Record<string, unknown>) => {
    const before = { golden_value: row.golden_value ?? null, golden_value_numeric: row.golden_value_numeric ?? null, golden_value_date: row.golden_value_date ?? null, valid_to: day(row.valid_to) };
    if (day(row.valid_from) >= context.asOf) {
      supersedes.push({ change: { op: 'supersede', id: row.id, patch: { ...value, last_received_at: now, metadata: { ...(row.metadata || {}), ...metadata } } }, before, after: value });
      return;
    }
    supersedes.push({ change: { op: 'supersede', id: row.id, patch: { valid_to: ended } }, before, after: { valid_to: ended } });
    inserts.push(newRow(row.entity_id, row.attribute_id, value, day(row.valid_to), row));
  };

  const links: { record: AbsentRecord; change: Extract<AbsenceChange, { kind: 'END_LINK' }> }[] = [];
  for (const record of records) {
    for (const change of record.changes) {
      if (change.kind === 'END_LINK') {
        links.push({ record, change });
        continue;
      }
      if (change.kind === 'STATUS' && !change.valueId) {
        const attribute = meta.get(change.attributeCode);
        if (!attribute) {
          errors.push(`${record.code}: status field ${change.attributeCode} was not found.`);
          continue;
        }
        inserts.push(newRow(record.entityId, attribute.id, coerce(change.attributeCode, change.to), '9999-12-31'));
        continue;
      }
      const row = change.valueId ? rows.get(change.valueId) : null;
      if (!row) continue;
      if (change.kind === 'END') {
        if (day(row.valid_from) >= context.asOf) continue;
        supersedes.push({ change: { op: 'supersede', id: row.id, patch: { valid_to: ended } }, before: { valid_to: day(row.valid_to) }, after: { valid_to: ended } });
      } else if (change.kind === 'ZERO') {
        replaceFromAsOf(row, coerce(change.attributeCode, '0'));
      } else if (change.kind === 'STATUS') {
        replaceFromAsOf(row, coerce(change.attributeCode, change.to));
      }
    }
  }

  // Periods end before the rows that follow them are written.
  for (const part of chunks(supersedes, 250)) {
    const answer = await db.schema('golden_master').rpc('apply_value_changes', {
      p_items: part.map((item) => item.change),
      p_load_batch_id: context.batchId,
    });
    if (answer.error) {
      errors.push(`${part.length} closing ${part.length === 1 ? 'change' : 'changes'} could not be written: ${answer.error.message}`);
      continue;
    }
    const answers = (answer.data || []) as { id?: string | null; error?: string }[];
    part.forEach((item, index) => {
      const result = answers[index];
      if (!result?.id) {
        errors.push(result?.error || 'A closing change was not written');
        return;
      }
      written += 1;
      journal.push({ kind: 'VALUE_SUPERSEDE', targetId: item.change.id, before: item.before, after: { ...item.after, replacement_id: result.id } });
    });
  }
  for (const part of chunks(inserts, 200)) {
    const inserted = await db.schema('golden_master').from('entity_attribute_values').insert(part);
    if (inserted.error) errors.push(`${part.length} closing ${part.length === 1 ? 'value' : 'values'} could not be written: ${inserted.error.message}`);
    else written += part.length;
  }
  for (const { record, change } of links) {
    const revised = await db.schema('entity_instances').rpc('revise_relationship', { p_id: change.linkId, p_valid_to: ended });
    if (revised.error) {
      errors.push(`${record.code}: the ${change.relationshipCode} link could not be ended: ${revised.error.message}`);
      continue;
    }
    const after = Array.isArray(revised.data) ? revised.data[0] : revised.data;
    written += 1;
    journal.push({ kind: 'LINK_REVISE', targetId: change.linkId, before: { id: change.linkId, valid_to: '9999-12-31' }, after: { id: after?.id, valid_to: ended } });
  }
  return { journal, errors, written };
}

/** Write a load's absence outcome on its batch: one row per record, and the batch's summary. */
export async function saveAbsenceOutcome(
  db: SupabaseClient,
  batchId: string,
  clientId: string,
  plan: LoadAbsencePlan,
  state: (record: AbsentRecord) => AbsenceState,
  reasons: Map<string, string | null> = new Map(),
): Promise<void> {
  const summary = {
    sourceId: plan.sourceId,
    asOf: plan.asOf,
    domains: plan.domains,
    reopened: plan.reopened.length,
    held: plan.held,
    warnings: plan.warnings,
    partitions: plan.partitions,
    partitionCodes: [...new Set(plan.partitions.map((count) => count.partitionCode))],
    absent: plan.absent.length,
  };
  const saved = await db.schema('entity_instances').from('load_batches').update({ absence: summary }).eq('id', batchId).eq('client_id', clientId);
  if (saved.error) {
    if (absenceMissing(saved.error)) return;
    throw new Error(saved.error.message);
  }
  const cleared = await db.schema('entity_instances').from('load_batch_absences').delete().eq('batch_id', batchId);
  if (cleared.error) throw new Error(cleared.error.message);
  const rows = plan.absent.map((record) => ({
    batch_id: batchId,
    client_id: clientId,
    domain_code: record.domainCode,
    entity_id: record.entityId,
    entity_code: record.code,
    entity_name: record.name,
    partition_entity_id: record.partitionId,
    partition_code: record.partitionCode,
    changes: record.changes,
    state: state(record),
    reason: reasons.get(record.entityId) ?? null,
  }));
  for (const part of chunks(rows, 200)) {
    const inserted = await db.schema('entity_instances').from('load_batch_absences').insert(part);
    if (inserted.error) throw new Error(inserted.error.message);
  }
}

export interface StoredAbsence {
  id: string;
  domainCode: string;
  entityId: string;
  entityCode: string | null;
  entityName: string | null;
  partitionEntityId: string | null;
  partitionCode: string | null;
  changes: AbsenceChange[];
  state: AbsenceState;
  reason: string | null;
}

export async function listBatchAbsences(db: SupabaseClient, batchId: string): Promise<StoredAbsence[]> {
  const rows = await pageRows<any>((from, to) => db.schema('entity_instances').from('load_batch_absences')
    .select('id, domain_code, entity_id, entity_code, entity_name, partition_entity_id, partition_code, changes, state, reason')
    .eq('batch_id', batchId)
    .order('partition_code').order('entity_code')
    .range(from, to)).catch((error: Error) => {
    if (/load_batch_absences/.test(error.message)) return [];
    throw error;
  });
  return rows.map((row) => ({
    id: row.id,
    domainCode: row.domain_code,
    entityId: row.entity_id,
    entityCode: row.entity_code,
    entityName: row.entity_name,
    partitionEntityId: row.partition_entity_id ?? null,
    partitionCode: row.partition_code,
    changes: (row.changes || []) as AbsenceChange[],
    state: row.state,
    reason: row.reason,
  }));
}

/** Records closed by an earlier load, and not reverted since, among these ids. */
export async function closedBefore(db: SupabaseClient, clientId: string, entityIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks(entityIds)) {
    const found = await db.schema('entity_instances').from('load_batch_absences')
      .select('entity_id').eq('client_id', clientId).eq('state', 'APPLIED').in('entity_id', part);
    if (found.error) {
      if (absenceMissing(found.error)) return out;
      throw new Error(found.error.message);
    }
    for (const row of (found.data || []) as any[]) out.add(row.entity_id);
  }
  return out;
}

export { changesFor };

export interface ScopeDomainInput {
  domainCode: string;
  partitionDomain: string;
  relationshipCode: string;
  partitionIsParent: boolean;
  /** Partitions the file names: id to code. */
  partitions: Map<string, string>;
  /** Records the file names, by id. */
  named: Set<string>;
}

export interface LoadAbsenceInput {
  clientId: string;
  mapCode: string;
  scope: AbsenceScope;
  domains: ScopeDomainInput[];
  sourceId: string;
  asOf: string;
  rowCount: number;
  /** The batch this load writes, left out of "the last load of this map". */
  batchId?: string | null;
}

export interface LoadAbsencePlan extends AbsencePlan {
  /** Records the file names again that an earlier load closed: status set back to open where the policy has one. */
  reopened: AbsentRecord[];
  /** How the scope was read, so held closures can be worked out again when a person applies them. */
  sourceId: string;
  asOf: string;
  domains: { domainCode: string; relationshipCode: string; partitionIsParent: boolean }[];
}

/**
 * Which records in the scope the file leaves out, what closing each changes, and
 * whether the closures wait for a person. Reads; writes nothing.
 */
export async function planLoadAbsences(db: SupabaseClient, input: LoadAbsenceInput): Promise<LoadAbsencePlan> {
  const policies = await listAbsencePolicies(db, input.clientId);
  const absent: AbsentRecord[] = [];
  const reopened: AbsentRecord[] = [];
  const partitions: AbsencePlan['partitions'] = [];
  const warnings: string[] = [];
  for (const domain of input.domains) {
    const policy = choosePolicy(policies, input.clientId, domain.domainCode);
    if (!policy || !(policy.zeroAttributes.length || policy.endAttributes.length || policy.endLinks.length || policy.status)) {
      warnings.push(`The map says its files are complete for ${domain.domainCode}, but no absence policy says what a missing ${domain.domainCode} means. Nothing was closed.`);
      continue;
    }
    const candidates = await readCandidates(db, {
      clientId: input.clientId,
      domainCode: domain.domainCode,
      relationshipCode: domain.relationshipCode,
      partitionIsParent: domain.partitionIsParent,
      partitions: domain.partitions,
      sourceId: input.sourceId,
      asOf: input.asOf,
      linkCodes: policy.endLinks,
    });
    const planned = planDomain({ domainCode: domain.domainCode, policy, asOf: input.asOf, mapCode: input.mapCode, candidates, named: domain.named, partitions: domain.partitions });
    absent.push(...planned.absent);
    partitions.push(...planned.partitions);

    // Back in the file after an earlier load closed them.
    const namedCandidates = candidates.filter((candidate) => domain.named.has(candidate.entityId));
    const back = await closedBefore(db, input.clientId, namedCandidates.map((candidate) => candidate.entityId));
    if (back.size > 0) {
      warnings.push(`${back.size} ${domain.domainCode} ${back.size === 1 ? 'record' : 'records'} closed by an earlier file ${back.size === 1 ? 'is' : 'are'} in this one again. If ${back.size === 1 ? 'it was' : 'they were'} never closed, the earlier file was short: revert its closures.`);
    }
    if (policy.status?.openValue) {
      for (const candidate of namedCandidates) {
        const status = candidate.values.find((value) => value.attributeCode === policy.status!.attributeCode && value.validFrom <= input.asOf && value.validTo >= input.asOf);
        if (!status || status.value !== policy.status.closedValue) continue;
        reopened.push({
          domainCode: domain.domainCode,
          entityId: candidate.entityId,
          code: candidate.code,
          name: candidate.name,
          partitionId: candidate.partitionId,
          partitionCode: candidate.partitionCode,
          changes: [{ kind: 'STATUS', attributeCode: policy.status.attributeCode, valueId: status.id, from: status.value, to: policy.status.openValue, validFrom: status.validFrom, validTo: status.validTo }],
        });
      }
    }
  }
  const previous = await previousLoad(db, input.clientId, input.mapCode, input.batchId);
  const checked = guard({
    scope: input.scope,
    partitions,
    rowCount: input.rowCount,
    previousRowCount: previous.rowCount,
    previousPartitions: previous.partitions,
    newerAsOf: previous.newestAsOf && previous.newestAsOf > input.asOf ? previous.newestAsOf : null,
  });
  return {
    absent,
    reopened,
    partitions,
    held: absent.length > 0 ? checked.held : [],
    warnings: [...warnings, ...checked.warnings],
    sourceId: input.sourceId,
    asOf: input.asOf,
    domains: input.domains.map((domain) => ({ domainCode: domain.domainCode, relationshipCode: domain.relationshipCode, partitionIsParent: domain.partitionIsParent })),
  };
}

export interface StoredAbsenceSummary {
  sourceId: string;
  asOf: string;
  domains: { domainCode: string; relationshipCode: string; partitionIsParent: boolean }[];
  held: string[];
  warnings: string[];
  partitions: AbsencePlan['partitions'];
  partitionCodes: string[];
  absent: number;
  reopened?: number;
}

/**
 * Work out again what closing these records changes, from the data as it is now, at the
 * batch's As Of. Used when a person applies closures a guardrail held: a record named by
 * a later file, or closed since, has nothing left to change and is skipped.
 */
export async function recheckAbsences(
  db: SupabaseClient,
  clientId: string,
  mapCode: string,
  summary: StoredAbsenceSummary,
  rows: StoredAbsence[],
  partitionIds: Map<string, string>,
): Promise<AbsentRecord[]> {
  const policies = await listAbsencePolicies(db, clientId);
  const out: AbsentRecord[] = [];
  for (const domain of summary.domains) {
    const mine = rows.filter((row) => row.domainCode === domain.domainCode);
    if (mine.length === 0) continue;
    const policy = choosePolicy(policies, clientId, domain.domainCode);
    if (!policy) continue;
    const candidates = await readCandidates(db, {
      clientId,
      domainCode: domain.domainCode,
      relationshipCode: domain.relationshipCode,
      partitionIsParent: domain.partitionIsParent,
      partitions: partitionIds,
      sourceId: summary.sourceId,
      asOf: summary.asOf,
      linkCodes: policy.endLinks,
      onlyIds: mine.map((row) => row.entityId),
    });
    for (const candidate of candidates) {
      const changes = changesFor(candidate, policy, summary.asOf, mapCode);
      if (changes.length === 0) continue;
      out.push({ domainCode: domain.domainCode, entityId: candidate.entityId, code: candidate.code, name: candidate.name, partitionId: candidate.partitionId, partitionCode: candidate.partitionCode, changes });
    }
  }
  return out;
}
