import type { SupabaseClient } from '@supabase/supabase-js';
import { runWithAgentContext } from '@tapestrai/mcp-server/src/agent/harness';
import {
  runNarrativeToEnd,
  scheduledAsOf,
  type Audit,
  type StartArgs,
  type WholeRun,
} from '../../../apps/web/lib/narrative-orchestrator';
import { JobError, type JobHandler } from './worker';

/**
 * narrative.run: writes one narrative for one record, on a schedule made on the record's Narrative tab,
 * or when someone presses Run there (narrative_run_request), so the report is written even if they leave.
 *
 * The steps are the app's own (apps/web/lib/narrative-orchestrator.ts): start, each section, finish,
 * review. The run is written as the client's workflow service account, so it lands in that client
 * under row security, and is kept with the record like any other run. Before it starts, the person
 * who made the schedule must still belong to the client and be able to read the record: the account
 * reaches more than a person may.
 */

export interface NarrativeJobDeps {
  /** The worker's service-role client, for the checks on the person. */
  supabase: SupabaseClient;
  /** A client signed in as the client's workflow service account. */
  clientFor(clientId: string): Promise<SupabaseClient>;
  /** Runs the narrative; replaced in tests. */
  run?: (client: SupabaseClient, args: StartArgs, audit: Audit) => Promise<WholeRun>;
  now?: () => Date;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function narrativeRunHandler(deps: NarrativeJobDeps): JobHandler {
  const runNarrative = deps.run ?? ((client, args, audit) => runNarrativeToEnd(client, args, audit));
  const now = deps.now ?? (() => new Date());
  return async (run) => {
    const narrativeId = text(run.payload.narrativeId);
    const entityId = text(run.payload.entityId);
    if (!UUID.test(narrativeId) || !UUID.test(entityId)) throw new JobError('The job needs a narrativeId and an entityId.');
    if (!run.clientId) throw new JobError('This job needs a client.');
    if (!run.requestedBy) throw new JobError('This job has no owner to run as. Make the schedule on the record\'s Narrative tab.');

    const person = await deps.supabase.rpc('workflow_worker_person', { p_user_id: run.requestedBy, p_client_id: run.clientId, p_permissions: ['entity.read'] });
    if (person.error) throw new Error(person.error.message);
    const who = (person.data || {}) as { problem?: string; name?: string | null };
    if (who.problem) throw new JobError(who.problem);

    const access = await deps.supabase.rpc('workflow_worker_entity_access', {
      p_user_id: run.requestedBy,
      p_client_id: run.clientId,
      p_level: 'READ',
      p_entity_ids: [entityId],
      p_entity_codes: [],
    });
    if (access.error) throw new Error(access.error.message);
    const reach = (access.data || {}) as { problem?: string; denied?: number };
    if (reach.problem) throw new JobError(reach.problem);
    if (typeof reach.denied !== 'number') throw new Error('Whether the schedule\'s owner can see the record could not be checked.');
    if (reach.denied > 0) throw new JobError('The person who made this schedule can no longer see this record, so the narrative was not written.');

    const client = await deps.clientFor(run.clientId);
    // Each step's model calls are counted to the client and the person the run is written for, as the app's route does.
    const audit = scheduledAudit(run.clientId, run.requestedBy, run.scheduleId);
    // Asked for on the page (narrative_run_request): the person's own run, at the date they chose.
    // A schedule's run is marked as the schedule's, at the date its asOf rule gives.
    const asked = !run.scheduleId && text(run.payload.origin) === 'APP';
    const askedDate = text(run.payload.asOfDate);
    const asOfDate = asked && /^\d{4}-\d{2}-\d{2}$/.test(askedDate) ? askedDate : scheduledAsOf(run.payload.asOf, now());
    const result = await runNarrative(client, {
      narrativeId,
      entityId,
      asOfDate,
      params: {},
      origin: asked ? 'APP' : 'SCHEDULE',
      createdByLabel: asked ? who.name || null : `${who.name || 'A schedule'} (scheduled)`,
      scheduleId: run.scheduleId,
      requestedBy: run.requestedBy,
    }, audit);
    // Every section failed: a model or data outage. Another attempt may succeed.
    if (result.status === 'FAILED' || result.failed.length === result.sections) {
      throw new Error(`No section of the narrative could be written (run ${result.runId}).`);
    }
    return { ...result, asOfDate };
  };
}

/** Names the client, the person and the schedule on every model call a step makes. */
export function scheduledAudit(clientId: string, userId: string, scheduleId: string | null): Audit {
  return async (meta, fn) => ({
    result: await runWithAgentContext(
      { userId, clientId, feature: 'narrative', ...meta, metadata: { ...(meta.metadata ?? {}), scheduleId, scheduled: true } },
      fn,
    ),
  });
}
