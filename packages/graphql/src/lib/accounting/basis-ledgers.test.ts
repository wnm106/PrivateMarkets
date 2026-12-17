import { describe, expect, it } from 'vitest';
import { computeLedger } from './ledger';
import { policiesInForce } from './policy-info';
import { trialBalance } from './reports';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POLICIES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, PolicyRow } from './types';

const basisOf = (code: string) => STANDARD_BASES.find((basis) => basis.code === code)!;
const gaap = basisOf('GAAP');
const ifrs = basisOf('IFRS');
const tax = basisOf('LUX_TAX');

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
});
const run = (events: AccountingEvent[], basis = gaap, policies: PolicyRow[] = STANDARD_POLICIES) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies, rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
});
const account = (role: string) => STANDARD_ACCOUNT_MAP.find((row) => row.role === role)!.account;
const balance = (result: ReturnType<typeof run>, role: string) =>
  trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
    .rows.find((row) => row.account === account(role))?.balance ?? 0;
const lines = (result: ReturnType<typeof run>) => result.entries.map((entry) => [entry.eventId, entry.accountingDate, ...entry.lines.map((line) => `${line.account}:${line.amount}`)]);

// 1,000 shares bought for 50,000, marked up to 62,000, down to 44,000, up to 47,000 and to 58,000, then sold for 60,000.
const buy = event('buy', 'BUY', '2026-01-10', 50_000, 1_000);
const up = event('m1', 'MARK', '2026-03-31', 62_000);
const down = event('m2', 'MARK', '2026-06-30', 44_000);
const part = event('m3', 'MARK', '2026-07-31', 47_000);
const back = event('m4', 'MARK', '2026-09-30', 58_000);
const sell = event('sell', 'SELL', '2026-10-15', 60_000, 1_000);

describe('the IFRS and Luxembourg tax ledgers', () => {
  it('IFRS starts as GAAP: the same entries from the same events, on rules and policies of its own', () => {
    const events = [buy, up, down, back, sell];
    const onGaap = run(events, gaap);
    const onIfrs = run(events, ifrs);
    expect(onIfrs.flags).toEqual([]);
    expect(lines(onIfrs)).toEqual(lines(onGaap));
    expect(balance(onIfrs, 'UNREALIZED_GAIN')).toBe(0);
    expect(balance(onIfrs, 'REALIZED_GAIN')).toBe(-10_000);
    // A policy set on IFRS leaves GAAP alone.
    const ifrsAtCost: PolicyRow[] = [...STANDARD_POLICIES, { basis: 'IFRS', key: 'VALUATION', value: 'NONE', bookId: null, positionId: null, validFrom: '1900-01-01' }];
    expect(balance(run([buy, up], ifrs, ifrsAtCost), 'UNREALIZED_APPRECIATION')).toBe(0);
    expect(balance(run([buy, up], gaap, ifrsAtCost), 'UNREALIZED_APPRECIATION')).toBe(12_000);
  });

  it('on the tax ledger a mark over cost posts nothing', () => {
    const result = run([buy, up], tax);
    expect(result.flags).toEqual([]);
    expect(balance(result, 'UNREALIZED_APPRECIATION')).toBe(0);
    expect(balance(result, 'UNREALIZED_GAIN')).toBe(0);
    expect(balance(run([buy, up], gaap), 'UNREALIZED_APPRECIATION')).toBe(12_000);
  });

  it('a mark under cost writes the investment down, and a later mark writes it back no further than cost', () => {
    const written = run([buy, up, down], tax);
    expect(balance(written, 'UNREALIZED_APPRECIATION')).toBe(-6_000);
    // A loss is a debit.
    expect(balance(written, 'UNREALIZED_GAIN')).toBe(6_000);
    expect(balance(run([buy, up, down, part], tax), 'UNREALIZED_APPRECIATION')).toBe(-3_000);
    const recovered = run([buy, up, down, part, back], tax);
    expect(balance(recovered, 'UNREALIZED_APPRECIATION')).toBe(0);
    expect(balance(recovered, 'UNREALIZED_GAIN')).toBe(0);
  });

  it('the whole gain is booked when it is realized, and a write-down held at the sale is reversed', () => {
    const sold = run([buy, up, sell], tax);
    expect(sold.flags).toEqual([]);
    expect(balance(sold, 'REALIZED_GAIN')).toBe(-10_000);
    expect(balance(sold, 'UNREALIZED_GAIN')).toBe(0);
    expect(balance(sold, 'INVESTMENT_COST')).toBe(0);
    const soldLow = run([buy, down, event('sell', 'SELL', '2026-10-15', 45_000, 1_000)], tax);
    expect(balance(soldLow, 'REALIZED_GAIN')).toBe(5_000);
    expect(balance(soldLow, 'UNREALIZED_GAIN')).toBe(0);
    expect(balance(soldLow, 'UNREALIZED_APPRECIATION')).toBe(0);
  });

  it('at cost, no mark posts in either direction', () => {
    const atCost: PolicyRow[] = [{ basis: 'LUX_TAX', key: 'VALUATION', value: 'NONE', bookId: null, positionId: null, validFrom: '1900-01-01' }];
    const result = run([buy, up, down], tax, atCost);
    expect(result.flags).toEqual([]);
    expect(result.entries.some((entry) => entry.eventId === 'm1' || entry.eventId === 'm2')).toBe(false);
  });

  it("a client's own valuation policy for a book replaces the shared starting row", () => {
    const own: PolicyRow[] = [...STANDARD_POLICIES, { basis: 'LUX_TAX', key: 'VALUATION', value: 'FAIR_VALUE', bookId: 'B1', positionId: null, validFrom: '2026-01-01' }];
    expect(balance(run([buy, up], tax, own), 'UNREALIZED_APPRECIATION')).toBe(12_000);
    const inForce = (rows: PolicyRow[]) => policiesInForce(rows, tax, { bookId: 'B1', positionId: null, date: '2026-12-31' }).find((item) => item.key === 'VALUATION');
    expect(inForce(STANDARD_POLICIES)).toMatchObject({ value: 'LOWER_OF_COST', choice: 'Lower of cost and value', scope: 'Client', applies: true });
    expect(inForce(own)).toMatchObject({ value: 'FAIR_VALUE', scope: 'Book' });
    expect(policiesInForce(STANDARD_POLICIES, gaap, { bookId: 'B1', positionId: null, date: '2026-12-31' }).find((item) => item.key === 'VALUATION')).toMatchObject({ value: 'FAIR_VALUE', scope: 'Default' });
  });
});
