import type { SupabaseClient } from '@supabase/supabase-js';
import { promoteBatch, stageImportInstance } from '@tapestrai/mcp-server/src/feeds/load-batches';
import type { ColumnAssignment } from '@tapestrai/mcp-server/src/feeds/suggest';
import type { EntityResolutionDecision } from '@tapestrai/mcp-server/src/feeds/types';
import { JobError, type JobHandler, type JobRun } from './worker';

/**
 * Large files, staged and promoted on the worker (load.stage, load.promote).
 *
 * Load data queues a file of many rows here instead of working on it inside
 * the web request, which may run only 300 seconds. A client's loads are queued
 * with one serial key (ops.job_runs.serial_key), so they run one at a time.
 * The route checked the person when it queued the job; the person is checked
 * again here, because the run starts later and access can change meanwhile.
 * The batch code is the same the route would call.
 */

async function checkPerson(supabase: SupabaseClient, run: JobRun, permission: string): Promise<string> {
  if (!run.clientId) throw new JobError('A load belongs to a client.');
  if (!run.requestedBy) throw new JobError('A load needs the person who asked for it.');
  const person = await supabase.rpc('workflow_worker_person', { p_user_id: run.requestedBy, p_client_id: run.clientId, p_permissions: [permission] });
  if (person.error) throw new Error(person.error.message);
  const problem = (person.data as { problem?: string } | null)?.problem;
  if (problem) throw new JobError(problem.replace('this step', 'this load'));
  return run.requestedBy;
}

/** Stage a stored file and check it. The result says what the screen needs: the batch, or the records to decide. */
export function loadStageHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const userId = await checkPerson(supabase, run, 'entity.write');
    const instanceId = typeof run.payload.importInstanceId === 'string' ? run.payload.importInstanceId : '';
    if (!instanceId) throw new JobError('The job does not say which file to stage.');
    const outcome = await stageImportInstance(instanceId, run.clientId!, {
      columnMappings: Array.isArray(run.payload.columnMappings) ? run.payload.columnMappings as ColumnAssignment[] : undefined,
      asOfDate: typeof run.payload.asOfDate === 'string' ? run.payload.asOfDate : undefined,
      decisions: Array.isArray(run.payload.resolutions) ? run.payload.resolutions as EntityResolutionDecision[] : undefined,
      userId,
    }, supabase);
    return outcome.kind === 'staged'
      ? { kind: 'staged', batchId: outcome.batch.id }
      : { kind: 'needs_resolution', resolutions: outcome.resolutions };
  };
}

/** Write a staged batch to live records. */
export function loadPromoteHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const userId = await checkPerson(supabase, run, 'load.promote');
    const batchId = typeof run.payload.batchId === 'string' ? run.payload.batchId : '';
    if (!batchId) throw new JobError('The job does not say which batch to promote.');
    const overrideReason = typeof run.payload.overrideReason === 'string' ? run.payload.overrideReason : null;
    const closeAbsentAnyway = typeof run.payload.closeAbsentAnyway === 'string' ? run.payload.closeAbsentAnyway : null;
    const batch = await promoteBatch(batchId, run.clientId!, { userId, overrideReason, closeAbsentAnyway }, supabase);
    return { batchId: batch.id, status: batch.status };
  };
}
