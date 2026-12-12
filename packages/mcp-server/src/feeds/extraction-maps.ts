/**
 * Extraction maps for borrower financial files: stored per client, offered by
 * layout, the borrower's own first. The rules and how they are applied are in
 * @tapestrai/graphql/src/lib/financial-package/extraction-map.ts; this file
 * reads and writes them. docs/FINANCIAL_PACKAGES.md, "Extraction maps".
 *
 * Written with the service role and an explicit client filter, like feed maps:
 * the route or tool that calls these has checked the caller first.
 */

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  rankMaps,
  rulesChanged,
  ruleCount,
  type ExtractionRules,
  type FigurePath,
  type FileKind,
  type MapCandidate,
  type MapReading,
} from '@tapestrai/graphql/src/lib/financial-package';

/** The map as a read applied it to one file, kept for the page to draw without reading the file again. */
export type StoredReading = MapReading & {
  fileName?: string;
  instanceId?: string;
  readAt?: string;
  pages?: Array<{ page: number; width: number; height: number }>;
  paths?: FigurePath[];
};
import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { assertLocalSupabase, localSupabase } from './feed-loader';

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

const maps = (db: SupabaseClient) => db.schema('entity_instances').from('extraction_maps');
const versions = (db: SupabaseClient) => db.schema('entity_instances').from('extraction_map_versions');

interface MapRow {
  id: string;
  client_id: string;
  map_code: string;
  map_name: string;
  issuer_id: string | null;
  file_kind: FileKind;
  fingerprint: string[] | null;
  rules: ExtractionRules | null;
  last_reading: StoredReading | null;
  version: number | null;
  changed_by: string | null;
  change_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
}

const MAP_COLUMNS = 'id, client_id, map_code, map_name, issuer_id, file_kind, fingerprint, rules, last_reading, version, changed_by, change_reason, created_at, updated_at';

export interface ExtractionMapSummary {
  id: string;
  mapCode: string;
  name: string;
  fileKind: FileKind;
  issuer: { id: string; code: string; name: string } | null;
  version: number;
  overrides: number;
  fileCount: number;
  lastReadAt: string | null;
  counts: MapReading['counts'] | null;
}

export interface ExtractionMapFile {
  instanceId: string;
  fileName: string;
  receivedAt: string | null;
  status: string | null;
  version: number | null;
}

export interface ExtractionMapVersion {
  version: number;
  changedAt: string;
  changedBy: string | null;
  reason: string | null;
  changes: string[];
}

export interface ExtractionMapDetail extends ExtractionMapSummary {
  rules: ExtractionRules;
  reading: StoredReading | null;
  files: ExtractionMapFile[];
  versions: ExtractionMapVersion[];
}

const emptyRules = (rules: ExtractionRules | null | undefined): ExtractionRules => ({ tables: rules?.tables || [], columns: rules?.columns || [], lines: rules?.lines || [] });

async function issuersOf(db: SupabaseClient, clientId: string, ids: string[]) {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return new Map<string, { id: string; code: string; name: string }>();
  const rows = (await loadEntities(db, wanted)).filter((row) => !row.client_id || row.client_id === clientId);
  return new Map(rows.map((row) => [row.id, { id: row.id, code: row.entity_code, name: row.entity_name }]));
}

async function peopleOf(db: SupabaseClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  const found = await db.schema('tenancy').from('profiles').select('id, display_name').in('id', wanted);
  if (found.error) throw new Error(found.error.message);
  return new Map((found.data || []).map((row: { id: string; display_name: string | null }) => [row.id, row.display_name || 'A person']));
}

async function filesOf(db: SupabaseClient, clientId: string, mapIds: string[]) {
  if (!mapIds.length) return [] as Array<{ id: string; file_name: string; received_at: string | null; status: string | null; extraction_map_id: string; extraction_map_version: number | null }>;
  const found = await db.schema('entity_instances').from('import_instances')
    .select('id, file_name, received_at, status, extraction_map_id, extraction_map_version')
    .eq('client_id', clientId)
    .in('extraction_map_id', mapIds)
    .order('received_at', { ascending: false })
    .limit(500);
  if (found.error) throw new Error(found.error.message);
  return (found.data || []) as Array<{ id: string; file_name: string; received_at: string | null; status: string | null; extraction_map_id: string; extraction_map_version: number | null }>;
}

function summaryOf(row: MapRow, issuer: ExtractionMapSummary['issuer'], files: Array<{ received_at: string | null }>): ExtractionMapSummary {
  return {
    id: row.id,
    mapCode: row.map_code,
    name: row.map_name,
    fileKind: row.file_kind,
    issuer,
    version: row.version || 1,
    overrides: ruleCount(row.rules),
    fileCount: files.length,
    lastReadAt: row.last_reading?.readAt || files[0]?.received_at || null,
    counts: row.last_reading?.counts || null,
  };
}

/** Every active extraction map of the client, borrower by borrower. */
export async function listExtractionMaps(clientId: string, client?: SupabaseClient): Promise<ExtractionMapSummary[]> {
  const db = useClient(client);
  const found = await maps(db).select(MAP_COLUMNS).eq('client_id', clientId).eq('is_active', true).order('map_name');
  if (found.error) throw new Error(found.error.message);
  const rows = (found.data || []) as MapRow[];
  const [issuers, files] = await Promise.all([issuersOf(db, clientId, rows.map((row) => row.issuer_id || '')), filesOf(db, clientId, rows.map((row) => row.id))]);
  return rows.map((row) => summaryOf(row, row.issuer_id ? issuers.get(row.issuer_id) || null : null, files.filter((file) => file.extraction_map_id === row.id)));
}

async function rowByCode(db: SupabaseClient, clientId: string, mapCode: string): Promise<MapRow | null> {
  const found = await maps(db).select(MAP_COLUMNS).eq('client_id', clientId).eq('map_code', mapCode).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  return (found.data as MapRow | null) || null;
}

/** One map with its overrides, the file it was last read over, the files read with it and its versions. */
export async function getExtractionMap(clientId: string, mapCode: string, client?: SupabaseClient): Promise<ExtractionMapDetail | null> {
  const db = useClient(client);
  const row = await rowByCode(db, clientId, mapCode);
  if (!row) return null;
  const [issuers, files, history] = await Promise.all([
    issuersOf(db, clientId, row.issuer_id ? [row.issuer_id] : []),
    filesOf(db, clientId, [row.id]),
    versions(db).select('version, rules, changed_by, change_reason, changed_at').eq('extraction_map_id', row.id).eq('client_id', clientId).order('version', { ascending: true }),
  ]);
  if (history.error) throw new Error(history.error.message);
  const rows = (history.data || []) as Array<{ version: number; rules: ExtractionRules | null; changed_by: string | null; change_reason: string | null; changed_at: string }>;
  const people = await peopleOf(db, rows.map((one) => one.changed_by));
  const versionsRead: ExtractionMapVersion[] = rows.map((one, index) => ({
    version: one.version,
    changedAt: one.changed_at,
    changedBy: one.changed_by ? people.get(one.changed_by) || 'A person' : null,
    reason: one.change_reason,
    changes: index === 0 ? (ruleCount(one.rules) ? rulesChanged(null, one.rules) : ['Made from the reader\'s own reading of the file.']) : rulesChanged(rows[index - 1].rules, one.rules),
  })).reverse();
  return {
    ...summaryOf(row, row.issuer_id ? issuers.get(row.issuer_id) || null : null, files),
    rules: emptyRules(row.rules),
    reading: row.last_reading,
    files: files.map((file) => ({ instanceId: file.id, fileName: file.file_name, receivedAt: file.received_at, status: file.status, version: file.extraction_map_version })),
    versions: versionsRead,
  };
}

/** The client's maps as candidates for a file, for rankMaps. */
export async function extractionMapCandidates(db: SupabaseClient, clientId: string, fileKind?: FileKind): Promise<Array<MapCandidate & { mapCode: string; rules: ExtractionRules }>> {
  let query = maps(db).select('id, map_code, map_name, issuer_id, fingerprint, rules, version, file_kind').eq('client_id', clientId).eq('is_active', true);
  if (fileKind) query = query.eq('file_kind', fileKind);
  const found = await query;
  if (found.error) throw new Error(found.error.message);
  return ((found.data || []) as Array<{ id: string; map_code: string; map_name: string; issuer_id: string | null; fingerprint: string[] | null; rules: ExtractionRules | null; version: number | null }>).map((row) => ({
    id: row.id,
    mapCode: row.map_code,
    name: row.map_name,
    issuerId: row.issuer_id,
    fingerprint: row.fingerprint || [],
    version: row.version || 1,
    rules: emptyRules(row.rules),
  }));
}

/** The map that reads a file of this layout: named, or the best match. */
export async function chooseExtractionMap(
  db: SupabaseClient,
  clientId: string,
  input: { fingerprint: string[]; issuerId: string | null; mapId?: string | null; fileKind?: FileKind },
) {
  const candidates = await extractionMapCandidates(db, clientId, input.fileKind);
  const { best, ranked } = rankMaps(candidates, input.fingerprint, input.issuerId);
  const named = input.mapId ? candidates.find((candidate) => candidate.id === input.mapId || candidate.mapCode === input.mapId) || null : null;
  if (input.mapId && !named) throw new Error('That extraction map was not found for this client.');
  const chosen = named || best?.map || null;
  const similarity = chosen ? ranked.find((choice) => choice.map.id === chosen.id)?.similarity ?? 0 : 0;
  return {
    chosen,
    similarity,
    alternatives: ranked.slice(0, 5).map((choice) => ({ id: choice.map.id, mapCode: choice.map.mapCode, name: choice.map.name, similarity: choice.similarity, sameBorrower: choice.sameBorrower })),
  };
}

const codeFor = (name: string) => `XMAP_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60)}_${randomUUID().slice(0, 6).toUpperCase()}`;

/** A new map for a layout no map reads yet, made from the reader's own reading: no overrides. */
export async function createExtractionMap(
  clientId: string,
  input: { name: string; issuerId: string | null; fileKind: FileKind; fingerprint: string[]; rules?: ExtractionRules | null; reading?: StoredReading },
  who: { actorId: string | null; reason?: string },
  client?: SupabaseClient,
): Promise<{ id: string; mapCode: string; version: number }> {
  const db = useClient(client);
  const name = input.name.trim().slice(0, 200) || 'Financial file';
  const inserted = await maps(db).insert({
    client_id: clientId,
    map_code: codeFor(name),
    map_name: name,
    issuer_id: input.issuerId,
    file_kind: input.fileKind,
    fingerprint: input.fingerprint,
    rules: emptyRules(input.rules),
    last_reading: input.reading || null,
    changed_by: who.actorId,
    change_reason: who.reason || 'Made from the reader\'s own reading of the file.',
    change_token: randomUUID(),
  }).select('id, map_code, version').single();
  if (inserted.error) throw new Error(inserted.error.message);
  return { id: inserted.data.id, mapCode: inserted.data.map_code, version: inserted.data.version || 1 };
}

/** Save a person's overrides as a new version, with who and why. */
export async function saveExtractionRules(
  clientId: string,
  mapCode: string,
  rules: ExtractionRules,
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ExtractionMapDetail> {
  const db = useClient(client);
  if (!who.reason.trim()) throw new Error('Say why the map is changing.');
  const row = await rowByCode(db, clientId, mapCode);
  if (!row) throw new Error(`Map ${mapCode} was not found.`);
  const updated = await maps(db).update({ rules: emptyRules(rules), changed_by: who.actorId, change_reason: who.reason.trim(), change_token: randomUUID() }).eq('id', row.id).eq('client_id', clientId);
  if (updated.error) throw new Error(updated.error.message);
  return (await getExtractionMap(clientId, mapCode, db))!;
}

/** Rename a map, or file it under another borrower. */
export async function updateExtractionMapDetails(
  clientId: string,
  mapCode: string,
  input: { name?: string; issuerId?: string | null },
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ExtractionMapDetail> {
  const db = useClient(client);
  const row = await rowByCode(db, clientId, mapCode);
  if (!row) throw new Error(`Map ${mapCode} was not found.`);
  const patch: Record<string, unknown> = { changed_by: who.actorId, change_reason: who.reason.trim() || 'Details changed.', change_token: randomUUID() };
  if (input.name !== undefined) patch.map_name = input.name.trim().slice(0, 200) || row.map_name;
  if (input.issuerId !== undefined) patch.issuer_id = input.issuerId;
  const updated = await maps(db).update(patch).eq('id', row.id).eq('client_id', clientId);
  if (updated.error) throw new Error(updated.error.message);
  return (await getExtractionMap(clientId, mapCode, db))!;
}

/** Write an earlier version's overrides back as a new version. Nothing is removed. */
export async function restoreExtractionMapVersion(
  clientId: string,
  mapCode: string,
  version: number,
  who: { actorId: string | null; reason: string },
  client?: SupabaseClient,
): Promise<ExtractionMapDetail> {
  const db = useClient(client);
  const row = await rowByCode(db, clientId, mapCode);
  if (!row) throw new Error(`Map ${mapCode} was not found.`);
  const found = await versions(db).select('rules').eq('extraction_map_id', row.id).eq('client_id', clientId).eq('version', version).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  if (!found.data) throw new Error(`Version ${version} of this map was not found.`);
  return saveExtractionRules(clientId, mapCode, found.data.rules as ExtractionRules, { actorId: who.actorId, reason: who.reason.trim() || `Restored version ${version}.` }, db);
}

/** The map and version a file was read with, and the map as that read applied it. */
export async function stampExtractionRead(
  db: SupabaseClient,
  clientId: string,
  input: { instanceId: string; mapId: string; reading: StoredReading },
): Promise<number> {
  const found = await maps(db).select('version').eq('id', input.mapId).eq('client_id', clientId).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  const version = (found.data?.version as number | undefined) || 1;
  const [file, map] = await Promise.all([
    db.schema('entity_instances').from('import_instances').update({ extraction_map_id: input.mapId, extraction_map_version: version }).eq('id', input.instanceId).eq('client_id', clientId),
    maps(db).update({ last_reading: input.reading }).eq('id', input.mapId).eq('client_id', clientId),
  ]);
  if (file.error) throw new Error(file.error.message);
  if (map.error) throw new Error(map.error.message);
  return version;
}
