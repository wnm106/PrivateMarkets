import { describe, expect, it } from 'vitest';
import { onNonAccrual, positionAccrualTerms, type NonAccrualPeriod } from './accruals';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cashBasis = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const loan = {
  CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY',
};
const termsOn = (periods: NonAccrualPeriod[] = []) => positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, nonAccrualPeriods: periods, maturity: '2028-12-31',
  contracts: [{ id: 'C1', name: 'Loan', attributes: loan }],
});
const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
});
const buy = event('cf:buy', 'BUY', '2026-01-01', 970_000, 1_000_000);
const run = (terms: ReturnType<typeof termsOn>, events: AccountingEvent[], through = '2026-09-30', basis = gaap) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
  accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
  accrual: { from: '2026-01-01', through, terms: new Map([['P1', terms]]), market: { curves: [], flat: null } },
});
const balance = (result: ReturnType<typeof run>, role: string, through = '9999-12-31') => money(result.entries
  .filter((entry) => entry.accountingDate <= through)
  .flatMap((entry) => entry.lines).filter((line) => line.role === role).reduce((sum, line) => sum + line.amount, 0));
const accruedTo = (result: ReturnType<typeof run>, before: string) => money(result.segments.filter((segment) => segment.startsOn < before).reduce((sum, segment) => sum + segment.cash, 0));

describe('interest that comes in short', () => {
  const terms = termsOn();
  const q1 = run(terms, [buy], '2026-03-30');
  const due = accruedTo(q1, '2026-03-31');
  const payDate = terms.periods!.find((period) => period.end >= '2026-03-31')!.payDate!;

  it('leaves the shortfall in the receivable, Short on the payment', () => {
    const result = run(terms, [buy, event('cf:int', 'INTEREST', payDate, money(due - 5_000))], '2026-04-15');
    const payment = result.trueUps.find((row) => row.payDate === payDate)!;
    expect(payment.status).toBe('SHORT');
    expect(payment.difference).toBeCloseTo(-5_000, 2);
  });

  it('a write-off settles it: out of income and the receivable, Written off on the payment', () => {
    const result = run(terms, [buy, event('cf:int', 'INTEREST', payDate, money(due - 5_000)), event('cf:wo', 'INTEREST_WRITE_OFF', '2026-04-10', 5_000)], '2026-04-15');
    const payment = result.trueUps.find((row) => row.payDate === payDate)!;
    expect(payment.status).toBe('WRITTEN_OFF');
    expect(payment.writtenOff).toBeCloseTo(5_000, 2);
    expect(payment.difference).toBeCloseTo(0, 2);
    const entry = result.entries.find((row) => row.eventId === 'cf:wo')!;
    expect(entry.lines.map((line) => [line.role, line.amount])).toEqual([['INTEREST_INCOME', 5_000], ['INTEREST_RECEIVABLE', -5_000]]);
    // What is left in the receivable is the new period's accrual only.
    expect(balance(result, 'INTEREST_RECEIVABLE')).toBeCloseTo(accruedTo(result, '2026-04-16') - due, 2);
  });

  it('a reserve holds it against the receivable out of income, and a release puts it back', () => {
    const reserved = run(terms, [buy, event('cf:int', 'INTEREST', payDate, money(due - 5_000)), event('cf:rs', 'INTEREST_RESERVE', '2026-04-10', 5_000)], '2026-04-15');
    expect(balance(reserved, 'INTEREST_RESERVE')).toBeCloseTo(-5_000, 2);
    expect(reserved.trueUps.find((row) => row.payDate === payDate)!.status).toBe('SHORT');
    const released = run(terms, [buy, event('cf:int', 'INTEREST', payDate, money(due - 5_000)), event('cf:rs', 'INTEREST_RESERVE', '2026-04-10', 5_000), event('cf:rl', 'INTEREST_RESERVE_RELEASE', '2026-04-12', 5_000)], '2026-04-15');
    expect(balance(released, 'INTEREST_RESERVE')).toBeCloseTo(0, 2);
  });

  it('posts nothing for a write-off on a cash basis, and flags nothing', () => {
    const result = run(terms, [buy, event('cf:wo', 'INTEREST_WRITE_OFF', '2026-04-10', 5_000)], '2026-04-15', cashBasis);
    expect(result.entries.filter((entry) => entry.eventId === 'cf:wo')).toEqual([]);
    expect(result.flags.filter((flag) => flag.kind === 'NO_POSTING_RULE')).toEqual([]);
  });
});

describe('a position put on non-accrual from a day', () => {
  const from = '2026-05-15';
  const terms = termsOn([{ from, to: null }]);
  const plain = termsOn();
  const q1Due = accruedTo(run(plain, [buy], '2026-03-30'), '2026-03-31');
  const payDate = plain.periods!.find((period) => period.end >= '2026-03-31')!.payDate!;

  it('reads the dated stretch', () => {
    expect(onNonAccrual(terms, '2026-05-14')).toBe(false);
    expect(onNonAccrual(terms, from)).toBe(true);
  });

  it('accrues up to the day before and nothing from it', () => {
    const result = run(terms, [buy]);
    const after = result.segments.filter((segment) => segment.startsOn >= from);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((segment) => segment.cash === 0 && segment.note?.includes('non-accrual'))).toBe(true);
    expect(accruedTo(result, from)).toBeCloseTo(accruedTo(run(plain, [buy], '2026-05-14'), from), 2);
  });

  it('reverses what is accrued and unpaid on the day, out of income, and the payments read Reversed', () => {
    const result = run(terms, [buy]);
    const reversal = result.entries.find((entry) => entry.key === `nonaccrual:P1:${from}`)!;
    expect(reversal.accountingDate).toBe(from);
    const owed = accruedTo(result, from);
    expect(reversal.lines.find((line) => line.role === 'INTEREST_RECEIVABLE')!.amount).toBeCloseTo(-owed, 2);
    expect(reversal.lines.find((line) => line.role === 'INTEREST_INCOME')!.amount).toBeCloseTo(owed, 2);
    expect(balance(result, 'INTEREST_RECEIVABLE')).toBeCloseTo(0, 2);
    expect(result.trueUps.find((row) => row.payDate === payDate)!.status).toBe('REVERSED');
  });

  it('reverses only what was not received', () => {
    const result = run(terms, [buy, event('cf:int', 'INTEREST', payDate, q1Due)]);
    const reversal = result.entries.find((entry) => entry.key === `nonaccrual:P1:${from}`)!;
    expect(-reversal.lines.find((line) => line.role === 'INTEREST_RECEIVABLE')!.amount).toBeCloseTo(accruedTo(result, from) - q1Due, 2);
    expect(result.trueUps.find((row) => row.payDate === payDate)!.status).toBe('SETTLED');
  });

  it('takes interest received while on non-accrual as income, not against the receivable', () => {
    const result = run(terms, [buy, event('cf:late', 'INTEREST', '2026-07-01', 10_000)]);
    const entry = result.entries.find((row) => row.eventId === 'cf:late')!;
    expect(entry.description).toContain('non-accrual');
    expect(entry.lines.map((line) => [line.role, line.amount])).toEqual([['CASH', 10_000], ['INTEREST_INCOME', -10_000]]);
    expect(balance(result, 'INTEREST_RECEIVABLE')).toBeCloseTo(0, 2);
  });

  it('stops accreting the discount while on, and picks up when it comes off', () => {
    const off = termsOn([{ from, to: '2026-07-01' }]);
    const result = run(off, [buy]);
    const paused = result.amortization.filter((segment) => segment.startsOn >= from && segment.startsOn < '2026-07-01');
    expect(paused.length).toBeGreaterThan(0);
    expect(paused.every((segment) => segment.amount === 0)).toBe(true);
    expect(result.amortization.filter((segment) => segment.startsOn >= '2026-07-01').some((segment) => segment.amount > 0)).toBe(true);
    // Back on accrual from 1 July: interest accrues again.
    expect(result.segments.filter((segment) => segment.startsOn >= '2026-07-01').some((segment) => segment.cash > 0)).toBe(true);
  });

  it('a later Known that took it off non-accrual gives the plain books back', () => {
    const plainRun = run(plain, [buy]);
    expect(plainRun.entries.some((entry) => entry.key.startsWith('nonaccrual:'))).toBe(false);
  });
});

describe('the non-accrual flag\'s history as periods', () => {
  it('opens on a day it is set and closes the day it is cleared', async () => {
    const { flagPeriods } = await import('./store');
    expect(flagPeriods([{ from: '2026-01-01', on: false }, { from: '2026-05-15', on: true }])).toEqual([{ from: '2026-05-15', to: null }]);
    expect(flagPeriods([{ from: '2026-07-01', on: false }, { from: '2026-05-15', on: true }, { from: '2026-01-01', on: false }])).toEqual([{ from: '2026-05-15', to: '2026-07-01' }]);
    expect(flagPeriods([{ from: '2026-01-01', on: true }, { from: '2026-03-01', on: true }])).toEqual([{ from: '2026-01-01', to: null }]);
    expect(flagPeriods([{ from: '2026-01-01', on: false }])).toEqual([]);
  });
});
