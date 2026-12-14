import { describe, expect, it } from 'vitest';
import { exitFeeOf, positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, JournalEntry } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const market = { curves: [], flat: null };

const fixed = { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31' };
const termsOf = (extra: Record<string, string> = {}) =>
  positionAccrualTerms({ positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, contracts: [{ id: 'C1', name: 'Loan', attributes: { ...fixed, ...extra } }], maturity: '2026-12-31' });

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
});

function run(events: AccountingEvent[], options: { basis?: typeof gaap; through?: string; exit?: string } = {}) {
  return computeLedger({
    basis: options.basis || gaap, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: options.through || '2026-12-31', terms: new Map([['P1', termsOf(options.exit ? { CONTRACT_EXIT_FEE_RATE: options.exit } : {})]]), market },
  });
}

const lines = (entries: readonly JournalEntry[]) => entries.flatMap((entry) => entry.lines);
const balance = (entries: readonly JournalEntry[], account: string) => money(lines(entries).filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));
const entryOf = (entries: readonly JournalEntry[], eventId: string) => entries.find((entry) => entry.eventId === eventId)!;

describe('OID (or an origination fee) received as a cash flow', () => {
  const buy = event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000);
  const oid = event('cf:oid', 'OID', '2026-01-02', 20_000);
  const repaid = event('cf:repay', 'PAYDOWN', '2026-06-30', 1_000_000, 1_000_000);

  it('takes the OID and ORIGINATION_FEE cash flow types, apart from other up-front fees', () => {
    const types = STANDARD_EVENT_TYPES.find((type) => type.code === 'OID')!;
    expect(types.effect).toBe('UPFRONT_FEE');
    expect(types.cashflowTypes).toEqual(['OID', 'ORIGINATION_FEE']);
    expect(STANDARD_EVENT_TYPES.find((type) => type.code === 'UPFRONT_FEE')!.cashflowTypes).not.toContain('OID');
  });

  it('on GAAP goes into cost and accretes as income over the life', () => {
    const result = run([buy, oid]);
    expect(result.lots[0].cost).toBe(980_000);
    expect(balance(result.entries, '4050')).toBe(-20_000);
    expect(balance(result.entries, '4100')).toBe(0);
  });

  it('on a cash basis goes into cost like a discount, earns nothing until repaid, then is realized gain', () => {
    const held = run([buy, oid], { basis: cash, through: '2026-03-31' });
    expect(held.lots[0].cost).toBe(980_000);
    expect(balance(held.entries, '2150')).toBe(0);
    expect(balance(held.entries, '4050')).toBe(0);
    expect(balance(held.entries, '4100')).toBe(0);
    const result = run([buy, oid, repaid], { basis: cash });
    expect(balance(result.entries, '4050')).toBe(0);
    expect(balance(result.entries, '4100')).toBe(0);
    const gain = lines(result.entries).filter((line) => line.role === 'REALIZED_GAIN').reduce((sum, line) => sum + line.amount, 0);
    expect(money(gain)).toBe(-20_000);
  });

  it('on GAAP and Cash ends with the same income over the whole life', () => {
    const pnl = (basis: typeof gaap) => money(lines(run([buy, oid, repaid], { basis }).entries)
      .filter((line) => ['4050', '4100'].includes(line.account) || line.role === 'REALIZED_GAIN').reduce((sum, line) => sum + line.amount, 0));
    expect(pnl(cash)).toBe(pnl(gaap));
  });
});

describe('an up-front fee', () => {
  const buy = event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000);
  const fee = event('cf:fee', 'UPFRONT_FEE', '2026-01-02', 20_000);

  it('on GAAP goes into the lot\'s cost and accretes to face by maturity', () => {
    const result = run([buy, fee]);
    const lot = result.lots[0];
    expect(lot.cost).toBe(980_000);
    expect(money(lot.cost + (lot.amortized || 0))).toBe(1_000_000);
    expect(result.faceMoves.filter((move) => move.cause === 'FEE').map((move) => [move.face, move.cost])).toEqual([[0, -20_000]]);
    expect(balance(result.entries, '2150')).toBe(0);
    expect(balance(result.entries, '1200')).toBe(980_000);
    expect(balance(result.entries, '4050')).toBe(-20_000);
    expect(balance(result.entries, '4100')).toBe(0);
  });

  it('on a cash basis is fee income when received', () => {
    const result = run([buy, fee], { basis: cash });
    expect(result.lots[0].cost).toBe(1_000_000);
    expect(balance(result.entries, '4100')).toBe(-20_000);
  });

  it('received before the loan funds waits in deferred fee income, then goes into the first lot', () => {
    const early = run([event('cf:fee', 'UPFRONT_FEE', '2026-01-02', 20_000), event('cf:buy', 'BUY', '2026-01-10', 1_000_000, 1_000_000)], { through: '2026-01-31' });
    expect(early.lots[0].cost).toBe(980_000);
    expect(balance(early.entries, '2150')).toBe(0);
    expect(entryOf(early.entries, 'cf:buy').description).toContain('up-front fee');
    expect(early.flags.some((flag) => flag.kind === 'FEE_DEFERRED')).toBe(false);
  });

  it('with no loan funded stays deferred and is flagged', () => {
    const waiting = run([fee], { through: '2026-01-31' });
    expect(balance(waiting.entries, '2150')).toBe(-20_000);
    expect(waiting.flags.map((flag) => flag.kind)).toContain('FEE_DEFERRED');
  });
});

describe('an exit fee', () => {
  it('is read from the latest contract that states one, as a decimal', () => {
    expect(exitFeeOf([
      { id: 'A', attributes: { CONTRACT_EXIT_FEE_RATE: '1', CONTRACT_EFFECTIVE_DATE: '2025-01-01' } },
      { id: 'B', attributes: { CONTRACT_EXIT_FEE_RATE: '2', CONTRACT_EFFECTIVE_DATE: '2026-01-01' } },
      { id: 'C', attributes: { CONTRACT_EFFECTIVE_DATE: '2026-06-01' } },
    ])).toEqual({ rate: 0.02, contractId: 'B' });
    expect(exitFeeOf([{ id: 'A', attributes: {} }])).toBeNull();
  });

  const events = [
    event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000),
    event('cf:pay', 'PAYDOWN', '2026-12-31', 1_000_000, 1_000_000),
    event('cf:exit', 'EXIT_FEE', '2026-12-31', 20_000),
  ];

  it('on GAAP accretes over the life, and the repayment takes it into proceeds: no gain or loss', () => {
    const result = run(events, { exit: '2' });
    expect(result.amortization.at(-1)?.redemption).toBe(1_020_000);
    expect(balance(result.entries, '4050')).toBe(-20_000);
    expect(result.reliefs[0]).toMatchObject({ proceeds: 1_020_000, gain: 0, amortization: 20_000 });
    expect(entryOf(result.entries, 'cf:exit')).toBeUndefined();
    expect(entryOf(result.entries, 'cf:pay').description).toContain('exit fee');
    expect(balance(result.entries, '4100')).toBe(0);
    expect(balance(result.entries, '1210')).toBe(0);
  });

  it('a partial repayment before maturity realizes what has not accreted yet', () => {
    const partial = run([
      event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000),
      event('cf:pay', 'PAYDOWN', '2026-07-01', 500_000, 500_000),
      event('cf:exit', 'EXIT_FEE', '2026-07-01', 10_000),
    ], { exit: '2', through: '2026-07-31' });
    const relief = partial.reliefs[0];
    expect(relief.proceeds).toBe(510_000);
    expect(relief.gain).toBeGreaterThan(0);
    expect(relief.gain).toBeLessThan(10_000);
  });

  it('with no exit fee rate on file, or on a cash basis, is fee income when received', () => {
    expect(balance(run(events).entries, '4100')).toBe(-20_000);
    expect(balance(run(events, { basis: cash, exit: '2' }).entries, '4100')).toBe(-20_000);
  });
});
