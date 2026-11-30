import { describe, expect, it } from 'vitest';
import { attachValueSources } from './value-sources';

/** A client that answers .from(table).select().in('id', ids) from fixed rows, and records each read. */
function fakeClient(tables: Record<string, Array<Record<string, unknown>>>) {
  const reads: string[] = [];
  const table = (name: string) => ({
    select: () => ({
      in: (_column: string, ids: string[]) => {
        reads.push(name);
        return Promise.resolve({ data: (tables[name] || []).filter((row) => ids.includes(row.id as string)), error: null });
      },
    }),
  });
  return { reads, client: { from: table, schema: () => ({ from: table }) } };
}

describe('attachValueSources', () => {
  const tables = {
    attribute_register: [{ id: 'a1', attribute_code: 'NAV', attribute_name: 'NAV', data_type: 'NUMBER' }],
    source_registry: [{ id: 's1', source_code: 'ADMIN', source_name: 'Administrator' }],
  };

  it('names each row\'s attribute and source with one read of each, whatever the number of rows', async () => {
    const { client, reads } = fakeClient(tables);
    const rows = await attachValueSources(client, [
      { attribute_id: 'a1', source_id: 's1', golden_value: '412.6' },
      { attribute_id: 'a1', source_id: 's1', golden_value: '410.0' },
    ]);
    expect(rows.map((row) => [row.attribute_code, row.data_type, row.source_code, row.source_name, row.golden_value])).toEqual([
      ['NAV', 'NUMBER', 'ADMIN', 'Administrator', '412.6'],
      ['NAV', 'NUMBER', 'ADMIN', 'Administrator', '410.0'],
    ]);
    expect(reads.sort()).toEqual(['attribute_register', 'source_registry']);
  });

  it('leaves out a row whose attribute or source the caller cannot read', async () => {
    const { client } = fakeClient(tables);
    const rows = await attachValueSources(client, [
      { attribute_id: 'a1', source_id: 'hidden' },
      { attribute_id: 'hidden', source_id: 's1' },
      { attribute_id: 'a1', source_id: 's1' },
    ]);
    expect(rows).toHaveLength(1);
  });

  it('reads nothing for no rows', async () => {
    const { client, reads } = fakeClient(tables);
    expect(await attachValueSources(client, [])).toEqual([]);
    expect(reads).toEqual([]);
  });
});
