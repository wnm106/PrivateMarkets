import { describe, expect, it, vi } from 'vitest';

function client(handler: (fn: string, args: any) => { data: unknown; error: any }) {
  const rpc = vi.fn(async (fn: string, args: any) => handler(fn, args));
  return { rpc, supabase: { schema: () => ({ rpc }) } as any };
}

const defs = new Map([['NAV', { id: 'a1', code: 'NAV' }]]);
const row = (entity: string) => ({ entity_id: entity, attribute_id: 'a1', golden_value: '5', golden_value_numeric: 5 });

describe('valuesFor', () => {
  it('reads every record in one call when the database has the one-call reader', async () => {
    const { valuesFor } = await import('./fund-surface');
    const ids = Array.from({ length: 150 }, (_, i) => `e${i}`);
    const { rpc, supabase } = client((fn, args) => ({ data: fn === 'winning_attribute_values_json' ? args.p_entity_ids.map(row) : [], error: null }));
    const out = await valuesFor(supabase, ids, defs, '2026-12-08', '9999-12-31T00:00:00.000Z', { concurrency: 4 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(out.size).toBe(150);
    expect(out.get('e7|a1')?.golden_value_numeric).toBe(5);
  });

  it('falls back to batches when the one-call reader is missing, and stops asking for it', async () => {
    vi.resetModules();
    const { valuesFor } = await import('./fund-surface');
    const ids = Array.from({ length: 90 }, (_, i) => `e${i}`);
    const { rpc, supabase } = client((fn, args) => fn === 'winning_attribute_values_json'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
      : { data: args.p_entity_ids.map(row), error: null });
    const out = await valuesFor(supabase, ids, defs, '2026-12-08', '9999-12-31T00:00:00.000Z');
    expect(out.size).toBe(90);
    const before = rpc.mock.calls.filter(([fn]) => fn === 'winning_attribute_values_json').length;
    await valuesFor(supabase, ids, defs, '2026-12-08', '9999-12-31T00:00:00.000Z');
    expect(rpc.mock.calls.filter(([fn]) => fn === 'winning_attribute_values_json').length).toBe(before);
  });

  it('throws any other error', async () => {
    vi.resetModules();
    const { valuesFor } = await import('./fund-surface');
    const { supabase } = client(() => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }));
    await expect(valuesFor(supabase, ['e1'], defs, '2026-12-08', '9999-12-31T00:00:00.000Z')).rejects.toThrow(/statement timeout/);
  });
});

describe('loadEntities and links', () => {
  it('read every id in one call when the database has the one-call readers', async () => {
    vi.resetModules();
    const { loadEntities, links } = await import('./fund-surface');
    const rpc = vi.fn(async (fn: string, args: any) => ({
      data: fn === 'entity_rows_json'
        ? args.p_ids.map((id: string) => ({ id, entity_code: id, entity_name: id }))
        : [{ parent_entity_id: 'p', child_entity_id: args.p_ids[0], valid_from: '2026-01-01', valid_to: '9999-12-31', system_from: '2026-01-01T00:00:00+00:00', system_to: '9999-12-31T23:59:59+00:00' },
           { parent_entity_id: 'p', child_entity_id: args.p_ids[1], valid_from: '2027-01-01', valid_to: '9999-12-31', system_from: '2026-01-01T00:00:00+00:00', system_to: '9999-12-31T23:59:59+00:00' }],
      error: null,
    }));
    const from = vi.fn();
    const supabase = { rpc, from } as any;
    const ids = Array.from({ length: 450 }, (_, i) => `e${i}`);
    expect((await loadEntities(supabase, ids)).length).toBe(450);
    const rows = await links(supabase, 'POSITION_FUND', 'child_entity_id', ids, '2026-12-08', '9999-12-31T00:00:00.000Z');
    expect(rows.map((row) => row.child_entity_id)).toEqual(['e0']);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_relationship_code: 'POSITION_FUND', p_column: 'child_entity_id' });
    expect(from).not.toHaveBeenCalled();
  });

  it('fall back to batches through the table when the readers are missing', async () => {
    vi.resetModules();
    const { loadEntities } = await import('./fund-surface');
    const rpc = vi.fn(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.entity_rows_json' } }));
    const query: any = {
      select: () => query, in: (_: string, batch: string[]) => { query.batch = batch; return query; }, order: () => query,
      range: async () => ({ data: query.batch.map((id: string) => ({ id })), error: null }),
    };
    const supabase = { rpc, from: () => query } as any;
    expect((await loadEntities(supabase, Array.from({ length: 250 }, (_, i) => `e${i}`))).length).toBe(250);
  });
});
