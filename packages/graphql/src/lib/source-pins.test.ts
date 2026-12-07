import { describe, expect, it } from 'vitest';
import { loadRecordPins } from './source-pins';

function contextWith(result: { data: unknown; error: { code?: string; message: string } | null }) {
  return {
    supabase: {
      schema: () => ({
        rpc: async () => result,
        from: () => ({ select: () => ({ in: async () => ({ data: [] }) }) }),
      }),
    },
  } as any;
}

describe('loadRecordPins', () => {
  it('shows no pins while the pin migration is not applied', async () => {
    const pins = await loadRecordPins(contextWith({ data: null, error: { code: 'PGRST202', message: 'Could not find the function golden_master.record_source_pins' } }), 'e1', null);
    expect(pins.size).toBe(0);
  });

  it('still fails on any other error', async () => {
    await expect(loadRecordPins(contextWith({ data: null, error: { code: '42501', message: 'permission denied' } }), 'e1', null)).rejects.toBeTruthy();
  });

  it('keys pins by attribute code', async () => {
    const pins = await loadRecordPins(contextWith({ data: [{ attribute_code: 'PRICE', source_code: 'WSO', reason: 'r', pinned_by: null, pinned_at: '2026-12-06' }], error: null }), 'e1', null);
    expect(pins.get('PRICE')?.sourceCode).toBe('WSO');
  });
});
