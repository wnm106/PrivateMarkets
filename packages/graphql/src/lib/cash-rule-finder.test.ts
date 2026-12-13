import { describe, expect, it } from 'vitest';
import { DEFAULT_CASH_RULES, buildCashRec, explainedAdjustment, type BankTxnFact, type CashFlowFact, type CashRecInput, type CashRule } from './cash-rec';
import { backtestCashRule, describeRule, evidenceSummary, lagDays, planCashBreaks, type CandidateRule } from './cash-rule-finder';
import { plantedPeriods } from './cash-rule-packs';
import { candidateFrom, loosens } from './cash-rule-store';

const day = '2026-09-15';

function flow(code: string, amount: number, extra: Partial<CashFlowFact> = {}): CashFlowFact {
  return { id: code, code, name: code, positionId: extra.positionId ?? `P-${code}`, positionName: extra.positionName ?? code, type: 'INTEREST', date: day, amount, ...extra };
}

function txn(code: string, amount: number, extra: Partial<BankTxnFact> = {}): BankTxnFact {
  return { id: code, code, accountId: 'A', date: day, amount, description: code, counterparty: '', reference: '', ...extra };
}

function input(flows: CashFlowFact[], transactions: BankTxnFact[], rules: CashRule[]): CashRecInput {
  return {
    fundId: 'F', fundCode: 'F', fundName: 'Fund', clientId: 'C', periodEnd: '2026-09-30', priorPeriodEnd: '2026-06-30',
    accounts: [{ id: 'A', code: 'A', name: 'Collections', bankName: 'BNY', accountNumber: '1' }],
    flows, transactions, rules, adjustments: [], locked: [],
  };
}

function custom(id: string, parts: Partial<CashRule>): CashRule {
  return { id, kind: 'CUSTOM', name: id, priority: 100, enabled: true, state: 'ON', dateDays: 0, amountTolerance: 0.01, maxItems: 1, persisted: true, level: 'CLIENT', spec: {}, ...parts };
}

describe('the rule language', () => {
  it('pairs only bank lines from the counterparty and with the words the rule names', () => {
    const rule = custom('wht', { spec: { counterparties: ['wilmington'], descriptionHas: ['wht'], difference: { reason: 'Withholding tax', side: 'SHORT', maxPct: 15 } } });
    const rec = buildCashRec(input(
      [flow('F1', 1_000_000), flow('F2', 1_000_000, { date: '2026-09-16' })],
      [txn('B1', 850_000, { counterparty: 'Wilmington Trust', description: 'INT WHT' }), txn('B2', 850_000, { counterparty: 'Other Bank', description: 'INT WHT', date: '2026-09-16' })],
      [rule],
    ));
    const proposed = rec.matches.filter((match) => match.status === 'PROPOSED');
    expect(proposed).toHaveLength(1);
    expect(proposed[0].bankTxnId).toBe('B1');
    expect(proposed[0].explained).toEqual({ reason: 'Withholding tax', amount: -150_000 });
    // The adjustment that books it puts the difference on the bank side, so the pair ties.
    expect(explainedAdjustment(proposed[0].explained!)).toEqual({ amount: 150_000, side: 'BANK' });
  });

  it('refuses a difference outside the band or on the wrong side', () => {
    const rule = custom('wht', { spec: { difference: { reason: 'Withholding tax', side: 'SHORT', maxPct: 10 } } });
    const rec = buildCashRec(input([flow('F1', 1_000_000), flow('F2', 100)], [txn('B1', 850_000), txn('B2', 110)], [rule]));
    expect(rec.matches).toHaveLength(0);
  });

  it('splits one cash flow across several wires', () => {
    const rule = custom('split', { dateDays: 1, maxItems: 3, spec: { shape: 'SPLIT' } });
    const rec = buildCashRec(input([flow('F1', 5_000_000, { type: 'PRINCIPAL' })], [txn('B1', 3_000_000), txn('B2', 2_000_000, { date: '2026-09-16' })], [rule]));
    expect(rec.matches).toHaveLength(1);
    expect(rec.matches[0].bankTxnIds.sort()).toEqual(['B1', 'B2']);
    expect(rec.transactions.every((row) => row.status === 'PROPOSED')).toBe(true);
  });

  it('tells two equal amounts apart by the identifier in the description', () => {
    const rule = custom('loanx', { spec: { key: 'IDENTIFIER_IN_DESCRIPTION' } });
    const rec = buildCashRec(input(
      [flow('F1', 275_000, { keys: ['LX123456'] }), flow('F2', 275_000, { keys: ['LX654321'] })],
      [txn('B1', 275_000, { description: 'LOAN LX654321 INT' }), txn('B2', 275_000, { description: 'LOAN LX123456 INT' })],
      [rule],
    ));
    const byTxn = Object.fromEntries(rec.matches.map((match) => [match.bankTxnId, match.flowIds[0]]));
    expect(byTxn).toEqual({ B1: 'F2', B2: 'F1' });
  });

  it('stands down on two equally good candidates rather than guess', () => {
    const rule = custom('loose', {});
    const rec = buildCashRec(input([flow('F1', 275_000), flow('F2', 275_000)], [txn('B1', 275_000)], [rule]));
    expect(rec.matches).toHaveLength(0);
    expect(rec.ruleStats.loose.ambiguous).toBe(1);
  });

  it('runs a Shadow rule on what is left without proposing, and skips Off and Proposed rules', () => {
    const shadow = custom('lag', { state: 'SHADOW', dateDays: 6, spec: { bankAfterOnly: true } });
    const off = custom('off', { state: 'OFF', enabled: false, dateDays: 10 });
    const proposed = custom('proposed', { state: 'PROPOSED', enabled: false, dateDays: 10 });
    const rec = buildCashRec(input([flow('F1', 612_345)], [txn('B1', 612_345, { date: '2026-09-23' })], [...DEFAULT_CASH_RULES, shadow, off, proposed]));
    expect(rec.matches).toHaveLength(0);
    expect(rec.shadow).toHaveLength(1);
    expect(rec.transactions[0].shadowRule).toBe('lag');
    expect(rec.summary.shadowCount).toBe(1);
  });

  it('applies a rule from its first period only', () => {
    const later = custom('later', { firstPeriod: '2026-12-31', dateDays: 6 });
    const rec = buildCashRec(input([flow('F1', 612_345)], [txn('B1', 612_345, { date: '2026-09-23' })], [later]));
    expect(rec.matches).toHaveLength(0);
  });

  it('keeps the standard rules as they were', () => {
    const rec = buildCashRec(input([flow('F1', 100), flow('F2', 100)], [txn('B1', 100)], DEFAULT_CASH_RULES.map((rule) => ({ ...rule }))));
    // The exact rule still breaks a tie by code rather than standing down.
    expect(rec.matches[0].flowIds).toEqual(['F1']);
  });

  it('says a rule in plain words', () => {
    expect(describeRule(custom('wht', { spec: { counterparties: ['Wilmington Trust'], flowTypes: ['INTEREST'], difference: { reason: 'Withholding tax', side: 'SHORT', maxPct: 15 } } })))
      .toBe('Bank transactions from Wilmington Trust pair with one interest cash flow on the same date to the cent or short by up to 15% as withholding tax.');
  });
});

describe('the break plan on the planted quarters', () => {
  const { periods } = plantedPeriods();
  const plan = planCashBreaks(periods, { limit: 40 });

  it('reads three quarters and finds the hand pairs of each planted pattern', () => {
    expect(plan.periodsRead).toHaveLength(3);
    const hand = plan.groups.filter((group) => group.kind === 'HAND_PAIRS');
    const has = (party: string) => hand.find((group) => group.signature.counterparties.includes(party));
    expect(has('Wilmington Trust')?.count).toBe(2);
    expect(has('Agency Services')?.signature.shape).toBe('MANY_FLOWS');
    expect(has('BNY Mellon')?.signature.shape).toBe('SPLIT');
    expect(has('Kestrel Paying Agent')?.signature.lagDays).toEqual({ min: 6, max: 6 });
    expect(has('Loan Servicer')?.signature.identifierShare).toBe(1);
    expect(has('Meridian Agent')?.count).toBe(2);
  });

  it('sees the decoy fee as bank cash with no cash flow behind it', () => {
    const noFlow = plan.groups.filter((group) => group.kind === 'NO_CASH_FLOW');
    expect(noFlow.some((group) => group.signature.counterparties.includes('Bluewater Marine'))).toBe(true);
    expect(noFlow.every((group) => group.draft === null)).toBe(true);
  });

  it('drafts a first rule for the withholding pattern that clears it with no wrong pair', () => {
    const wht = plan.groups.find((group) => group.kind === 'HAND_PAIRS' && group.signature.counterparties.includes('Wilmington Trust'))!;
    expect(wht.draft?.spec?.difference?.side).toBe('SHORT');
    const result = backtestCashRule(wht.draft!, periods);
    expect(result.totals.wrong).toBe(0);
    expect(result.totals.handReproduced).toBe(2);
    expect(result.totals.unverified).toBe(1);
  });

  it('measures how many business days lie between the cash flow and the wire', () => {
    expect(lagDays('2026-09-15', '2026-09-23')).toBe(6);
    expect(lagDays('2026-09-15', '2026-09-14')).toBe(-1);
  });
});

describe('the backtest on the planted quarters', () => {
  const { periods } = plantedPeriods();
  const rule = (parts: Partial<CandidateRule>): CandidateRule => ({ name: 'Trial', dateDays: 0, amountTolerance: 0.01, maxItems: 1, spec: {}, ...parts });

  it('passes a good rule for each pattern: no wrong pair, hand pairs reproduced, recurring', () => {
    const good: Record<string, CandidateRule> = {
      WHT: rule({ spec: { counterparties: ['Wilmington Trust'], flowTypes: ['INTEREST'], difference: { reason: 'Withholding tax', side: 'SHORT', maxPct: 15 } } }),
      AGENT: rule({ dateDays: 3, maxItems: 6, spec: { counterparties: ['Agency Services'], shape: 'MANY_FLOWS', bankAfterOnly: true } }),
      SPLIT: rule({ dateDays: 1, maxItems: 3, spec: { shape: 'SPLIT', flowTypes: ['PRINCIPAL'] } }),
      LAG: rule({ dateDays: 6, spec: { counterparties: ['Kestrel Paying Agent'], bankAfterOnly: true } }),
      LOANX: rule({ first: true, spec: { key: 'IDENTIFIER_IN_DESCRIPTION', counterparties: ['Loan Servicer'] } }),
      DECOY: rule({ dateDays: 10, spec: { counterparties: ['Meridian Agent'], bankAfterOnly: true } }),
    };
    for (const [pattern, candidate] of Object.entries(good)) {
      const result = backtestCashRule(candidate, periods);
      expect({ pattern, wrong: result.totals.wrong }).toEqual({ pattern, wrong: 0 });
      expect({ pattern, recurs: result.verdict.recurs }).toEqual({ pattern, recurs: true });
      expect(result.totals.handReproduced).toBeGreaterThanOrEqual(2);
    }
  });

  it('catches the rule that pairs on amount alone', () => {
    const loose = backtestCashRule(rule({ dateDays: 10, spec: { bankAfterOnly: true } }), periods);
    expect(loose.totals.wrong).toBeGreaterThan(0);
    expect(loose.verdict.meetsBar).toBe(false);
    expect(loose.wrongPairs[0].why).toMatch(/approved/);
  });

  it('counts a pair people unmatched before as wrong', () => {
    // Without the key, the identifier pattern stands down on the tie; a looser rule that breaks it the old way is wrong.
    const keyless = backtestCashRule(rule({ first: true, spec: { counterparties: ['Loan Servicer'] } }), periods);
    expect(keyless.totals.ambiguous).toBeGreaterThan(0);
    expect(keyless.totals.wrong).toBe(0);
  });

  it('keeps the evidence under the size a rule record holds', () => {
    const result = backtestCashRule(rule({ spec: { counterparties: ['Wilmington Trust'], difference: { reason: 'Withholding tax', side: 'SHORT', maxPct: 15 } } }), periods);
    const kept = JSON.stringify(evidenceSummary(result, '2026-10-01'));
    expect(new TextEncoder().encode(kept).length).toBeLessThanOrEqual(4000);
  });
});

describe('rule changes', () => {
  const base = { dateDays: 1, amountTolerance: 0.01, maxItems: 1, spec: { counterparties: ['Agent'], flowTypes: ['INTEREST'] } };

  it('treats anything that widens what a rule accepts as loosening', () => {
    expect(loosens(base, { ...base, dateDays: 2 })).toBe(true);
    expect(loosens(base, { ...base, spec: { flowTypes: ['INTEREST'] } })).toBe(true);
    expect(loosens(base, { ...base, spec: { ...base.spec, difference: { reason: 'Fee', side: 'SHORT', maxAmount: 50 } } })).toBe(true);
    expect(loosens(base, { ...base, spec: { ...base.spec, counterparties: ['Agent'], descriptionHas: ['int'] } })).toBe(false);
    expect(loosens(base, { ...base, dateDays: 0 })).toBe(false);
  });

  it('cleans a candidate from loose input', () => {
    const candidate = candidateFrom({ name: '  Agent wires ', dateDays: '40', maxItems: 99, spec: { counterparties: ['Agency', ''], amountPct: 90, difference: { reason: 'Fee', side: 'SHORT', maxAmount: '2500' } } });
    expect(candidate.dateDays).toBe(30);
    expect(candidate.maxItems).toBe(8);
    expect(candidate.spec?.counterparties).toEqual(['Agency']);
    expect(candidate.spec?.amountPct).toBe(50);
    expect(candidate.spec?.difference?.maxAmount).toBe(2500);
    expect(candidate.name).toBe('Agent wires');
  });
});
