import { describe, expect, it } from 'vitest';
import { eventsFromCashFlows } from './cash-events';
import { computeLedger } from './ledger';
import { trialBalance } from './reports';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
});
const run = (events: AccountingEvent[], basis = gaap) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
});
const account = (role: string) => STANDARD_ACCOUNT_MAP.find((row) => row.role === role)!.account;
const balance = (result: ReturnType<typeof run>, role: string) =>
  trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
    .rows.find((row) => row.account === account(role))?.balance ?? 0;
const units = (result: ReturnType<typeof run>) => result.lots.reduce((sum, lot) => sum + lot.face, 0);
const cost = (result: ReturnType<typeof run>) => result.lots.reduce((sum, lot) => sum + lot.cost, 0);

// 1,000 shares bought for 50,000, then 500 more for 30,000.
const buys = [event('buy1', 'BUY', '2026-01-10', 50_000, 1_000), event('buy2', 'BUY', '2026-02-10', 30_000, 500)];

describe('equity corporate actions in the books', () => {
  it('a return of capital lowers cost, keeps the units and is not income', () => {
    for (const basis of [gaap, cash]) {
      const result = run([...buys, event('roc', 'RETURN_OF_CAPITAL', '2026-03-31', 12_000)], basis);
      expect(result.flags).toEqual([]);
      expect(units(result)).toBe(1_500);
      expect(cost(result)).toBe(68_000);
      // By units held: two thirds to the first lot.
      expect(result.lots.map((lot) => lot.cost)).toEqual([42_000, 26_000]);
      expect(balance(result, 'INVESTMENT_COST')).toBe(68_000);
      expect(balance(result, 'REALIZED_GAIN')).toBe(0);
      expect(balance(result, 'DIVIDEND_INCOME')).toBe(0);
      expect(result.faceMoves.filter((move) => move.cause === 'RETURN_OF_CAPITAL').map((move) => [move.face, move.cost])).toEqual([[0, -8_000], [0, -4_000]]);
    }
  });

  it('capital returned past the cost left is a realized gain', () => {
    const result = run([buys[0], event('roc', 'RETURN_OF_CAPITAL', '2026-03-31', 60_000)]);
    expect(cost(result)).toBe(0);
    expect(units(result)).toBe(1_000);
    expect(balance(result, 'INVESTMENT_COST')).toBe(0);
    // Income is a credit.
    expect(balance(result, 'REALIZED_GAIN')).toBe(-10_000);
    expect(result.entries.find((entry) => entry.eventId === 'roc')?.description).toContain('past the cost left');
  });

  it('a split restates the units of every lot and leaves cost alone, with nothing posted', () => {
    // Two for one: 1,500 more units.
    const result = run([...buys, event('split', 'UNITS_CHANGE', '2026-04-01', 1_500)]);
    expect(result.flags).toEqual([]);
    expect(result.lots.map((lot) => [lot.face, lot.cost])).toEqual([[2_000, 50_000], [1_000, 30_000]]);
    expect(result.entries.some((entry) => entry.eventId === 'split')).toBe(false);
    expect(result.faceMoves.filter((move) => move.cause === 'UNITS').map((move) => [move.face, move.cost])).toEqual([[1_000, 0], [500, 0]]);
    // A sale after the split relieves cost at the new cost a unit: 1,000 of the first lot's 2,000.
    const sold = run([...buys, event('split', 'UNITS_CHANGE', '2026-04-01', 1_500), event('sell', 'SELL', '2026-05-01', 40_000, 1_000)]);
    expect(cost(sold)).toBe(55_000);
    expect(balance(sold, 'REALIZED_GAIN')).toBe(-15_000);
  });

  it('a reverse split takes units away, and is refused when it would take more than are held', () => {
    // One for three: 1,000 fewer units.
    const result = run([...buys, event('reverse', 'UNITS_CHANGE', '2026-04-01', -1_000)]);
    expect(units(result)).toBe(500);
    expect(cost(result)).toBe(80_000);
    const tooMany = run([...buys, event('reverse', 'UNITS_CHANGE', '2026-04-01', -2_000)]);
    expect(units(tooMany)).toBe(1_500);
    expect(tooMany.flags.map((flag) => flag.kind)).toEqual(['NO_LOTS']);
  });

  it('a split restates the holding before the same day\'s trades', () => {
    const result = run([buys[0], event('buy-after', 'BUY', '2026-04-01', 26_000, 1_000), event('split', 'UNITS_CHANGE', '2026-04-01', 1_000)]);
    expect(result.lots.map((lot) => lot.face)).toEqual([2_000, 1_000]);
  });

  it('cash flows of the new types become the events, a split carrying its units with no cash', () => {
    const flow = (id: string, type: string, amount: number, face: number | null = null) => ({ id, code: id, bookId: 'B1', positionId: 'P1', type, date: '2026-04-01', settleDate: null, amount, face, currency: 'USD' });
    const { events, skipped } = eventsFromCashFlows([
      flow('a', 'RETURN_OF_CAPITAL', 12_000), flow('b', 'STOCK_SPLIT', 0, 1_500), flow('c', 'REVERSE_SPLIT', 0, -1_000), flow('d', 'STOCK_DIVIDEND', 75), flow('e', 'STOCK_SPLIT', 0),
    ] as never, STANDARD_EVENT_TYPES);
    expect(events.map((item) => [item.typeCode, item.amount, item.face])).toEqual([
      ['RETURN_OF_CAPITAL', 12_000, null], ['UNITS_CHANGE', 1_500, null], ['UNITS_CHANGE', -1_000, null], ['UNITS_CHANGE', 75, null],
    ]);
    expect(skipped.map((item) => item.reason)).toEqual(['No change in units.']);
  });
});
