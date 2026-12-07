import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { currentAgentContext } from '@tapestrai/mcp-server/src/agent/harness';
import { narrativeRunHandler, scheduledAudit } from './narratives';
import { JobError, type JobRun } from './worker';

const NARRATIVE = '11111111-1111-4111-8111-111111111111';
const ENTITY = '22222222-2222-4222-8222-222222222222';

function job(payload: Record<string, unknown>, extra: Partial<JobRun> = {}): JobRun {
  return { id: 'job-1', clientId: 'client-a', scheduleId: 'sched-1', requestedBy: 'user-1', jobType: 'narrative.run', payload, attempts: 1, maxAttempts: 2, ...extra };
}

function service(answers: { person?: unknown; access?: unknown }) {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'workflow_worker_person') return { data: answers.person ?? { name: 'Pat Analyst' }, error: null };
    if (name === 'workflow_worker_entity_access') return { data: answers.access ?? { denied: 0 }, error: null };
    return { data: null, error: { message: `unexpected ${name}` } };
  });
  return { rpc } as unknown as SupabaseClient & { rpc: typeof rpc };
}

const account = {} as SupabaseClient;

describe('narrative.run', () => {
  it('writes the run as the service account for the schedule owner, at the last quarter end', async () => {
    const run = vi.fn(async () => ({ runId: 'run-1', status: 'COMPLETED', sections: 6, failed: [], reviewed: true }));
    const clientFor = vi.fn(async () => account);
    const handler = narrativeRunHandler({ supabase: service({}), clientFor, run, now: () => new Date('2026-12-04T12:00:00Z') });
    const result = await handler(job({ narrativeId: NARRATIVE, entityId: ENTITY, asOf: 'quarter_end' }));
    expect(clientFor).toHaveBeenCalledWith('client-a');
    expect(run).toHaveBeenCalledWith(account, expect.objectContaining({
      narrativeId: NARRATIVE, entityId: ENTITY, asOfDate: '2026-09-30', origin: 'SCHEDULE',
      scheduleId: 'sched-1', requestedBy: 'user-1', createdByLabel: 'Pat Analyst (scheduled)',
    }), expect.any(Function));
    expect(result).toMatchObject({ runId: 'run-1', asOfDate: '2026-09-30' });
  });

  it('writes a run asked for on the page as the person\'s own, at the date they chose', async () => {
    const run = vi.fn(async () => ({ runId: 'run-2', status: 'COMPLETED', sections: 10, failed: [], reviewed: true }));
    const handler = narrativeRunHandler({ supabase: service({}), clientFor: async () => account, run, now: () => new Date('2026-12-04T12:00:00Z') });
    const result = await handler(job({ narrativeId: NARRATIVE, entityId: ENTITY, asOfDate: '2026-11-30', origin: 'APP' }, { scheduleId: null }));
    expect(run).toHaveBeenCalledWith(account, expect.objectContaining({
      asOfDate: '2026-11-30', origin: 'APP', scheduleId: null, requestedBy: 'user-1', createdByLabel: 'Pat Analyst',
    }), expect.any(Function));
    expect(result).toMatchObject({ runId: 'run-2', asOfDate: '2026-11-30' });
  });

  it('never lets a schedule pass its run off as asked for on the page', async () => {
    const run = vi.fn(async () => ({ runId: 'run-3', status: 'COMPLETED', sections: 10, failed: [], reviewed: true }));
    const handler = narrativeRunHandler({ supabase: service({}), clientFor: async () => account, run, now: () => new Date('2026-12-04T12:00:00Z') });
    await handler(job({ narrativeId: NARRATIVE, entityId: ENTITY, asOf: 'today', asOfDate: '2020-01-01', origin: 'APP' }));
    expect(run).toHaveBeenCalledWith(account, expect.objectContaining({ origin: 'SCHEDULE', asOfDate: '2026-12-04' }), expect.any(Function));
  });

  it("counts each step's model calls to the client and the person", async () => {
    const audit = scheduledAudit('client-a', 'user-1', 'sched-1');
    const seen = await audit({ activity: 'narrative.section', agent: 'narrative', subject: null }, async () => currentAgentContext());
    expect(seen.result).toMatchObject({ clientId: 'client-a', userId: 'user-1', feature: 'narrative', activity: 'narrative.section', metadata: { scheduleId: 'sched-1', scheduled: true } });
  });

  it('refuses, without retrying, when the owner can no longer see the record', async () => {
    const run = vi.fn();
    const handler = narrativeRunHandler({ supabase: service({ access: { denied: 1 } }), clientFor: async () => account, run });
    await expect(handler(job({ narrativeId: NARRATIVE, entityId: ENTITY }))).rejects.toBeInstanceOf(JobError);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses when the owner has left the client', async () => {
    const handler = narrativeRunHandler({ supabase: service({ person: { problem: 'That person no longer belongs to this client.' } }), clientFor: async () => account });
    await expect(handler(job({ narrativeId: NARRATIVE, entityId: ENTITY }))).rejects.toThrow(/no longer belongs/);
  });

  it('needs a narrative, a record and an owner', async () => {
    const handler = narrativeRunHandler({ supabase: service({}), clientFor: async () => account });
    await expect(handler(job({ narrativeId: 'x', entityId: ENTITY }))).rejects.toBeInstanceOf(JobError);
    await expect(handler(job({ narrativeId: NARRATIVE, entityId: ENTITY }, { requestedBy: null }))).rejects.toBeInstanceOf(JobError);
  });

  it('fails for a retry when no section could be written', async () => {
    const run = vi.fn(async () => ({ runId: 'run-2', status: 'PARTIAL', sections: 3, failed: ['a', 'b', 'c'], reviewed: false }));
    const handler = narrativeRunHandler({ supabase: service({}), clientFor: async () => account, run });
    const outcome = handler(job({ narrativeId: NARRATIVE, entityId: ENTITY }));
    await expect(outcome).rejects.toThrow(/No section/);
    await expect(outcome).rejects.not.toBeInstanceOf(JobError);
  });
});
