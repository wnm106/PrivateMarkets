import { describe, expect, it, vi } from 'vitest';

// The fund list's reads, stubbed: three funds, a child under the first, nothing else recorded.
vi.mock('./fund-surface', async (actual) => ({
  ...(await actual<typeof import('./fund-surface')>()),
  loadEntitiesOfDomain: vi.fn(async () => [
    { id: 'a', entity_code: 'A', entity_name: 'Alpha Direct Lending', description: null },
    { id: 'b', entity_code: 'B', entity_name: 'Beta CLO', description: null },
    { id: 'c', entity_code: 'C', entity_name: 'Alpha Feeder', description: null },
  ]),
  links: vi.fn(async () => [{ parent_entity_id: 'b', child_entity_id: 'c' }]),
  valuesFor: vi.fn(async () => new Map()),
  loadEntities: vi.fn(async () => []),
}));
vi.mock('./performance-store', () => ({ defsFor: vi.fn(async () => new Map()), neighbours: vi.fn(async () => []), values: vi.fn(async () => new Map()) }));
vi.mock('./clo-book-store', () => ({ loadCloPrincipalCash: vi.fn(async () => new Map()) }));
vi.mock('./industry', () => ({ attributeListLabels: vi.fn(async () => new Map()) }));

const { loadFundSummaries } = await import('./fund-summaries');

const supabase = {
  schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }) }), rpc: async () => ({ data: [], error: null }) }),
} as never;

describe('fund list in a view scope', () => {
  it('lists every fund when no scope narrows it', async () => {
    const book = await loadFundSummaries(supabase, { asOfDate: '2026-12-14' });
    expect(book.funds.map((f) => f.fundId).sort()).toEqual(['a', 'b', 'c']);
    expect(book.totals.funds).toBe(3);
    expect(book.scope).toBeNull();
  });

  it('lists and totals only the funds the scope keeps', async () => {
    const inScope = vi.fn(async () => ({ name: 'Direct Lending', kept: new Set(['a', 'c']) }));
    const book = await loadFundSummaries(supabase, { asOfDate: '2026-12-14', knowledgeDate: '2026-12-14T23:59:59.999Z', inScope });
    expect(inScope).toHaveBeenCalledWith(['a', 'c', 'b'], { asOfDate: '2026-12-14', knowledgeDate: '2026-12-14T23:59:59.999Z' });
    expect(book.funds.map((f) => f.fundId)).toEqual(['a', 'c']);
    expect(book.totals.funds).toBe(2);
    expect(book.groups.reduce((t, g) => t + g.funds, 0)).toBe(2);
    expect(book.scope).toEqual({ name: 'Direct Lending', outside: 1 });
    // The feeder's parent is outside the scope, so it heads its own family.
    expect(book.funds.find((f) => f.fundId === 'c')?.parentFundId).toBeNull();
  });

  it('says so when the scope keeps no fund', async () => {
    const book = await loadFundSummaries(supabase, { inScope: async () => ({ name: 'Real Estate', kept: new Set() }) });
    expect(book.funds).toEqual([]);
    expect(book.totals.funds).toBe(0);
    expect(book.scope).toEqual({ name: 'Real Estate', outside: 3 });
  });

  it('lists every fund and reports the error when the scope cannot be read', async () => {
    const book = await loadFundSummaries(supabase, { inScope: async () => { throw new Error('matcher down'); } });
    expect(book.funds).toHaveLength(3);
    expect(book.scope).toBeNull();
    expect(book.errors).toContain('View scope: matcher down');
  });
});
