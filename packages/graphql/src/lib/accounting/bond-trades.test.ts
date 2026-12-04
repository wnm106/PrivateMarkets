import { describe, expect, it } from 'vitest';
import { accrue, positionAccrualTerms, type PositionAccrualTerms } from './accruals';
import { accruedInterestAt, settleAfter } from './bond-trades';
import { computeLedger } from './ledger';
import { money } from './money';
import { trialBalance } from './reports';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES,
} from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const market = { curves: [], flat: null };

/** A 6% semi-annual bond on 30/360, maturing 15 June 2030, settling T+2. `coupons: false` leaves out its dated date. */
const bond = (options: { coupons?: boolean } = {}): PositionAccrualTerms => positionAccrualTerms({
  positionId: 'P1', name: 'Bond', startDate: '2025-12-31', coupon: '', contracts: [], nonAccrual: false,
  security: {
    id: 'S1', name: 'Bond 6% 2030',
    attributes: {
      MATURITY_DATE: '2030-06-15', IS_FIXED_RATE: 'true', COUPON_RATE: '6', DAY_COUNT_CONVENTION: 'THIRTY_360',
      INTEREST_PAYMENT_FREQUENCY: 'SEMI_ANNUAL', SETTLEMENT_CYCLE_DAYS: '2',
      ...(options.coupons === false ? {} : { INTEREST_ACCRUAL_DATE: '2025-06-15' }),
    },
  },
});

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, extra: Partial<AccountingEvent> = {}): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'CASHFLOW', id: null }, ...extra,
});

const run = (events: AccountingEvent[], options: { basis?: typeof gaap; terms?: PositionAccrualTerms } = {}) => computeLedger({
  basis: options.basis || gaap, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
  accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
  // Through the day before the June coupon: what the receivable holds then is cleared by it.
  accrual: { from: '2026-01-01', through: '2026-06-14', terms: new Map([['P1', options.terms || bond()]]), market },
});

const balance = (result: ReturnType<typeof run>, account: string) =>
  trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
    .rows.find((row) => row.account === account)?.balance ?? 0;

const lines = (result: ReturnType<typeof run>, cause: string) => result.entries.flatMap((entry) => entry.lines).filter((line) => line.cause === cause);

// Bought on Tuesday 10 March for 990,000; settles Thursday 12 March. The coupon on 15 June pays 30,000.
const buy = (extra: Partial<AccountingEvent> = {}) => event('cf:buy', 'BUY', '2026-03-10', 990_000, 1_000_000, extra);
const coupon = event('cf:coupon', 'INTEREST', '2026-06-15', 30_000);

describe('a bond coupon schedule in the books', () => {
  it('lays the interest periods on the coupon dates, not on calendar period ends', () => {
    const terms = bond();
    expect(terms.coupons?.dates.slice(0, 3)).toEqual(['2025-06-15', '2025-12-15', '2026-06-15']);
    expect(terms.settlementDays).toBe(2);
    const moves = [{ lotId: 'L1', positionId: 'P1', eventId: 'open', date: '2025-12-31', face: 1_000_000, cause: 'OPENING' as const }];
    const result = accrue({ from: '2026-01-01', through: '2026-07-31', moves, terms: new Map([['P1', terms]]), market });
    expect(result.flags).toEqual([]);
    expect(new Set(result.segments.map((segment) => segment.payDate))).toEqual(new Set(['2026-06-15', '2026-12-15']));
    // 30/360 from the coupon on 15 December: the half year to 15 June accrues 30,000, 16 days of it before the books.
    const toJune = result.segments.filter((segment) => segment.payDate === '2026-06-15');
    expect(money(toJune.reduce((sum, segment) => sum + segment.cash, 0))).toBe(money(30_000 - 1_000_000 * 0.06 * 16 / 360));
  });

  it('works out accrued interest to the settle date, and the settle date from the settlement cycle', () => {
    expect(settleAfter('2026-03-10', 2)).toBe('2026-03-12');
    expect(settleAfter('2026-03-12', 2)).toBe('2026-03-16');
    expect(settleAfter('2026-03-12', 0)).toBe('2026-03-12');
    // 87 days on 30/360 from 15 December to 12 March.
    expect(accruedInterestAt(bond(), market, 1_000_000, '2026-03-12')).toMatchObject({ amount: 14_500, from: '2025-12-15', to: '2026-03-12', rate: 0.06, dayCount: 'THIRTY_360' });
    expect(accruedInterestAt(bond({ coupons: false }), market, 1_000_000, '2026-03-12')).toBeNull();
  });
});

describe('accrued interest bought and sold on a bond trade', () => {
  it('a purchase with none on file: the engine takes it to the receivable, and the coupon clears it', () => {
    const result = run([buy(), coupon]);
    expect(result.flags.map((flag) => flag.kind)).toEqual(['ACCRUED_INTEREST_BY_ENGINE']);
    expect(result.flags[0].message).toMatch(/purchase traded on 2026-03-10; the engine took 14,500\.00/);
    const bought = lines(result, 'INTEREST_PURCHASED');
    expect(bought.map((line) => [line.role, line.amount])).toEqual([['INTEREST_RECEIVABLE', 14_500], ['CASH', -14_500]]);
    // The buyer accrues from the settle date: 93 days to 15 June on 30/360.
    expect(result.faceMoves[0]).toMatchObject({ date: '2026-03-10', accrualDate: '2026-03-12' });
    expect(money(result.segments.reduce((sum, segment) => sum + segment.cash, 0))).toBe(15_500);
    expect(balance(result, '1100')).toBe(0);
    expect(balance(result, '4000')).toBe(-15_500);
    expect(balance(result, '1000')).toBe(money(-990_000 - 14_500 + 30_000));
    expect(balance(result, '1200')).toBe(990_000);
    const trueUp = result.trueUps.find((item) => item.payDate === '2026-06-15')!;
    expect(trueUp).toMatchObject({ accrued: 15_500, received: 15_500, difference: 0 });
  });

  it('a cash basis nets the interest bought against the coupon', () => {
    const result = run([buy(), coupon], { basis: cash });
    // Booked on the settle date, but named by its trade date.
    expect(result.flags[0].message).toMatch(/purchase traded on 2026-03-10;.*settle date 2026-03-12/);
    expect(lines(result, 'INTEREST_PURCHASED').map((line) => [line.role, line.amount])).toEqual([['INTEREST_INCOME', 14_500], ['CASH', -14_500]]);
    expect(balance(result, '4000')).toBe(-15_500);
  });

  it('takes the amount on the trade, and says when it differs from the coupon schedule', () => {
    const result = run([buy({ accruedInterest: 14_400 }), coupon]);
    expect(result.flags.map((flag) => flag.kind)).toEqual(['ACCRUED_INTEREST_DIFFERS']);
    expect(lines(result, 'INTEREST_PURCHASED')[0].amount).toBe(14_400);
    expect(balance(result, '1100')).toBe(-100);
  });

  it('takes accrued interest on its own cash flow, which posts itself', () => {
    const result = run([buy(), event('cf:ai', 'INTEREST_BOUGHT', '2026-03-10', 14_500), coupon]);
    expect(result.flags).toEqual([]);
    const entry = result.entries.find((item) => item.eventId === 'cf:ai')!;
    expect(entry.lines.map((line) => [line.role, line.amount])).toEqual([['INTEREST_RECEIVABLE', 14_500], ['CASH', -14_500]]);
    expect(result.entries.find((item) => item.eventId === 'cf:buy')!.lines.some((line) => line.cause === 'INTEREST_PURCHASED')).toBe(false);
    expect(balance(result, '1100')).toBe(0);
  });

  it('a settle date on the trade wins over the settlement cycle', () => {
    const result = run([buy({ settleDate: '2026-03-16', settleGiven: true }), coupon]);
    // 91 days on 30/360 from 15 December to 16 March.
    expect(lines(result, 'INTEREST_PURCHASED')[0].amount).toBe(15_166.67);
    expect(result.faceMoves[0].accrualDate).toBe('2026-03-16');
    expect(Math.abs(balance(result, '1100'))).toBeLessThan(0.02);
  });

  it('a sale receives the interest accrued on the face sold to the settle date', () => {
    const result = run([
      event('open:B1:P1', 'OPENING', '2025-12-31', 1_000_000, 1_000_000, { source: { kind: 'OPENING_BALANCE', id: null } }),
      event('openaccrued:B1:P1', 'OPENING_ACCRUED', '2025-12-31', money(1_000_000 * 0.06 * 16 / 360), null, { source: { kind: 'OPENING_BALANCE', id: null } }),
      event('cf:sell', 'SELL', '2026-05-04', 396_000, 400_000),
      event('cf:coupon', 'INTEREST', '2026-06-15', 18_000),
    ]);
    expect(result.flags.map((flag) => flag.kind)).toEqual(['ACCRUED_INTEREST_BY_ENGINE']);
    // 141 days on 30/360 from 15 December to Wednesday 6 May, on 400,000.
    expect(lines(result, 'INTEREST_SOLD').map((line) => [line.role, line.amount])).toEqual([['CASH', 9_400], ['INTEREST_RECEIVABLE', -9_400]]);
    expect(result.entries.find((item) => item.eventId === 'cf:sell')!.description).toMatch(/accrued interest sold/);
    expect(Math.abs(balance(result, '1100'))).toBeLessThan(0.02);
  });

  it('a loan with no coupon schedule carries no accrued interest and settles on the trade date', () => {
    const result = run([buy(), coupon], { terms: bond({ coupons: false }) });
    expect(result.flags.filter((flag) => flag.kind.startsWith('ACCRUED_INTEREST'))).toEqual([]);
    expect(lines(result, 'INTEREST_PURCHASED')).toEqual([]);
    expect(result.faceMoves[0].accrualDate).toBeUndefined();
  });
});
