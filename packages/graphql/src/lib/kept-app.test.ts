import { describe, expect, it, vi } from 'vitest';
import { keptAppAnswer, knowledgeIsNow } from './kept-app';

function client(rpc: (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>) {
  return { rpc: vi.fn(rpc) } as any;
}

describe('knowledgeIsNow', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  it('reads none, today and later as now', () => {
    expect(knowledgeIsNow(null, now)).toBe(true);
    expect(knowledgeIsNow('2026-12-18', now)).toBe(true);
    expect(knowledgeIsNow('2026-12-18T11:59:30Z', now)).toBe(true);
  });
  it('reads a past day or instant as the past', () => {
    expect(knowledgeIsNow('2026-12-17', now)).toBe(false);
    expect(knowledgeIsNow('2026-12-18T11:00:00Z', now)).toBe(false);
    expect(knowledgeIsNow('not a date', now)).toBe(false);
  });
});

describe('keptAppAnswer', () => {
  it('returns a kept answer without working it out', async () => {
    const supabase = client(async () => ({ data: { key: 'app:Q:k', token: 't', result: { kept: true } }, error: null }));
    const compute = vi.fn(async () => ({ kept: false }));
    expect(await keptAppAnswer({ supabase, supabaseAdmin: null }, 'Q', {}, compute)).toEqual({ kept: true });
    expect(compute).not.toHaveBeenCalled();
  });

  it('works it out and keeps it with the service-role client only', async () => {
    const supabase = client(async () => ({ data: { key: 'app:Q:k', token: 't', result: null }, error: null }));
    const supabaseAdmin = client(async () => ({ data: null, error: null }));
    const result = await keptAppAnswer({ supabase, supabaseAdmin }, 'Q', { asOfDate: null }, async () => ({ n: 1 }));
    expect(result).toEqual({ n: 1 });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabaseAdmin.rpc).toHaveBeenCalledWith('kept_app_keep', { p_key: 'app:Q:k', p_token: 't', p_result: { n: 1 } });
  });

  it('answers a past Knowledge date live and keeps nothing', async () => {
    const supabase = client(async () => ({ data: null, error: null }));
    const result = await keptAppAnswer({ supabase, supabaseAdmin: supabase }, 'Q', { knowledgeDate: '2020-01-01' }, async () => 7);
    expect(result).toBe(7);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('works it out when the database has no kept answers yet', async () => {
    const supabase = client(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.kept_app_answer' } }));
    expect(await keptAppAnswer({ supabase, supabaseAdmin: null }, 'Q', {}, async () => 'live')).toBe('live');
  });
});
