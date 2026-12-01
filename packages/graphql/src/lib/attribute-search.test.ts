import { describe, expect, it } from 'vitest';
import { fetchAttributeSearch } from './attribute-search';

/** A read-only stand-in for the database: every chain on a table resolves to that table's rows. */
function fakeDb(tables: Record<string, unknown[]>) {
  const chain = (rows: unknown[]): any => {
    const result = Promise.resolve({ data: rows, error: null });
    return new Proxy(() => undefined, {
      get: (_, key) => (key === 'then' ? result.then.bind(result) : () => chain(rows)),
    });
  };
  return {
    from: (table: string) => chain(tables[table] ?? []),
    rpc: () => Promise.resolve({ data: null, error: { message: 'none' } }),
  };
}

const db = fakeDb({
  attribute_register: [
    { id: 'a1', attribute_code: 'NAV', attribute_name: 'Net Asset Value', description: null, data_type: 'NUMBER', reference_domain_code: null, domain_code: 'FUND' },
    { id: 'a2', attribute_code: 'NAV_SHARE_CLASS', attribute_name: 'Share Class NAV', description: null, data_type: 'NUMBER', reference_domain_code: null, domain_code: 'SHARE_CLASS' },
    { id: 'a3', attribute_code: 'NAV_CURRENCY', attribute_name: 'NAV Currency', description: null, data_type: 'STRING', reference_domain_code: null, domain_code: null },
  ],
  domain_types: [
    { domain_code: 'FUND', domain_name: 'Fund', enabled_for_search: true },
    { domain_code: 'SHARE_CLASS', domain_name: 'Share Class', enabled_for_search: false },
  ],
});

describe('attribute search on searchable entity types', () => {
  it('finds every field when not asked to narrow', async () => {
    const found = await fetchAttributeSearch(db, 'nav', 30);
    expect(found.attributes.map((hit) => hit.attribute_code).sort()).toEqual(['NAV', 'NAV_CURRENCY', 'NAV_SHARE_CLASS']);
  });

  it('leaves out fields on types turned off for search, and keeps fields on no type', async () => {
    const found = await fetchAttributeSearch(db, 'nav', 30, { searchableOnly: true });
    expect(found.attributes.map((hit) => hit.attribute_code).sort()).toEqual(['NAV', 'NAV_CURRENCY']);
  });
});
