import { describe, expect, it, vi } from 'vitest';
import { endGoldenValue, writeGoldenValue, writeGoldenValues } from './golden-write';
import { commitAllocation, type AllocationDraft } from './allocation-store';
import { setAttributes } from './rec-actions';
import { updateEntityAttributes } from './import-map/import-orchestrator';
import { fakeSupabase, filterValue, type FakeCall, type FakeHandler } from '../testing/fake-supabase';

const OPEN = '9999-12-31 23:59:59';
const writes = (calls: FakeCall[]) => calls.filter((call) => call.fn === 'write_value');
/** The items of every golden_master.write_values call, in order. */
const listed = (calls: FakeCall[]) => calls
  .filter((call) => call.fn === 'write_values')
  .flatMap((call) => (call.payload as { p_items: any[] }).p_items);
/**
 * Changes that rewrite or remove history, or that guard_value_rows refuses for a signed-in
 * caller: a delete or upsert, an update of anything but system_to, or a direct insert of a
 * new value through the public view instead of write_value.
 */
const valueEdits = (calls: FakeCall[]) => calls.filter((call) => call.table === 'entity_attribute_values' && (
  call.op === 'delete'
  || call.op === 'upsert'
  || (call.op === 'update' && Object.keys(call.payload as object).some((key) => key !== 'system_to'))
  || (call.op === 'insert' && call.schema === 'public')
));

describe('writeGoldenValue', () => {
  it('calls golden_master.write_value and leaves out columns that were not given', async () => {
    const db = fakeSupabase((call) => (call.fn === 'write_value' ? { data: 'v1' } : undefined));
    const id = await writeGoldenValue(db.client, {
      entityId: 'e', attributeId: 'a', sourceId: 's', validFrom: '2026-01-01',
      value: { golden_value: 'x', golden_value_numeric: undefined, precedence_rank: 3 },
    });
    expect(id).toBe('v1');
    expect(db.calls).toEqual([expect.objectContaining({
      schema: 'golden_master', fn: 'write_value',
      payload: { p_entity_id: 'e', p_attribute_id: 'a', p_source_id: 's', p_valid_from: '2026-01-01', p_value: { golden_value: 'x', precedence_rank: 3 }, p_valid_to: null },
    })]);
  });

  it('passes an explicit end date and surfaces the database message', async () => {
    const db = fakeSupabase(() => ({ error: { message: 'A value cannot end (2025-12-31) before it starts (2026-01-01)' } }));
    await expect(writeGoldenValue(db.client, { entityId: 'e', attributeId: 'a', sourceId: 's', validFrom: '2026-01-01', validTo: '2025-12-31', value: {} }))
      .rejects.toThrow(/cannot end/);
    expect((db.calls[0].payload as any).p_valid_to).toBe('2025-12-31');
  });
});

describe('endGoldenValue', () => {
  it('calls golden_master.write_value with no value, from the date', async () => {
    const db = fakeSupabase((call) => (call.fn === 'write_value' ? { data: null } : undefined));
    await endGoldenValue(db.client, { entityId: 'e', attributeId: 'a', sourceId: 's', from: '2026-11-20' });
    expect(db.calls).toEqual([expect.objectContaining({
      schema: 'golden_master', fn: 'write_value',
      payload: { p_entity_id: 'e', p_attribute_id: 'a', p_source_id: 's', p_valid_from: '2026-11-20', p_value: null, p_valid_to: null },
    })]);
    expect(valueEdits(db.calls)).toEqual([]);
  });

  it('surfaces the database message', async () => {
    const db = fakeSupabase(() => ({ error: { message: 'permission denied for this record' } }));
    await expect(endGoldenValue(db.client, { entityId: 'e', attributeId: 'a', sourceId: 's', from: '2026-11-20' })).rejects.toThrow(/permission denied/);
  });
});

describe('writeGoldenValues', () => {
  it('sends every write and end in one call to golden_master.write_values, in order', async () => {
    const db = fakeSupabase((call) => (call.fn === 'write_values' ? { data: ['v1', null] } : undefined));
    const ids = await writeGoldenValues(db.client, [
      { entityId: 'e', attributeId: 'a', sourceId: 's', validFrom: '2026-11-20', value: { golden_value: 'x', golden_value_numeric: undefined } },
      { entityId: 'e', attributeId: 'b', sourceId: 's', validFrom: '2026-11-20', value: null },
    ]);
    expect(ids).toEqual(['v1', null]);
    expect(db.calls).toEqual([expect.objectContaining({
      schema: 'golden_master', fn: 'write_values',
      payload: { p_items: [
        { entity_id: 'e', attribute_id: 'a', source_id: 's', valid_from: '2026-11-20', value: { golden_value: 'x' }, valid_to: null },
        { entity_id: 'e', attribute_id: 'b', source_id: 's', valid_from: '2026-11-20', value: null, valid_to: null },
      ] },
    })]);
  });

  it('sends nothing for no writes, and fails when the database refuses or answers short', async () => {
    const none = fakeSupabase(() => undefined);
    expect(await writeGoldenValues(none.client, [])).toEqual([]);
    expect(none.calls).toEqual([]);
    const item = { entityId: 'e', attributeId: 'a', sourceId: 's', validFrom: '2026-11-20', value: null };
    const refused = fakeSupabase(() => ({ error: { message: 'Value 1 of 1: permission denied' } }));
    await expect(writeGoldenValues(refused.client, [item])).rejects.toThrow(/permission denied/);
    const short = fakeSupabase(() => ({ data: [] }));
    await expect(writeGoldenValues(short.client, [item])).rejects.toThrow(/not saved/);
  });
});

describe('commitAllocation (caller JWT)', () => {
  const ASOF = '2026-11-20';
  function draft(adjustment: boolean): AllocationDraft {
    return {
      dealId: 'deal-1', dealCode: 'DEAL-1', dealName: 'Deal One', asOf: ASOF, knowledge: '2026-01-01T00:00:00.000Z',
      request: {
        tranches: [{ id: 'tl', name: 'Term Loan', size: 10, holdPct: 100, unfunded: false, instrumentType: 'LOAN' }],
        portfolios: [{
          id: 'solo', name: 'Solo', nav: 100, issuerLimit: 1, sponsorLimit: 1, unfundedLimit: 1, sponsorExposure: 0, unfundedExposure: 0,
          allowed: ['LOAN'], denyNote: '',
          sleeves: [{ id: 'solo', name: 'Solo', nav: 100, cash: 50, undrawn: 0, line: 0, reserve: 0, allowed: ['LOAN'], denyNote: '' }],
        }],
        adjustments: adjustment ? [{ fundId: 'solo', trancheId: 'tl', type: 'override', amount: 4, reason: 'IC' }] : [],
      },
      tranches: [{ id: 'tl', code: 'TL', name: 'Term Loan', securityId: null }],
      positions: [
        { id: 'pos-main', code: 'P1', fundId: 'solo', trancheId: 'tl', role: 'PROPOSAL' },
        { id: 'pos-lock', code: 'L1', fundId: 'solo', trancheId: 'tl', role: 'LOCK' },
      ],
      portfolioIds: new Set(['solo']),
      clientId: 'client-a',
      facts: { description: '', stage: '', strategy: '', borrower: '', borrowerId: '', sponsor: '', sponsorId: '', pricing: '', oid: '', leverage: '', maturity: '', closeDate: '' },
      faces: {},
    };
  }
  const defs = ['TRANCHE_HOLD_PCT', 'MARKET_VALUE', 'FUNDED_PAR_AMOUNT', 'POSITION_ALLOCATION_ADJUSTMENT', 'POSITION_ALLOCATION_REASON']
    .map((code) => ({ id: `attr-${code}`, attribute_code: code, default_precedence_rank: 100 }));
  const savedOverride = { id: 'm1', entity_id: 'pos-main', attribute_id: 'attr-MARKET_VALUE', source_id: 'src-manual', golden_value: '7', valid_from: '2026-10-01', valid_to: '9999-12-31', precedence_rank: 100 };
  const open = () => [
    { ...savedOverride, golden_value_numeric: 7, golden_value_boolean: null, is_manual_override: true, override_reason: 'IC' },
  ];
  const database = (rows: Array<Record<string, unknown>> = open()) => fakeSupabase((call) => {
    if (call.table === 'attribute_register') return { data: defs };
    if (call.table === 'source_registry') return { data: { id: filterValue(call, 'eq', 'source_code') === 'MANUAL' ? 'src-manual' : 'src-engine' } };
    if (call.table === 'domain_templates' || call.table === 'relationship_types') return { data: null };
    if (call.fn === 'write_values') return { data: (call.payload as { p_items: unknown[] }).p_items.map(() => 'v') };
    // commitAllocation first reads the positions' open values, to skip writes that change nothing.
    if (call.schema !== 'golden_master' && call.table === 'entity_attribute_values' && call.op === 'select') return { data: rows };
    return undefined;
  });

  it('writes every amount from the as-of date, by source, in one call', async () => {
    const db = database();
    const preview = await commitAllocation(db.client, draft(true), 'user-1');
    const amount = preview.rows[0].cells[0].amount;
    const items = listed(db.calls);
    const by = (entity: string, attribute: string, source: string) => items
      .filter((item) => item.entity_id === entity && item.attribute_id === `attr-${attribute}` && item.source_id === source);

    expect(db.calls.filter((call) => call.fn === 'write_values')).toHaveLength(1);
    expect(writes(db.calls)).toEqual([]);
    for (const item of items) expect(item).toMatchObject({ valid_from: ASOF, valid_to: null });
    expect(by('tl', 'TRANCHE_HOLD_PCT', 'src-manual')[0].value).toMatchObject({ golden_value_numeric: 100, is_manual_override: true, override_reason: 'Allocation hold' });
    expect(by('pos-main', 'MARKET_VALUE', 'src-engine')[0].value).toMatchObject({ golden_value_numeric: amount, is_manual_override: false });
    expect(by('pos-main', 'MARKET_VALUE', 'src-manual')[0].value).toMatchObject({ golden_value_numeric: amount, is_manual_override: true, override_reason: 'IC' });
    expect(by('pos-main', 'POSITION_ALLOCATION_ADJUSTMENT', 'src-manual')[0].value).toMatchObject({ golden_value: 'OVERRIDE' });
    // The manual value follows the engine value on the same position.
    const order = items.filter((item) => item.entity_id === 'pos-main' && item.attribute_id === 'attr-MARKET_VALUE').map((item) => item.source_id);
    expect(order).toEqual(['src-engine', 'src-manual']);
    // A saved position this allocation does not write is set to nothing from the as-of date.
    expect(by('pos-lock', 'MARKET_VALUE', 'src-engine')[0].value).toMatchObject({ golden_value: '0', golden_value_numeric: 0 });
    expect(valueEdits(db.calls)).toEqual([]);
  });

  it('ends a saved override from the as-of date, and ends nothing that has no value then', async () => {
    const db = database();
    await commitAllocation(db.client, draft(false), 'user-1');
    const ends = listed(db.calls).filter((item) => item.value === null);
    // The override's amount is ended; its adjustment flag has no row on the date, so no end is sent for it.
    expect(ends).toEqual([{ entity_id: 'pos-main', attribute_id: 'attr-MARKET_VALUE', source_id: 'src-manual', valid_from: ASOF, value: null, valid_to: null }]);
    // No manual MARKET_VALUE is written when there is no adjustment.
    expect(listed(db.calls).some((item) => item.source_id === 'src-manual' && item.attribute_id === 'attr-MARKET_VALUE' && item.value)).toBe(false);
    expect(valueEdits(db.calls)).toEqual([]);
  });

  it('does not write a hold that is already saved', async () => {
    const hold = {
      entity_id: 'tl', attribute_id: 'attr-TRANCHE_HOLD_PCT', source_id: 'src-manual', golden_value: '100', golden_value_numeric: 100,
      golden_value_boolean: null, valid_from: '2026-10-01', valid_to: '9999-12-31', is_manual_override: true, override_reason: 'Allocation hold',
    };
    const db = database([...open(), hold]);
    await commitAllocation(db.client, draft(false), 'user-1');
    expect(listed(db.calls).filter((item) => item.attribute_id === 'attr-TRANCHE_HOLD_PCT')).toEqual([]);
  });

  it('compares only the value that holds on the as-of date, not an earlier part kept by a past save', async () => {
    const first = database();
    const preview = await commitAllocation(first.client, draft(false), 'user-1');
    const amount = preview.rows[0].cells[0].amount;
    const engine = (attribute: string, value: Record<string, unknown>) => ({
      entity_id: 'pos-main', attribute_id: `attr-${attribute}`, source_id: 'src-engine', golden_value_boolean: null,
      is_manual_override: false, override_reason: null, precedence_rank: 100, ...value,
    });
    // The amount already saved from the as-of date, and its earlier part, ended the day before.
    const rows = [
      engine('MARKET_VALUE', { golden_value: '9', golden_value_numeric: 9, valid_from: '2026-10-01', valid_to: '2026-11-19' }),
      engine('MARKET_VALUE', { golden_value: String(amount), golden_value_numeric: amount, valid_from: ASOF, valid_to: '9999-12-31' }),
      engine('FUNDED_PAR_AMOUNT', { golden_value: '9', golden_value_numeric: 9, valid_from: '2026-10-01', valid_to: '2026-11-19' }),
      engine('FUNDED_PAR_AMOUNT', { golden_value: String(amount), golden_value_numeric: amount, valid_from: ASOF, valid_to: '9999-12-31' }),
      // An override that ended before the as-of date is not ended again.
      { ...savedOverride, valid_to: '2026-11-19', golden_value_numeric: 7, golden_value_boolean: null, is_manual_override: true, override_reason: 'IC' },
    ];
    const again = database(rows);
    await commitAllocation(again.client, draft(false), 'user-1');
    expect(listed(again.calls).filter((item) => item.entity_id === 'pos-main')).toEqual([]);
  });
});

describe('storeDealPerformance', () => {
  it('writes changed outputs through write_value and ends outputs the model no longer produces', async () => {
    vi.resetModules();
    vi.doMock('./allocation-store', async () => {
      const actual = await vi.importActual<typeof import('./allocation-store')>('./allocation-store');
      return {
        ...actual,
        loadAllocationDraft: async () => ({
          dealId: 'deal-1', dealCode: 'DEAL-1', dealName: 'Deal', asOf: '2026-11-20',
          request: { tranches: [], portfolios: [], adjustments: [] }, tranches: [], positions: [], portfolioIds: new Set(),
          clientId: 'c', faces: {},
          // No close date: the model is not run, so no output is produced.
          facts: { description: '', stage: '', strategy: '', borrower: '', borrowerId: '', sponsor: '', sponsorId: '', pricing: '', oid: '', leverage: '', maturity: '', closeDate: '' },
        }),
      };
    });
    const { storeDealPerformance } = await import('./deal-performance-store');
    const stale = { id: 'old', entity_id: 'deal-1', attribute_id: 'attr-DEAL_IRR', golden_value: '0.12' };
    const db = fakeSupabase((call) => {
      if (call.table === 'attribute_register') {
        const codes = filterValue(call, 'in', 'attribute_code') as string[];
        return { data: codes.map((code) => ({ id: `attr-${code}`, attribute_code: code })) };
      }
      if (call.table === 'source_registry') return { data: { id: 'src-perf', precedence_rank: 80 } };
      if (call.schema === 'public' && call.table === 'entity_attribute_values') return { data: [stale] };
      if (call.fn === 'write_value') return { data: null };
      if (call.fn === 'winning_attribute_values') return { data: [] };
      return undefined;
    });
    const result = await storeDealPerformance(db.client, 'deal-1', '2026-11-20', 'user-1');
    expect(result).toEqual({ asOf: '2026-11-20', written: 0, closed: 1, unchanged: 0 });

    const current = db.calls.find((call) => call.schema === 'public' && call.table === 'entity_attribute_values')!;
    expect(filterValue(current, 'lte', 'valid_from')).toBe('2026-11-20');
    expect(filterValue(current, 'gte', 'valid_to')).toBe('2026-11-20');
    // The output is ended from the run's date through write_value with no value.
    expect(writes(db.calls).map((call) => call.payload)).toEqual([{
      p_entity_id: 'deal-1', p_attribute_id: 'attr-DEAL_IRR', p_source_id: 'src-perf', p_valid_from: '2026-11-20', p_value: null, p_valid_to: null,
    }]);
    expect(valueEdits(db.calls)).toEqual([]);
    vi.doUnmock('./allocation-store');
  });
});

describe('setAttributes (fund reconciliation)', () => {
  it('writes each manual value from the as-of date and keeps earlier ones', async () => {
    const db = fakeSupabase((call) => {
      if (call.table === 'source_registry') return { data: { id: 'src-manual' } };
      if (call.table === 'attribute_register') {
        return { data: [{ id: 'attr-notes', attribute_code: 'CLOSE_REC_NOTES', default_precedence_rank: 9 }, { id: 'attr-out', attribute_code: 'CLOSE_REC_OUTCOME', default_precedence_rank: 9 }] };
      }
      if (call.fn === 'write_value') return { data: 'v' };
      return undefined;
    });
    await setAttributes(db.client, 'close-1', { CLOSE_REC_NOTES: 'Tied out', CLOSE_REC_OUTCOME: '' }, '2026-09-30');
    expect(writes(db.calls).map((call) => call.payload)).toEqual([{
      p_entity_id: 'close-1', p_attribute_id: 'attr-notes', p_source_id: 'src-manual', p_valid_from: '2026-09-30', p_valid_to: null,
      p_value: { golden_value: 'Tied out', golden_value_numeric: null, precedence_rank: 1, is_manual_override: true },
    }]);
    expect(valueEdits(db.calls)).toEqual([]);
  });
});

describe('import update (graphql orchestrator)', () => {
  const handler: FakeHandler = (call) => {
    if (call.table === 'attribute_register') return { data: [{ attribute_code: 'NAV', id: 'attr-nav', default_precedence_rank: 40, reference_list_code: null }] };
    if (call.table === 'source_registry') return { data: { id: 'src-import' } };
    if (call.fn === 'write_value') return { data: 'v' };
    return undefined;
  };

  it('writes the imported value through write_value from today', async () => {
    const db = fakeSupabase(handler);
    await updateEntityAttributes('e1', { NAV: 1234.5 }, db.client, 'user-1');
    expect(writes(db.calls)[0].payload).toEqual({
      p_entity_id: 'e1', p_attribute_id: 'attr-nav', p_source_id: 'src-import', p_valid_from: new Date().toISOString().slice(0, 10), p_valid_to: null,
      p_value: { golden_value: null, golden_value_numeric: 1234.5, golden_value_date: null, precedence_rank: 40 },
    });
    expect(valueEdits(db.calls)).toEqual([]);
  });

  it('fails the record when the write is refused', async () => {
    const db = fakeSupabase((call) => (call.fn === 'write_value' ? { error: { message: 'permission denied' } } : handler(call)));
    await expect(updateEntityAttributes('e1', { NAV: '1' }, db.client)).rejects.toThrow(/permission denied/);
  });
});

describe('storeDealPerformance with a modelled deal', () => {
  it('writes each new output from the run date, then leaves unchanged outputs alone', async () => {
    vi.resetModules();
    vi.doMock('./allocation-store', async () => {
      const actual = await vi.importActual<typeof import('./allocation-store')>('./allocation-store');
      return {
        ...actual,
        loadAllocationDraft: async () => ({
          dealId: 'deal-1', dealCode: 'DEAL-1', dealName: 'Deal', asOf: '2026-11-20',
          request: {
            tranches: [{ id: 'tl', name: 'Term Loan', size: 10, holdPct: 100, unfunded: false, instrumentType: 'LOAN' }],
            portfolios: [{
              id: 'solo', name: 'Solo', nav: 100, issuerLimit: 1, sponsorLimit: 1, unfundedLimit: 1, sponsorExposure: 0, unfundedExposure: 0,
              allowed: ['LOAN'], denyNote: '',
              sleeves: [{ id: 'solo', name: 'Solo', nav: 100, cash: 50, undrawn: 0, line: 0, reserve: 0, allowed: ['LOAN'], denyNote: '' }],
            }],
            adjustments: [],
          },
          tranches: [{ id: 'tl', code: 'TL', name: 'Term Loan', securityId: null }],
          positions: [], portfolioIds: new Set(['solo']), clientId: 'c',
          faces: { tl: { rank: 1, label: 'Term Loan', pricing: 'S+550', callProtection: '', equityLinked: false, coverage: '', tickingFee: '', status: '', securityId: '' } },
          facts: { description: '', stage: '', strategy: '', borrower: '', borrowerId: '', sponsor: '', sponsorId: '', pricing: 'S+550', oid: '98', leverage: '', maturity: '2031-11-20', closeDate: '2026-12-15' },
        }),
      };
    });
    const { storeDealPerformance } = await import('./deal-performance-store');
    let current: Array<Record<string, unknown>> = [];
    const db = fakeSupabase((call) => {
      if (call.table === 'attribute_register') {
        const codes = filterValue(call, 'in', 'attribute_code') as string[];
        return { data: codes.map((code) => ({ id: `attr-${code}`, attribute_code: code })) };
      }
      if (call.table === 'source_registry') return { data: { id: 'src-perf', precedence_rank: 80 } };
      if (call.schema === 'public' && call.table === 'entity_attribute_values') return { data: current };
      if (call.fn === 'winning_attribute_values') return { data: [] };
      if (call.fn === 'write_value') return { data: 'v' };
      return undefined;
    });

    const first = await storeDealPerformance(db.client, 'deal-1', '2026-11-20', 'user-1');
    const firstWrites = writes(db.calls).map((call) => call.payload as any);
    expect(first.written).toBeGreaterThan(0);
    expect(firstWrites).toHaveLength(first.written);
    for (const payload of firstWrites) {
      expect(payload).toMatchObject({ p_source_id: 'src-perf', p_valid_from: '2026-11-20', p_valid_to: null });
      expect(payload.p_value).toMatchObject({ precedence_rank: 80, is_manual_override: false, metadata: { model: 'deal-performance' } });
    }
    expect(valueEdits(db.calls)).toEqual([]);

    // The same run again: every output already holds that value on the run date.
    current = firstWrites.map((payload, index) => ({ id: `row-${index}`, entity_id: payload.p_entity_id, attribute_id: payload.p_attribute_id, golden_value: payload.p_value.golden_value }));
    db.calls.length = 0;
    const second = await storeDealPerformance(db.client, 'deal-1', '2026-11-20', 'user-1');
    expect(second).toEqual({ asOf: '2026-11-20', written: 0, closed: 0, unchanged: first.written });
    expect(writes(db.calls)).toEqual([]);
    vi.doUnmock('./allocation-store');
  });
});
