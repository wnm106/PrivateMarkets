/**
 * Merging fields, as records are merged: a client's own field into a shared
 * field, or into another of the client's own fields. docs/NEW_FIELDS.md,
 * "Merging fields".
 *
 * The preview and the merge are database functions run with the person's own
 * session, so who may merge which field is decided there, once. The merge moves
 * the field's current values, sources, aliases, saved maps, template places,
 * pins and client rules onto the kept field: each current row is closed as known
 * until now and copied known from now, with its As Of dates unchanged.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { assertLocalSupabase, localSupabase } from './feed-loader';

const register = (db: SupabaseClient) => db.schema('metadata_register');

export type MergeKeep = 'kept' | 'merged';

export interface MergeField { id: string; code: string; name: string; dataType: string | null; shared: boolean }

export interface MergePreview {
  survivor: MergeField;
  retired: MergeField;
  clientId: string;
  domainCode: string | null;
  /** Current values of the merged field, the records they are on, and how many of those the kept field also holds for the same dates. */
  values: number;
  records: number;
  conflicts: number;
  sources: number;
  intersectionValues: number;
  aliases: number;
  maps: number;
  extractionMaps: number;
  templates: number;
  pins: number;
  dqRules: number;
  /** What stops the merge. Empty when it can go ahead. */
  blockers: string[];
}

export interface MergeResult {
  mergeId: string;
  survivorCode: string;
  retiredCode: string;
  keep: MergeKeep;
  values: number;
  valuesNotMoved: number;
  keptValuesReplaced: number;
  sources: number;
  intersectionValues: number;
  aliases: number;
  maps: number;
  extractionMaps: number;
  templates: number;
  pins: number;
  dqRules: number;
}

export interface MergeRecord {
  id: string;
  survivorCode: string;
  retiredCode: string;
  survivorShared: boolean;
  domainCode: string | null;
  keep: MergeKeep;
  reason: string | null;
  counts: Record<string, number>;
  mergedBy: string | null;
  mergedAt: string;
}

/** What merging would do, with the person's session. */
export async function previewAttributeMerge(session: SupabaseClient, survivorId: string, retiredId: string): Promise<MergePreview> {
  const { data, error } = await register(session).rpc('attribute_merge_preview', { p_survivor_id: survivorId, p_retired_id: retiredId });
  if (error) throw new Error(error.message);
  return data as MergePreview;
}

/** Merge, with the person's session. The database refuses while any blocker stands. */
export async function mergeAttributes(
  session: SupabaseClient,
  input: { survivorId: string; retiredId: string; keep?: MergeKeep; reason?: string | null },
): Promise<MergeResult> {
  const { data, error } = await register(session).rpc('merge_attributes', {
    p_survivor_id: input.survivorId,
    p_retired_id: input.retiredId,
    p_keep: input.keep === 'merged' ? 'merged' : 'kept',
    p_reason: input.reason || null,
  });
  if (error) throw new Error(error.message);
  return data as MergeResult;
}

/**
 * The fields a client's own field can be merged into: the same record type,
 * shared or the client's own, not merged themselves.
 */
export async function mergeTargets(clientId: string, retiredId: string, client?: SupabaseClient): Promise<{ retired: MergeField & { clientOwned: boolean; domainCode: string | null }; targets: MergeField[] }> {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  const { data: row, error } = await register(db).from('attribute_register')
    .select('id, attribute_code, attribute_name, data_type, domain_code, client_id, merged_into_id')
    .eq('id', retiredId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || (row.client_id !== null && row.client_id !== clientId)) throw new Error('That field was not found.');
  const retired = {
    id: row.id as string, code: row.attribute_code as string, name: row.attribute_name as string, dataType: (row.data_type as string) || null,
    shared: row.client_id === null, clientOwned: row.client_id === clientId, domainCode: (row.domain_code as string) || null,
  };
  let query = register(db).from('attribute_register')
    .select('id, attribute_code, attribute_name, data_type, client_id')
    .is('merged_into_id', null)
    .neq('id', retiredId)
    .or(`client_id.is.null,client_id.eq.${clientId}`)
    .order('attribute_name')
    .limit(1000);
  query = retired.domainCode ? query.eq('domain_code', retired.domainCode) : query.is('domain_code', null);
  const { data: rows, error: listError } = await query;
  if (listError) throw new Error(listError.message);
  return {
    retired,
    targets: (rows || []).map((one) => ({
      id: one.id as string, code: one.attribute_code as string, name: one.attribute_name as string,
      dataType: (one.data_type as string) || null, shared: one.client_id === null,
    })),
  };
}

/** The client's merges, newest first. */
export async function listAttributeMerges(clientId: string, client?: SupabaseClient): Promise<MergeRecord[]> {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  const { data, error } = await register(db).from('attribute_merges')
    .select('id, survivor_code, retired_code, survivor_shared, domain_code, keep, reason, counts, merged_by, merged_at')
    .eq('client_id', clientId).order('merged_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return (data || []).map((one) => ({
    id: one.id, survivorCode: one.survivor_code, retiredCode: one.retired_code, survivorShared: one.survivor_shared,
    domainCode: one.domain_code, keep: one.keep, reason: one.reason, counts: one.counts || {}, mergedBy: one.merged_by, mergedAt: one.merged_at,
  }));
}

/** One line on what a merge did, for the person and the assistant. */
export function mergeSummary(result: MergeResult): string {
  const parts = [
    `${result.values} value${result.values === 1 ? '' : 's'} moved`,
    result.valuesNotMoved ? `${result.valuesNotMoved} kept as ${result.survivorCode}'s own` : '',
    result.keptValuesReplaced ? `${result.keptValuesReplaced} of ${result.survivorCode}'s replaced` : '',
    result.aliases ? `${result.aliases} alias${result.aliases === 1 ? '' : 'es'}` : '',
    result.maps + result.extractionMaps ? `${result.maps + result.extractionMaps} saved map${result.maps + result.extractionMaps === 1 ? '' : 's'} changed` : '',
  ].filter(Boolean);
  return `${result.retiredCode} merged into ${result.survivorCode}: ${parts.join(', ')}.`;
}
