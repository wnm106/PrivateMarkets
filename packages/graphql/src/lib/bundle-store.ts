/**
 * Record bundles: a person's draft of related records, promoted all at once (docs/RECORD_BUNDLES.md).
 *
 * A draft is a staged batch of origin BUNDLE. Everything here runs with the person's own session:
 * the draft is read and changed through definer functions that check the person may use it
 * (public.bundle_start, public.bundle_edit, entity_instances.bundle_draft), and promoted by
 * public.bundle_promote, which writes as the person, so row security decides every write.
 *
 * Before a promote this module runs what the database leaves to the application, the same checks
 * a file load and a record save run: the data quality gate (batch-quality.ts) and the required
 * parents (required-parents.ts). After it, each written value goes through the same follow-up a
 * record save makes (afterDealValueWrite).
 */

import { checkBatchQuality, promoteBlockers, type BatchQuality, type BatchStatus } from './batch-quality';
import { afterDealValueWrite, bookingSummary } from './deal-bookings';
import { personValueColumns, personValueSourceCode } from './golden-write';
import { sharedOrClientFilter } from './input-guards';
import {
  domainsOfRecords,
  loadRequiredParentRules,
  requiredParentMessage,
  unmetRequiredParents,
  type RequiredParentClient,
} from './required-parents';

/** The part of a Supabase client this module uses. */
export interface BundleClient extends RequiredParentClient {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: any; error: DbError | null }>;
  schema(name: string): { from(table: string): any; rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: any; error: DbError | null }> };
}

interface DbError { code?: string; message?: string; details?: string | null }

export interface BundleRecord {
  /** The live id: the matched record's, or the id a new record is created with. */
  id: string;
  rowId: string;
  isNew: boolean;
  domainCode: string;
  entityCode: string;
  entityName: string;
  templateId: string | null;
}

export interface BundleLink {
  rowId: string;
  relationshipCode: string;
  parentId: string;
  childId: string;
  isPrimary: boolean;
  validFrom: string;
  validTo: string;
}

export interface BundleValue {
  rowId: string;
  recordId: string;
  attributeId: string;
  attributeCode: string;
  sourceId: string | null;
  validFrom: string;
  validTo: string | null;
  text: string | null;
  /** True when the draft ends the value from validFrom instead of setting one. */
  ends: boolean;
  /** True when it changes a live record's value; false for a new record or a first value. */
  isChange: boolean;
  seenSourceId: string | null;
  seenValidFrom: string | null;
  seenText: string | null;
}

export interface BundleConflict {
  recordId: string;
  attributeCode: string;
  validFrom: string;
  seenText: string | null;
  seenSourceId: string | null;
  nowText: string | null;
  nowSourceId: string | null;
  nowValidFrom: string | null;
  draftText: string | null;
}

export interface BundleDraft {
  id: string;
  clientId: string;
  title: string;
  asOfDate: string;
  status: BatchStatus;
  stagedBy: string | null;
  expired: boolean;
  records: BundleRecord[];
  links: BundleLink[];
  values: BundleValue[];
}

export interface BundleSummary {
  id: string;
  clientId: string;
  title: string;
  asOfDate: string;
  status: BatchStatus;
  stagedAt: string;
  promotedAt: string | null;
  records: number;
  newRecords: number;
  values: number;
}

export interface PromoteOutcome {
  recordsCreated: number;
  linksAdded: number;
  valuesWritten: number;
  valuesEnded: number;
  /** Follow-ups after the write: a deal's positions booked, or a booking that failed. */
  notes: string[];
}

/** A refusal to show the person, with what to do about it. */
export class BundleError extends Error {
  constructor(message: string, readonly code: string, readonly field = '') {
    super(message);
    this.name = 'BundleError';
  }
}

const day = (value: unknown) => (value == null ? '' : String(value).slice(0, 10));
const text = (value: unknown) => (value == null ? null : String(value));

/** The draft as entity_instances.bundle_draft answers it, in the app's words. */
export function mapDraft(doc: any): BundleDraft {
  const batch = doc?.batch || {};
  const records: BundleRecord[] = (doc?.records || []).map((row: any) => ({
    id: row.id,
    rowId: row.row_id,
    isNew: row.action === 'CREATE',
    domainCode: row.domain_code,
    entityCode: row.entity_code,
    entityName: row.entity_name,
    templateId: row.template_id || null,
  }));
  return {
    id: batch.id,
    clientId: batch.client_id,
    title: batch.title,
    asOfDate: day(batch.as_of_date),
    status: batch.status,
    stagedBy: batch.staged_by || null,
    expired: Boolean(batch.expired),
    records,
    links: (doc?.links || []).map((row: any) => ({
      rowId: row.row_id,
      relationshipCode: row.relationship_code,
      parentId: row.parent_id,
      childId: row.child_id,
      isPrimary: Boolean(row.is_primary),
      validFrom: day(row.valid_from),
      validTo: day(row.valid_to),
    })),
    values: (doc?.values || []).map((row: any) => ({
      rowId: row.row_id,
      recordId: row.record_id,
      attributeId: row.attribute_id,
      attributeCode: row.attribute_code,
      sourceId: row.source_id || null,
      validFrom: day(row.valid_from),
      validTo: row.valid_to ? day(row.valid_to) : null,
      text: text(row.text),
      ends: row.columns == null,
      isChange: Boolean(row.existing) && row.action === 'UPDATE',
      seenSourceId: row.seen_source_id || null,
      seenValidFrom: row.seen_valid_from ? day(row.seen_valid_from) : null,
      seenText: text(row.seen_text),
    })),
  };
}

export function mapConflicts(rows: any): BundleConflict[] {
  return (Array.isArray(rows) ? rows : []).map((row: any) => ({
    recordId: row.record_id,
    attributeCode: row.attribute_code,
    validFrom: day(row.valid_from),
    seenText: text(row.seen?.text),
    seenSourceId: row.seen?.source_id || null,
    nowText: text(row.now?.text),
    nowSourceId: row.now?.source_id || null,
    nowValidFrom: row.now?.valid_from ? day(row.now.valid_from) : null,
    draftText: text(row.draft),
  }));
}

/** What the database said, in words the person can act on. */
export function friendlyBundleError(error: DbError | null | undefined, fallback: string): BundleError {
  const message = error?.message || fallback;
  switch (error?.code) {
    case 'P0002': return new BundleError('This draft was not found, or it is not yours to change.', 'NOT_FOUND');
    case '40001': return new BundleError(message, 'CONFLICT');
    case '42501': return new BundleError(/row-level security/i.test(message)
      ? 'You may not write one of the records in this draft. Ask someone who may to promote it.'
      : message, 'FORBIDDEN');
    case '23505': return new BundleError(/entity_code/i.test(message)
      ? 'A record in this draft uses a code another record already has. Change its code.'
      : message, 'DUPLICATE');
    case '55000': return new BundleError(message, 'NOT_STAGED');
    case '22023': return new BundleError(message, 'VALIDATION');
    default: return new BundleError(message, 'DATABASE_ERROR');
  }
}

async function call(db: BundleClient, schema: 'public' | 'entity_instances', name: string, args: Record<string, unknown>, fallback: string): Promise<any> {
  const result = schema === 'public' ? await db.rpc(name, args) : await db.schema(schema).rpc(name, args);
  if (result.error) throw friendlyBundleError(result.error, fallback);
  return result.data;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function readBundle(db: BundleClient, id: string): Promise<BundleDraft> {
  return mapDraft(await call(db, 'entity_instances', 'bundle_draft', { p_batch_id: id }, 'The draft could not be read.'));
}

export async function listBundles(db: BundleClient, all = false): Promise<BundleSummary[]> {
  const rows = await call(db, 'public', 'bundle_list', { p_all: all }, 'Your drafts could not be read.');
  return (Array.isArray(rows) ? rows : []).map((row: any) => ({
    id: row.id,
    clientId: row.client_id,
    title: row.title,
    asOfDate: day(row.as_of_date),
    status: row.status,
    stagedAt: row.staged_at,
    promotedAt: row.promoted_at || null,
    records: Number(row.records) || 0,
    newRecords: Number(row.new_records) || 0,
    values: Number(row.values) || 0,
  }));
}

export async function bundleConflicts(db: BundleClient, id: string): Promise<BundleConflict[]> {
  return mapConflicts(await call(db, 'public', 'bundle_conflicts', { p_batch_id: id }, 'The draft could not be checked.'));
}

export async function bundleQuality(db: BundleClient, draft: BundleDraft): Promise<BatchQuality> {
  return checkBatchQuality(db, draft.id, draft.clientId);
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

async function edit(db: BundleClient, id: string, ops: Record<string, unknown>[]): Promise<BundleDraft> {
  return mapDraft(await call(db, 'public', 'bundle_edit', { p_batch_id: id, p_ops: ops }, 'The draft could not be changed.'));
}

interface LiveRecord { entity_id: string; entity_code: string; entity_name: string; domain_code: string; template_id?: string | null }

async function liveRecord(db: BundleClient, entityId: string): Promise<LiveRecord> {
  const { data, error } = await db.from('entity_master')
    .select('entity_id, entity_code, entity_name, domain_code, template_id')
    .eq('entity_id', entityId)
    .maybeSingle();
  if (error) throw new BundleError(error.message, 'DATABASE_ERROR');
  if (!data) throw new BundleError('That record was not found, or you may not read it.', 'NOT_FOUND', 'entityId');
  return data as LiveRecord;
}

export async function startBundle(
  db: BundleClient,
  input: { clientId: string; title?: string | null; asOfDate: string; anchorEntityId?: string | null },
): Promise<BundleDraft> {
  const id = await call(db, 'public', 'bundle_start', {
    p_client_id: input.clientId,
    p_title: input.title || null,
    p_as_of: input.asOfDate,
  }, 'The draft could not be started.');
  if (!input.anchorEntityId) return readBundle(db, String(id));
  return useRecord(db, String(id), input.anchorEntityId);
}

/** A live record joins the draft, to change its values or link new records to it. */
export async function useRecord(db: BundleClient, id: string, entityId: string): Promise<BundleDraft> {
  const live = await liveRecord(db, entityId);
  return edit(db, id, [{
    op: 'put_record',
    id: live.entity_id,
    action: 'MATCH',
    domain_code: live.domain_code,
    entity_code: live.entity_code,
    entity_name: live.entity_name,
    template_id: live.template_id || null,
  }]);
}

/**
 * A code for a new record when the person gives none: the entity type's first letters and a
 * stamp, as a record created on a working view gets. Unique enough to stage; promote refuses a
 * code another record has.
 */
export function draftCode(domainCode: string, now = Date.now(), salt = Math.random()): string {
  // One word: its first three letters (DEAL -> DEA). Several: their initials (DEAL_TRANCHE -> DT), so related types differ.
  const words = domainCode.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const prefix = (words.length > 1 ? words.map((word) => word[0]).join('').slice(0, 4) : (words[0] || '').slice(0, 3)) || 'REC';
  return `${prefix}-${now.toString(36).toUpperCase()}${Math.floor(salt * 1296).toString(36).toUpperCase().padStart(2, '0')}`;
}

/** A new record in the draft. Answers the draft and the id the record will have. */
export async function addRecord(
  db: BundleClient,
  id: string,
  input: { domainCode: string; entityName: string; entityCode?: string | null; templateCode?: string | null; recordId?: string | null },
  newId: () => string = () => crypto.randomUUID(),
): Promise<{ draft: BundleDraft; recordId: string }> {
  const domainCode = input.domainCode.trim().toUpperCase();
  const name = input.entityName.trim();
  if (!domainCode) throw new BundleError('Choose what kind of record to add.', 'VALIDATION', 'domainCode');
  if (!name) throw new BundleError('Give the new record a name.', 'VALIDATION', 'entityName');
  const code = input.entityCode?.trim() || draftCode(domainCode);
  const draft = await readBundle(db, id);

  // Codes are unique within a client. entity_master shows only the person's own clients' records,
  // so a clash here is nearly always one in the draft's client; promote refuses any that is missed.
  if (draft.records.some((record) => record.entityCode === code && record.id !== input.recordId)) {
    throw new BundleError(`Another record in this draft has the code ${code}.`, 'DUPLICATE', 'entityCode');
  }
  const taken = await db.from('entity_master').select('entity_id').eq('entity_code', code).limit(1);
  if (taken.error) throw new BundleError(taken.error.message, 'DATABASE_ERROR');
  if ((taken.data || []).length > 0) throw new BundleError(`Another record already has the code ${code}.`, 'DUPLICATE', 'entityCode');

  let templateId: string | null = null;
  if (input.templateCode?.trim()) {
    const template = await db.from('domain_templates').select('id, domain_code').eq('template_code', input.templateCode.trim()).maybeSingle();
    if (template.error) throw new BundleError(template.error.message, 'DATABASE_ERROR');
    if (!template.data) throw new BundleError(`There is no template ${input.templateCode.trim()}.`, 'VALIDATION', 'templateCode');
    templateId = template.data.id;
  }

  const existing = input.recordId ? draft.records.find((record) => record.id === input.recordId && record.isNew) : null;
  const recordId = existing?.id || newId();
  const next = await edit(db, id, [{
    op: 'put_record',
    id: recordId,
    action: 'CREATE',
    domain_code: domainCode,
    entity_code: code,
    entity_name: name,
    template_id: templateId || existing?.templateId || null,
  }]);
  return { draft: next, recordId };
}

export async function removeRecord(db: BundleClient, id: string, recordId: string): Promise<BundleDraft> {
  return edit(db, id, [{ op: 'remove_record', id: recordId }]);
}

interface WinningRow { source_id: string; valid_from: string; golden_value: string | null }

/**
 * A value in the draft. On a live record it keeps the value the person sees now, on the date the
 * change takes effect, so a change someone else makes in the meantime is caught at promote.
 * An empty value removes a new record's value, and ends a live record's value from that date.
 */
export async function setValue(
  db: BundleClient,
  id: string,
  input: { recordId: string; attributeCode: string; value?: string | null; validFrom?: string | null; sourceCode?: string | null },
): Promise<BundleDraft> {
  const draft = await readBundle(db, id);
  const record = draft.records.find((row) => row.id === input.recordId);
  if (!record) throw new BundleError('Add the record to the draft before setting its values.', 'VALIDATION', 'recordId');
  const attributeCode = input.attributeCode.trim().toUpperCase();

  const attribute = await db.from('attribute_register')
    .select('id, attribute_code, domain_code, is_editable')
    .eq('attribute_code', attributeCode)
    .or(sharedOrClientFilter(draft.clientId))
    .limit(1)
    .maybeSingle();
  if (attribute.error) throw new BundleError(attribute.error.message, 'DATABASE_ERROR');
  if (!attribute.data) throw new BundleError(`There is no attribute ${attributeCode}.`, 'VALIDATION', 'attributeCode');
  if (attribute.data.is_editable === false) throw new BundleError(`${attributeCode} is worked out by the platform and cannot be typed in.`, 'VALIDATION', 'attributeCode');

  const sourceCode = personValueSourceCode(input.sourceCode);
  const source = await db.schema('entity_instances').from('source_registry').select('id, precedence_rank').eq('source_code', sourceCode).maybeSingle();
  if (source.error) throw new BundleError(source.error.message, 'DATABASE_ERROR');
  if (!source.data) throw new BundleError(`Source ${sourceCode} is not registered.`, 'VALIDATION', 'sourceCode');

  const validFrom = day(input.validFrom) || draft.asOfDate;
  const raw = input.value ?? null;
  const columns = personValueColumns(typeof raw === 'string' && raw.trim() === '' ? null : raw, { code: sourceCode, precedenceRank: source.data.precedence_rank });

  if (!columns && record.isNew) {
    return edit(db, id, [{ op: 'remove_value', record_id: record.id, attribute_id: attribute.data.id }]);
  }

  let seen: WinningRow | null = null;
  if (!record.isNew) {
    const winning = await db.schema('golden_master').rpc('winning_attribute_values', {
      p_entity_ids: [record.id],
      p_attribute_ids: [attribute.data.id],
      p_as_of: validFrom,
      p_knowledge: new Date().toISOString(),
      p_require_text: false,
    });
    if (winning.error) throw new BundleError(winning.error.message || 'The current value could not be read.', 'DATABASE_ERROR');
    seen = ((winning.data || []) as WinningRow[])[0] || null;
  }

  return edit(db, id, [{
    op: 'put_value',
    record_id: record.id,
    attribute_id: attribute.data.id,
    attribute_code: attribute.data.attribute_code,
    source_id: source.data.id,
    valid_from: validFrom,
    text: columns?.golden_value ?? null,
    columns,
    seen_source_id: seen?.source_id ?? null,
    seen_valid_from: seen?.valid_from ? day(seen.valid_from) : null,
    seen_text: seen?.golden_value ?? null,
  }]);
}

export async function removeValue(db: BundleClient, id: string, recordId: string, attributeCode: string): Promise<BundleDraft> {
  const attribute = await db.from('attribute_register').select('id').eq('attribute_code', attributeCode.trim().toUpperCase()).limit(1).maybeSingle();
  if (attribute.error) throw new BundleError(attribute.error.message, 'DATABASE_ERROR');
  if (!attribute.data) return readBundle(db, id);
  return edit(db, id, [{ op: 'remove_value', record_id: recordId, attribute_id: attribute.data.id }]);
}

/** The entity type of each record a draft names: its own records, then live ones it links to. */
async function domainsOf(db: BundleClient, draft: BundleDraft, ids: string[]): Promise<Map<string, string>> {
  const out = new Map(draft.records.map((record) => [record.id, record.domainCode]));
  const missing = ids.filter((recordId) => !out.has(recordId));
  if (missing.length) for (const [recordId, domain] of await domainsOfRecords(db, missing)) out.set(recordId, domain);
  return out;
}

/** A link in the draft, checked against its relationship type: the parent and child must be the types it joins. */
export async function link(
  db: BundleClient,
  id: string,
  input: { relationshipCode: string; parentId: string; childId: string; isPrimary?: boolean | null; validFrom?: string | null },
): Promise<BundleDraft> {
  const draft = await readBundle(db, id);
  const relationshipCode = input.relationshipCode.trim().toUpperCase();
  const type = await db.schema('metadata_register').from('relationship_types')
    .select('relationship_code, parent_domain_code, child_domain_code')
    .eq('relationship_code', relationshipCode)
    .or(sharedOrClientFilter(draft.clientId))
    .limit(1)
    .maybeSingle();
  if (type.error) throw new BundleError(type.error.message, 'DATABASE_ERROR');
  if (!type.data) throw new BundleError(`There is no relationship ${relationshipCode}.`, 'VALIDATION', 'relationshipCode');
  const domains = await domainsOf(db, draft, [input.parentId, input.childId]);
  const problem = linkProblem(type.data, domains.get(input.parentId), domains.get(input.childId));
  if (problem) throw new BundleError(problem, 'VALIDATION', 'relationshipCode');
  return edit(db, id, [{
    op: 'put_link',
    relationship_code: relationshipCode,
    parent_id: input.parentId,
    child_id: input.childId,
    is_primary: Boolean(input.isPrimary),
    valid_from: day(input.validFrom) || draft.asOfDate,
  }]);
}

/** Why a link does not fit its relationship type, or null when it does. */
export function linkProblem(
  type: { relationship_code: string; parent_domain_code: string | null; child_domain_code: string | null },
  parentDomain: string | undefined,
  childDomain: string | undefined,
): string | null {
  if (!parentDomain || !childDomain) return 'One of the linked records was not found, or you may not read it.';
  const wantParent = (type.parent_domain_code || '').toUpperCase();
  const wantChild = (type.child_domain_code || '').toUpperCase();
  const a = (noun: string) => `${/^[AEIOU]/i.test(noun) ? 'an' : 'a'} ${noun}`;
  if (wantParent && wantParent !== parentDomain.toUpperCase()) return `${type.relationship_code} links ${a(wantParent)} to ${a(wantChild)}; the first record is ${a(parentDomain)}.`;
  if (wantChild && wantChild !== childDomain.toUpperCase()) return `${type.relationship_code} links ${a(wantParent)} to ${a(wantChild)}; the second record is ${a(childDomain)}.`;
  return null;
}

export async function unlink(db: BundleClient, id: string, input: { relationshipCode: string; parentId: string; childId: string }): Promise<BundleDraft> {
  return edit(db, id, [{
    op: 'remove_link',
    relationship_code: input.relationshipCode.trim().toUpperCase(),
    parent_id: input.parentId,
    child_id: input.childId,
  }]);
}

export async function renameBundle(db: BundleClient, id: string, input: { title?: string | null; asOfDate?: string | null }): Promise<BundleDraft> {
  return edit(db, id, [{ op: 'title', title: input.title ?? null, as_of_date: day(input.asOfDate) || null }]);
}

export async function discardBundle(db: BundleClient, id: string): Promise<void> {
  await call(db, 'public', 'bundle_discard', { p_batch_id: id }, 'The draft could not be discarded.');
}

// ---------------------------------------------------------------------------
// What stops a promote
// ---------------------------------------------------------------------------

/**
 * The required parents each new record in the draft lacks, as sentences. A new record's parents
 * are the records the draft links it to, new or live; its attributes are the draft's values.
 */
export async function requiredParentGaps(db: BundleClient, draft: BundleDraft): Promise<string[]> {
  const fresh = draft.records.filter((record) => record.isNew);
  if (!fresh.length) return [];
  const others = draft.links.flatMap((row) => [row.parentId, row.childId]);
  const domains = await domainsOf(db, draft, others);
  const gaps: string[] = [];
  for (const record of fresh) {
    const rules = await loadRequiredParentRules(db, record.domainCode, draft.clientId);
    if (!rules.length) continue;
    const linked = draft.links
      .filter((row) => row.parentId === record.id || row.childId === record.id)
      .map((row) => domains.get(row.parentId === record.id ? row.childId : row.parentId));
    const attributes = Object.fromEntries(draft.values.filter((value) => value.recordId === record.id).map((value) => [value.attributeCode, value.text]));
    const unmet = unmetRequiredParents(rules, linked, attributes);
    if (unmet.length) gaps.push(`${record.entityName}: ${requiredParentMessage(record.domainCode, unmet)}`);
  }
  return gaps;
}

/** Every reason the draft cannot be promoted as it stands, in the order a person would fix them. */
export function bundleBlockers(input: {
  draft: BundleDraft;
  conflicts: BundleConflict[];
  parentGaps: string[];
  quality: BatchQuality | null;
  overrideReason?: string | null;
}): string[] {
  const reasons: string[] = [];
  if (input.draft.expired && input.draft.status === 'STAGED') reasons.push('This draft has expired. Start a new one.');
  if (!input.draft.records.length) reasons.push('The draft has no records yet.');
  if (input.conflicts.length) {
    const n = input.conflicts.length;
    reasons.push(`${n} ${n === 1 ? 'value' : 'values'} changed since you set ${n === 1 ? 'it' : 'them'} in the draft. Review ${n === 1 ? 'it' : 'them'} and set ${n === 1 ? 'it' : 'them'} again.`);
  }
  reasons.push(...input.parentGaps);
  reasons.push(...promoteBlockers(input.draft.status, input.quality, input.overrideReason).map((reason) => reason.replace(/this batch/g, 'this draft').replace(/This batch/g, 'This draft').replace(/staged batch/g, 'staged draft')));
  return reasons;
}

export interface BundleCheck {
  draft: BundleDraft;
  conflicts: BundleConflict[];
  parentGaps: string[];
  quality: BatchQuality | null;
  blockedBy: string[];
}

export async function checkBundle(db: BundleClient, id: string, overrideReason?: string | null): Promise<BundleCheck> {
  return checkDraft(db, await readBundle(db, id), overrideReason);
}

/** Every check a promote runs, on a draft already read. Nothing is written. */
export async function checkDraft(db: BundleClient, draft: BundleDraft, overrideReason?: string | null): Promise<BundleCheck> {
  const staged = draft.status === 'STAGED';
  const [conflicts, parentGaps, quality] = await Promise.all([
    staged ? bundleConflicts(db, draft.id) : Promise.resolve([] as BundleConflict[]),
    staged ? requiredParentGaps(db, draft) : Promise.resolve([] as string[]),
    staged && draft.records.length ? bundleQuality(db, draft) : Promise.resolve(null),
  ]);
  return { draft, conflicts, parentGaps, quality, blockedBy: bundleBlockers({ draft, conflicts, parentGaps, quality, overrideReason }) };
}

// ---------------------------------------------------------------------------
// Promote
// ---------------------------------------------------------------------------

export async function promoteBundle(
  db: BundleClient,
  id: string,
  input: { overrideReason?: string | null; userId?: string | null } = {},
): Promise<{ draft: BundleDraft; outcome: PromoteOutcome }> {
  const checked = await checkBundle(db, id, input.overrideReason);
  if (checked.blockedBy.length) throw new BundleError(checked.blockedBy.join(' '), 'BLOCKED');

  const result = await call(db, 'public', 'bundle_promote', { p_batch_id: id }, 'The draft could not be promoted.');
  const notes: string[] = [];
  for (const value of checked.draft.values) {
    if (value.ends) continue;
    try {
      const booking = await afterDealValueWrite(db as any, { entityId: value.recordId, attributeCode: value.attributeCode, asOf: value.validFrom, userId: input.userId });
      if (booking) notes.push(bookingSummary(booking));
    } catch (error: any) {
      notes.push(`${value.attributeCode} was saved, but what follows from it was not brought in line: ${error?.message || 'unknown error'}`);
    }
  }
  return {
    draft: await readBundle(db, id),
    outcome: {
      recordsCreated: Number(result?.recordsCreated) || 0,
      linksAdded: Number(result?.linksAdded) || 0,
      valuesWritten: Number(result?.valuesWritten) || 0,
      valuesEnded: Number(result?.valuesEnded) || 0,
      notes,
    },
  };
}
