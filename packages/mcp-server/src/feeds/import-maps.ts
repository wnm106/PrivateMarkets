import { randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import { preferOwnMap, templateFromAssignments, visibleToClient } from './load-maps';
import { kindLabel, parseReusableMap, storeAssignment, type ReusableMap } from './reusable-map';
import type { ColumnAssignment, DistinctValue } from './suggest';
import { compareColumns, type ColumnChange } from './map-compare';
import { choosePolicy, limitsOf, readScope, type AbsencePolicy, type AbsenceScope } from './absence';
import { listAbsencePolicies, readAbsenceScope } from './absence-store';

export { columnState, compareColumns, differingColumns, type ColumnChange, type ColumnState } from './map-compare';

/**
 * The saved import maps a client can see, read and change from the Import maps
 * page (docs/IMPORT_MAPS.md). A map is one row of entity_instances.feed_maps.
 * Its column choices are in one or both of two places: assignment_template
 * (used for a file with exactly these headings) and the reusable map in
 * column_mappings (used for a file that has at least the map's core headings).
 * Reads show one list of columns; a save writes the same choices to both, so
 * whichever a later file is matched by reads the same answer.
 *
 * Every change is a version (feed_map_versions, written by trigger). A save
 * from here names who and why with a fresh change_token.
 */

export interface ImportMapSummary {
  mapCode: string;
  name: string;
  kind: string;
  kindLabel: string;
  sourceCode: string | null;
  sourceName: string | null;
  /** A built-in map every client reads and none may change. A client changes its own copy. */
  shared: boolean;
  version: number;
  updatedAt: string | null;
  columnCount: number;
  /** The first columns the map loads, so two maps with the same name can be told apart. */
  columnsPreview: string;
  fileCount: number;
  lastLoadedAt: string | null;
}

export interface ImportMapFile {
  id: string;
  fileName: string;
  receivedAt: string;
  asOfDate: string | null;
  status: string;
  /** The map version the latest load of this file was read with. Null for a load before versions were kept. */
  mapVersion: number | null;
  /** FILE when the person kept the file's column choices off the saved map. */
  mapChoice: 'MAP' | 'FILE' | null;
  created: number;
  matched: number;
  failed: number;
}

export interface ImportMapVersion {
  version: number;
  changedAt: string;
  changedBy: string | null;
  reason: string | null;
  /** Columns whose choice differs from the version before. The first version lists none. */
  changes: ColumnChange[];
}

export interface ImportMapDetail extends ImportMapSummary {
  description: string;
  /** Every heading the map knows, and the ones a file must have for the map to be used. */
  headers: string[];
  coreHeaders: string[];
  columns: ColumnAssignment[];
  changedBy: string | null;
  changeReason: string | null;
  files: ImportMapFile[];
  versions: ImportMapVersion[];
  /** The values each column held in the latest file loaded with this map, most frequent first. */
  latestValues: Record<string, DistinctValue[]>;
  latestFile: { id: string; fileName: string } | null;
  /** What this map's files are complete for, and what that did (docs/LOAD_ABSENCE.md). */
  completeness: MapCompleteness;
}

export interface MapCompleteness {
  scope: AbsenceScope | null;
  /** The limits that apply, the map's own or the defaults. */
  limits: { maxShare: number; maxCount: number; maxRowDrop: number };
  /** Each record type the map loads and the parent types it names, which can partition it. */
  recordTypes: { domainCode: string; parentTypes: string[]; policy: AbsencePolicy | null }[];
  /** The latest loads of this map that checked for records left out. */
  loads: {
    batchId: string;
    fileName: string;
    asOfDate: string;
    status: string;
    at: string | null;
    absent: number;
    closed: number;
    kept: number;
    held: number;
    reverted: number;
    guardrails: string[];
  }[];
}

interface MapRow {
  id: string;
  client_id: string | null;
  map_code: string;
  map_name: string;
  description: string | null;
  source_id: string | null;
  header_signature: string | null;
  assignment_template: unknown;
  column_mappings: unknown;
  version: number | null;
  changed_by: string | null;
  change_reason: string | null;
  updated_at: string | null;
  created_at: string | null;
}

const MAP_COLUMNS = 'id, client_id, map_code, map_name, description, source_id, header_signature, assignment_template, column_mappings, version, changed_by, change_reason, updated_at, created_at';

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

function templateOf(row: MapRow): ColumnAssignment[] | null {
  return Array.isArray(row.assignment_template) && row.assignment_template.length > 0 ? row.assignment_template as ColumnAssignment[] : null;
}

/** The map's columns: the exact-headings template where there is one, else the reusable map's. */
export function columnsOf(row: Pick<MapRow, 'assignment_template' | 'column_mappings' | 'map_code'>): ColumnAssignment[] {
  const template = templateOf(row as MapRow);
  const reusable = parseReusableMap(row.column_mappings);
  if (template) {
    // A column the reusable map learned from a later file is still one of this map's columns.
    const known = new Set(template.map((item) => item.sourceColumn.trim().toLowerCase()));
    const extra = (reusable?.assignments || []).filter((item) => !known.has(item.sourceColumn.trim().toLowerCase()));
    return [...template, ...extra.map((item) => asColumn(item, row.map_code))];
  }
  return (reusable?.assignments || []).map((item) => asColumn(item, row.map_code));
}

function asColumn(item: ReusableMap['assignments'][number], mapCode: string): ColumnAssignment {
  return { ...item, samples: [], suggestion: { method: 'source_map', confidence: 1, reason: `Saved map ${mapCode}` } };
}

function kindOf(row: MapRow): string {
  return parseReusableMap(row.column_mappings)?.kind || 'TABULAR';
}

function headersOf(row: MapRow): { headers: string[]; coreHeaders: string[] } {
  const reusable = parseReusableMap(row.column_mappings);
  const columns = columnsOf(row).map((item) => item.sourceColumn);
  return { headers: reusable?.headers?.length ? reusable.headers : columns, coreHeaders: reusable?.coreHeaders?.length ? reusable.coreHeaders : columns };
}

async function names(client: SupabaseClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const { data, error } = await client.schema('tenancy').from('profiles').select('id, display_name').in('id', wanted);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row: { id: string; display_name: string | null }) => [row.id, row.display_name || 'A person']));
}

async function sourcesById(client: SupabaseClient, ids: Array<string | null>): Promise<Map<string, { code: string; name: string }>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const { data, error } = await client.schema('entity_instances').from('source_registry').select('id, source_code, source_name').in('id', wanted);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row: { id: string; source_code: string; source_name: string | null }) => [row.id, { code: row.source_code, name: row.source_name || row.source_code }]));
}

/** The maps this client reads: its own, and the shared maps it has no copy of. */
async function visibleMaps(client: SupabaseClient, clientId: string): Promise<MapRow[]> {
  const rows = await visibleToClient(client.schema('entity_instances').from('feed_maps').select(MAP_COLUMNS).eq('is_active', true), clientId);
  if (rows.error) throw new Error(rows.error.message);
  const byCode = new Map<string, MapRow[]>();
  for (const row of (rows.data || []) as MapRow[]) byCode.set(row.map_code, [...(byCode.get(row.map_code) || []), row]);
  return [...byCode.values()].map((list) => preferOwnMap(list, clientId)).filter((row): row is MapRow => Boolean(row));
}

interface FileRow {
  id: string;
  map_code: string | null;
  file_name: string;
  received_at: string;
  completed_at: string | null;
  as_of_date: string | null;
  status: string;
  feed_map_version: number | null;
  map_choice: string | null;
  result: { domains?: Array<{ created: number; matched: number; failed: number }> } | null;
}

function counts(result: FileRow['result']) {
  return (result?.domains || []).reduce((sum, domain) => ({
    created: sum.created + (domain.created || 0),
    matched: sum.matched + (domain.matched || 0),
    failed: sum.failed + (domain.failed || 0),
  }), { created: 0, matched: 0, failed: 0 });
}

function previewOf(columns: ColumnAssignment[]): string {
  const loaded = columns.filter((column) => column.role !== 'ignore').map((column) => column.sourceColumn);
  const shown = loaded.slice(0, 3).join(', ');
  return loaded.length > 3 ? `${shown} and ${loaded.length - 3} more` : shown;
}

function summaryOf(row: MapRow, files: FileRow[], sources: Map<string, { code: string; name: string }>): ImportMapSummary {
  const kind = kindOf(row);
  const source = row.source_id ? sources.get(row.source_id) : undefined;
  const loaded = files.map((file) => file.completed_at).filter((value): value is string => Boolean(value)).sort();
  return {
    mapCode: row.map_code,
    name: row.map_name,
    kind,
    kindLabel: kindLabel(kind),
    sourceCode: source?.code || null,
    sourceName: source?.name || null,
    shared: row.client_id === null,
    version: row.version || 1,
    updatedAt: row.updated_at || row.created_at,
    columnCount: columnsOf(row).length,
    columnsPreview: previewOf(columnsOf(row)),
    fileCount: files.length,
    lastLoadedAt: loaded[loaded.length - 1] || null,
  };
}

export async function listImportMaps(clientId: string, client?: SupabaseClient): Promise<ImportMapSummary[]> {
  const db = useClient(client);
  const maps = await visibleMaps(db, clientId);
  const files = await db.schema('entity_instances').from('import_instances')
    .select('id, map_code, completed_at')
    .eq('client_id', clientId)
    .in('map_code', maps.length ? maps.map((row) => row.map_code) : ['-']);
  if (files.error) throw new Error(files.error.message);
  const byCode = new Map<string, FileRow[]>();
  for (const file of (files.data || []) as FileRow[]) if (file.map_code) byCode.set(file.map_code, [...(byCode.get(file.map_code) || []), file]);
  const sources = await sourcesById(db, maps.map((row) => row.source_id));
  return maps
    .map((row) => summaryOf(row, byCode.get(row.map_code) || [], sources))
    .sort((left, right) => (left.sourceName || '').localeCompare(right.sourceName || '') || left.name.localeCompare(right.name));
}

async function mapRow(db: SupabaseClient, clientId: string, mapCode: string): Promise<MapRow | null> {
  const rows = await visibleToClient(db.schema('entity_instances').from('feed_maps').select(MAP_COLUMNS).eq('map_code', mapCode), clientId);
  if (rows.error) throw new Error(rows.error.message);
  return preferOwnMap((rows.data || []) as MapRow[], clientId);
}

export async function getImportMap(clientId: string, mapCode: string, client?: SupabaseClient): Promise<ImportMapDetail | null> {
  const db = useClient(client);
  const row = await mapRow(db, clientId, mapCode);
  if (!row) return null;
  const [files, versions] = await Promise.all([
    db.schema('entity_instances').from('import_instances')
      .select('id, map_code, file_name, received_at, completed_at, as_of_date, status, feed_map_version, map_choice, result')
      .eq('client_id', clientId)
      .eq('map_code', mapCode)
      .order('received_at', { ascending: false })
      .limit(200),
    db.schema('entity_instances').from('feed_map_versions')
      .select('version, map_name, assignment_template, column_mappings, changed_by, change_reason, changed_at')
      .eq('feed_map_id', row.id)
      .order('version', { ascending: true }),
  ]);
  if (files.error) throw new Error(files.error.message);
  if (versions.error) throw new Error(versions.error.message);
  const fileRows = (files.data || []) as FileRow[];
  const versionRows = (versions.data || []) as Array<{ version: number; assignment_template: unknown; column_mappings: unknown; changed_by: string | null; change_reason: string | null; changed_at: string }>;
  const [people, sources] = await Promise.all([
    names(db, [row.changed_by, ...versionRows.map((item) => item.changed_by)]),
    sourcesById(db, [row.source_id]),
  ]);

  const history: ImportMapVersion[] = [];
  let before: ColumnAssignment[] | null = null;
  for (const item of versionRows) {
    const columns = columnsOf({ assignment_template: item.assignment_template, column_mappings: item.column_mappings, map_code: row.map_code });
    history.push({
      version: item.version,
      changedAt: item.changed_at,
      changedBy: item.changed_by ? people.get(item.changed_by) || 'A person' : null,
      reason: item.change_reason,
      changes: before ? compareColumns(before, columns) : [],
    });
    before = columns;
  }

  // The values each column held in the latest file read with this map.
  const latest = fileRows[0];
  let latestValues: Record<string, DistinctValue[]> = {};
  if (latest) {
    const stored = await db.schema('entity_instances').from('import_instances').select('column_mappings').eq('id', latest.id).eq('client_id', clientId).maybeSingle();
    if (stored.error) throw new Error(stored.error.message);
    const columns = (stored.data?.column_mappings || []) as ColumnAssignment[];
    latestValues = Object.fromEntries(columns.filter((item) => item.distinctValues?.length).map((item) => [item.sourceColumn, item.distinctValues!]));
  }

  return {
    ...summaryOf(row, fileRows, sources),
    description: row.description || '',
    ...headersOf(row),
    columns: columnsOf(row),
    changedBy: row.changed_by ? people.get(row.changed_by) || 'A person' : null,
    changeReason: row.change_reason,
    files: fileRows.map((file) => ({
      id: file.id,
      fileName: file.file_name,
      receivedAt: file.received_at,
      asOfDate: file.as_of_date,
      status: file.status,
      mapVersion: file.feed_map_version,
      mapChoice: file.map_choice === 'FILE' ? 'FILE' : file.map_choice === 'MAP' ? 'MAP' : null,
      ...counts(file.result),
    })),
    versions: history.reverse(),
    latestValues,
    latestFile: latest ? { id: latest.id, fileName: latest.file_name } : null,
    completeness: await completenessOf(db, clientId, row),
  };
}

/** Record types a map loads, each with the parent types its columns name. */
export function recordTypesOf(columns: ColumnAssignment[]): { domainCode: string; parentTypes: string[] }[] {
  const types = new Map<string, Set<string>>();
  for (const column of columns) {
    if (column.role === 'ignore' || !column.domainCode) continue;
    if (column.role === 'identity' && !types.has(column.domainCode)) types.set(column.domainCode, new Set());
    if (column.role === 'parent' && column.parentDomainCode) {
      const parents = types.get(column.domainCode) || new Set<string>();
      parents.add(column.parentDomainCode);
      types.set(column.domainCode, parents);
    }
  }
  return [...types].map(([domainCode, parents]) => ({ domainCode, parentTypes: [...parents].sort() }));
}

async function completenessOf(db: SupabaseClient, clientId: string, row: MapRow): Promise<MapCompleteness> {
  const scope = await readAbsenceScope(db, clientId, row.map_code);
  const policies = await listAbsencePolicies(db, clientId);
  const recordTypes = recordTypesOf(columnsOf(row)).map((type) => ({ ...type, policy: choosePolicy(policies, clientId, type.domainCode) }));
  const loads: MapCompleteness['loads'] = [];
  const batches = await db.schema('entity_instances').from('load_batches')
    .select('id, file_name, as_of_date, status, promoted_at, staged_at, absence')
    .eq('client_id', clientId).eq('map_code', row.map_code).not('absence', 'is', null)
    .neq('status', 'DISCARDED')
    .order('staged_at', { ascending: false }).limit(12);
  if (!batches.error) {
    const rows = (batches.data || []) as any[];
    const states = rows.length
      ? await db.schema('entity_instances').from('load_batch_absences').select('batch_id, state').in('batch_id', rows.map((item) => item.id))
      : { data: [], error: null };
    const tally = new Map<string, Record<string, number>>();
    for (const item of (states.data || []) as { batch_id: string; state: string }[]) {
      const counts = tally.get(item.batch_id) || {};
      counts[item.state] = (counts[item.state] || 0) + 1;
      tally.set(item.batch_id, counts);
    }
    for (const item of rows) {
      const counts = tally.get(item.id) || {};
      loads.push({
        batchId: item.id,
        fileName: item.file_name,
        asOfDate: String(item.as_of_date).slice(0, 10),
        status: item.status,
        at: item.promoted_at || item.staged_at || null,
        absent: Number(item.absence?.absent ?? Object.values(counts).reduce((sum, value) => sum + value, 0)),
        closed: (counts.APPLIED || 0) + (item.status === 'STAGED' ? counts.PLANNED || 0 : 0),
        kept: counts.KEPT || 0,
        held: counts.HELD || 0,
        reverted: counts.REVERTED || 0,
        guardrails: Array.isArray(item.absence?.held) ? item.absence.held : [],
      });
    }
  }
  return { scope, limits: limitsOf(scope || { domains: [] }), recordTypes, loads };
}

/**
 * Say what a client's own map's files are complete for, or that they are complete for nothing
 * (scope null). Each record type must be one the map loads, partitioned by a parent type it
 * names. A new version of the map, with who and why.
 */
export async function saveImportMapScope(
  clientId: string,
  mapCode: string,
  scope: AbsenceScope | null,
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ImportMapDetail> {
  const db = useClient(client);
  if (!who.reason.trim()) throw new Error('Say why the map is changing.');
  const row = ownRow(await mapRow(db, clientId, mapCode), mapCode);
  const checked = scope ? readScope(scope) : null;
  if (scope && !checked) throw new Error('Choose a record type and the parent it is complete for.');
  if (checked) {
    const types = recordTypesOf(columnsOf(row));
    for (const item of checked.domains) {
      const type = types.find((candidate) => candidate.domainCode === item.domainCode);
      if (!type) throw new Error(`This map does not load ${item.domainCode}.`);
      if (!type.parentTypes.includes(item.partitionDomain)) throw new Error(`This map has no ${item.partitionDomain} column for ${item.domainCode}, so a file cannot say which ${item.partitionDomain} it is complete for.`);
    }
  }
  const updated = await db.schema('entity_instances').from('feed_maps').update({
    absence_scope: checked,
    changed_by: who.actorId,
    change_reason: who.reason.trim(),
    change_token: randomUUID(),
    updated_at: new Date().toISOString(),
  }).eq('id', row.id);
  if (updated.error) throw new Error(updated.error.message);
  return (await getImportMap(clientId, mapCode, db))!;
}

/** Columns ready to store: the person's choices, with no samples, marked as saved. */
function storedColumns(columns: ColumnAssignment[]): ColumnAssignment[] {
  return templateFromAssignments(columns).map((item, index) => ({
    ...item,
    // Which relationship a parent link is stored as, and that its parent is already on file, are choices too.
    ...(columns[index].relationshipCode ? { relationshipCode: columns[index].relationshipCode } : {}),
    ...(columns[index].parentExisting ? { parentExisting: true } : {}),
    suggestion: { method: 'source_map', confidence: 0.99, reason: 'Saved on the Import maps page.' },
  }));
}

/** Write a person's change to a client's own map, to both places a file reads it from. */
async function writeColumns(db: SupabaseClient, row: MapRow, columns: ColumnAssignment[], who: { actorId: string | null; reason: string }) {
  const stored = storedColumns(columns);
  const reusable = parseReusableMap(row.column_mappings);
  const payload: Record<string, unknown> = {
    changed_by: who.actorId,
    change_reason: who.reason,
    change_token: randomUUID(),
    updated_at: new Date().toISOString(),
  };
  if (templateOf(row) || row.header_signature) {
    // The template holds the columns of the file shape it was saved for; a column only the reusable map learned stays there.
    const own = new Set((templateOf(row) || stored).map((item) => item.sourceColumn.trim().toLowerCase()));
    payload.assignment_template = stored.filter((item) => own.has(item.sourceColumn.trim().toLowerCase()));
  }
  if (reusable) {
    payload.column_mappings = { ...reusable, assignments: stored.map(storeAssignment) };
  } else if (!templateOf(row)) {
    throw new Error('This map has no column choices to change.');
  }
  const updated = await db.schema('entity_instances').from('feed_maps').update(payload).eq('id', row.id);
  if (updated.error) throw new Error(updated.error.message);
}

function ownRow(row: MapRow | null, mapCode: string): MapRow {
  if (!row) throw new Error(`Map ${mapCode} was not found.`);
  if (row.client_id === null) throw new Error('This is a shared map. Make a copy for this client to change it.');
  return row;
}

export async function saveImportMapColumns(
  clientId: string,
  mapCode: string,
  columns: ColumnAssignment[],
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ImportMapDetail> {
  const db = useClient(client);
  if (!who.reason.trim()) throw new Error('Say why the map is changing.');
  const row = ownRow(await mapRow(db, clientId, mapCode), mapCode);
  const known = new Set(columnsOf(row).map((item) => item.sourceColumn.trim().toLowerCase()));
  for (const item of columns) {
    if (!known.has(item.sourceColumn.trim().toLowerCase())) throw new Error(`${item.sourceColumn} is not a column of this map.`);
  }
  await writeColumns(db, row, columns, { actorId: who.actorId, reason: who.reason.trim() });
  return (await getImportMap(clientId, mapCode, db))!;
}

export async function restoreImportMapVersion(
  clientId: string,
  mapCode: string,
  version: number,
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ImportMapDetail> {
  const db = useClient(client);
  const row = ownRow(await mapRow(db, clientId, mapCode), mapCode);
  const found = await db.schema('entity_instances').from('feed_map_versions')
    .select('assignment_template, column_mappings').eq('feed_map_id', row.id).eq('version', version).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  if (!found.data) throw new Error(`Version ${version} of this map was not found.`);
  const updated = await db.schema('entity_instances').from('feed_maps').update({
    assignment_template: found.data.assignment_template,
    column_mappings: found.data.column_mappings,
    changed_by: who.actorId,
    change_reason: who.reason.trim() || `Restored version ${version}.`,
    change_token: randomUUID(),
    updated_at: new Date().toISOString(),
  }).eq('id', row.id);
  if (updated.error) throw new Error(updated.error.message);
  return (await getImportMap(clientId, mapCode, db))!;
}

/** A client's own copy of a shared map, which it can then change. A later file reads the copy. */
export async function copySharedImportMap(clientId: string, mapCode: string, who: { actorId: string | null }, client?: SupabaseClient): Promise<ImportMapDetail> {
  const db = useClient(client);
  const row = await mapRow(db, clientId, mapCode);
  if (!row) throw new Error(`Map ${mapCode} was not found.`);
  if (row.client_id !== null) return (await getImportMap(clientId, mapCode, db))!;
  const scope = await readAbsenceScope(db, clientId, mapCode);
  const inserted = await db.schema('entity_instances').from('feed_maps').insert({
    ...(scope ? { absence_scope: scope } : {}),
    client_id: clientId,
    map_code: row.map_code,
    map_name: row.map_name,
    description: row.description,
    source_id: row.source_id,
    header_signature: row.header_signature,
    assignment_template: row.assignment_template,
    column_mappings: row.column_mappings,
    is_active: true,
    changed_by: who.actorId,
    change_reason: 'Copied from the shared map for this client.',
    change_token: randomUUID(),
  });
  if (inserted.error) throw new Error(inserted.error.message);
  return (await getImportMap(clientId, mapCode, db))!;
}

/** The map version a load used, stamped on the file once its map is saved. */
export async function stampMapVersion(db: SupabaseClient, clientId: string, instanceId: string, mapCode: string): Promise<void> {
  const row = await mapRow(db, clientId, mapCode);
  if (!row) return;
  const updated = await db.schema('entity_instances').from('import_instances').update({ feed_map_version: row.version || 1 }).eq('id', instanceId).eq('client_id', clientId);
  if (updated.error) throw new Error(updated.error.message);
}

/** A saved map's columns as they stand now, for a load to say which of its choices differ. */
export async function savedMapColumns(db: SupabaseClient, clientId: string, mapCode: string): Promise<{ mapCode: string; version: number; shared: boolean; columns: ColumnAssignment[] } | null> {
  const row = await mapRow(db, clientId, mapCode);
  if (!row) return null;
  const columns = columnsOf(row);
  if (columns.length === 0) return null;
  return { mapCode: row.map_code, version: row.version || 1, shared: row.client_id === null, columns };
}
