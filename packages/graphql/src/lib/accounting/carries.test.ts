import { describe, expect, it } from 'vitest';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, Carry, JournalEntry } from './types';

/**
 * Carries: a holding moved at carrying value to another book (a cross transfer) or into new tranches (a
 * restructuring), and a restructuring at fair value (an exchange settled through clearing).
 */

const CASH = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const GAAP = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;

const event = (id: string, typeCode: string, date: string, amount: number, extra: Partial<AccountingEvent> = {}): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face: null, currency: 'USD',
  source: { kind: 'TEST', id }, ...extra,
});

const run = (events: AccountingEvent[], basis = GAAP, bookId = 'B1', carries?: Map<string, Carry[]>) => computeLedger({
  basis, bookId, events, eventTypes: STANDARD_EVENT_TYPES, policies: [],
  rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS, carries,
});

const balance = (entries: JournalEntry[], account: string, positionId?: string) => money(entries
  .flatMap((entry) => entry.lines)
  .filter((line) => line.account === account && (!positionId || line.positionId === positionId))
  .reduce((sum, line) => sum + line.amount, 0));

const blocking = (flags: Array<{ kind: string }>) => flags.filter((flag) => ['CARRY_MISSING', 'CARRY_OVER_SHARED', 'NO_POSTING_RULE', 'UNBALANCED', 'NO_ACCOUNT'].includes(flag.kind));

describe('a restructuring at carrying value, in one book', () => {
  const events = [
    event('buy', 'BUY', '2026-01-10', 90, { face: 100 }),
    event('mark', 'MARK', '2026-03-31', 95),
    event('out', 'RESTRUCTURE_OUT', '2026-04-15', 100, { face: 100 }),
    event('a', 'RESTRUCTURE_IN', '2026-04-15', 60, { positionId: 'A', face: 60, carryFrom: 'out', carryShare: 0.6 }),
    event('b', 'RESTRUCTURE_IN', '2026-04-15', 50, { positionId: 'B', face: 50, carryFrom: 'out', carryShare: 0.4 }),
  ];

  it('splits cost and unrealized by share, keeps the trade date, and books no gain', () => {
    const result = run(events);
    expect(blocking(result.flags)).toEqual([]);
    const open = result.lots.filter((lot) => lot.face > 0);
    expect(open.map((lot) => ({ positionId: lot.positionId, face: lot.face, cost: lot.cost, tradeDate: lot.tradeDate }))).toEqual([
      { positionId: 'A', face: 60, cost: 54, tradeDate: '2026-01-10' },
      { positionId: 'B', face: 50, cost: 36, tradeDate: '2026-01-10' },
    ]);
    expect(balance(result.entries, '4500')).toBe(0);
    expect(balance(result.entries, '1200')).toBe(90);
    expect(balance(result.entries, '1300', 'A')).toBe(3);
    expect(balance(result.entries, '1300', 'B')).toBe(2);
    expect(balance(result.entries, '1300', 'P1')).toBe(0);
    // Clearing nets to nothing, and the old holding's relief records no gain.
    expect(balance(result.entries, '1190')).toBe(0);
    expect(result.reliefs.find((relief) => relief.eventId === 'out')).toMatchObject({ face: 100, cost: 90, gain: 0 });
    expect(result.faceMoves.filter((move) => move.cause === 'TRANSFER_IN').map((move) => move.face)).toEqual([60, 50]);
  });

  it('every entry balances', () => {
    for (const entry of run(events).entries) expect(money(entry.lines.reduce((sum, line) => sum + line.amount, 0))).toBe(0);
  });

  it('on a cash basis carries cost only', () => {
    const result = run(events, CASH);
    expect(blocking(result.flags)).toEqual([]);
    expect(balance(result.entries, '1200', 'A')).toBe(54);
    expect(balance(result.entries, '1300')).toBe(0);
  });

  it('refuses carry ins that take more than all of the out', () => {
    const over = [...events.slice(0, 4), event('b', 'RESTRUCTURE_IN', '2026-04-15', 50, { positionId: 'B', face: 50, carryFrom: 'out', carryShare: 0.6 })];
    expect(run(over).flags.map((flag) => flag.kind)).toContain('CARRY_OVER_SHARED');
  });
});

describe('a cross transfer between books', () => {
  const sender = [
    event('buy1', 'BUY', '2025-06-01', 48, { face: 50 }),
    event('buy2', 'BUY', '2025-09-01', 52, { face: 50 }),
    event('out', 'TRANSFER_OUT', '2026-05-01', 100, { face: 100, accruedInterest: 1.25 }),
  ];

  it('the sender gives up its lots at carrying value and its accrued interest into clearing', () => {
    const result = run(sender);
    expect(blocking(result.flags)).toEqual([]);
    expect(result.carries.map((carry) => ({ lotId: carry.lotId, face: carry.face, cost: carry.cost, tradeDate: carry.tradeDate }))).toEqual([
      { lotId: 'buy1', face: 50, cost: 48, tradeDate: '2025-06-01' },
      { lotId: 'buy2', face: 50, cost: 52, tradeDate: '2025-09-01' },
    ]);
    expect(balance(result.entries, '1200')).toBe(0);
    expect(balance(result.entries, '1190')).toBe(101.25);
    expect(balance(result.entries, '1100')).toBe(-1.25);
    expect(balance(result.entries, '4500')).toBe(0);
  });

  it('the receiver opens the same lots, from the same trade dates, with the accrued interest', () => {
    const carries = new Map<string, Carry[]>([['out', run(sender).carries]]);
    const receiver = [event('in', 'TRANSFER_IN', '2026-05-01', 100, { bookId: 'B2', positionId: 'P2', face: 100, carryFrom: 'out', accruedInterest: 1.25 })];
    const result = run(receiver, GAAP, 'B2', carries);
    expect(blocking(result.flags)).toEqual([]);
    expect(result.lots.map((lot) => ({ face: lot.face, cost: lot.cost, tradeDate: lot.tradeDate }))).toEqual([
      { face: 50, cost: 48, tradeDate: '2025-06-01' },
      { face: 50, cost: 52, tradeDate: '2025-09-01' },
    ]);
    expect(balance(result.entries, '1200')).toBe(100);
    expect(balance(result.entries, '1100')).toBe(1.25);
    expect(balance(result.entries, '1190')).toBe(-101.25);
  });

  it('a carry in with nothing to take is flagged and opens nothing', () => {
    const receiver = [event('in', 'TRANSFER_IN', '2026-05-01', 100, { bookId: 'B2', positionId: 'P2', face: 100, carryFrom: 'out' })];
    const result = run(receiver, GAAP, 'B2');
    expect(result.flags.map((flag) => flag.kind)).toContain('CARRY_MISSING');
    expect(result.lots).toEqual([]);
  });
});

describe('a restructuring at fair value', () => {
  it('realizes the difference and settles through clearing, not cash', () => {
    const result = run([
      event('buy', 'BUY', '2026-01-10', 90, { face: 100 }),
      event('x', 'EXCHANGE_SALE', '2026-04-15', 80, { face: 100 }),
      event('n1', 'EXCHANGE_PURCHASE', '2026-04-15', 50, { positionId: 'A', face: 60 }),
      event('n2', 'EXCHANGE_PURCHASE', '2026-04-15', 30, { positionId: 'B', face: 40 }),
    ]);
    expect(blocking(result.flags)).toEqual([]);
    expect(balance(result.entries, '4500')).toBe(10); // a loss of 10: credits are negative
    expect(balance(result.entries, '1190')).toBe(0);
    expect(balance(result.entries, '1000')).toBe(-90);
    expect(balance(result.entries, '1200')).toBe(80);
  });
});
