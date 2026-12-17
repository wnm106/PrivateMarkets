import { describe, expect, it } from 'vitest';
import { cleanTrades, nextName } from './clo-hypo-saved';

describe('cleanTrades', () => {
  it('keeps what a trade is made of and nothing else', () => {
    const out = cleanTrades([{ key: 'a', query: ' Alpha ', securityId: '11111111-1111-1111-1111-111111111111', par: 5e6, max: false, price: 99.5, from: 'idea', extra: 'x', result: { big: true } }]);
    expect(out).toEqual([{ key: 'a', query: 'Alpha', securityId: '11111111-1111-1111-1111-111111111111', par: 5e6, max: false, price: 99.5, from: 'idea' }]);
  });
  it('drops a trade with no name, no size, or a size of zero', () => {
    expect(cleanTrades([{ key: 'a', query: '', par: 1e6 }, { key: 'b', query: 'B' }, { key: 'c', query: 'C', par: 0 }, null, 5])).toEqual([]);
  });
  it('lets a max buy carry no par, and ignores a par given with it', () => {
    expect(cleanTrades([{ key: 'a', query: 'A', max: true, par: 3e6 }])[0]).toMatchObject({ max: true, par: null });
  });
  it('refuses a bad security id and a bad price', () => {
    expect(cleanTrades([{ key: 'a', query: 'A', par: 1e6, securityId: 'x; drop table', price: -4 }])[0]).toMatchObject({ securityId: null, price: null });
  });
  it('keeps at most 100 trades and tolerates a non-array', () => {
    expect(cleanTrades(Array.from({ length: 150 }, (_, i) => ({ key: `k${i}`, query: `Q${i}`, par: 1e6 })))).toHaveLength(100);
    expect(cleanTrades('nope')).toEqual([]);
  });
});

describe('nextName', () => {
  it('is Hypo 1 for a CLO with none, then the first free number', () => {
    expect(nextName([])).toBe('Hypo 1');
    expect(nextName(['Hypo 1', 'hypo 2', 'Base case'])).toBe('Hypo 3');
    expect(nextName(['Hypo 2'])).toBe('Hypo 1');
  });
});
