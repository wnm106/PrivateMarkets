import { describe, expect, it, vi } from 'vitest';
import { columnOf, fieldAt, rowsRequest, TapRowsClient, type TapRowsAnswer } from './tap-rows';

const answer = (rows: Array<Record<string, unknown>>, total = rows.length): TapRowsAnswer => ({ ok: true, error: null, message: null, rows, total, recordName: 'Halyard Systems' });
const tranches = answer([
  { entity_name: 'Term loan', TRANCHE_SIZE: 150_000_000, DEAL_MATURITY_DATE: '2032-11-30' },
  { entity_name: 'Revolver', TRANCHE_SIZE: 25_000_000, DEAL_MATURITY_DATE: null },
]);

describe('table functions', () => {
  it('spills a field down, or across, with dates as Excel dates and blanks as ""', () => {
    expect(columnOf(tranches, 'TRANCHE_SIZE', undefined)).toEqual({ ok: true, value: [[150_000_000], [25_000_000]] });
    expect(columnOf(tranches, 'entity_name', true)).toEqual({ ok: true, value: [['Term loan', 'Revolver']] });
    expect(columnOf(tranches, 'DEAL_MATURITY_DATE', false)).toEqual({ ok: true, value: [[48548], ['']] });
    expect(columnOf(answer([]), 'TRANCHE_SIZE', false)).toEqual({ ok: true, value: [['']] });
  });

  it('gives the nth row, and "" past the last row so reserved rows stay blank', () => {
    expect(fieldAt(tranches, 'TRANCHE_SIZE', 2)).toEqual({ ok: true, value: 25_000_000 });
    expect(fieldAt(tranches, 'TRANCHE_SIZE', 7)).toEqual({ ok: true, value: '' });
    expect(fieldAt(tranches, 'TRANCHE_SIZE', 0)).toMatchObject({ ok: false, error: 'value' });
    expect(fieldAt(tranches, 'NOPE', 1)).toMatchObject({ ok: false, error: 'value', message: expect.stringContaining('has no field "NOPE"') });
  });

  it('says what is missing before asking', () => {
    expect(rowsRequest('tranches', '', '', 'id')).toMatchObject({ ok: false, result: { message: 'Pick a record.' } });
    expect(rowsRequest('tranches', 'Halyard', 45000, 'id')).toMatchObject({ ok: true, request: { query: 'tranches', record: 'Halyard', templateId: 'id' } });
  });

  it('reads each query, record and date once, however many cells ask', async () => {
    const request = vi.fn(async (_q: string, vars: any) => ({ tapRows: vars.requests.map(() => tranches) }));
    const client = new TapRowsClient({ request } as any);
    const cells = await Promise.all([
      client.field('tranches', 'TRANCHE_SIZE', 1, 'Halyard', '', 'tmpl'),
      client.field('tranches', 'entity_name', 2, 'halyard', '', 'tmpl'),
      client.count('tranches', 'Halyard', '', 'tmpl'),
    ]);
    expect(cells).toEqual([{ ok: true, value: 150_000_000 }, { ok: true, value: 'Revolver' }, { ok: true, value: 2 }]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1].requests).toHaveLength(1);
  });
});
