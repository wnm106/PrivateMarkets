import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Fetch } from './notify';
import { codeEmail, codeHash, portalCodeHandler, signInCode } from './portal-code';
import type { JobRun } from './worker';

const FORM = '7f1d3c2a-1b2c-4d5e-8f90-123456789abc';

function run(clientId = 'c1', formId = FORM): JobRun {
  return { id: 'run1', clientId, scheduleId: null, requestedBy: null, jobType: 'workflow.portal_code', payload: { formId }, attempts: 1, maxAttempts: 3 };
}

function fakeSupabase(answer: unknown) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const supabase = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return { data: answer, error: null };
    },
  } as unknown as SupabaseClient;
  return { calls, supabase };
}

function fakeFetch(ok = true) {
  const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fetcher: Fetch = async (_url, init) => {
    sent.push({ headers: init.headers, body: JSON.parse(init.body) });
    return { ok, status: ok ? 200 : 422, text: async () => '' };
  };
  return { sent, fetcher };
}

const env = { resendApiKey: 're_test', emailFrom: 'Forms <forms@example.com>' };
const target = { clientId: 'c1', email: 'anna@example.test', title: 'Identity documents', from: 'Halyard' };

describe('workflow.portal_code', () => {
  it('makes six-digit codes and hashes them', () => {
    for (let i = 0; i < 50; i += 1) expect(signInCode()).toMatch(/^\d{6}$/);
    expect(codeHash('123456')).toBe('8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92');
    expect(codeEmail('123456', 'Identity documents', 'Halyard').text).toContain('    123 456');
  });

  it('hands the database only the hash, and emails the code to the form address', async () => {
    const { calls, supabase } = fakeSupabase(target);
    const { sent, fetcher } = fakeFetch();
    const result = await portalCodeHandler(supabase, env, fetcher)(run());
    expect(result).toEqual({ sent: 1 });
    expect(calls[0].fn).toBe('workflow_worker_portal_code');
    const hash = String(calls[0].args.p_code_hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent[0].body.to).toEqual(['anna@example.test']);
    const code = /    (\d{3}) (\d{3})/.exec(String(sent[0].body.text))!;
    expect(codeHash(code[1] + code[2])).toBe(hash);
    expect(JSON.stringify(calls)).not.toContain(code[1] + code[2]);
  });

  it('sends nothing when no code is waiting, and refuses another client\'s form', async () => {
    const none = fakeSupabase(null);
    const quiet = fakeFetch();
    expect(await portalCodeHandler(none.supabase, env, quiet.fetcher)(run())).toMatchObject({ sent: 0 });
    expect(quiet.sent).toHaveLength(0);
    const other = fakeSupabase(target);
    const outside = fakeFetch();
    await expect(portalCodeHandler(other.supabase, env, outside.fetcher)(run('c2'))).rejects.toThrow('This client has no form');
    expect(outside.sent).toHaveLength(0);
  });

  it('says why without an email key, and never names the address when a send fails', async () => {
    const { supabase } = fakeSupabase(target);
    await expect(portalCodeHandler(supabase, {}, fakeFetch().fetcher)(run())).rejects.toThrow('RESEND_API_KEY');
    const failing = fakeFetch(false);
    const error = await portalCodeHandler(supabase, env, failing.fetcher)(run()).catch((e: Error) => e);
    expect(String(error)).toContain('HTTP 422');
    expect(String(error)).not.toContain('anna@');
  });
});
