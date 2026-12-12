/**
 * Fill a field from the files its wording was seen in before the reviewer's
 * decision (docs/NEW_FIELDS.md, "As Of and Known").
 *
 * Each file is loaded again with only that field's column (and the columns
 * that say which record a row is): a new batch whose As Of is the file's own
 * date and whose Known is now, so a report as Known before the fill does not
 * show the values, and lineage names both the file and the fill. The saved map
 * and every other value stay as they were. A statement file is read again
 * first, so the line now finds its field through the new alias.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { aliasPhrase } from '@tapestrai/graphql/src/lib/semantic-aliases';
import { issuerStatements, statementCatalog } from '@tapestrai/graphql/src/lib/financial-package-store';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import { getImportInstance, processImportInstance } from './import-instances';
import { readFinancialPackage } from './financial-package';
import { getNewField } from './new-fields';
import type { ColumnAssignment } from './suggest';

const KEPT_ROLES = new Set(['identity', 'name', 'parent', 'as_of', 'source', 'filter', 'alias']);

/** The file's columns with only the field's own column loaded. Null when no column carries the field or the wording. */
export function fillColumns(columns: ColumnAssignment[], field: { domainCode: string; code: string; wording: string }): ColumnAssignment[] | null {
  const phrase = aliasPhrase(field.wording);
  let found = false;
  const out = columns.map((column) => {
    const isField = column.role === 'attribute' && column.attributeCode === field.code;
    const isWording = aliasPhrase(column.sourceColumn) === phrase;
    if (isField || isWording) {
      found = true;
      return { ...column, role: 'attribute' as const, domainCode: field.domainCode, attributeCode: field.code, suggestion: { method: 'manual' as const, confidence: 1, reason: 'Filled from a past file after the New fields decision.' } };
    }
    if (KEPT_ROLES.has(column.role)) return column;
    return { ...column, role: 'ignore' as const, attributeCode: null, suggestion: { ...column.suggestion, reason: 'Not loaded again: only the new field is filled.' } };
  });
  return found ? out : null;
}

export interface FillResult {
  file: string;
  asOf: string | null;
  status: 'filled' | 'skipped' | 'failed';
  note: string;
  created?: number;
  matched?: number;
}

export async function fillNewFieldFromFiles(
  clientId: string,
  id: string,
  options: { actorId: string | null; session: SupabaseClient; client?: SupabaseClient },
): Promise<{ results: FillResult[]; field: string }> {
  const db = options.client || localSupabase();
  assertLocalSupabase(db);
  const candidate = await getNewField(clientId, id, db);
  if (!candidate) throw new Error('That new field was not found.');
  if (!candidate.decidedFieldCode || !['alias', 'new_field', 'added'].includes(candidate.status)) {
    throw new Error('Decide it first: only an alias or a new field can be filled from past files.');
  }
  const field = { domainCode: candidate.domainCode, code: candidate.decidedFieldCode, wording: candidate.wording };
  const files = new Map<string, (typeof candidate.sightingsList)[number]>();
  for (const sighting of candidate.sightingsList) {
    if (sighting.importInstanceId && !files.has(sighting.importInstanceId)) files.set(sighting.importInstanceId, sighting);
  }
  const results: FillResult[] = [];
  for (const [instanceId, sighting] of files) {
    const name = sighting.fileName || instanceId;
    try {
      if (sighting.source === 'extraction_map') {
        // Read as the reviewer, so only the aliases their client sees place the line.
        const [{ catalog, register }, issuerRows] = await Promise.all([
          statementCatalog(options.session),
          sighting.issuerId ? loadEntities(options.session, [sighting.issuerId]) : Promise.resolve([]),
        ]);
        const issuer = issuerRows[0] ? { id: issuerRows[0].id, code: issuerRows[0].entity_code, name: issuerRows[0].entity_name } : null;
        if (!issuer) {
          results.push({ file: name, asOf: sighting.fileAsOf, status: 'skipped', note: 'The borrower the file was read for is not found.' });
          continue;
        }
        const statements = await issuerStatements(options.session, issuer.id);
        await readFinancialPackage(instanceId, clientId, { catalog, register, issuer, statements, periodEnd: null, extractionMap: null, actorId: options.actorId }, db);
      }
      const instance = await getImportInstance(instanceId, clientId, db);
      const columns = fillColumns(instance.columnMappings || [], field);
      if (!columns) {
        results.push({ file: name, asOf: instance.asOfDate, status: 'skipped', note: 'No column of the file carries this wording now.' });
        continue;
      }
      const asOf = instance.asOfDate || sighting.fileAsOf;
      if (!asOf) {
        results.push({ file: name, asOf: null, status: 'skipped', note: 'The file has no As Of date to load at.' });
        continue;
      }
      const done = await processImportInstance(instanceId, clientId, columns, asOf, db, undefined, undefined, { actorId: options.actorId, fillOnly: true });
      const run = (done.runs || [])[(done.runs || []).length - 1] as { status?: string; created?: number; matched?: number } | undefined;
      const ok = run?.status === 'SUCCEEDED';
      results.push({
        file: name,
        asOf,
        status: ok ? 'filled' : 'failed',
        note: ok ? `Loaded as of ${asOf}, known from now.` : done.errorMessage || `The load ended ${String(run?.status || 'without a result').toLowerCase()}.`,
        created: run?.created,
        matched: run?.matched,
      });
    } catch (error) {
      results.push({ file: name, asOf: sighting.fileAsOf, status: 'failed', note: error instanceof Error ? error.message : 'The file could not be loaded again.' });
    }
  }
  const noted = await db.schema('metadata_register').rpc('note_field_backfill', {
    p_candidate_id: id,
    p_detail: { field: field.code, files: results.length, filled: results.filter((one) => one.status === 'filled').length, results: results.slice(0, 40) },
    p_actor: options.actorId,
  });
  if (noted.error) throw new Error(noted.error.message);
  return { results, field: field.code };
}
