import { describe, expect, it } from 'vitest';
import { eventsFromCashFlows, type CashFlowFact } from './cash-events';
import { settledEvents, settlementFromDetail, type CashMatchFact } from './cash-settled';
import { computeLedger } from './ledger';
import { money } from './money';
import { eventsToRecord, asInputEvent, withCarryFields } from './run';
import {
  CASH_SETTLED_TYPE, STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES,
} from './standard-setup';
import type { AccountingEvent, JournalEntry } from './types';

const GAAP = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const CASH = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;

const flow = (id: string, positionId: string, date: string, type: string, amount: number): CashFlowFact =>
  ({ id, code: id, positionId, bookId: 'B1', date, type, amount, currency: 'USD' });

const match = (id: string, bankDate: string, bankAmount: number, flowIds: string[]): CashMatchFact =>
  ({ id, code: id, bookId: 'B1', bankTxnId: `T-${id}`, bankCode: `TXN-${id}`, bankDate, bankAmount, flowIds, currency: 'USD' });

const flows = [
  flow('F1', 'P1', '2026-03-31', 'INTEREST', 1000),
  flow('F2', 'P2', '2026-03-31', 'INTEREST', 500),
  flow('F3', 'P1', '2026-01-15', 'INTEREST', 200),
];

const run = (events: AccountingEvent[], from: string | null, basis = CASH) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [],
  rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
  cashWaitsForBankFrom: from,
});

const balance = (entries: JournalEntry[], account: string, positionId?: string | null) => money(entries
  .flatMap((entry) => entry.lines)
  .filter((line) => line.account === account && (positionId === undefined || line.positionId === positionId))
  .reduce((sum, line) => sum + line.amount, 0));

const cashEvents = (list: CashFlowFact[]) => eventsFromCashFlows(list, STANDARD_EVENT_TYPES).events;

describe('an approved cash rec pair as an event', () => {
  it('carries what the bank paid and each flow\'s cash, signed as cash in', () => {
    const { events, skipped } = settledEvents([match('M1', '2026-04-02', 1490, ['F1', 'F2'])], flows, CASH_SETTLED_TYPE);
    expect(skipped).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'match:M1', effectiveDate: '2026-04-02', amount: 1490, positionId: '', source: { kind: 'CASH_MATCH', id: 'M1' } });
    expect(events[0].settlement).toEqual({
      bank: 1490, expected: 1500, earliestFlow: '2026-03-31',
      flows: [{ id: 'F1', positionId: 'P1', amount: 1000, date: '2026-03-31' }, { id: 'F2', positionId: 'P2', amount: 500, date: '2026-03-31' }],
    });
  });

  it('leaves out a pair whose cash flows the book does not take', () => {
    const { events, skipped } = settledEvents([match('M2', '2026-04-02', 100, ['F1', 'GONE'])], flows, CASH_SETTLED_TYPE);
    expect(events).toEqual([]);
    expect(skipped[0].reason).toMatch(/1 of its 2 cash flows/);
  });

  it('keeps the settlement through the database round trip', () => {
    const recorded = eventsToRecord({ flows, openings: [], cashMatches: [match('M1', '2026-04-02', 1490, ['F1', 'F2'])] }, STANDARD_EVENT_TYPES).events;
    const pair = recorded.find((event) => event.key === 'match:M1')!;
    expect(settlementFromDetail(pair.detail)?.expected).toBe(1500);
    expect(asInputEvent(pair, 'B1').settlement?.bank).toBe(1490);
    // What accounting_run_inputs gives back has no detail; the run puts the settlement back by key.
    const bare = { ...asInputEvent(pair, 'B1'), settlement: undefined };
    expect(withCarryFields([bare], recorded)[0].settlement?.bank).toBe(1490);
  });
});

describe('cash that waits for the bank', () => {
  const pairs = settledEvents([match('M1', '2026-04-02', 1490, ['F1', 'F2'])], flows, CASH_SETTLED_TYPE).events;

  it('with no start day, cash posts on the cash flow and a pair posts nothing', () => {
    const result = run([...cashEvents(flows), ...pairs], null);
    expect(balance(result.entries, '1000')).toBe(1700);
    expect(balance(result.entries, '1010')).toBe(0);
    expect(result.entries.some((entry) => entry.eventId === 'match:M1')).toBe(false);
  });

  it('from the start day, a cash flow posts to Cash awaiting bank and the pair moves it to Cash on the bank day', () => {
    const result = run([...cashEvents(flows), ...pairs], '2026-03-01');
    // F3 is before the start day: straight to Cash.
    expect(balance(result.entries, '1000')).toBe(money(200 + 1490));
    // Each flow's own cash clears on its position.
    expect(balance(result.entries, '1010', 'P1')).toBe(0);
    expect(balance(result.entries, '1010', 'P2')).toBe(0);
    // The bank paid 10 less than expected.
    expect(balance(result.entries, '5600')).toBe(10);
    const pair = result.entries.find((entry) => entry.eventId === 'match:M1')!;
    expect(pair.accountingDate).toBe('2026-04-02');
    expect(money(pair.lines.reduce((sum, line) => sum + line.amount, 0))).toBe(0);
    expect(result.flags).toEqual([]);
  });

  it('an unpaired cash flow stays in Cash awaiting bank on its position', () => {
    const result = run(cashEvents(flows), '2026-03-01');
    expect(balance(result.entries, '1010', 'P1')).toBe(1000);
    expect(balance(result.entries, '1010', 'P2')).toBe(500);
    expect(balance(result.entries, '1000')).toBe(200);
  });

  it('on GAAP the interest received leaves the receivable either way, only the cash account moves', () => {
    const result = run(cashEvents(flows), '2026-03-01', GAAP);
    expect(balance(result.entries, '1100')).toBe(-1700);
    expect(balance(result.entries, '1010')).toBe(1500);
  });

  it('cash going out waits too: a purchase credits Cash awaiting bank and the bank debit clears it', () => {
    const buy = [flow('B1F', 'P3', '2026-03-10', 'PURCHASE', 5000)];
    const pair = settledEvents([match('MB', '2026-03-11', -5000, ['B1F'])], buy, CASH_SETTLED_TYPE).events;
    const result = run([...cashEvents(buy), ...pair], '2026-03-01');
    expect(balance(result.entries, '1010', 'P3')).toBe(0);
    expect(balance(result.entries, '1000')).toBe(-5000);
    expect(balance(result.entries, '5600')).toBe(0);
  });

  it('a pair across the start day posts nothing and is flagged', () => {
    const across = settledEvents([match('MX', '2026-04-02', 1200, ['F1', 'F3'])], flows, CASH_SETTLED_TYPE).events;
    const result = run([...cashEvents(flows), ...across], '2026-03-01');
    expect(result.entries.some((entry) => entry.eventId === 'match:MX')).toBe(false);
    expect(result.flags.map((item) => item.kind)).toContain('BANK_WAIT_SPLIT');
  });
});
