import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { electionCode, loadElections } from './elections';
import { policyValue, POLICY_KEYS } from './policies';

const DEF = { id: 'attr-relief', attribute_code: 'ACCT_GAAP_LOT_RELIEF', metadata: { accounting_policy: 'LOT_RELIEF', basis: 'GAAP' } };
const CASH_DEF = { id: 'attr-cash', attribute_code: 'ACCT_CASH_LOT_RELIEF', metadata: { accounting_policy: 'LOT_RELIEF', basis: 'CASH' } };

/** A position that elected FIFO from the start and LIFO from 1 June, as the shared reader gives it back on a day. */
function fakeClient() {
  const reads: string[] = [];
  const history = [
    { entity_id: 'pos-1', attribute_id: 'attr-relief', golden_value: 'FIFO', golden_value_numeric: null, valid_from: '1900-01-01', valid_to: '2026-05-31' },
    { entity_id: 'pos-1', attribute_id: 'attr-relief', golden_value: 'lifo', golden_value_numeric: null, valid_from: '2026-06-01', valid_to: '9999-12-31' },
  ];
  const client = {
    from: () => ({ select: () => ({ not: async () => ({ data: [DEF, CASH_DEF], error: null }) }) }),
    schema: () => ({
      rpc: async (_name: string, args: { p_entity_ids: string[]; p_attribute_ids: string[]; p_as_of: string }) => {
        reads.push(args.p_as_of);
        return {
          data: history.filter((row) => args.p_entity_ids.includes(row.entity_id) && args.p_attribute_ids.includes(row.attribute_id)
            && row.valid_from <= args.p_as_of && row.valid_to >= args.p_as_of),
          error: null,
        };
      },
    }),
  } as unknown as SupabaseClient;
  return { client, reads };
}

describe('elections on the record they are for', () => {
  it('names the attribute a basis keeps an election in as the database does', () => {
    expect(electionCode('GAAP', 'LOT_RELIEF')).toBe('ACCT_GAAP_LOT_RELIEF');
    expect(electionCode('us-gaap', 'AMORTIZATION_METHOD')).toBe('ACCT_US_GAAP_AMORTIZATION_METHOD');
  });

  it('reads each election in force back to the first, and the resolver picks the one in force on each day', async () => {
    const { client, reads } = fakeClient();
    const rows = await loadElections(client, { books: ['book-1'], positions: ['pos-1'] }, ['GAAP'], '2026-12-04', '2026-12-04T12:00:00Z');
    expect(reads).toEqual(['2026-12-04', '2026-05-31']);
    expect(rows).toEqual([
      { basis: 'GAAP', key: 'LOT_RELIEF', value: 'LIFO', bookId: null, positionId: 'pos-1', securityId: null, validFrom: '2026-06-01' },
      { basis: 'GAAP', key: 'LOT_RELIEF', value: 'FIFO', bookId: null, positionId: 'pos-1', securityId: null, validFrom: '1900-01-01' },
    ]);
    const clientWide = { basis: 'GAAP', key: 'LOT_RELIEF', value: 'HIGHEST_COST', bookId: null, positionId: null, validFrom: '1900-01-01' };
    const at = (date: string, positionId = 'pos-1') => policyValue([...rows, clientWide], 'GAAP', POLICY_KEYS.lotRelief, { bookId: 'book-1', positionId, date }, 'FIFO');
    expect(at('2026-03-01')).toBe('FIFO');
    expect(at('2026-07-01')).toBe('LIFO');
    expect(at('2026-07-01', 'pos-2')).toBe('HIGHEST_COST');
  });

  it('reads nothing for no records or no bases', async () => {
    const { client, reads } = fakeClient();
    expect(await loadElections(client, {}, ['GAAP'], '2026-12-04', '2026-12-04T12:00:00Z')).toEqual([]);
    expect(await loadElections(client, { positions: ['pos-1'] }, ['TAX'], '2026-12-04', '2026-12-04T12:00:00Z')).toEqual([]);
    expect(reads).toEqual([]);
  });
});
