import { describe, expect, it } from 'vitest';
import { matchRank, maxBuyPar, nameTokens, splitChange } from './clo-hypo';

describe('nameTokens', () => {
  it('splits a name typed without spaces', () => {
    expect(nameTokens('@BrightwaterTLB')).toEqual(['brightwater', 'tlb']);
    expect(nameTokens('Cedar healthTLA')).toEqual(['cedar', 'health', 'tla']);
    expect(nameTokens('Acme2L')).toEqual(['acme', '2', 'l']);
  });
});

describe('matchRank', () => {
  it('fits a name whose words appear in order', () => {
    expect(matchRank('BrightwaterTLB', 'Brightwater Industries TLB')).not.toBeNull();
    expect(matchRank('Cedar healthTLA', 'Cedar Health Partners Term Loan A TLA')).not.toBeNull();
  });
  it('reads TLB as Term Loan B, and still not as another tranche', () => {
    expect(matchRank('juniper vale TLB', 'Juniper Vale Holdings Term Loan B')).not.toBeNull();
    expect(matchRank('Juniper Vale Holdings TLB', 'Juniper Vale Holdings Term Loan B')).not.toBeNull();
    expect(matchRank('juniper vale TLA', 'Juniper Vale Holdings Term Loan B')).toBeNull();
    expect(matchRank('juniper vale TL', 'Juniper Vale Holdings Term Loan B')).not.toBeNull();
  });
  it('does not fit words out of order or missing', () => {
    expect(matchRank('TLBBrightwater', 'Brightwater Industries TLB')).toBeNull();
    expect(matchRank('BrightwaterTLA', 'Brightwater Industries TLB')).toBeNull();
  });
  it('ranks an exact name first and a tighter fit above a loose one', () => {
    expect(matchRank('Brightwater TLB', 'Brightwater TLB')).toBe(0);
    expect(matchRank('BrightwaterTLB', 'Brightwater TLB')!).toBeLessThan(matchRank('BrightwaterTLB', 'Brightwater Holdings Group TLB')!);
  });
  it('reads one lower-case run against the name with its spaces taken out', () => {
    expect(matchRank('brightwatertlb', 'Brightwater TLB')).not.toBeNull();
  });
});

describe('maxBuyPar', () => {
  it('rounds the capacity down to the step', () => expect(maxBuyPar(4_237_500, null)).toBe(4_230_000));
  it('is capped at the size on offer', () => expect(maxBuyPar(9_000_000, 2_000_000)).toBe(2_000_000));
  it('is zero when a test blocks the buy', () => expect(maxBuyPar(0, null)).toBe(0));
  it('is null when nothing caps it and nothing is on offer', () => expect(maxBuyPar(null, null)).toBeNull());
  it('falls back to the size on offer when no test caps it', () => expect(maxBuyPar(null, 3_000_000)).toBe(3_000_000));
});

describe('splitChange', () => {
  it('moves shares by the signed par of each leg, biggest movers first', () => {
    const before = [{ key: 'a', label: 'Banking', par: 60 }, { key: 'b', label: 'Retail', par: 40 }];
    const rows = splitChange(before, [{ key: 'b', label: 'Retail', par: 20 }, { key: 'c', label: 'Energy', par: 20 }]);
    expect(rows[0].label).toBe('Banking');
    const retail = rows.find((r) => r.label === 'Retail')!;
    expect(retail.afterPar).toBe(60);
    expect(retail.afterPct).toBeCloseTo(42.857, 2);
    expect(rows.find((r) => r.label === 'Energy')!.afterPct).toBeCloseTo(14.286, 2);
  });
  it('lets a sale take a bucket to nothing, not below', () => {
    const rows = splitChange([{ key: 'a', label: 'Banking', par: 10 }], [{ key: 'a', label: 'Banking', par: -10 }]);
    expect(rows[0].afterPar).toBe(0);
  });
});
