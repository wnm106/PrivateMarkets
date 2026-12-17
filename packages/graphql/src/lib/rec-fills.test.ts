import { describe, expect, it } from 'vitest';
import { fillRecInput, withdrawRecFill } from './rec-fills';

/** A stand-in client: one record and one attribute to read, and every write_value call and update recorded. */
function fakeSupabase(record: { entity_id: string; domain_code: string } | null, updated: Array<{ id: string; entity_id: string }> = []) {
  const writes: Array<Record<string, any>> = [];
  const updates: Array<{ values: Record<string, any>; filters: Array<[string, unknown]> }> = [];
  const read = (data: unknown) => {
    const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data, error: null }) };
    return b;
  };
  const client = {
    writes, updates,
    from(table: string) {
      if (table === 'entity_master') return read(record);
      if (table === 'attribute_register') return read({ id: 'attr-mark', data_type: 'DECIMAL' });
      if (table === 'entity_attribute_values') {
        return {
          update(values: Record<string, any>) {
            const entry = { values, filters: [] as Array<[string, unknown]> };
            updates.push(entry);
            const b: any = { eq: (column: string, value: unknown) => { entry.filters.push([column, value]); return b; }, select: async () => ({ data: updated, error: null }) };
            return b;
          },
        };
      }
      throw new Error(`Unexpected read of ${table}`);
    },
    schema() {
      return {
        from: () => read({ id: 'manual' }),
        rpc: async (_fn: string, args: Record<string, any>) => { writes.push(args); return { data: 'v-new', error: null }; },
      };
    },
    rpc: async () => ({ data: null, error: null }),
  };
  return client;
}

const base = { fundId: 'F1', periodEnd: '2026-09-30', inputKey: 'marks', entityId: 'P1', attributeCode: 'POSITION_MARK', value: '98.75', reason: 'Agent price email, Oct 3' };

describe('fillRecInput', () => {
  it('writes a mark as a Manual Entry value for the period end alone, with why and what it was entered for', async () => {
    const supabase = fakeSupabase({ entity_id: 'P1', domain_code: 'POSITION' });
    expect(await fillRecInput(supabase as never, base)).toEqual({ valueId: 'v-new' });
    expect(supabase.writes[0]).toMatchObject({
      p_entity_id: 'P1', p_attribute_id: 'attr-mark', p_source_id: 'manual', p_valid_from: '2026-09-30', p_valid_to: '2026-09-30',
      p_value: { golden_value_numeric: 98.75, is_manual_override: true, override_reason: 'Agent price email, Oct 3', metadata: { enteredFor: 'NAV_CLOSE', fundId: 'F1', periodEnd: '2026-09-30', input: 'marks' } },
    });
  });

  it('writes a fund term from the period end on', async () => {
    const supabase = fakeSupabase({ entity_id: 'F1', domain_code: 'FUND' });
    await fillRecInput(supabase as never, { ...base, inputKey: 'terms', entityId: 'F1', attributeCode: 'FUND_CARRY_PCT', value: '20' });
    expect(supabase.writes[0]).toMatchObject({ p_valid_from: '2026-09-30', p_valid_to: null });
  });

  it('refuses a value the close does not take, one on the wrong record, and one with no reason', async () => {
    await expect(fillRecInput(fakeSupabase({ entity_id: 'P1', domain_code: 'POSITION' }) as never, { ...base, attributeCode: 'MARKET_VALUE' })).rejects.toMatchObject({ code: 'INVALID_VALUE' });
    await expect(fillRecInput(fakeSupabase({ entity_id: 'F2', domain_code: 'FUND' }) as never, { ...base, entityId: 'F2' })).rejects.toMatchObject({ code: 'INVALID_VALUE' });
    await expect(fillRecInput(fakeSupabase({ entity_id: 'F2', domain_code: 'FUND' }) as never, { ...base, entityId: 'F2', attributeCode: 'FUND_CARRY_PCT' })).rejects.toMatchObject({ code: 'INVALID_VALUE' });
    await expect(fillRecInput(fakeSupabase({ entity_id: 'P1', domain_code: 'POSITION' }) as never, { ...base, reason: ' ' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
  });
});

describe('withdrawRecFill', () => {
  it('ends what is known of a current Manual Entry row from now, and nothing else', async () => {
    const supabase = fakeSupabase(null, [{ id: 'V1', entity_id: 'P1' }]);
    expect(await withdrawRecFill(supabase as never, 'V1')).toEqual({ withdrawn: true });
    expect(supabase.updates[0].values.system_to).toMatch(/^\d{4}-/);
    expect(supabase.updates[0].filters).toEqual([['id', 'V1'], ['source_id', 'manual'], ['system_to', '9999-12-31 23:59:59']]);
  });

  it('says so when the entry is gone or not the caller\'s to change', async () => {
    await expect(withdrawRecFill(fakeSupabase(null, []) as never, 'V1')).rejects.toMatchObject({ code: 'NO_ACCESS' });
  });
});
