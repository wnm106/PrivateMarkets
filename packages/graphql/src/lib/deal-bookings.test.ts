import { describe, expect, it } from 'vitest';
import {
  bookedParByFund,
  bookedPositionCode,
  bookedScenario,
  isBookedStage,
  isDealProposalScenario,
  planBookings,
  type ProposalState,
} from './deal-bookings';
import { quoteWithoutBookedPar, withoutBookedPar, type CapacityQuote, type DealCapacityLine } from './compliance-capacity';

const proposal = (over: Partial<ProposalState> = {}): ProposalState => ({
  id: 'p1',
  fundId: 'f1',
  trancheId: 't1',
  securityId: 's1',
  unfunded: false,
  amount: 10_000_000,
  booked: 0,
  bookedSince: null,
  bookedInto: null,
  scenario: 'DEAL-1',
  ...over,
});

describe('deal stages', () => {
  it('books at Closing and Funded only', () => {
    expect(isBookedStage('CLOSING')).toBe(true);
    expect(isBookedStage('closed')).toBe(true);
    expect(isBookedStage('ALLOCATION')).toBe(false);
    expect(isBookedStage('CANCELLED')).toBe(false);
    expect(isBookedStage(null)).toBe(false);
  });

  it('reads a booked proposal as one of the deal\'s own, and no other scenario', () => {
    expect(bookedScenario('DEAL-1')).toBe('DEAL-1#BOOKED');
    expect(isDealProposalScenario('DEAL-1', 'DEAL-1')).toBe(true);
    expect(isDealProposalScenario('DEAL-1#BOOKED', 'DEAL-1')).toBe(true);
    expect(isDealProposalScenario('', 'DEAL-1')).toBe(true);
    expect(isDealProposalScenario('DEAL-1#CAPACITY', 'DEAL-1')).toBe(false);
    expect(isDealProposalScenario('DEAL-2', 'DEAL-1')).toBe(false);
  });

  it('makes one position code per fund and security', () => {
    expect(bookedPositionCode('Fund 1', 'sec/a')).toBe('POS-FUND-1-SEC-A');
  });
});

describe('planBookings', () => {
  it('books the saved amount when the deal is confirmed', () => {
    const plan = planBookings([proposal()], { confirmed: true, dealCode: 'DEAL-1' });
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ proposalId: 'p1', delta: 10_000_000, want: 10_000_000, tag: 'DEAL-1#BOOKED' });
  });

  it('books only the difference when a confirmed allocation is saved again', () => {
    const plan = planBookings([proposal({ amount: 12_000_000, booked: 10_000_000, scenario: 'DEAL-1' })], { confirmed: true, dealCode: 'DEAL-1' });
    expect(plan.steps[0].delta).toBe(2_000_000);
    expect(plan.steps[0].want).toBe(12_000_000);
  });

  it('takes out exactly what was booked when the deal steps back', () => {
    const plan = planBookings([proposal({ amount: 12_000_000, booked: 10_000_000, scenario: 'DEAL-1#BOOKED', bookedInto: 'pos1' })], { confirmed: false, dealCode: 'DEAL-1' });
    expect(plan.steps[0]).toMatchObject({ delta: -10_000_000, want: 0, tag: 'DEAL-1', bookedInto: 'pos1' });
  });

  it('changes nothing when the book already matches, and only retags a re-saved proposal', () => {
    const same = planBookings([proposal({ booked: 10_000_000, scenario: 'DEAL-1#BOOKED' })], { confirmed: true, dealCode: 'DEAL-1' });
    expect(same.steps).toHaveLength(0);
    expect(same.retags).toHaveLength(0);
    // A save writes the deal's own tag back; the booking stands, so the tag is put back.
    const resaved = planBookings([proposal({ booked: 10_000_000, scenario: 'DEAL-1' })], { confirmed: true, dealCode: 'DEAL-1' });
    expect(resaved.steps).toHaveLength(0);
    expect(resaved.retags).toEqual([{ proposalId: 'p1', tag: 'DEAL-1#BOOKED' }]);
  });

  it('runs again without booking twice', () => {
    const first = planBookings([proposal()], { confirmed: true, dealCode: 'DEAL-1' });
    const after = proposal({ booked: first.steps[0].want, scenario: first.steps[0].tag });
    expect(planBookings([after], { confirmed: true, dealCode: 'DEAL-1' }).steps).toHaveLength(0);
  });

  it('skips a proposal with no security, and a negative amount', () => {
    const plan = planBookings([
      proposal({ id: 'nosec', securityId: null }),
      proposal({ id: 'neg', amount: -5 }),
    ], { confirmed: true, dealCode: 'DEAL-1' });
    expect(plan.steps).toHaveLength(0);
    expect(plan.skipped.map((s) => s.proposalId)).toEqual(['nosec', 'neg']);
  });

  it('still takes out a booking whose amount is now negative', () => {
    const plan = planBookings([proposal({ amount: -5, booked: 3_000_000, scenario: 'DEAL-1#BOOKED' })], { confirmed: true, dealCode: 'DEAL-1' });
    expect(plan.steps[0]).toMatchObject({ delta: -3_000_000, want: 0, tag: 'DEAL-1' });
  });
});

describe('bookedParByFund', () => {
  it('counts a sleeve\'s booking for its portfolio too', () => {
    const parents = new Map([['sleeve', 'portfolio'], ['portfolio', 'top']]);
    const out = bookedParByFund([
      { fundId: 'sleeve', securityId: 's1', amount: 4 },
      { fundId: 'portfolio', securityId: 's1', amount: 6 },
      { fundId: 'sleeve', securityId: null, amount: 9 },
      { fundId: 'sleeve', securityId: 's2', amount: 0 },
    ], parents);
    expect(out.get('sleeve|s1')).toBe(4);
    expect(out.get('portfolio|s1')).toBe(10);
    expect(out.get('top|s1')).toBe(10);
    expect(out.has('sleeve|s2')).toBe(false);
  });

  it('stops on a loop in the tree', () => {
    const out = bookedParByFund([{ fundId: 'a', securityId: 's', amount: 1 }], new Map([['a', 'b'], ['b', 'a']]));
    expect(out.get('a|s')).toBe(1);
    expect(out.get('b|s')).toBe(1);
  });
});

const line = (over: Partial<DealCapacityLine> = {}): DealCapacityLine => ({
  fundId: 'f1',
  securityId: 's1',
  ruleCode: 'ISSUER_10',
  ruleName: 'Issuer limit',
  groupValue: 'Issuer A',
  groupLabel: 'Issuer A',
  direction: 'MAX',
  resultUnit: 'PERCENTAGE',
  baseNumerator: 8_000_000,
  baseDenominator: 100_000_000,
  baseValue: 8,
  hardLimit: 10,
  softLimit: null,
  numeratorSlope: 1,
  denominatorSlope: 0,
  impact: 'worsens',
  capacity: 2_000_000,
  rankSensitive: false,
  ...over,
});

describe('withoutBookedPar', () => {
  it('solves the room on the book without the booked par (fixed denominator)', () => {
    const out = withoutBookedPar(line(), 2_000_000);
    expect(out.capacity).toBeCloseTo(4_000_000, 0);
    expect(out.baseNumerator).toBe(6_000_000);
    expect(out.baseValue).toBeCloseTo(6, 6);
  });

  it('solves a ratio whose denominator grows with the par', () => {
    // (8 + x) / (100 + x) = 10% gives 2.22M; without 2M booked, (6 + x) / (98 + x) = 10% gives 4.22M.
    const out = withoutBookedPar(line({ denominatorSlope: 1, capacity: 2_222_222.22 }), 2_000_000);
    expect(out.baseDenominator).toBe(98_000_000);
    expect(out.capacity as number).toBeCloseTo(4_222_222.22, -1);
  });

  it('backs out every booked security the rule counts in the group, not the line\'s own alone', () => {
    // An issuer limit counts the term loan (2M booked) and the revolver (1M booked): without both, 5M of 10M is used.
    const legs = [
      { par: 2_000_000, numeratorSlope: 1, denominatorSlope: 0 },
      { par: 1_000_000, numeratorSlope: 1, denominatorSlope: 0 },
    ];
    const out = withoutBookedPar(line(), legs);
    expect(out.baseNumerator).toBe(5_000_000);
    expect(out.capacity).toBeCloseTo(5_000_000, 0);
    // Walked rooms get back what both add, in this security's units.
    expect(withoutBookedPar(line({ rankSensitive: true }), legs).capacity).toBe(5_000_000);
    // A booked security the rule does not count changes nothing.
    expect(withoutBookedPar(line(), [{ par: 3_000_000, numeratorSlope: 0, denominatorSlope: 0 }]).capacity).toBe(2_000_000);
  });

  it('reads a walked room the booking pushed past the limit from the figures without it', () => {
    // 22.8M booked against a 1.5% limit on a 1.25B fund: the walk stops at 0, but without the booking 18.75M fits.
    const over = line({ rankSensitive: true, capacity: 0, baseNumerator: 22_815_789.48, baseDenominator: 1_250_000_000, baseValue: 1.8252631584, hardLimit: 1.5 });
    const out = withoutBookedPar(over, [
      { par: 15_000_000, numeratorSlope: 1, denominatorSlope: 0 },
      { par: 7_815_789.48, numeratorSlope: 1, denominatorSlope: 0 },
    ]);
    expect(out.capacity).toBeCloseTo(18_750_000, 0);
  });

  it('adds the booked par back where the line cannot be re-solved alone', () => {
    expect(withoutBookedPar(line({ rankSensitive: true }), 2_000_000).capacity).toBe(4_000_000);
    expect(withoutBookedPar(line({ basketed: true, capacity: 500_000 }), 2_000_000).capacity).toBe(2_500_000);
    expect(withoutBookedPar(line({ impact: 'blocks', capacity: 0 }), 2_000_000).capacity).toBe(2_000_000);
  });

  it('leaves a line with no ceiling, or nothing booked, as it is', () => {
    const open = line({ capacity: null });
    expect(withoutBookedPar(open, 2_000_000)).toBe(open);
    const plain = line();
    expect(withoutBookedPar(plain, 0)).toBe(plain);
  });
});

describe('quoteWithoutBookedPar', () => {
  const quote: CapacityQuote = {
    capacityPar: 1_000_000,
    bindingRuleCode: 'A',
    bindingGroup: null,
    lines: [
      { ruleCode: 'A', ruleName: 'A', groupByValue: null, limitDirection: 'MAX', impact: 'worsens', baselineValue: 9, limitValue: 10, nativeHeadroom: 1, capacityPar: 1_000_000, binding: true, baseNumerator: 9_000_000, baseDenominator: 100_000_000, denominatorSlope: 0 },
      { ruleCode: 'B', ruleName: 'B', groupByValue: null, limitDirection: 'MAX', impact: 'worsens', baselineValue: 5, limitValue: 10, nativeHeadroom: 5, capacityPar: 2_500_000, binding: false, baseNumerator: 5_000_000, baseDenominator: 50_000_000, denominatorSlope: 1 },
      { ruleCode: 'C', ruleName: 'C', groupByValue: null, limitDirection: 'MAX', impact: 'neutral', baselineValue: null, limitValue: null, nativeHeadroom: null, capacityPar: null, binding: false },
    ],
  };

  it('adds the traded amount back to each line\'s room and backs it out of the figures', () => {
    const out = quoteWithoutBookedPar(quote, 2_000_000);
    const byRule = new Map(out.lines.map((l) => [l.ruleCode, l]));
    expect(byRule.get('A')!.capacityPar).toBe(3_000_000);
    expect(byRule.get('A')!.baseNumerator).toBe(7_000_000);
    expect(byRule.get('A')!.baseDenominator).toBe(100_000_000);
    expect(byRule.get('B')!.capacityPar).toBe(4_500_000);
    expect(byRule.get('B')!.baseDenominator).toBe(48_000_000);
    expect(byRule.get('C')!.capacityPar).toBeNull();
    expect(out.capacityPar).toBe(3_000_000);
    expect(out.bindingRuleCode).toBe('A');
  });

  it('changes nothing when nothing is traded', () => {
    expect(quoteWithoutBookedPar(quote, 0)).toBe(quote);
    expect(quoteWithoutBookedPar(quote, null)).toBe(quote);
  });
});
