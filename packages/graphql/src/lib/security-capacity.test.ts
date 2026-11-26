import { describe, expect, it } from 'vitest';
import { fundsInTreeOrder, looksLikeId, mapWithLimit, pickSecurity } from './security-capacity';

const sec = (id: string, entityCode: string, entityName: string) => ({ id, entityCode, entityName, domainCode: 'SECURITY' });

describe('pickSecurity', () => {
  const rows = [sec('a', 'ACME-TLB-2', 'Acme Term Loan B 2'), sec('b', 'ACME-TLB', 'Acme Term Loan B'), sec('c', 'XACME', 'Acme Holdings')];

  it('prefers an exact code over a partial one', () => {
    const picked = pickSecurity('acme-tlb', rows);
    expect(picked.found?.id).toBe('b');
    expect(picked.others.map((row) => row.id)).toEqual(['a', 'c']);
  });

  it('matches an exact name', () => {
    expect(pickSecurity('Acme Holdings', rows).found?.id).toBe('c');
  });

  it('finds nothing for an empty query', () => {
    expect(pickSecurity('  ', rows).found).toBeNull();
  });
});

describe('looksLikeId', () => {
  it('knows a uuid', () => {
    expect(looksLikeId('39ccb00f-1fca-4dd5-a594-fe9173aa7577')).toBe(true);
    expect(looksLikeId('ACME-TLB')).toBe(false);
  });
});

describe('fundsInTreeOrder', () => {
  it('puts each sub-fund under its parent', () => {
    const funds = [
      { id: 'c2', entityCode: 'C2', entityName: 'Beta child', parentFundId: 'p' },
      { id: 'z', entityCode: 'Z', entityName: 'Zed', parentFundId: null },
      { id: 'p', entityCode: 'P', entityName: 'Alpha', parentFundId: null },
      { id: 'c1', entityCode: 'C1', entityName: 'Alpha child', parentFundId: 'p' },
      { id: 'o', entityCode: 'O', entityName: 'Orphan', parentFundId: 'missing' },
    ];
    expect(fundsInTreeOrder(funds).map((fund) => fund.id)).toEqual(['p', 'c1', 'c2', 'o', 'z']);
  });

  it('keeps funds caught in a cycle', () => {
    const funds = [
      { id: 'a', entityCode: 'A', entityName: 'A', parentFundId: 'b' },
      { id: 'b', entityCode: 'B', entityName: 'B', parentFundId: 'a' },
    ];
    expect(fundsInTreeOrder(funds)).toHaveLength(2);
  });
});

describe('mapWithLimit', () => {
  it('keeps order and never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapWithLimit([5, 1, 3, 2, 4], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, n));
      running -= 1;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBe(2);
  });
});
