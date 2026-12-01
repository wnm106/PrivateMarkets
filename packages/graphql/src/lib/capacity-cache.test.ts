import { beforeEach, describe, expect, it } from 'vitest';
import { CAPACITY_CACHE_TTL_MS, cachedCapacity, capacityCacheKey, clearCapacityCache, forgetOtherDealsCapacity } from './capacity-cache';

const parts = {
  scope: 'user-1',
  dealId: 'deal-1',
  dealCode: 'DEAL-1',
  asOf: '2026-11-25',
  knowledgeInput: null,
  fundIds: ['b', 'a'],
  legs: [{ securityId: 's2', unfunded: true }, { securityId: 's1', unfunded: false }],
};

describe('capacity cache', () => {
  beforeEach(() => clearCapacityCache());

  it('keys on who asks and what is read, not on the order it is listed in', () => {
    const key = capacityCacheKey(parts);
    expect(capacityCacheKey({ ...parts, fundIds: ['a', 'b'], legs: [...parts.legs].reverse() })).toBe(key);
    expect(capacityCacheKey({ ...parts, scope: 'user-2' })).not.toBe(key);
    expect(capacityCacheKey({ ...parts, knowledgeInput: '2026-11-01' })).not.toBe(key);
    expect(capacityCacheKey({ ...parts, knowledgeInput: '  ' })).toBe(key);
    // Today, or a later day, is read as now, so the page's date and a commit's none share an entry.
    const today = new Date().toISOString().slice(0, 10);
    expect(capacityCacheKey({ ...parts, knowledgeInput: today })).toBe(capacityCacheKey({ ...parts, knowledgeInput: null }));
    expect(capacityCacheKey({ ...parts, knowledgeInput: '2999-01-01' })).toBe(capacityCacheKey({ ...parts, knowledgeInput: null }));
    expect(capacityCacheKey({ ...parts, legs: [{ securityId: 's1', unfunded: true }, parts.legs[0]] })).not.toBe(key);
  });

  it('reads once for callers within the time limit, and again after it', async () => {
    let reads = 0;
    const read = async () => ++reads;
    const [first, second] = await Promise.all([cachedCapacity('k', 'deal-1', read, 0), cachedCapacity('k', 'deal-1', read, 10)]);
    expect([first, second, reads]).toEqual([1, 1, 1]);
    expect(await cachedCapacity('k', 'deal-1', read, CAPACITY_CACHE_TTL_MS + 1)).toBe(2);
  });

  it('does not keep a failed read', async () => {
    await expect(cachedCapacity('k', 'deal-1', async () => { throw new Error('timeout'); }, 0)).rejects.toThrow('timeout');
    expect(await cachedCapacity('k', 'deal-1', async () => 'ok', 1)).toBe('ok');
  });

  it('keeps a committed deal and forgets every other deal, for every user', async () => {
    let reads = 0;
    const read = async () => ++reads;
    await cachedCapacity('user-1|deal-1', 'deal-1', read, 0);
    await cachedCapacity('user-2|deal-2', 'deal-2', read, 0);
    await cachedCapacity('user-1|deal-2', 'deal-2', read, 0);
    forgetOtherDealsCapacity('deal-1');
    expect(await cachedCapacity('user-1|deal-1', 'deal-1', read, 1)).toBe(1);
    expect(await cachedCapacity('user-2|deal-2', 'deal-2', read, 1)).toBe(4);
    expect(await cachedCapacity('user-1|deal-2', 'deal-2', read, 1)).toBe(5);
  });
});
