import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const stageImportInstance = vi.fn();
const promoteBatch = vi.fn();
vi.mock('@tapestrai/mcp-server/src/feeds/load-batches', () => ({ stageImportInstance, promoteBatch }));

const { loadPromoteHandler, loadStageHandler } = await import('./loads');
const { JobError } = await import('./worker');

function run(jobType: string, payload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return { id: 'r1', clientId: 'c1', scheduleId: null, requestedBy: 'u1', jobType, payload, attempts: 1, maxAttempts: 1, ...overrides } as any;
}

/** workflow_worker_person, answering as the database would for this person. */
function supabase(answer: Record<string, unknown>) {
  const calls: unknown[] = [];
  const client = { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: answer, error: null }; } } as unknown as SupabaseClient;
  return { client, calls };
}

beforeEach(() => {
  stageImportInstance.mockReset();
  promoteBatch.mockReset();
});

describe('load.stage', () => {
  it('stages for the person who asked, checked again when it runs, and says which batch', async () => {
    const db = supabase({ name: 'Ann' });
    stageImportInstance.mockResolvedValue({ kind: 'staged', batch: { id: 'b1' } });
    const result = await loadStageHandler(db.client)(run('load.stage', { importInstanceId: 'i1', asOfDate: '2026-09-30' }));
    expect(db.calls).toEqual([{ fn: 'workflow_worker_person', args: { p_user_id: 'u1', p_client_id: 'c1', p_permissions: ['entity.write'] } }]);
    expect(stageImportInstance).toHaveBeenCalledWith('i1', 'c1', expect.objectContaining({ asOfDate: '2026-09-30', userId: 'u1' }), db.client);
    expect(result).toEqual({ kind: 'staged', batchId: 'b1' });
  });

  it('hands back the records a person must decide', async () => {
    stageImportInstance.mockResolvedValue({ kind: 'needs_resolution', resolutions: [{ fileCode: 'X' }] });
    const result = await loadStageHandler(supabase({ name: 'Ann' }).client)(run('load.stage', { importInstanceId: 'i1' }));
    expect(result).toEqual({ kind: 'needs_resolution', resolutions: [{ fileCode: 'X' }] });
  });

  it('refuses, without staging, a person who lost access since asking', async () => {
    const db = supabase({ problem: 'The person behind this step does not hold entity.write for this client.' });
    await expect(loadStageHandler(db.client)(run('load.stage', { importInstanceId: 'i1' }))).rejects.toBeInstanceOf(JobError);
    expect(stageImportInstance).not.toHaveBeenCalled();
  });

  it('refuses a load with no person behind it', async () => {
    await expect(loadStageHandler(supabase({}).client)(run('load.stage', { importInstanceId: 'i1' }, { requestedBy: null }))).rejects.toThrow(/person/);
  });
});

describe('load.promote', () => {
  it('promotes with the reason given, for a person who may promote', async () => {
    const db = supabase({ name: 'Ann' });
    promoteBatch.mockResolvedValue({ id: 'b1', status: 'PROMOTED' });
    const result = await loadPromoteHandler(db.client)(run('load.promote', { batchId: 'b1', overrideReason: 'checked by hand' }));
    expect((db.calls[0] as any).args.p_permissions).toEqual(['load.promote']);
    expect(promoteBatch).toHaveBeenCalledWith('b1', 'c1', { userId: 'u1', overrideReason: 'checked by hand', closeAbsentAnyway: null }, db.client);
    expect(result).toEqual({ batchId: 'b1', status: 'PROMOTED' });
  });
});
