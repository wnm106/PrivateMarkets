import { describe, expect, it } from 'vitest';
import { eventsFromCashFlows, openingEvents } from './cash-events';
import { nextDay, splitAtLock } from './days';
import { computeLedger } from './ledger';
import { addFace, relieve } from './lots';
import { allocate, money } from './money';
import { policyValue } from './policies';
import { dailyPnl, holdings, trialBalance, type LedgerLine } from './reports';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES,
} from './standard-setup';
import type { AccountingEvent, JournalEntry, Lot, PolicyRow } from './types';

const CASH = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const GAAP = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;

const lot = (id: string, tradeDate: string, face: number, cost: number): Lot =>
  ({ id, positionId: 'P1', openedBy: id, tradeDate, originalFace: face, originalCost: cost, face, cost });

const event = (id: string, typeCode: string, date: string, amount: number, extra: Partial<AccountingEvent> = {}): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face: null, currency: 'USD',
  source: { kind: 'TEST', id }, ...extra,
});

const run = (events: AccountingEvent[], basis = CASH, policies: PolicyRow[] = []) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies,
  rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
});

const linesOf = (entries: JournalEntry[]): LedgerLine[] => entries.flatMap((entry) => entry.lines.map((line) => ({
  entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: entry.adjustsDate, kind: entry.kind, status: 'COMPUTED' as const,
  eventId: entry.eventId, description: entry.description, account: line.account, positionId: line.positionId, cause: line.cause, amount: line.amount,
})));

const sum = (values: number[]) => money(values.reduce((acc, value) => acc + value, 0));

describe('allocate', () => {
  it('splits to the cent and the parts add back to the total', () => {
    const parts = allocate(100, [1, 1, 1]);
    expect(parts).toEqual([33.34, 33.33, 33.33]);
    expect(sum(parts)).toBe(100);
  });

  it('gives the whole amount to the first part when no weight is positive', () => {
    expect(allocate(10, [0, 0])).toEqual([10, 0]);
  });
});

describe('relieve', () => {
  const book = () => [lot('A', '2026-01-01', 100, 90), lot('B', '2026-02-01', 100, 110)];

  it('FIFO takes the oldest lot first', () => {
    const lots = book();
    const { relieved, short } = relieve(lots, 150, 'FIFO');
    expect(short).toBe(0);
    expect(relieved).toEqual([{ lotId: 'A', face: 100, cost: 90, amortized: 0 }, { lotId: 'B', face: 50, cost: 55, amortized: 0 }]);
    expect(lots[1]).toMatchObject({ face: 50, cost: 55 });
  });

  it('LIFO and HIGHEST_COST take the dearer, later lot first here', () => {
    expect(relieve(book(), 50, 'LIFO').relieved[0].lotId).toBe('B');
    expect(relieve(book(), 50, 'HIGHEST_COST').relieved[0].lotId).toBe('B');
    expect(relieve(book(), 50, 'LOWEST_COST').relieved[0].lotId).toBe('A');
  });

  it('SPECIFIC takes the named lot first', () => {
    expect(relieve(book(), 50, 'SPECIFIC', ['B']).relieved).toEqual([{ lotId: 'B', face: 50, cost: 55, amortized: 0 }]);
  });

  it('PRO_RATA spreads over every lot by face', () => {
    const lots = book();
    const { relieved } = relieve(lots, 50, 'PRO_RATA');
    expect(relieved).toEqual([{ lotId: 'A', face: 25, cost: 22.5, amortized: 0 }, { lotId: 'B', face: 25, cost: 27.5, amortized: 0 }]);
    expect(sum(lots.map((item) => item.cost))).toBe(150);
  });

  it('reports face no lot held as short', () => {
    const { relieved, short } = relieve(book(), 250, 'FIFO');
    expect(sum(relieved.map((part) => part.face))).toBe(200);
    expect(short).toBe(50);
  });

  it('addFace spreads face over open lots, and capitalized PIK cost in the same shares', () => {
    const lots = book();
    addFace(lots, 10);
    expect(lots.map((item) => item.face)).toEqual([105, 105]);
    expect(lots.map((item) => item.cost)).toEqual([90, 110]);
    addFace(lots, 10, 10);
    expect(lots.map((item) => item.face)).toEqual([110, 110]);
    expect(lots.map((item) => item.cost)).toEqual([95, 115]);
  });
});

describe('policyValue', () => {
  const rows: PolicyRow[] = [
    { basis: 'GAAP', key: 'LOT_RELIEF', value: 'FIFO', bookId: null, positionId: null, validFrom: '2020-01-01' },
    { basis: 'GAAP', key: 'LOT_RELIEF', value: 'LIFO', bookId: 'B1', positionId: null, validFrom: '2020-01-01' },
    { basis: 'GAAP', key: 'LOT_RELIEF', value: 'HIGHEST_COST', bookId: 'B1', positionId: null, validFrom: '2026-06-01' },
    { basis: 'GAAP', key: 'LOT_RELIEF', value: 'SPECIFIC', bookId: null, positionId: 'P9', validFrom: '2020-01-01' },
  ];

  it('takes the narrowest scope, then the latest row in force', () => {
    expect(policyValue(rows, 'GAAP', 'LOT_RELIEF', { bookId: 'B2', positionId: 'P1', date: '2026-07-01' }, 'X')).toBe('FIFO');
    expect(policyValue(rows, 'GAAP', 'LOT_RELIEF', { bookId: 'B1', positionId: 'P1', date: '2026-01-01' }, 'X')).toBe('LIFO');
    expect(policyValue(rows, 'GAAP', 'LOT_RELIEF', { bookId: 'B1', positionId: 'P1', date: '2026-07-01' }, 'X')).toBe('HIGHEST_COST');
    expect(policyValue(rows, 'GAAP', 'LOT_RELIEF', { bookId: 'B1', positionId: 'P9', date: '2026-07-01' }, 'X')).toBe('SPECIFIC');
    expect(policyValue(rows, 'CASH', 'LOT_RELIEF', { bookId: 'B1', positionId: 'P1', date: '2026-07-01' }, 'X')).toBe('X');
  });
});

describe('computeLedger on the Cash basis', () => {
  const events = [
    event('buy', 'BUY', '2026-01-10', 980, { face: 1000 }),
    event('int', 'INTEREST', '2026-03-31', 25),
    event('pay', 'PAYDOWN', '2026-03-31', 250),
    event('sell', 'SELL', '2026-06-30', 760, { face: 750 }),
  ];

  it('books every event in balance and keeps lots to the cent', () => {
    const result = run(events);
    expect(result.flags).toEqual([]);
    for (const entry of result.entries) expect(sum(entry.lines.map((line) => line.amount))).toBe(0);
    expect(result.lots).toHaveLength(1);
    expect(result.lots[0]).toMatchObject({ face: 0, cost: 0 });
  });

  it('works out realized gain from the lots', () => {
    const result = run(events);
    // Paydown: 250 face at 0.98 cost = 245 relieved, 5 gain. Sale: 750 face, 735 cost, 760 proceeds, 25 gain.
    expect(result.reliefs.map((relief) => [relief.eventId, relief.cost, relief.gain])).toEqual([['pay', 245, 5], ['sell', 735, 25]]);
    const tb = trialBalance(linesOf(result.entries), STANDARD_ACCOUNTS, '2026-12-31');
    expect(tb.balances).toBe(true);
    const balance = (code: string) => tb.rows.find((row) => row.account === code)?.balance ?? 0;
    expect(balance('1000')).toBe(money(-980 + 25 + 250 + 760));
    expect(balance('1200')).toBe(0);
    expect(balance('4000')).toBe(-25);
    expect(balance('4500')).toBe(-30);
  });

  it('daily P&L reads income as positive, by cause', () => {
    const { days, total } = dailyPnl(linesOf(run(events).entries), STANDARD_ACCOUNTS, '2026-01-01', '2026-12-31');
    expect(days.map((day) => [day.date, day.reported])).toEqual([['2026-03-31', 30], ['2026-06-30', 25]]);
    expect(days[0].byCause).toEqual({ INTEREST_INCOME: 25, REALIZED_GAIN: 5 });
    expect(total).toBe(55);
  });

  it('a cash basis books on the settle date', () => {
    const result = run([event('buy', 'BUY', '2026-01-10', 100, { face: 100, settleDate: '2026-01-15' })]);
    expect(result.entries[0].accountingDate).toBe('2026-01-15');
    const gaap = run([event('buy', 'BUY', '2026-01-10', 100, { face: 100, settleDate: '2026-01-15' })], GAAP);
    expect(gaap.entries[0].accountingDate).toBe('2026-01-10');
  });

  it('flags a buy with no face, and a paydown with no lots', () => {
    const result = run([event('buy', 'BUY', '2026-01-10', 100), event('pay', 'PAYDOWN', '2026-01-05', 10, { positionId: 'P2' })]);
    expect(result.flags.map((flag) => flag.kind).sort()).toEqual(['FACE_ASSUMED_PAR', 'NO_LOTS']);
  });

  it('PIK adds face but posts nothing on Cash, and on GAAP moves the PIK receivable into cost', () => {
    const pik = [event('buy', 'BUY', '2026-01-10', 1000, { face: 1000 }), event('pik', 'PIK', '2026-03-31', 20, { face: 20 })];
    const cash = run(pik);
    expect(cash.lots[0].face).toBe(1020);
    expect(cash.entries.map((entry) => entry.eventId)).toEqual(['buy']);
    expect(cash.flags).toEqual([]);
    const gaap = run(pik, GAAP);
    expect(gaap.entries.find((entry) => entry.eventId === 'pik')?.lines.map((line) => [line.account, line.amount])).toEqual([['1200', 20], ['1150', -20]]);
  });

  it('a manual journal must balance and may not touch a control account', () => {
    const ok = run([event('m1', 'MANUAL', '2026-02-01', 0, { lines: [{ role: 'CASH', amount: 5 }, { role: 'FEE_INCOME', amount: -5 }] })]);
    expect(ok.entries[0]).toMatchObject({ kind: 'MANUAL' });
    const control = run([event('m2', 'MANUAL', '2026-02-01', 0, { lines: [{ role: 'INVESTMENT_COST', amount: 5 }, { role: 'CASH', amount: -5 }] })]);
    expect(control.entries).toEqual([]);
    expect(control.flags[0].kind).toBe('NO_ACCOUNT');
    const off = run([event('m3', 'MANUAL', '2026-02-01', 0, { lines: [{ role: 'CASH', amount: 5 }, { role: 'FEE_INCOME', amount: -4 }] })]);
    expect(off.flags[0].kind).toBe('UNBALANCED');
  });

  it('flags an event type it does not know', () => {
    expect(run([event('x', 'NOPE', '2026-01-01', 1)]).flags[0].kind).toBe('UNKNOWN_TYPE');
  });

  it('holdings sum lots and reliefs per position', () => {
    const result = run(events.slice(0, 3));
    expect(holdings(result.lots, result.reliefs)).toEqual([
      { positionId: 'P1', lots: 1, openLots: 1, face: 750, cost: 735, amortized: 0, realizedGain: 5, proceeds: 250, currency: 'USD' },
    ]);
  });
});

describe('splitAtLock', () => {
  const entries = (interest: number) => run([
    event('buy', 'BUY', '2026-01-10', 1000, { face: 1000 }),
    event('int', 'INTEREST', '2026-01-20', interest),
    event('int2', 'INTEREST', '2026-02-05', 10),
  ]).entries;

  it('keeps open days whole when nothing locked moved', () => {
    const posted = linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31')).map((line) => ({ ...line, role: '' }));
    const { open, adjustments } = splitAtLock(entries(25), posted, '2026-01-31', 'B1', 'CASH');
    expect(open.map((entry) => entry.eventId)).toEqual(['int2']);
    expect(adjustments).toEqual([]);
  });

  it('books a change to a locked day as a prior-day adjustment on the first open day', () => {
    const posted = linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31')).map((line) => ({ ...line, role: '' }));
    const { adjustments } = splitAtLock(entries(30), posted, '2026-01-31', 'B1', 'CASH');
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({ accountingDate: '2026-02-01', adjustsDate: '2026-01-20', kind: 'PRIOR_DAY' });
    expect(adjustments[0].lines.map((line) => [line.account, line.amount])).toEqual([['1000', 5], ['4000', -5]]);

    // It counts on the day it adjusts, As Of that day, with the day it was booked; not on the day it was booked.
    const january = dailyPnl(linesOf(adjustments), STANDARD_ACCOUNTS, '2026-01-01', '2026-01-31');
    expect(january.days[0]).toMatchObject({ date: '2026-01-20', today: 0, reported: 5, priorDayAdjustments: [{ bookedOn: '2026-02-01', amount: 5 }] });
    expect(dailyPnl(linesOf(adjustments), STANDARD_ACCOUNTS, '2026-02-01', '2026-02-01').days).toEqual([]);
  });

  it('shows a backdated booking in the trial balance As Of the month end it belongs to, after the month was locked', () => {
    const posted = linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31')).map((line) => ({ ...line, role: '' }));
    const { adjustments } = splitAtLock(entries(30), posted, '2026-01-31', 'B1', 'CASH');
    const ledger = [...linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31')), ...linesOf(adjustments)];
    const before = linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31'));
    const cash = (lines: LedgerLine[], asOf: string) => trialBalance(lines, STANDARD_ACCOUNTS, asOf).rows.find((row) => row.account === '1000')?.balance || 0;
    // Read As Of the January month end, the 5 booked on 1 February for 20 January is in.
    expect(money(cash(ledger, '2026-01-31') - cash(before, '2026-01-31'))).toBe(5);
    // Not As Of a day before the one it adjusts.
    expect(cash(ledger, '2026-01-19')).toBe(cash(before, '2026-01-19'));
  });

  it('counts an adjustment already posted toward the day it adjusts', () => {
    const first = linesOf(entries(25).filter((entry) => entry.accountingDate <= '2026-01-31')).map((line) => ({ ...line, role: '' }));
    const adjustment = splitAtLock(entries(30), first, '2026-01-31', 'B1', 'CASH').adjustments;
    const posted = [...first, ...linesOf(adjustment).map((line) => ({ ...line, role: '' }))];
    expect(splitAtLock(entries(30), posted, '2026-02-01', 'B1', 'CASH').adjustments).toEqual([]);
  });

  it('nextDay crosses month and year ends', () => {
    expect(nextDay('2026-02-28')).toBe('2026-03-01');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
  });
});

describe('events from cash flows', () => {
  const flow = (id: string, type: string, amount: number, date = '2026-03-31') =>
    ({ id, code: `CF-${id}`, positionId: 'P1', bookId: 'B1', date, type, amount, currency: 'USD' });

  it('maps each cash flow type to its event type, amount positive', () => {
    const { events, skipped } = eventsFromCashFlows(
      [flow('1', 'PURCHASE', -1000), flow('2', 'Interest', 25), flow('3', 'REPAYMENT', 100), flow('4', 'UNREALIZED', 5), flow('5', 'MYSTERY', 5), flow('6', 'FEE', 0)],
      STANDARD_EVENT_TYPES,
    );
    expect(events.map((item) => [item.id, item.typeCode, item.amount])).toEqual([['cf:1', 'BUY', 1000], ['cf:2', 'INTEREST', 25], ['cf:3', 'PAYDOWN', 100]]);
    expect(skipped.map((item) => item.id)).toEqual(['4', '5', '6']);
    expect(skipped[0].reason).toMatch(/valuation/);
    expect(skipped[1].reason).toMatch(/No event type takes/);
  });

  it('opens a position at cost, with its face', () => {
    const [opening] = openingEvents([
      { positionId: 'P1', bookId: 'B1', date: '2025-12-31', face: 1000, cost: 970, currency: 'USD' },
      { positionId: 'P2', bookId: 'B1', date: '2025-12-31', face: null, cost: null, currency: 'USD' },
    ], 'OPENING');
    expect(opening).toMatchObject({ id: 'open:B1:P1', amount: 970, face: 1000 });
    const result = run([opening, event('pay', 'PAYDOWN', '2026-03-31', 500)]);
    expect(result.flags).toEqual([]);
    expect(result.reliefs[0]).toMatchObject({ cost: 485, gain: 15 });
  });
});

describe('figurePositions', () => {
  it('lists each position the books hold lines or face for, once', async () => {
    const { figurePositions } = await import('./run');
    expect(figurePositions({
      entries: [{ lines: [{ positionId: 'B' }, { positionId: null }, { positionId: 'A' }] }, { lines: [{ positionId: 'B' }] }],
      faceMoves: [{ positionId: 'C' }],
    } as never)).toEqual(['A', 'B', 'C']);
  });
});
