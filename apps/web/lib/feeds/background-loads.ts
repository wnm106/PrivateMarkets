import { localSupabase } from '@/lib/feeds/feed-loader';

/**
 * Large files are staged and promoted by the worker, not inside the web request
 * (load.stage, load.promote in packages/worker/src/loads.ts). A request may run
 * 300 seconds; staging 30,000 rows took 14 minutes on the hosted database. A
 * client's loads share one serial key, so they run one at a time.
 *
 * Every function here reads or writes with the service role: the route that
 * calls it has checked the person first.
 */

/** A file of this many rows or more is staged and promoted in the background. */
export const BACKGROUND_ROWS = 5000;

export type LoadJobType = 'load.stage' | 'load.promote';

export interface LoadJob {
  id: string;
  jobType: LoadJobType;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Loads of this client queued before this one and not finished. */
  ahead: number;
}

function serialKey(clientId: string): string {
  return `load:${clientId}`;
}

/** How many rows a stored file has, for deciding where it is loaded. */
export async function fileRows(importInstanceId: string, clientId: string): Promise<number> {
  const db = localSupabase();
  const row = await db.schema('entity_instances').from('import_instances').select('row_count').eq('id', importInstanceId).eq('client_id', clientId).maybeSingle();
  if (row.error) throw new Error(row.error.message);
  return Number(row.data?.row_count || 0);
}

/** The file a batch was staged from, and how many rows it has. No file when it is gone. */
export async function batchFile(batchId: string, clientId: string): Promise<{ importInstanceId: string | null; rows: number }> {
  const db = localSupabase();
  const batch = await db.schema('entity_instances').from('load_batches').select('import_instance_id').eq('id', batchId).eq('client_id', clientId).maybeSingle();
  if (batch.error) throw new Error(batch.error.message);
  const importInstanceId = batch.data?.import_instance_id ? String(batch.data.import_instance_id) : null;
  return { importInstanceId, rows: importInstanceId ? await fileRows(importInstanceId, clientId) : 0 };
}

export async function queueLoad(clientId: string, userId: string, jobType: LoadJobType, payload: Record<string, unknown>): Promise<LoadJob> {
  const db = localSupabase();
  const queued = await db.rpc('job_enqueue_serial', {
    p_client_id: clientId,
    p_job_type: jobType,
    p_payload: payload,
    p_serial_key: serialKey(clientId),
    p_requested_by: userId,
  });
  if (queued.error) throw new Error(queued.error.message);
  const [job] = await loadJobs(clientId, [String(queued.data)]);
  if (!job) throw new Error('The load was queued but could not be read back.');
  return job;
}

/** This client's load jobs: those asked for by id, or else every one still queued or running. */
export async function loadJobs(clientId: string, ids?: string[]): Promise<LoadJob[]> {
  const db = localSupabase();
  const found = await db.rpc('job_runs_of_key', { p_client_id: clientId, p_serial_key: serialKey(clientId), p_ids: ids?.length ? ids : null });
  if (found.error) throw new Error(found.error.message);
  return (found.data || []) as LoadJob[];
}

/** The load of this file, or of this batch, that is still queued or running. */
export async function openLoadFor(clientId: string, match: { importInstanceId?: string; batchId?: string }): Promise<LoadJob | null> {
  const open = await loadJobs(clientId);
  return open.find((job) => (match.importInstanceId && job.payload.importInstanceId === match.importInstanceId)
    || (match.batchId && job.payload.batchId === match.batchId)) || null;
}
