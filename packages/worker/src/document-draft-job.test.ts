import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { documentDraftHandler } from './document-draft-job';
import type { JobRun } from './worker';

function run(payload: Record<string, unknown>, clientId = 'client-a'): JobRun {
  return { id: 'run-1', clientId, scheduleId: null, requestedBy: 'user-1', jobType: 'document.draft', payload, attempts: 1 } as JobRun;
}

function database(clientId: string) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'document_clause_draft_context') return { data: { id: 'd1', client_id: clientId, status: 'QUEUED', request: {}, document: { type_id: 't', title: 'Acme' } }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { supabase, calls };
}

describe('document.draft', () => {
  it('refuses a draft that is not the job\'s client\'s, before anything is sent', async () => {
    const { supabase, calls } = database('client-b');
    let made = false;
    const handler = documentDraftHandler(supabase, {}, () => { made = true; return { drafter: null, extractor: null }; });
    await expect(handler(run({ draftId: 'd1' }))).rejects.toThrow(/no draft with that id/);
    expect(made).toBe(false);
    expect(calls.map((call) => call.fn)).toEqual(['document_clause_draft_context']);
  });

  it('fails the draft with the reason when no model is set up', async () => {
    const { supabase, calls } = database('client-a');
    await expect(documentDraftHandler(supabase, {}, () => ({ drafter: null, extractor: null }))(run({ draftId: 'd1' }))).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(calls.find((call) => call.fn === 'document_clause_draft_store')?.args).toMatchObject({ p_status: 'FAILED' });
  });
});
