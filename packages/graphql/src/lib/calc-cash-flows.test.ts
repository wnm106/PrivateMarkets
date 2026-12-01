import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { loadCalcCashFlows } from './calc-cash-flows';

type Row = Record<string, unknown>;

/** The three reads the loader makes: the database list, the records and the attribute names. */
function client(rpc: { data: unknown; error: { code?: string; message: string } | null }, tables: Record<string, Row[]> = {}) {
  const chain = (rows: Row[]) => {
    const query = {
      select: () => query, in: () => query, order: () => query,
      range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
      then: (done: (result: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
    };
    return query;
  };
  return {
    schema: () => ({ rpc: () => Promise.resolve(rpc) }),
    from: (table: string) => chain(tables[table] || []),
  } as unknown as SupabaseClient;
}

const args = { entityId: 'd1', attributeCode: 'DEAL_IRR_ITD', startDate: null, endDate: '2026-12-01', knowledge: null };

describe('loadCalcCashFlows', () => {
  it('names each record and attribute behind the listed flows', async () => {
    const result = await loadCalcCashFlows(client(
      { error: null, data: { function: 'XIRR', flows: [
        { kind: 'FLOW', date: '2024-11-04', amount: '-100.50', recordId: 'c1', amountCode: 'CASHFLOW_INVESTOR_AMOUNT', dateCode: 'CASHFLOW_DATE' },
        { kind: 'CLOSING', date: '2026-12-01', amount: 110, recordId: 'p1', amountCode: 'MARKET_VALUE', dateCode: null },
      ] } },
      {
        master_entities: [{ id: 'c1', entity_name: 'Loan PURCHASE', domain_code: 'CASH_FLOW' }, { id: 'p1', entity_name: 'Loan', domain_code: 'POSITION' }],
        attribute_register: [{ attribute_code: 'CASHFLOW_INVESTOR_AMOUNT', attribute_name: 'Investor Amount' }, { attribute_code: 'CASHFLOW_DATE', attribute_name: 'Date' }, { attribute_code: 'MARKET_VALUE', attribute_name: 'Market Value' }],
      },
    ), args);
    expect(result!.function).toBe('XIRR');
    expect(result!.flows[0]).toMatchObject({ amount: -100.5, recordName: 'Loan PURCHASE', recordDomainCode: 'CASH_FLOW', attributeName: 'Investor Amount', dateAttributeName: 'Date' });
    expect(result!.flows[1]).toMatchObject({ kind: 'CLOSING', recordName: 'Loan', attributeName: 'Market Value', dateAttributeCode: null, dateAttributeName: null });
  });

  it('is null for an attribute with no cash flows, and before the database can list them', async () => {
    expect(await loadCalcCashFlows(client({ data: null, error: null }), args)).toBeNull();
    expect(await loadCalcCashFlows(client({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }), args)).toBeNull();
  });

  it('reports any other failure', async () => {
    await expect(loadCalcCashFlows(client({ data: null, error: { code: '42501', message: 'permission denied' } }), args)).rejects.toThrow('permission denied');
  });
});
