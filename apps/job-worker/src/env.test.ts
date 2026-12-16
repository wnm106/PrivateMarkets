import { describe, expect, it } from 'vitest';
import { containerEnv, missingSettings } from './env';

describe('containerEnv', () => {
  it('passes only settings that are set', () => {
    expect(
      containerEnv({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', ANTHROPIC_API_KEY: '  ', RESEND_API_KEY: undefined }),
    ).toEqual({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' });
  });

  it('leaves out bindings and anything not on the list', () => {
    const env = { SUPABASE_URL: 'u', JOB_WORKER: {}, OTHER: 'x' } as unknown as Parameters<typeof containerEnv>[0];
    expect(containerEnv(env)).toEqual({ SUPABASE_URL: 'u' });
  });

  it('passes the document keys, so new documents are embedded and scans are read', () => {
    expect(containerEnv({ SUPABASE_URL: 'u', VOYAGE_API_KEY: 'v', LLAMA_CLOUD_API_KEY: 'l' })).toEqual({
      SUPABASE_URL: 'u',
      VOYAGE_API_KEY: 'v',
      LLAMA_CLOUD_API_KEY: 'l',
    });
  });
});

describe('missingSettings', () => {
  it('names the required settings that are missing', () => {
    expect(missingSettings({ SUPABASE_URL: 'u' })).toEqual(['SUPABASE_SERVICE_ROLE_KEY']);
    expect(missingSettings({ SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k' })).toEqual([]);
  });
});
