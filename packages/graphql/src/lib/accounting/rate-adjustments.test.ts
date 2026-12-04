import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { interestTrueUps } from './true-up';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const loan = {
  CONTRACT_RATE_TYPE: 'FLOATING', CONTRACT_BASE_RATE: 'TERM_SOFR_3M', CONTRACT_SPREAD_BPS: '500', CONTRACT_BASE_RATE_FIXING: '4',
  CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY',
};
const termsWith = (adjustments: Array<Record<string, string>>) => positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, maturity: '2027-12-31',
  contracts: [{ id: 'C1', name: 'Loan', attributes: loan }, ...adjustments.map((attributes, index) => ({ id: `A${index + 1}`, name: `Adjustment ${index + 1}`, attributes: { CONTRACT_KIND: 'ADJUSTMENT', ...attributes } }))],
});
const market = { curves: [], flat: null };
const buy: AccountingEvent = {
  id: 'cf:buy', typeCode: 'BUY', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-01-01', settleDate: '2026-01-01',
  amount: 1_000_000, face: 1_000_000, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
};
const run = (terms: ReturnType<typeof termsWith>, events: AccountingEvent[] = [buy], through = '2026-06-30') => computeLedger({
  basis: gaap, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
  accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
  accrual: { from: '2026-01-01', through, terms: new Map([['P1', terms]]), market },
});
const total = (result: ReturnType<typeof run>, pick: 'cash' | 'pik', from = '', to = '9999') => result.segments
  .filter((segment) => segment.startsOn >= from && segment.startsOn < to).reduce((sum, segment) => sum + segment[pick], 0);

describe('a covenant step-up in the middle of an interest period', () => {
  const plain = termsWith([]);
  const stepped = termsWith([{ CONTRACT_EFFECTIVE_DATE: '2026-02-15', CONTRACT_END_DATE: '2026-05-01', CONTRACT_SPREAD_BPS: '200', CONTRACT_ADJUSTMENT_REASON: 'COVENANT' }]);

  it('keeps the interest periods, the fixing and the pay dates', () => {
    expect(stepped.periods).toEqual(plain.periods);
    expect(stepped.adjustments).toHaveLength(1);
  });

  it('adds the step-up for its days only, on the period\'s own rate', () => {
    const base = run(plain);
    const result = run(stepped);
    // 2026-02-15 up to 2026-05-01: 75 days at 2% on 1,000,000, Actual/360.
    expect(total(result, 'cash') - total(base, 'cash')).toBeCloseTo((1_000_000 * 0.02 * 75) / 360, 1);
    const firstQuarter = result.segments.filter((segment) => segment.startsOn < '2026-03-31');
    expect(new Set(firstQuarter.map((segment) => segment.allInRate))).toEqual(new Set([0.09]));
    const marked = firstQuarter.filter((segment) => segment.adjustment);
    expect(marked[0].startsOn).toBe('2026-02-15');
    expect(marked[0].adjustment?.label).toContain('+2% from 2026-02-15');
    expect(firstQuarter.every((segment) => segment.payDate === firstQuarter[0].payDate)).toBe(true);
  });

  it('a step-up paid in kind goes into principal at the period end with the rest of the PIK', () => {
    const pik = termsWith([{ CONTRACT_EFFECTIVE_DATE: '2026-02-15', CONTRACT_SPREAD_BPS: '200', CONTRACT_PIK_ELECTION: 'FULL', CONTRACT_ADJUSTMENT_REASON: 'DEFAULT' }]);
    const result = run(pik);
    const capitalized = result.faceMoves.filter((move) => move.cause === 'PIK');
    expect(capitalized[0].date).toBe('2026-03-31');
    expect(capitalized[0].face).toBeCloseTo(total(result, 'pik', '', '2026-03-31'), 2);
    expect(capitalized[0].face).toBeCloseTo((1_000_000 * 0.02 * 44) / 360, 1);
  });
});

describe('default interest on overdue amounts', () => {
  const terms = termsWith([{ CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_SPREAD_BPS: '200', CONTRACT_ADJUSTMENT_APPLIES_TO: 'OVERDUE', CONTRACT_ADJUSTMENT_REASON: 'DEFAULT' }]);

  it('accrues on interest unpaid after its pay date until it is received', () => {
    const due = run(termsWith([]), [buy], '2026-03-30').segments.reduce((sum, segment) => sum + segment.cash, 0);
    const payDate = terms.periods!.find((period) => period.end >= '2026-03-31')!.payDate;
    const paid: AccountingEvent = { id: 'cf:int', typeCode: 'INTEREST', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-04-20', settleDate: '2026-04-20', amount: due, face: null, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } };
    const result = run(terms, [buy, paid], '2026-05-31');
    const overdue = result.segments.filter((segment) => segment.adjustment?.appliesTo === 'OVERDUE');
    const days = Math.round((Date.parse('2026-04-20') - Date.parse(payDate)) / 86400000) - 1;
    expect(overdue.reduce((sum, segment) => sum + segment.days, 0)).toBe(days);
    expect(overdue[0].face).toBeCloseTo(due, 2);
    expect(overdue.reduce((sum, segment) => sum + segment.cash, 0)).toBeCloseTo((due * 0.02 * days) / 360, 2);
  });

  it('accrues nothing when interest is paid on its pay date', () => {
    const due = run(termsWith([]), [buy], '2026-03-30').segments.reduce((sum, segment) => sum + segment.cash, 0);
    const payDate = terms.periods!.find((period) => period.end >= '2026-03-31')!.payDate;
    const paid: AccountingEvent = { id: 'cf:int', typeCode: 'INTEREST', bookId: 'B1', positionId: 'P1', effectiveDate: payDate, settleDate: payDate, amount: due, face: null, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } };
    const result = run(terms, [buy, paid], '2026-05-31');
    expect(result.segments.filter((segment) => segment.adjustment?.appliesTo === 'OVERDUE')).toEqual([]);
  });
});

describe('a principal payment dated back into a period already paid', () => {
  it('leaves interest received above what now accrued: owed back on the true-up', () => {
    const terms = termsWith([]);
    const payDate = terms.periods!.find((period) => period.end >= '2026-03-31')!.payDate;
    const paidOnFull = run(terms, [buy], '2026-03-30').segments.reduce((sum, segment) => sum + segment.cash, 0);
    const interest: AccountingEvent = { id: 'cf:int', typeCode: 'INTEREST', bookId: 'B1', positionId: 'P1', effectiveDate: payDate, settleDate: payDate, amount: paidOnFull, face: null, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } };
    const paydown: AccountingEvent = { id: 'cf:pd', typeCode: 'PAYDOWN', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-02-15', settleDate: '2026-02-15', amount: 500_000, face: 500_000, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } };
    const result = run(terms, [buy, interest, paydown], '2026-05-31');
    const first = result.trueUps.find((item) => item.paymentEnd === '2026-03-31')!;
    expect(first.status).toBe('OWED_BACK');
    expect(first.received).toBeCloseTo(paidOnFull, 2);
    // 500,000 repaid on 2026-02-15 no longer earns 9% for the 44 days to 2026-03-31.
    expect(first.difference).toBeCloseTo((500_000 * 0.09 * 44) / 360, 0);
    const second = result.trueUps.find((item) => item.paymentEnd > '2026-03-31')!;
    expect(second.status).toBe('NOT_DUE');
  });
});

describe('matching receipts to payments', () => {
  const segment = (positionId: string, startsOn: string, endsOn: string, cash: number, allInRate: number | null = 0.1) => ({
    lotId: 'L1', positionId, startsOn, endsOn, days: 90, face: 1000000, kind: 'FIXED' as const, index: null, indexRate: null, indexFrom: null,
    spread: null, floor: null, allInRate, pikRate: 0, dayCount: 'ACT_360', yearFraction: 0.25, cash, pik: 0, termsFrom: null, contractId: null,
    termLabel: 'Contract', note: null, payDate: endsOn, paymentEnd: endsOn,
  });

  it('pays earlier payments still short before anything is owed back', () => {
    const list = interestTrueUps({
      segments: [segment('P', '2026-01-01', '2026-04-01', 25000), segment('P', '2026-04-01', '2026-07-01', 25000), segment('P', '2026-07-01', '2026-10-01', 25000)],
      receipts: [{ positionId: 'P', date: '2026-10-01', amount: 60000 }],
      from: '2026-01-01', through: '2026-11-30',
    });
    expect(list.map((item) => [item.received, item.status])).toEqual([[25000, 'SETTLED'], [10000, 'SHORT'], [25000, 'SETTLED']]);
    expect(list[2].note).toContain('paid the payment due 2026-04-01');
  });

  it('sets nothing against a payment with no rate on file', () => {
    const [item] = interestTrueUps({
      segments: [segment('P', '2026-01-01', '2026-04-01', 0, null)],
      receipts: [{ positionId: 'P', date: '2026-04-01', amount: 30000 }],
      from: '2026-01-01', through: '2026-11-30',
    });
    expect(item.status).toBe('NO_RATE');
    expect(item.received).toBe(30000);
  });
});
