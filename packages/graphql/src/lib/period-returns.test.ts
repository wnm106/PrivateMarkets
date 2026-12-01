import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { loadPeriodReturns } from './period-returns';

const records = [
  { id: 'd1', domain_code: 'DEAL' },
  { id: 't1', domain_code: 'DEAL_TRANCHE' },
];
const definitions = [
  { attribute_code: 'DEAL_IRR_ITD', domain_code: 'DEAL' },
  { attribute_code: 'DEAL_MOIC_ITD', domain_code: 'DEAL' },
  { attribute_code: 'TRANCHE_IRR_ITD', domain_code: 'DEAL_TRANCHE' },
];

interface Call { p_entity_ids: string[]; p_attribute_codes: string[]; p_start: string | null; p_end: string }

function client(fail?: string) {
  const calls: Call[] = [];
  let running = 0;
  let most = 0;
  const chain = (rows: unknown[]) => {
    const query = {
      select: () => query, in: () => query, order: () => query,
      range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
      then: (done: (result: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
    };
    return query;
  };
  const supabase = {
    from: (table: string) => chain(table === 'calc_definitions' ? definitions : records),
    schema: () => ({
      rpc: async (_: string, params: Call) => {
        calls.push(params);
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running -= 1;
        if (params.p_attribute_codes[0] === fail) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        return { data: [{ entity_id: params.p_entity_ids[0], attribute_code: params.p_attribute_codes[0], value: '0.1' }], error: null };
      },
    }),
  } as unknown as SupabaseClient;
  return { supabase, calls, most: () => most };
}

const args = {
  entityIds: ['d1', 't1'],
  attributeCodes: ['DEAL_IRR_ITD', 'DEAL_MOIC_ITD', 'TRANCHE_IRR_ITD'],
  startDate: null,
  endDate: '2026-12-01',
};

describe('loadPeriodReturns', () => {
  it('asks for one record\'s figure per statement, only where the record has it, two at a time', async () => {
    const db = client();
    const out = await loadPeriodReturns(db.supabase, args);
    expect(db.calls.map((call) => [call.p_entity_ids.join(), call.p_attribute_codes.join()])).toEqual([
      ['d1', 'DEAL_IRR_ITD'], ['d1', 'DEAL_MOIC_ITD'], ['t1', 'TRANCHE_IRR_ITD'],
    ]);
    expect(db.most()).toBe(2);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ entityId: 'd1', attributeCode: 'DEAL_IRR_ITD', startDate: null, endDate: '2026-12-01', value: 0.1 });
  });

  it('fails as a whole when a figure cannot be solved, so a gap is not read as no cash flows', async () => {
    await expect(loadPeriodReturns(client('DEAL_MOIC_ITD').supabase, args)).rejects.toThrow('statement timeout');
  });

  it('asks nothing when nothing is asked for', async () => {
    const db = client();
    expect(await loadPeriodReturns(db.supabase, { ...args, entityIds: [] })).toEqual([]);
    expect(db.calls).toHaveLength(0);
  });
});
