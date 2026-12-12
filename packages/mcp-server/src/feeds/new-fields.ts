/**
 * New fields: wording a client's files use that the catalog does not hold yet.
 * docs/NEW_FIELDS.md.
 *
 * Sightings are noted by the feed code as files are loaded (load maps) and read
 * (financial extraction maps), with the service role and an explicit client,
 * like the maps themselves. The duplicate check runs the one engine in
 * @tapestrai/graphql/src/lib/new-fields. A reviewer's decision, an undo and
 * "make shared" are written by the database functions with the reviewer's own
 * session, so who may change the client's or the shared catalog is decided
 * there, once.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { checkWording, type CandidateFigures, type CandidateInput, type Judge, type Recommendation } from '@tapestrai/graphql/src/lib/new-fields';
import { aliasPhrase } from '@tapestrai/graphql/src/lib/semantic-aliases';
import type { StatementReading } from '@tapestrai/graphql/src/lib/financial-package';
import { invokeAgent } from '../agent/harness';
import { geminiAnswerText } from '../agent/usage';
import { GEMINI_MODEL, geminiKey } from './model';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import { CERTAIN, type AttributeChoice, type ColumnAssignment } from './suggest';

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

const register = (db: SupabaseClient) => db.schema('metadata_register');

export type NewFieldStatus = 'open' | 'alias' | 'new_field' | 'calculated' | 'map_only' | 'ignored' | 'added';
export type DecisionAction = 'alias' | 'new_field' | 'calculated' | 'map_only' | 'ignore';

export const STATUS_LABEL: Record<NewFieldStatus, string> = {
  open: 'Open',
  added: 'Added from a load',
  alias: 'Alias',
  new_field: 'New field',
  calculated: 'Worked out',
  map_only: 'This file only',
  ignored: 'Ignored',
};

export interface NewFieldSummary {
  id: string;
  domainCode: string;
  wording: string;
  kind: 'column' | 'statement_line';
  status: NewFieldStatus;
  statusLabel: string;
  sightings: number;
  firstSeenAt: string;
  lastSeenAt: string;
  verdict: Recommendation['verdict'] | null;
  suggested: string | null;
  confidence: number | null;
  decidedField: string | null;
  scope: 'client' | 'shared' | null;
}

export interface NewFieldSighting {
  id: string;
  source: 'load_map' | 'extraction_map' | 'manual';
  how: 'unplaced' | 'not_in_model' | 'renamed' | 'person_confirmed' | 'model_only';
  mapCode: string | null;
  importInstanceId: string | null;
  fileName: string | null;
  issuerId: string | null;
  fileAsOf: string | null;
  seenAt: string;
  mappedField: string | null;
  samples: string[];
  figures: CandidateFigures | null;
  context: Record<string, unknown> | null;
}

export interface NewFieldEvent {
  action: string;
  at: string;
  actorId: string | null;
  detail: Record<string, unknown>;
}

export interface NewFieldDetail extends NewFieldSummary {
  dataType: string | null;
  unit: string | null;
  recommendation: Recommendation | null;
  checkedAt: string | null;
  decidedFieldCode: string | null;
  decidedFieldId: string | null;
  decidedAliasId: string | null;
  decidedReason: string | null;
  decidedFormula: string | null;
  decidedAt: string | null;
  sightingsList: NewFieldSighting[];
  events: NewFieldEvent[];
  /** The fields of the record type, for "alias of" and "related to". */
  fields: Array<{ id: string; code: string; name: string; dataType: string | null; shared: boolean }>;
}

const CANDIDATE_COLUMNS = 'id, domain_code, wording, kind, data_type, unit, status, recommendation, checked_at, decided_attribute_id, decided_alias_id, decided_scope, decided_reason, decided_formula, decided_at, sighting_count, first_seen_at, last_seen_at';

type CandidateRow = {
  id: string; domain_code: string; wording: string; kind: 'column' | 'statement_line'; data_type: string | null; unit: string | null;
  status: NewFieldStatus; recommendation: Recommendation | null; checked_at: string | null; decided_attribute_id: string | null;
  decided_alias_id: string | null; decided_scope: 'client' | 'shared' | null; decided_reason: string | null; decided_formula: string | null;
  decided_at: string | null; sighting_count: number; first_seen_at: string; last_seen_at: string;
};

function summary(row: CandidateRow, names: Map<string, { code: string; name: string }>): NewFieldSummary {
  const decided = row.decided_attribute_id ? names.get(row.decided_attribute_id) : null;
  return {
    id: row.id,
    domainCode: row.domain_code,
    wording: row.wording,
    kind: row.kind,
    status: row.status,
    statusLabel: STATUS_LABEL[row.status] || row.status,
    sightings: row.sighting_count,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    verdict: row.recommendation?.verdict ?? null,
    suggested: row.recommendation?.attributeName ?? row.recommendation?.formula ?? null,
    confidence: row.recommendation?.confidence ?? null,
    decidedField: decided?.name ?? null,
    scope: row.decided_scope,
  };
}

async function fieldNames(db: SupabaseClient, ids: string[]): Promise<Map<string, { code: string; name: string }>> {
  const names = new Map<string, { code: string; name: string }>();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let at = 0; at < unique.length; at += 200) {
    const { data } = await register(db).from('attribute_register').select('id, attribute_code, attribute_name').in('id', unique.slice(at, at + 200));
    for (const row of (data || []) as Array<{ id: string; attribute_code: string; attribute_name: string }>) names.set(row.id, { code: row.attribute_code, name: row.attribute_name });
  }
  return names;
}

/** Open first, then the most seen, then the latest. */
const ORDER: Record<NewFieldStatus, number> = { open: 0, added: 1, map_only: 2, alias: 3, new_field: 4, calculated: 5, ignored: 6 };

export async function listNewFields(clientId: string, client?: SupabaseClient): Promise<NewFieldSummary[]> {
  const db = useClient(client);
  const { data, error } = await register(db).from('field_candidates').select(CANDIDATE_COLUMNS).eq('client_id', clientId).order('last_seen_at', { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  const rows = (data || []) as CandidateRow[];
  const names = await fieldNames(db, rows.map((row) => row.decided_attribute_id || ''));
  return rows
    .map((row) => summary(row, names))
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.sightings - a.sightings || b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function getNewField(clientId: string, id: string, client?: SupabaseClient): Promise<NewFieldDetail | null> {
  const db = useClient(client);
  const { data, error } = await register(db).from('field_candidates').select(CANDIDATE_COLUMNS).eq('client_id', clientId).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as CandidateRow;
  const [sightings, events, fields] = await Promise.all([
    register(db).from('field_candidate_sightings').select('id, source, how, map_code, import_instance_id, file_name, issuer_id, file_as_of, seen_at, mapped_attribute_id, samples, figures, context').eq('candidate_id', id).order('seen_at', { ascending: false }).limit(200),
    register(db).from('field_candidate_events').select('action, at, actor_id, detail').eq('candidate_id', id).order('at', { ascending: false }).limit(100),
    register(db).from('attribute_register').select('id, attribute_code, attribute_name, data_type, client_id').eq('domain_code', row.domain_code).or(`client_id.is.null,client_id.eq.${clientId}`).order('attribute_name').limit(2000),
  ]);
  if (sightings.error) throw new Error(sightings.error.message);
  const sightingRows = (sightings.data || []) as Array<Record<string, any>>;
  const names = await fieldNames(db, [row.decided_attribute_id || '', ...sightingRows.map((one) => one.mapped_attribute_id || '')]);
  const decided = row.decided_attribute_id ? names.get(row.decided_attribute_id) : null;
  return {
    ...summary(row, names),
    dataType: row.data_type,
    unit: row.unit,
    recommendation: row.recommendation,
    checkedAt: row.checked_at,
    decidedFieldCode: decided?.code ?? null,
    decidedFieldId: row.decided_attribute_id,
    decidedAliasId: row.decided_alias_id,
    decidedReason: row.decided_reason,
    decidedFormula: row.decided_formula,
    decidedAt: row.decided_at,
    sightingsList: sightingRows.map((one) => ({
      id: one.id,
      source: one.source,
      how: one.how,
      mapCode: one.map_code,
      importInstanceId: one.import_instance_id,
      fileName: one.file_name,
      issuerId: one.issuer_id,
      fileAsOf: one.file_as_of,
      seenAt: one.seen_at,
      mappedField: one.mapped_attribute_id ? names.get(one.mapped_attribute_id)?.name ?? null : null,
      samples: Array.isArray(one.samples) ? one.samples.map(String).slice(0, 12) : [],
      figures: one.figures || null,
      context: one.context || null,
    })),
    events: ((events.data || []) as Array<Record<string, any>>).map((one) => ({ action: one.action, at: one.at, actorId: one.actor_id, detail: one.detail || {} })),
    fields: ((fields.data || []) as Array<Record<string, any>>).map((one) => ({ id: one.id, code: one.attribute_code, name: one.attribute_name, dataType: one.data_type, shared: !one.client_id })),
  };
}

/* ------------------------------------------------------------ noting sightings */

interface Sighting {
  source: 'load_map' | 'extraction_map';
  how: NewFieldSighting['how'];
  kind: 'column' | 'statement_line';
  map_code?: string | null;
  import_instance_id?: string | null;
  file_name?: string | null;
  issuer_id?: string | null;
  file_as_of?: string | null;
  mapped_attribute_id?: string | null;
  data_type?: string | null;
  samples?: string[];
  figures?: CandidateFigures | null;
  context?: Record<string, unknown> | null;
}

async function note(db: SupabaseClient, clientId: string, domainCode: string, wording: string, sighting: Sighting): Promise<string | null> {
  const { data, error } = await register(db).rpc('note_field_sighting', { p_client_id: clientId, p_domain_code: domainCode, p_wording: wording, p_sighting: sighting });
  if (error) throw new Error(error.message);
  return (data as string | null) ?? null;
}

const numberOf = (text: string): number | null => {
  const cleaned = String(text ?? '').replace(/[,$€£\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!cleaned || !/^-?\d+(\.\d+)?%?$/.test(cleaned)) return null;
  const value = Number(cleaned.replace('%', ''));
  return Number.isFinite(value) ? value : null;
};

/** A column's figures by the row's record, and the numeric columns mapped beside it, for the figures test. */
export function columnFigures(column: string, assignments: ColumnAssignment[], rows: Record<string, string>[], attributes: AttributeChoice[]): CandidateFigures | null {
  const identity = assignments.find((one) => one.role === 'identity') || assignments.find((one) => one.role === 'name');
  if (!identity) return null;
  const keyOf = (row: Record<string, string>) => String(row[identity.sourceColumn] ?? '').trim();
  const sample = rows.slice(0, 200);
  const values: Record<string, number> = {};
  for (const row of sample) {
    const key = keyOf(row);
    const value = numberOf(row[column]);
    if (key && value != null) values[key] = value;
  }
  if (Object.keys(values).length === 0) return null;
  const names = new Map(attributes.map((one) => [one.attributeCode, one.attributeName]));
  const peers = assignments
    .filter((one) => one.role === 'attribute' && one.attributeCode && one.sourceColumn !== column)
    .slice(0, 40)
    .map((one) => {
      const peer: Record<string, number> = {};
      for (const row of sample) {
        const key = keyOf(row);
        const value = numberOf(row[one.sourceColumn]);
        if (key && value != null) peer[key] = value;
      }
      return { attributeCode: one.attributeCode!, label: names.get(one.attributeCode!) || one.attributeCode!, values: peer };
    })
    .filter((peer) => Object.keys(peer.values).length > 0);
  return { values, peers };
}

/** Whether a header already reads as the field: its name or one of its aliases. */
function headerIsField(header: string, attribute: AttributeChoice | undefined): boolean {
  if (!attribute) return false;
  const phrase = aliasPhrase(header);
  return phrase === aliasPhrase(attribute.attributeName) || phrase === aliasPhrase(attribute.attributeCode) || (attribute.aliasLabels || []).some((label) => aliasPhrase(label) === phrase);
}

/**
 * After a confirmed load: every column not loaded that holds values, every
 * column a person mapped by hand whose header is no alias yet (kept as the
 * client's alias at once), and every column the model alone placed.
 */
export async function noteLoadMapSightings(
  db: SupabaseClient,
  clientId: string,
  load: {
    instanceId: string;
    fileName: string;
    mapCode: string;
    asOf: string | null;
    mappings: ColumnAssignment[];
    rows: Record<string, string>[];
    attributes: AttributeChoice[];
    actorId: string | null;
  },
): Promise<number> {
  const home = load.mappings.find((one) => one.role === 'identity' && one.domainCode)?.domainCode
    || load.mappings.find((one) => one.domainCode)?.domainCode
    || null;
  const byKey = new Map(load.attributes.map((one) => [`${one.domainCode}|${one.attributeCode}`, one]));
  const idOf = new Map<string, string>();
  const needIds = load.mappings.filter((one) => one.role === 'attribute' && one.attributeCode).map((one) => one.attributeCode!);
  if (needIds.length) {
    const { data } = await register(db).from('attribute_register').select('id, attribute_code').in('attribute_code', [...new Set(needIds)]);
    for (const row of (data || []) as Array<{ id: string; attribute_code: string }>) idOf.set(row.attribute_code, row.id);
  }
  let noted = 0;
  for (const column of load.mappings) {
    const header = column.sourceColumn;
    if (!aliasPhrase(header)) continue;
    const base: Omit<Sighting, 'how'> = {
      source: 'load_map',
      kind: 'column',
      map_code: load.mapCode,
      import_instance_id: load.instanceId,
      file_name: load.fileName,
      file_as_of: load.asOf,
      samples: (column.samples || []).filter(Boolean).slice(0, 12),
    };
    if (column.role === 'ignore') {
      if (!home || !(column.samples || []).some((value) => String(value ?? '').trim())) continue;
      const numeric = (column.samples || []).filter(Boolean).every((value) => numberOf(value) != null);
      await note(db, clientId, home, header, {
        ...base,
        how: 'unplaced',
        data_type: numeric ? 'NUMBER' : null,
        figures: numeric ? columnFigures(header, load.mappings, load.rows, load.attributes) : null,
        context: { neighbours: load.mappings.filter((one) => one.role === 'attribute').map((one) => one.sourceColumn).slice(0, 12) },
      });
      noted += 1;
      continue;
    }
    if (column.role !== 'attribute' || !column.attributeCode || !column.domainCode) continue;
    const attribute = byKey.get(`${column.domainCode}|${column.attributeCode}`) || load.attributes.find((one) => one.attributeCode === column.attributeCode);
    if (headerIsField(header, attribute)) continue;
    const attributeId = idOf.get(column.attributeCode) || null;
    const person = column.suggestion.method === 'manual';
    const modelOnly = column.suggestion.method === 'ai' || (column.suggestion.method !== 'source_map' && column.suggestion.confidence < CERTAIN);
    if (!person && !modelOnly) continue;
    const id = await note(db, clientId, column.domainCode, header, {
      ...base,
      how: person ? 'person_confirmed' : 'model_only',
      mapped_attribute_id: attributeId,
      data_type: attribute?.dataType ?? null,
    });
    if (person && id && attributeId) {
      const kept = await register(db).rpc('keep_confirmed_wording', { p_candidate_id: id, p_attribute_id: attributeId, p_actor: load.actorId });
      if (kept.error) throw new Error(kept.error.message);
    }
    noted += 1;
  }
  return noted;
}

/** The figures of one statement line by quarter, and the fields the file placed in the same quarters. */
export function lineFigures(reading: StatementReading, label: string, ownCode: string | null): CandidateFigures | null {
  const line = reading.lines.find((one) => one.label === label);
  if (!line) return null;
  const values: Record<string, number> = {};
  for (const column of reading.columns.filter((one) => one.tableId === line.tableId && one.use === 'statement' && one.period.end)) {
    const cell = line.values[column.index];
    if (cell?.value != null) values[`${column.period.end} ${column.period.basis}`] = cell.value;
  }
  if (Object.keys(values).length === 0) return null;
  const peers = new Map<string, { attributeCode: string; label: string; values: Record<string, number> }>();
  for (const statement of reading.statements) {
    const key = `${statement.end} ${statement.basis}`;
    if (!(key in values)) continue;
    for (const figure of [...Object.values(statement.figures), ...Object.values(statement.calculated)]) {
      if (!figure?.code || figure.code === ownCode || figure.value == null) continue;
      const peer = peers.get(figure.code) || { attributeCode: figure.code, label: figure.code, values: {} };
      peer.values[key] = figure.value;
      peers.set(figure.code, peer);
    }
  }
  return { values, peers: [...peers.values()].slice(0, 40) };
}

/**
 * After a borrower's statement file is read: every line the data model has no
 * field for, and every line matched only by a finance synonym or similar words.
 */
export async function noteStatementSightings(
  db: SupabaseClient,
  clientId: string,
  read: {
    domainCode: string;
    instanceId: string;
    fileName: string;
    mapCode: string | null;
    issuerId: string | null;
    periodEnd: string | null;
    reading: StatementReading;
    fieldIds: Map<string, string>;
    fieldNames: Map<string, string>;
  },
): Promise<number> {
  let noted = 0;
  const seen = new Set<string>();
  for (const finding of read.reading.findings) {
    if ((finding.kind !== 'not_in_model' && finding.kind !== 'renamed') || !finding.label) continue;
    const phrase = aliasPhrase(finding.label);
    if (!phrase || seen.has(phrase)) continue;
    seen.add(phrase);
    const line = read.reading.lines.find((one) => one.label === finding.label);
    const figures = lineFigures(read.reading, finding.label, finding.kind === 'renamed' ? finding.code ?? null : null);
    if (figures) for (const peer of figures.peers) peer.label = read.fieldNames.get(peer.attributeCode) || peer.label;
    await note(db, clientId, read.domainCode, line?.clean || finding.label, {
      source: 'extraction_map',
      how: finding.kind === 'renamed' ? 'renamed' : 'not_in_model',
      kind: 'statement_line',
      map_code: read.mapCode,
      import_instance_id: read.instanceId,
      file_name: read.fileName,
      issuer_id: read.issuerId,
      file_as_of: read.periodEnd,
      mapped_attribute_id: finding.kind === 'renamed' && finding.code ? read.fieldIds.get(finding.code) ?? null : null,
      data_type: line?.unit === 'amount' ? 'NUMBER' : line?.unit === 'percent' ? 'PERCENTAGE' : line?.unit ? 'NUMBER' : null,
      samples: (finding.figures || []).map((figure) => `${figure.period}: ${figure.printed}`).slice(0, 8),
      figures,
      context: { section: line?.section || null, page: line?.page ?? null, printed: finding.label },
    });
    noted += 1;
  }
  return noted;
}

/* ------------------------------------------------------------ the check */

/** The model call the check uses: the same model and audit as the column mapping's second reader. */
export function geminiJudge(clientId: string | null, key: string = geminiKey()): Judge | null {
  if (!key) return null;
  return async (prompt) => {
    const { response } = await invokeAgent({
      provider: 'gemini',
      model: GEMINI_MODEL,
      feature: 'feed-intake',
      activity: 'feed.new-field-check',
      clientId,
      apiKey: key,
      signal: AbortSignal.timeout(30000),
      body: {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0, thinkingConfig: { thinkingBudget: 512 } },
      },
    });
    return geminiAnswerText(response);
  };
}

/** Run the duplicate check for one candidate and keep its answer on it. */
export async function checkNewField(clientId: string, id: string, options: { actorId?: string | null; judge?: Judge | null; client?: SupabaseClient } = {}): Promise<NewFieldDetail> {
  const db = useClient(options.client);
  const field = await getNewField(clientId, id, db);
  if (!field) throw new Error('That new field was not found.');
  const input: CandidateInput = {
    wording: field.wording,
    domainCode: field.domainCode,
    dataType: field.dataType,
    unit: field.unit,
    samples: field.sightingsList.flatMap((one) => one.samples).slice(0, 12),
    figures: field.sightingsList.map((one) => one.figures).filter((one): one is CandidateFigures => Boolean(one)).slice(0, 6),
    context: field.sightingsList.map((one) => (one.context?.section as string) || '').find(Boolean) || null,
  };
  const recommendation = await checkWording(db, clientId, input, { judge: options.judge === undefined ? geminiJudge(clientId) : options.judge });
  const saved = await register(db).rpc('set_field_recommendation', { p_candidate_id: id, p_recommendation: recommendation, p_actor: options.actorId ?? null });
  if (saved.error) throw new Error(saved.error.message);
  return (await getNewField(clientId, id, db))!;
}

/* ------------------------------------------------------------ decisions, as the reviewer */

export interface DecisionInput {
  action: DecisionAction;
  scope?: 'client' | 'shared';
  reason?: string | null;
  attributeId?: string | null;
  attributeCode?: string | null;
  attributeName?: string | null;
  dataType?: string | null;
  description?: string | null;
  unit?: string | null;
  section?: string | null;
  relatedAttributeId?: string | null;
  notSameReason?: string | null;
  formula?: string | null;
}

/** Written with the reviewer's own session: the database decides who may change which catalog. */
export async function decideNewField(session: SupabaseClient, id: string, input: DecisionInput): Promise<Record<string, unknown>> {
  const payload = {
    scope: input.scope || 'client',
    reason: input.reason || null,
    attribute_id: input.attributeId || null,
    attribute_code: input.attributeCode || null,
    attribute_name: input.attributeName || null,
    data_type: input.dataType || null,
    description: input.description || null,
    unit: input.unit || null,
    section: input.section || null,
    related_attribute_id: input.relatedAttributeId || null,
    not_same_reason: input.notSameReason || null,
    formula: input.formula || null,
  };
  const { data, error } = await register(session).rpc('decide_field_candidate', { p_candidate_id: id, p_action: input.action, p_payload: payload });
  if (error) throw new Error(error.message);
  return (data || {}) as Record<string, unknown>;
}

export async function reopenNewField(session: SupabaseClient, id: string, reason: string | null): Promise<Record<string, unknown>> {
  const { data, error } = await register(session).rpc('reopen_field_candidate', { p_candidate_id: id, p_reason: reason });
  if (error) throw new Error(error.message);
  return (data || {}) as Record<string, unknown>;
}

export async function shareNewField(session: SupabaseClient, id: string): Promise<Record<string, unknown>> {
  const { data, error } = await register(session).rpc('share_field_candidate', { p_candidate_id: id });
  if (error) throw new Error(error.message);
  return (data || {}) as Record<string, unknown>;
}
