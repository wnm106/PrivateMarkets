import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { documentAnalyzeHandler } from './document-analysis-job';
import type { JobRun } from './worker';

function run(payload: Record<string, unknown>, clientId: string | null = 'client-a'): JobRun {
  return { id: 'run-1', clientId, scheduleId: null, requestedBy: 'user-1', jobType: 'document.analyze', payload, attempts: 1 } as JobRun;
}

function database(clientId: string) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'document_analysis_job_context') return { data: { extraction: { id: 'x1', client_id: clientId } }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { supabase, calls };
}

describe('document.analyze', () => {
  it('refuses a reading that is not the job\'s client\'s, before anything is read or sent', async () => {
    const { supabase, calls } = database('client-b');
    let made = false;
    const handler = documentAnalyzeHandler(supabase, {}, () => { made = true; return null; });
    await expect(handler(run({ extractionId: 'x1' }))).rejects.toThrow(/no reading with that id/);
    expect(made).toBe(false);
    expect(calls.map((call) => call.fn)).toEqual(['document_analysis_job_context']);
  });

  it('fails the reading with the reason when no model is set up', async () => {
    const { supabase, calls } = database('client-a');
    const handler = documentAnalyzeHandler(supabase, {}, () => null);
    await expect(handler(run({ extractionId: 'x1' }))).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(calls.find((call) => call.fn === 'document_analysis_set_status')?.args).toMatchObject({ p_status: 'FAILED' });
  });

  it('needs a reading id', async () => {
    const { supabase } = database('client-a');
    await expect(documentAnalyzeHandler(supabase, {}, () => null)(run({}))).rejects.toThrow(/no extractionId/);
  });
});
