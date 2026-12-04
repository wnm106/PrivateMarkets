import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { asInputEvent, COMPLETE_SOURCE_KINDS, runBook, type RecordedEvent } from './run';

const flow: RecordedEvent = {
  key: 'cf:abc',
  typeCode: 'INTEREST_RECEIVED',
  positionId: 'pos-1',
  effectiveDate: '2026-03-31',
  settleDate: '',
  amount: 1250,
  face: null,
  currency: '',
  detail: { settleGiven: 1, accruedInterest: 40 },
  sourceKind: 'POSITION_CASHFLOW',
  sourceId: 'cf-1',
  sourceLabel: 'Coupon',
};

/** A client that answers each RPC from a table and keeps the calls. */
function fakeClient(answers: Record<string, unknown>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return name in answers ? { data: answers[name], error: null } : { data: null, error: { message: `unexpected ${name}`, code: 'X' } };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe('the books as known at an earlier time', () => {
  it('reads an event worked out from the values as known then as an event read back', () => {
    expect(asInputEvent(flow, 'book-1')).toEqual({
      id: 'cf:abc',
      typeCode: 'INTEREST_RECEIVED',
      bookId: 'book-1',
      positionId: 'pos-1',
      effectiveDate: '2026-03-31',
      settleDate: '2026-03-31',
      amount: 1250,
      face: null,
      currency: 'USD',
      settleGiven: true,
      accruedInterest: 40,
      source: { kind: 'POSITION_CASHFLOW', id: 'cf-1', label: 'Coupon' },
    });
    expect(asInputEvent({ ...flow, detail: {} }, 'book-1').accruedInterest).toBeNull();
  });

  it('refuses a time not yet past: that is the live books', async () => {
    const { client, calls } = fakeClient({});
    const later = new Date(Date.now() + 60_000).toISOString();
    await expect(runBook(client, 'book-1', 'GAAP', { knowledge: later })).rejects.toThrow(/live books/);
    expect(calls).toHaveLength(0);
  });

  it('asks for the inputs as known then, works the derived events out again, and records nothing live', async () => {
    const { client, calls } = fakeClient({
      accounting_run_inputs: { coverage: [{ basis: 'GAAP', positionId: null, mode: 'REPORTING_ONLY', startsOn: '2026-01-01' }], events: [], setup: { eventTypes: [] } },
    });
    const summary = await runBook(client, 'book-1', 'GAAP', { knowledge: '2026-11-30T23:59:00Z' });
    expect(summary.runId).toBeNull();
    expect(summary.skipped).toMatch(/at that time/);
    expect(calls.map((call) => call.name)).toEqual(['accounting_run_inputs']);
    expect(calls[0].args).toEqual({
      p_book_id: 'book-1', p_basis_code: 'GAAP', p_knowledge: '2026-11-30T23:59:00.000Z', p_derived_kinds: COMPLETE_SOURCE_KINDS,
    });
  });
});
