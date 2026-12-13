import type { SupabaseClient } from '@supabase/supabase-js';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import { previewImportInstance, processImportInstance } from './import-instances';
import {
  batchesMissing,
  insertChunks,
  planDrift,
  resultDigest,
  type CellEdit,
  type RecordEvent,
  type ResultDigest,
  type ValueEvent,
} from './load-batch-store';
import type { ColumnAssignment } from './suggest';
import {
  listBatchAbsences,
  recheckAbsences,
  saveAbsenceOutcome,
  writeAbsences,
  type LoadAbsencePlan,
  type StoredAbsence,
  type StoredAbsenceSummary,
} from './absence-store';
import { writeJournal } from './load-batch-store';
import type { EntityResolution, EntityResolutionDecision, FeedLoadResult } from './types';
import { coerceAttributeValue } from './values';
import {
  BatchQualityError,
  checkBatchQuality,
  promoteBlockers,
  type BatchQuality,
  type BatchStatus,
} from '@tapestrai/graphql/src/lib/batch-quality';

// The data quality gate is shared with bundle drafts (packages/graphql/src/lib/batch-quality.ts).
export {
  QUALITY_PAUSES_MS,
  mergeQuality,
  promoteBlockers,
  type BatchQuality,
  type BatchStatus,
  type QualityFailure,
} from '@tapestrai/graphql/src/lib/batch-quality';

/**
 * Staging a load.
 *
 * Stage runs the loader without writing and keeps what it would do. The staged
 * values are checked against the data quality rules as the records would stand,
 * a person can correct a value, and Promote runs the real loader on the same
 * file with those corrections. Nothing is live until then. Revert takes a
 * promoted batch back.
 */

export const NOT_SET_UP = 'Staging is not set up on this database yet. Apply supabase/migrations/20261119100000_load_batches.sql.';

export interface BatchSummary {
  id: string;
  importInstanceId: string | null;
  fileName: string;
  mapCode: string | null;
  sourceCode: string | null;
  asOfDate: string;
  origin: 'STAGED' | 'DIRECT';
  status: BatchStatus;
  stagedAt: string;
  promotedAt: string | null;
  revertedAt: string | null;
  plan: ResultDigest | null;
  result: ResultDigest | null;
  drift: string[];
  overrideReason: string | null;
  errorMessage: string | null;
  revertResult: RevertResult | null;
  editCount: number;
}

export interface RevertResult {
  valuesRetired: number;
  valuesLeft: number;
  changesRestored: number;
  changesLeft: number;
  linksRemoved: number;
  recordsDeactivated: number;
  recordsLeft: number;
}

export interface StagedValue {
  id: string;
  recordId: string;
  domainCode: string;
  fileCode: string;
  entityName: string;
  attributeCode: string;
  validFrom: string;
  action: 'INSERT' | 'UPDATE' | 'UNCHANGED';
  rawValue: string | null;
  proposedValue: string | null;
  currentValue: string | null;
  editedRaw: string | null;
  editedValue: string | null;
  editReason: string | null;
  editable: boolean;
}

export interface BatchDetail extends BatchSummary {
  records: { created: number; matched: number };
  values: { added: number; changed: number; unchanged: number; edited: number };
  quality: BatchQuality | null;
  /** Why the batch cannot be promoted as it stands. Empty when it can. */
  blockedBy: string[];
  /** Records in the map's scope that the file leaves out (docs/LOAD_ABSENCE.md). Null when the map has no scope. */
  absence: BatchAbsence | null;
}

export interface BatchAbsence {
  /** Why closing them waits for a person. Empty: they close when the batch is promoted (or closed when it was). */
  held: string[];
  warnings: string[];
  partitions: StoredAbsenceSummary['partitions'];
  reopened: number;
  records: StoredAbsence[];
}

export type StageOutcome =
  | { kind: 'staged'; batch: BatchDetail }
  | { kind: 'needs_resolution'; resolutions: EntityResolution[] };

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

function fail(error: { code?: string; message?: string } | null, fallback: string): never {
  if (batchesMissing(error)) throw new Error(NOT_SET_UP);
  throw new Error(error?.message || fallback);
}

const SUMMARY_COLUMNS = 'id, import_instance_id, file_name, map_code, source_code, as_of_date, origin, status, staged_at, promoted_at, reverted_at, plan, result, drift, override_reason, error_message, revert_result';

function toSummary(row: any, editCount = 0): BatchSummary {
  return {
    id: row.id,
    importInstanceId: row.import_instance_id || null,
    fileName: row.file_name,
    mapCode: row.map_code || null,
    sourceCode: row.source_code || null,
    asOfDate: String(row.as_of_date).slice(0, 10),
    origin: row.origin,
    status: row.status,
    stagedAt: row.staged_at,
    promotedAt: row.promoted_at || null,
    revertedAt: row.reverted_at || null,
    plan: row.plan || null,
    result: row.result || null,
    drift: Array.isArray(row.drift) ? row.drift : [],
    overrideReason: row.override_reason || null,
    errorMessage: row.error_message || null,
    revertResult: row.revert_result || null,
    editCount,
  };
}

async function readBatch(db: SupabaseClient, id: string, clientId: string): Promise<any> {
  const row = await db.schema('entity_instances').from('load_batches').select('*').eq('id', id).eq('client_id', clientId).maybeSingle();
  if (row.error) fail(row.error, 'The batch could not be read');
  if (!row.data) throw new Error('Batch not found');
  return row.data;
}

async function countValues(db: SupabaseClient, batchId: string, filter: (query: any) => any): Promise<number> {
  const query = filter(db.schema('entity_instances').from('load_batch_values').select('id', { count: 'exact', head: true }).eq('batch_id', batchId));
  const counted = await query;
  if (counted.error) fail(counted.error, 'The staged values could not be counted');
  return counted.count || 0;
}

/** Run the data quality checks on the records a staged batch changes, a chunk at a time. */
/**
 * The matched records a batch leaves as they are, as staging counted them (saved on its plan).
 * Undefined for a batch staged before staging counted them: the check counts them then.
 */
function unchangedOnPlan(plan: unknown): number | undefined {
  const known = (plan as { unchangedRecords?: unknown } | null)?.unchangedRecords;
  return typeof known === 'number' ? known : undefined;
}

export async function batchQuality(
  id: string,
  clientId: string,
  client?: SupabaseClient,
  known: { unchangedRecords?: number } = {},
  pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<BatchQuality> {
  const db = useClient(client);
  let quality: BatchQuality;
  try {
    quality = await checkBatchQuality(db, id, clientId, known, pause);
  } catch (error) {
    if (error instanceof BatchQualityError) fail(error.cause, 'The data quality checks could not be run');
    throw error;
  }
  // Each failing value is tied back to its cell in the file, so the screen can show where it was read.
  const ids = [...new Set(quality.failures.map((item) => item.valueId).filter((value): value is string => Boolean(value)))];
  if (ids.length > 0) {
    const origins = await db.schema('entity_instances').from('load_batch_values').select('id, origin_row, origin_column').in('id', ids.slice(0, 500));
    const byId = new Map((origins.data || []).map((row: any) => [row.id, row]));
    for (const failure of quality.failures) {
      const origin = failure.valueId ? byId.get(failure.valueId) : null;
      failure.originRow = origin?.origin_row ?? null;
      failure.originColumn = origin?.origin_column ?? null;
    }
  }
  return quality;
}

/**
 * The checks kept with a staged batch, or run now and kept. Showing a batch
 * then does not run every rule again; a correction clears what was kept.
 */
async function keptQuality(db: SupabaseClient, row: any, clientId: string): Promise<BatchQuality> {
  if (row.quality) return row.quality as BatchQuality;
  const quality = await batchQuality(row.id, clientId, db, { unchangedRecords: unchangedOnPlan(row.plan) });
  const kept = await db.schema('entity_instances').from('load_batches')
    .update({ quality, quality_checked_at: new Date().toISOString() })
    .eq('id', row.id).eq('client_id', clientId).eq('status', 'STAGED');
  // A database without the column yet still answers; it only runs the checks each time.
  if (kept.error && !/quality/.test(kept.error.message || '')) fail(kept.error, 'The data quality checks could not be kept');
  return quality;
}

interface StagedSummary {
  records: { created: number; matched: number };
  values: { added: number; changed: number; unchanged: number; edited: number };
}

/** What a batch staged, counted from its staged rows. */
async function countStaged(db: SupabaseClient, row: any): Promise<StagedSummary> {
  const id = row.id as string;
  const [created, matched, added, changed, unchanged, edited] = await Promise.all([
    db.schema('entity_instances').from('load_batch_records').select('id', { count: 'exact', head: true }).eq('batch_id', id).eq('action', 'CREATE'),
    db.schema('entity_instances').from('load_batch_records').select('id', { count: 'exact', head: true }).eq('batch_id', id).eq('action', 'MATCH'),
    countValues(db, id, (query) => query.eq('action', 'INSERT')),
    countValues(db, id, (query) => query.eq('action', 'UPDATE')),
    countValues(db, id, (query) => query.eq('action', 'UNCHANGED')),
    countValues(db, id, (query) => query.not('edited_raw', 'is', null)),
  ]);
  return {
    records: { created: created.count || 0, matched: matched.count || 0 },
    // Unchanged values of a record the batch leaves as it is are not staged; the plan counts every one.
    values: { added, changed, unchanged: Math.max(unchanged, row.plan?.attributes?.unchanged ?? 0), edited },
  };
}

/** Staged rows cleared per call: each call must finish well inside the statement limit. */
const CLEAR_CHUNK = 5000;

/**
 * Once a batch is promoted, discarded or reverted its staged rows are not read again
 * (revert reads the journal). Keep its counts on it, then clear them a chunk at a time
 * (entity_instances.clear_load_batch_rows), so the staging tables hold only what is still
 * being checked. A batch held by a provisional scope keeps them; the database says so.
 */
export async function clearStagedRows(db: SupabaseClient, row: any): Promise<void> {
  if (row.origin !== 'STAGED' || row.scope_id) return;
  if (!row.staged_summary) {
    const summary = await countStaged(db, row);
    const kept = await db.schema('entity_instances').from('load_batches').update({ staged_summary: summary }).eq('id', row.id);
    // A database without the column yet keeps the rows as before.
    if (kept.error) return;
  }
  for (;;) {
    const cleared = await db.schema('entity_instances').rpc('clear_load_batch_rows', { p_batch_id: row.id, p_limit: CLEAR_CHUNK });
    if (cleared.error) return;
    if (!cleared.data) return;
  }
}

async function clearStagedRowsOf(db: SupabaseClient, id: string, clientId: string): Promise<void> {
  // Clearing is housekeeping: a batch that has been written, discarded or reverted stays so if it fails.
  await clearStagedRows(db, await readBatch(db, id, clientId)).catch(() => undefined);
}

export async function getBatch(id: string, clientId: string, client?: SupabaseClient): Promise<BatchDetail> {
  const db = useClient(client);
  const row = await readBatch(db, id, clientId);
  const staged = row.origin === 'STAGED';
  const counted: StagedSummary = !staged
    ? { records: { created: 0, matched: 0 }, values: { added: 0, changed: 0, unchanged: 0, edited: 0 } }
    : (row.staged_summary as StagedSummary | null) || await countStaged(db, row);
  // The checks describe a batch that has not been written. Once it is live, the data quality page is the place to look.
  const quality = staged && row.status === 'STAGED' ? await keptQuality(db, row, clientId) : null;
  return {
    ...toSummary(row, counted.values.edited),
    records: counted.records,
    values: counted.values,
    quality,
    blockedBy: row.status === 'STAGED' ? promoteBlockers(row.status, quality) : [],
    absence: await batchAbsence(db, row),
  };
}

async function batchAbsence(db: SupabaseClient, row: any): Promise<BatchAbsence | null> {
  const summary = row.absence as StoredAbsenceSummary | null | undefined;
  if (!summary) return null;
  return {
    held: summary.held || [],
    warnings: summary.warnings || [],
    partitions: summary.partitions || [],
    reopened: summary.reopened || 0,
    records: await listBatchAbsences(db, row.id),
  };
}

export async function listBatches(clientId: string, importInstanceId?: string | null, client?: SupabaseClient): Promise<BatchSummary[]> {
  const db = useClient(client);
  // The summary's columns only: a staged batch also keeps its checks, which a list does not need.
  // A bundle draft is a person's, not a load (docs/RECORD_BUNDLES.md), so it is not listed here.
  let query = db.schema('entity_instances').from('load_batches').select(SUMMARY_COLUMNS).eq('client_id', clientId).neq('status', 'DISCARDED').neq('origin', 'BUNDLE');
  if (importInstanceId) query = query.eq('import_instance_id', importInstanceId);
  const rows = await query.order('staged_at', { ascending: false }).limit(50);
  if (rows.error) {
    // Before the tables exist there is simply nothing staged.
    if (batchesMissing(rows.error)) return [];
    throw new Error(rows.error.message);
  }
  return (rows.data || []).map((row) => toSummary(row));
}

/**
 * Run the load without writing and keep what it would do. A batch already
 * staged for the same file is replaced. When a record in the file matches more
 * than one stored record, nothing is staged and the choices are returned.
 */
export async function stageImportInstance(
  importInstanceId: string,
  clientId: string,
  input: { columnMappings?: ColumnAssignment[]; asOfDate?: string; decisions?: EntityResolutionDecision[]; userId?: string | null } = {},
  client?: SupabaseClient,
): Promise<StageOutcome> {
  const db = useClient(client);
  const instance = await db.schema('entity_instances').from('import_instances')
    .select('id, file_name, map_code, source_code, as_of_date, column_mappings')
    .eq('id', importInstanceId).eq('client_id', clientId).maybeSingle();
  if (instance.error) throw new Error(instance.error.message);
  if (!instance.data) throw new Error('Import instance not found');
  const asOf = input.asOfDate || instance.data.as_of_date;
  if (!asOf) throw new Error('Choose today or a specific as-of date');
  const mappings = input.columnMappings || (instance.data.column_mappings as ColumnAssignment[]);

  const records: RecordEvent[] = [];
  const values: ValueEvent[] = [];
  let absence: LoadAbsencePlan | null = null;
  const plan = await previewImportInstance(importInstanceId, clientId, mappings, asOf, db, {
    decisions: input.decisions,
    recorder: {
      record: (event) => { records.push(event); },
      value: (event) => { values.push(event); },
      absence: (event) => { absence = event; },
    },
  });
  if (plan.resolutions.length > 0) return { kind: 'needs_resolution', resolutions: plan.resolutions };

  const superseded = await db.schema('entity_instances').from('load_batches')
    .update({ status: 'DISCARDED' })
    .eq('client_id', clientId).eq('import_instance_id', importInstanceId).eq('status', 'STAGED')
    .select('id');
  if (superseded.error) fail(superseded.error, 'The earlier staged batch could not be replaced');
  for (const replaced of (superseded.data || []) as { id: string }[]) await clearStagedRowsOf(db, replaced.id, clientId);

  const inserted = await db.schema('entity_instances').from('load_batches').insert({
    client_id: clientId,
    import_instance_id: importInstanceId,
    file_name: instance.data.file_name,
    map_code: plan.mapCode,
    source_code: instance.data.source_code || plan.sourceCode,
    as_of_date: asOf,
    origin: 'STAGED',
    status: 'STAGED',
    column_mappings: mappings,
    decisions: input.decisions || null,
    // How many matched records the batch leaves as they are, so the check need not count them.
    plan: { ...resultDigest(plan), unchangedRecords: unchangedRecordCount(records, values) },
    staged_by: input.userId || null,
  }).select('id').single();
  if (inserted.error || !inserted.data) fail(inserted.error, 'The batch could not be stored');
  const batchId = inserted.data!.id as string;

  try {
    const recordRows = dedupeRecords(records).map((event) => ({
      batch_id: batchId,
      domain_code: event.domainCode,
      file_code: event.fileCode,
      entity_name: event.name,
      action: event.action,
      entity_id: event.entityId,
      template_id: event.templateId,
      matched_via: event.via || null,
    }));
    await insertChunks(db, 'load_batch_records', recordRows);
    const stored = await pageAll<{ id: string; domain_code: string; file_code: string }>((from, to) =>
      db.schema('entity_instances').from('load_batch_records').select('id, domain_code, file_code').eq('batch_id', batchId).order('id').range(from, to));
    const recordIds = new Map(stored.map((row) => [`${row.domain_code}|${row.file_code}`, row.id]));
    const valueRows = valuesToStage(records, values).flatMap((event) => {
      const recordId = recordIds.get(`${event.domainCode}|${event.fileCode}`);
      if (!recordId) return [];
      return [{
        batch_id: batchId,
        record_id: recordId,
        attribute_id: event.attributeId,
        attribute_code: event.attributeCode,
        source_id: event.sourceId,
        precedence_rank: event.precedenceRank,
        valid_from: event.validFrom,
        action: event.action,
        raw_value: event.raw,
        proposed_value: event.proposed,
        current_value: event.current,
        origin_row: event.row ?? null,
        origin_column: event.column ?? null,
      }];
    });
    await insertChunks(db, 'load_batch_values', valueRows);
    // Records the file leaves out: proposed now, closed (or held) when the batch is promoted.
    const planned = absence as LoadAbsencePlan | null;
    if (planned) await saveAbsenceOutcome(db, batchId, clientId, planned, () => 'PLANNED');
    // A large batch is checked straight away: let the planner see its rows first.
    if (recordRows.length + valueRows.length >= STATISTICS_AFTER_ROWS) await refreshStatistics(db);
  } catch (error) {
    // Half a plan is worse than none: the checks would pass on values that are missing.
    await db.schema('entity_instances').from('load_batches').delete().eq('id', batchId);
    throw error;
  }
  return { kind: 'staged', batch: await getBatch(batchId, clientId, db) };
}

/**
 * The values a batch keeps: every value of a record it adds or changes, so any of them can be
 * corrected. A matched record whose values are all unchanged keeps its record row and no
 * values: nothing of it would be written, and the batch's plan counts them.
 */
export function unchangedRecordCount(records: RecordEvent[], values: ValueEvent[]): number {
  const changing = new Set(valuesToStage(records, values).map((event) => `${event.domainCode}|${event.fileCode}`));
  return dedupeRecords(records).filter((event) => event.action !== 'CREATE' && !changing.has(`${event.domainCode}|${event.fileCode}`)).length;
}

export function valuesToStage(records: RecordEvent[], values: ValueEvent[]): ValueEvent[] {
  const key = (event: { domainCode: string; fileCode: string }) => `${event.domainCode}|${event.fileCode}`;
  const changing = new Set([
    ...records.filter((event) => event.action === 'CREATE').map(key),
    ...values.filter((event) => event.action !== 'UNCHANGED').map(key),
  ]);
  return values.filter((event) => changing.has(key(event)));
}

/**
 * Rows staged at once after which the staging tables' statistics are refreshed. Until autovacuum
 * notices them (minutes later), the checks of a large batch are planned as if it were empty and
 * run past the statement limit.
 */
export const STATISTICS_AFTER_ROWS = 10000;

async function refreshStatistics(db: SupabaseClient): Promise<void> {
  // One table per call, each a small sample: a full ANALYZE ran past the statement limit.
  for (const table of ['load_batch_records', 'load_batch_values']) {
    const refreshed = await db.schema('entity_instances').rpc('refresh_load_batch_statistics', { p_table: table });
    // A database without the function yet still stages; autovacuum catches up on its own.
    if (refreshed.error && !/refresh_load_batch_statistics|schema cache|does not exist/i.test(refreshed.error.message || '')) {
      throw new Error(refreshed.error.message);
    }
  }
}

/** The loader can name a record twice when two rows resolve to the same one. The first stands. */
export function dedupeRecords(records: RecordEvent[]): RecordEvent[] {
  const seen = new Set<string>();
  return records.filter((event) => {
    const key = `${event.domainCode}|${event.fileCode}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await read(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    const data = (page.data || []) as T[];
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

/** The staged values of a batch: the ones a person corrected, the ones for a record, or the first few hundred. */
export async function listStagedValues(
  id: string,
  clientId: string,
  filter: { recordId?: string; editedOnly?: boolean; changesOnly?: boolean; limit?: number } = {},
  client?: SupabaseClient,
): Promise<StagedValue[]> {
  const db = useClient(client);
  await readBatch(db, id, clientId);
  let query = db.schema('entity_instances').from('load_batch_values')
    .select('id, record_id, attribute_code, valid_from, action, raw_value, proposed_value, current_value, edited_raw, edited_value, edit_reason, origin_row, origin_column, record:load_batch_records!inner(domain_code, file_code, entity_name)')
    .eq('batch_id', id);
  if (filter.recordId) query = query.eq('record_id', filter.recordId);
  if (filter.editedOnly) query = query.not('edited_raw', 'is', null);
  if (filter.changesOnly) query = query.neq('action', 'UNCHANGED');
  const rows = await query.order('record_id').order('attribute_code').limit(Math.min(Math.max(filter.limit || 200, 1), 1000));
  if (rows.error) fail(rows.error, 'The staged values could not be read');
  return (rows.data || []).map((row: any) => ({
    id: row.id,
    recordId: row.record_id,
    domainCode: row.record?.domain_code,
    fileCode: row.record?.file_code,
    entityName: row.record?.entity_name || row.record?.file_code,
    attributeCode: row.attribute_code,
    validFrom: String(row.valid_from).slice(0, 10),
    action: row.action,
    rawValue: row.raw_value,
    proposedValue: row.proposed_value,
    currentValue: row.current_value,
    editedRaw: row.edited_raw,
    editedValue: row.edited_value,
    editReason: row.edit_reason,
    editable: row.origin_row !== null && row.origin_column !== null,
  }));
}

/**
 * Correct one staged value. The correction is held to the attribute's type
 * here and goes through the loader's own cleanup when the batch is promoted.
 * A blank value takes the correction back.
 */
export async function editStagedValue(
  batchId: string,
  valueId: string,
  clientId: string,
  input: { value: string; reason?: string | null; userId?: string | null },
  client?: SupabaseClient,
): Promise<BatchDetail> {
  const db = useClient(client);
  const batch = await readBatch(db, batchId, clientId);
  if (batch.status !== 'STAGED') throw new Error('Only a staged batch can be corrected.');
  const found = await db.schema('entity_instances').from('load_batch_values')
    .select('id, attribute_id, attribute_code, origin_row, origin_column').eq('id', valueId).eq('batch_id', batchId).maybeSingle();
  if (found.error) fail(found.error, 'The staged value could not be read');
  if (!found.data) throw new Error('Staged value not found');
  if (found.data.origin_row === null || found.data.origin_column === null) {
    throw new Error('This value does not come from one cell of the file, so it cannot be corrected here. Change the mapping and stage again.');
  }
  const text = String(input.value ?? '').trim();
  let patch: Record<string, unknown>;
  if (!text) {
    patch = { edited_raw: null, edited_value: null, edit_reason: null, edited_by: null, edited_at: null };
  } else {
    const attribute = await db.schema('metadata_register').from('attribute_register').select('data_type').eq('id', found.data.attribute_id).maybeSingle();
    if (attribute.error) throw new Error(attribute.error.message);
    const coerced = coerceAttributeValue(text, attribute.data?.data_type || 'STRING');
    if (!coerced) throw new Error('Enter a value.');
    if ('error' in coerced) throw new Error(`${found.data.attribute_code}: ${coerced.error}`);
    patch = {
      edited_raw: text,
      edited_value: coerced.golden_value,
      edit_reason: input.reason?.trim() || null,
      edited_by: input.userId || null,
      edited_at: new Date().toISOString(),
    };
  }
  const saved = await db.schema('entity_instances').from('load_batch_values').update(patch).eq('id', valueId).eq('batch_id', batchId);
  if (saved.error) fail(saved.error, 'The correction could not be saved');
  // The kept checks no longer describe the batch: they run again when it is shown.
  const cleared = await db.schema('entity_instances').from('load_batches').update({ quality: null, quality_checked_at: null }).eq('id', batchId).eq('client_id', clientId);
  if (cleared.error && !/quality/.test(cleared.error.message || '')) fail(cleared.error, 'The checks could not be cleared');
  return getBatch(batchId, clientId, db);
}

async function cellEdits(db: SupabaseClient, batchId: string): Promise<CellEdit[]> {
  const rows = await pageAll<{ origin_row: number; origin_column: string; edited_raw: string }>((from, to) =>
    db.schema('entity_instances').from('load_batch_values').select('origin_row, origin_column, edited_raw')
      .eq('batch_id', batchId).not('edited_raw', 'is', null).order('id').range(from, to));
  return rows.map((row) => ({ row: row.origin_row, column: row.origin_column, value: row.edited_raw }));
}

/**
 * Write a staged batch to live records. The real loader runs on the stored
 * file with the staged mapping, decisions and corrections, so what is written
 * is decided now, against the data as it is now. Where that differs from what
 * was staged, the batch says so.
 */
export async function promoteBatch(
  id: string,
  clientId: string,
  input: { userId?: string | null; overrideReason?: string | null; closeAbsentAnyway?: string | null } = {},
  client?: SupabaseClient,
): Promise<BatchDetail> {
  const db = useClient(client);
  const batch = await readBatch(db, id, clientId);
  if (batch.origin !== 'STAGED') throw new Error('This load was not staged, so there is nothing to promote.');
  // Records a person kept open while the batch was staged stay open, with their reason.
  const keep: Record<string, string | null> = {};
  for (const row of batch.absence ? await listBatchAbsences(db, id) : []) {
    if (row.state === 'KEPT') keep[row.entityId] = row.reason;
  }
  if (!batch.import_instance_id) throw new Error('The file this batch was staged from has been removed.');
  const quality = batch.status === 'STAGED' ? await batchQuality(id, clientId, db, { unchangedRecords: unchangedOnPlan(batch.plan) }) : null;
  const blockers = promoteBlockers(batch.status, quality, input.overrideReason);
  if (blockers.length > 0) throw new Error(blockers[0]);

  // Claim it. A second promote finds it no longer staged.
  const claimed = await db.schema('entity_instances').from('load_batches').update({
    status: 'PROMOTING',
    promoted_by: input.userId || null,
    override_reason: input.overrideReason?.trim() || null,
    error_message: null,
  }).eq('id', id).eq('status', 'STAGED').select('id');
  if (claimed.error) fail(claimed.error, 'The batch could not be promoted');
  if (!claimed.data || claimed.data.length === 0) throw new Error('This batch is already being promoted.');

  try {
    const edits = await cellEdits(db, id);
    const loaded = await processImportInstance(
      batch.import_instance_id,
      clientId,
      batch.column_mappings as ColumnAssignment[],
      String(batch.as_of_date).slice(0, 10),
      db,
      (batch.decisions as EntityResolutionDecision[] | null) || undefined,
      { id, cellEdits: edits, userId: input.userId, absence: { keep, closeAnyway: input.closeAbsentAnyway || null } },
    );
    if (loaded.status === 'NEEDS_RESOLUTION') {
      // Nothing was written: the data changed since staging and a record now matches more than one.
      await db.schema('entity_instances').from('load_batches').update({
        status: 'STAGED',
        error_message: 'A record in this file now matches more than one stored record. Stage the file again to choose.',
      }).eq('id', id);
      return getBatch(id, clientId, db);
    }
    const written = await db.schema('entity_instances').from('import_instances').select('result').eq('id', batch.import_instance_id).maybeSingle();
    const result = resultDigest((written.data?.result as FeedLoadResult | null) || null);
    const failed = loaded.status !== 'SUCCEEDED';
    const saved = await db.schema('entity_instances').from('load_batches').update({
      status: failed ? 'FAILED' : 'PROMOTED',
      promoted_at: new Date().toISOString(),
      result,
      drift: planDrift(batch.plan as ResultDigest | null, result),
      error_message: failed ? loaded.errorMessage || 'The load finished with problems.' : null,
    }).eq('id', id);
    if (saved.error) throw new Error(saved.error.message);
    // A failed promote keeps its staged rows: they say what it meant to write.
    if (!failed) await clearStagedRowsOf(db, id, clientId);
  } catch (error: any) {
    await db.schema('entity_instances').from('load_batches').update({
      status: 'FAILED',
      promoted_at: new Date().toISOString(),
      error_message: error?.message || 'The promote failed',
    }).eq('id', id);
    throw error;
  }
  return getBatch(id, clientId, db);
}

/** Take back what a promoted batch wrote, where it still stands. */
export async function revertBatch(id: string, clientId: string, userId?: string | null, client?: SupabaseClient): Promise<BatchDetail> {
  const db = useClient(client);
  await readBatch(db, id, clientId);
  const reverted = await db.rpc('load_batch_revert', { p_batch_id: id, p_client_id: clientId, p_user_id: userId || null });
  if (reverted.error) fail(reverted.error, 'The batch could not be reverted');
  await clearStagedRowsOf(db, id, clientId);
  return getBatch(id, clientId, db);
}

/** Drop a staged batch. Nothing live was changed, so there is nothing to undo. */
export async function discardBatch(id: string, clientId: string, client?: SupabaseClient): Promise<BatchDetail> {
  const db = useClient(client);
  const batch = await readBatch(db, id, clientId);
  if (batch.status !== 'STAGED') throw new Error('Only a staged batch can be discarded. A promoted one is reverted.');
  const saved = await db.schema('entity_instances').from('load_batches').update({ status: 'DISCARDED' }).eq('id', id);
  if (saved.error) fail(saved.error, 'The batch could not be discarded');
  await clearStagedRowsOf(db, id, clientId);
  return getBatch(id, clientId, db);
}

/**
 * Keep a record the file leaves out open, or let it close again, on a staged batch.
 * A reason is required to keep one open: it stays on the batch.
 */
export async function setAbsenceKept(
  batchId: string,
  absenceId: string,
  clientId: string,
  input: { keep: boolean; reason?: string | null; userId?: string | null },
  client?: SupabaseClient,
): Promise<BatchDetail> {
  const db = useClient(client);
  const batch = await readBatch(db, batchId, clientId);
  if (batch.status !== 'STAGED') throw new Error('Only a staged batch can change which records it closes.');
  const reason = input.reason?.trim() || null;
  if (input.keep && !reason) throw new Error('Say why the record is still held, so the batch keeps the reason.');
  const saved = await db.schema('entity_instances').from('load_batch_absences').update({
    state: input.keep ? 'KEPT' : 'PLANNED',
    reason: input.keep ? reason : null,
    decided_by: input.userId || null,
    decided_at: new Date().toISOString(),
  }).eq('id', absenceId).eq('batch_id', batchId).in('state', ['PLANNED', 'KEPT']).select('id');
  if (saved.error) fail(saved.error, 'The record could not be changed');
  if (!saved.data || saved.data.length === 0) throw new Error('That record is not on this batch.');
  return getBatch(batchId, clientId, db);
}

/**
 * Close the records a guardrail held on a promoted batch, as of the batch's As Of and known
 * from now. What each closes is worked out again from the data as it stands: a record a later
 * file named, or one closed since, is left as it is. The closures join the batch, so reverting
 * it takes them back too.
 */
export async function applyHeldAbsences(
  batchId: string,
  clientId: string,
  input: { reason: string; userId?: string | null },
  client?: SupabaseClient,
): Promise<BatchDetail> {
  const db = useClient(client);
  const batch = await readBatch(db, batchId, clientId);
  if (batch.status !== 'PROMOTED') throw new Error('Only closures held on a promoted batch can be applied.');
  const reason = input.reason?.trim();
  if (!reason) throw new Error('Say why the closures can go ahead even though a check held them.');
  const summary = batch.absence as StoredAbsenceSummary | null;
  if (!summary?.sourceId || !batch.map_code) throw new Error('This batch has no closures to apply.');
  const held = (await listBatchAbsences(db, batchId)).filter((row) => row.state === 'HELD');
  if (held.length === 0) throw new Error('This batch has no held closures.');
  const partitions = new Map<string, string>();
  for (const row of held) if (row.partitionEntityId) partitions.set(row.partitionEntityId, row.partitionCode || row.partitionEntityId);
  const records = await recheckAbsences(db, clientId, batch.map_code, summary, held, partitions);
  const source = await db.schema('entity_instances').from('source_registry').select('precedence_rank').eq('id', summary.sourceId).maybeSingle();
  const written = await writeAbsences(db, records, {
    clientId,
    sourceId: summary.sourceId,
    precedenceRank: Number(source.data?.precedence_rank ?? 100),
    asOf: summary.asOf,
    batchId,
    actorId: input.userId || null,
    mapCode: batch.map_code,
  });
  if (written.journal.length > 0) await writeJournal(db, batchId, written.journal);
  if (written.errors.length > 0) throw new Error(written.errors.slice(0, 3).join(' '));
  const closed = new Set(records.map((record) => record.entityId));
  const now = new Date().toISOString();
  for (const row of held) {
    const saved = await db.schema('entity_instances').from('load_batch_absences').update({
      state: closed.has(row.entityId) ? 'APPLIED' : 'KEPT',
      reason: closed.has(row.entityId) ? reason : 'Nothing left to close when the held closures were applied: a later file named it, or it was closed since.',
      decided_by: input.userId || null,
      decided_at: now,
    }).eq('id', row.id);
    if (saved.error) fail(saved.error, 'The closures were written but not marked on the batch');
  }
  return getBatch(batchId, clientId, db);
}
