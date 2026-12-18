import { describe, expect, it } from 'vitest';
import { inGroup, inIndustry, inRating, positionsIn } from './hypo-drill';
import type { Vehicle } from './data';
import type { Hypo, HypoLeg } from './hypo';

const h = (securityId: string, name: string, par: number, industry: string | null, ratingMoodys: string | null) => ({ positionId: `p-${securityId}`, securityId, name, issuer: `${name} Co`, par, industry, ratingMoodys, obligorGroup: null });
const v = { holdings: [h('a', 'Alpha TLB', 10e6, 'Retail', 'B2'), h('b', 'Beta TLB', 5e6, 'Retail', 'B3'), h('c', 'Gamma TLB', 4e6, null, null)] } as unknown as Vehicle;
const leg = (securityId: string, name: string, par: number, industry: string | null, rating: string | null) => ({ securityId, name, issuer: `${name} Co`, par, industry, ratingMoodys: rating, scored: true } as unknown as HypoLeg);
const hypo = (legs: HypoLeg[]) => ({ legs } as unknown as Hypo);

describe('positionsIn', () => {
  it('lists the holdings in an industry, largest first', () => {
    expect(positionsIn(v, null, inIndustry('Retail')).map((r) => [r.name, r.before, r.after])).toEqual([['Alpha TLB', 10e6, 10e6], ['Beta TLB', 5e6, 5e6]]);
  });
  it('puts a trade in a held security on its own row, and a new one in the bucket it lands in', () => {
    const rows = positionsIn(v, hypo([leg('a', 'Alpha TLB', 3e6, 'Retail', 'B2'), leg('n', 'New TLB', 2e6, 'Retail', 'B1')]), inIndustry('Retail'));
    expect(rows.find((r) => r.key === 'a')).toMatchObject({ before: 10e6, trade: 3e6, after: 13e6 });
    expect(rows.find((r) => r.key === 'n')).toMatchObject({ before: 0, trade: 2e6, after: 2e6, held: false });
  });
  it('does not take a sale below zero, and leaves out a trade in another bucket', () => {
    const rows = positionsIn(v, hypo([leg('b', 'Beta TLB', -9e6, 'Retail', 'B3'), leg('z', 'Zed TLB', 1e6, 'Energy', 'B1')]), inIndustry('Retail'));
    expect(rows.find((r) => r.key === 'b')?.after).toBe(0);
    expect(rows.some((r) => r.key === 'z')).toBe(false);
  });
  it('reads the no-industry and unrated buckets by their labels', () => {
    expect(positionsIn(v, null, inIndustry('No Moody’s industry')).map((r) => r.name)).toEqual(['Gamma TLB']);
    expect(positionsIn(v, null, inRating('Unrated')).map((r) => r.name)).toEqual(['Gamma TLB']);
    expect(positionsIn(v, null, inRating('B2')).map((r) => r.name)).toEqual(['Alpha TLB']);
  });
  it('reads a test group as an industry or an issuer', () => {
    expect(positionsIn(v, null, inGroup('Retail'))).toHaveLength(2);
    expect(positionsIn(v, null, inGroup('Gamma TLB Co'))).toHaveLength(1);
  });
});
