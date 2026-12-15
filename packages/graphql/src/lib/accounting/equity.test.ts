import { describe, expect, it } from 'vitest';
import { isEquityInstrument, positionAccrualTerms, type PositionAccrualTerms } from './accruals';
import { eventsFromCashFlows, type CashFlowFact } from './cash-events';
import { computeLedger, type LedgerResult } from './ledger';
import { money } from './money';
import { positionRolls } from './rollforward';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES,
} from './standard-setup';
import type { AccountingEvent, PolicyRow } from './types';

const CASH = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const GAAP = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;

const event = (id: string, typeCode: string, date: string, amount: number, extra: Partial<AccountingEvent> = {}): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'COMMON', effectiveDate: date, settleDate: date, amount, face: null, currency: 'USD',
  source: { kind: 'TEST', id }, ...extra,
});

const security = (type: string) => ({ id: `S-${type}`, name: type, attributes: { INSTRUMENT_TYPE: type } });
const equityTerms = (positionId: string, extra: Partial<Parameters<typeof positionAccrualTerms>[0]> = {}): PositionAccrualTerms =>
  positionAccrualTerms({ positionId, name: positionId, startDate: '2025-12-31', coupon: null, security: security('COMMON_EQUITY'), contracts: [], nonAccrual: false, ...extra });

const run = (events: AccountingEvent[], basis = GAAP, options: { policies?: PolicyRow[]; terms?: Map<string, PositionAccrualTerms>; through?: string } = {}) => computeLedger({
  basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: options.policies || [],
  rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
  accrual: { from: '2026-01-01', through: options.through || '2026-12-31', terms: options.terms || new Map([['COMMON', equityTerms('COMMON')], ['PREF', equityTerms('PREF', { security: security('PREFERRED_EQUITY') })]]), market: { curves: [], flat: null } },
});

/** Closing balance of an account: debit positive. */
const balance = (result: LedgerResult, account: string, positionId?: string) => money(result.entries.flatMap((entry) => entry.lines)
  .filter((line) => line.account === account && (!positionId || line.positionId === positionId)).reduce((sum, line) => sum + line.amount, 0));
const balanced = (result: LedgerResult) => result.entries.every((entry) => Math.round(entry.lines.reduce((sum, line) => sum + line.amount, 0) * 100) === 0);
const lotsOf = (result: LedgerResult, positionId = 'COMMON') => result.lots.filter((lot) => lot.positionId === positionId).map((lot) => ({ id: lot.id, shares: lot.face, cost: lot.cost }));
const kinds = (result: LedgerResult) => result.flags.map((flag) => flag.kind);

describe('equity is told from debt by the instrument type', () => {
  it('reads the usual names', () => {
    for (const type of ['EQUITY', 'common equity', 'Preferred-Equity', 'WARRANT']) expect(isEquityInstrument(type), type).toBe(true);
    for (const type of ['LOAN', 'BOND', '', null, undefined]) expect(isEquityInstrument(type), String(type)).toBe(false);
  });

  it('cost does not amortize towards the number of shares, and nothing is flagged for want of a maturity', () => {
    const result = run([event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 })]);
    expect(result.amortization.every((segment) => segment.amount === 0)).toBe(true);
    expect(balance(result, '1210')).toBe(0);
    expect(kinds(result)).toEqual([]);
    expect(result.segments.every((segment) => segment.cash === 0 && segment.pik === 0)).toBe(true);
  });

  it('a purchase with no number of shares is flagged in words about shares', () => {
    const result = run([event('close1', 'BUY', '2026-01-15', 10_000_000)]);
    expect(result.flags.find((flag) => flag.kind === 'FACE_ASSUMED_PAR')?.message).toMatch(/no number of shares/);
  });
});

describe('closes: each is a lot of its own', () => {
  const closes = [
    event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 }),
    event('close2', 'BUY', '2026-04-15', 6_000_000, { face: 500_000 }),
  ];

  it('two closes at different prices keep their own shares, cost and dates', () => {
    const result = run(closes);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 1_000_000, cost: 10_000_000 }, { id: 'close2', shares: 500_000, cost: 6_000_000 }]);
    expect(result.lots.map((lot) => lot.tradeDate)).toEqual(['2026-01-15', '2026-04-15']);
    expect(balance(result, '1200')).toBe(16_000_000);
    expect(balance(result, '1000')).toBe(-16_000_000);
  });

  it('deal costs are capitalized into the lots held by shares; a cost paid before the first close waits for it', () => {
    const result = run([event('legal', 'TRANSACTION_COST', '2026-01-10', 150_000), ...closes, event('more', 'TRANSACTION_COST', '2026-05-01', 30_000)]);
    // 150,000 into the first close's lot; 30,000 over 1,000,000 and 500,000 shares.
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 1_000_000, cost: 10_170_000 }, { id: 'close2', shares: 500_000, cost: 6_010_000 }]);
    expect(balance(result, '1200')).toBe(16_180_000);
    expect(money(result.lots.reduce((sum, lot) => sum + lot.cost, 0))).toBe(balance(result, '1200'));
    expect(kinds(result)).toEqual([]);
  });

  it('a cost with no close after it is flagged, not lost', () => {
    const result = run([event('legal', 'TRANSACTION_COST', '2026-01-10', 150_000)]);
    expect(kinds(result)).toEqual(['COST_PENDING']);
    expect(balance(result, '1200')).toBe(150_000);
  });

  it('a deal that did not close is an expense', () => {
    const result = run([event('broken', 'DEAL_EXPENSE', '2026-01-10', 80_000)]);
    expect(balance(result, '5710')).toBe(80_000);
    expect(balance(result, '1000')).toBe(-80_000);
  });
});

describe('partial realizations', () => {
  const closes = [
    event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 }),
    event('close2', 'BUY', '2026-04-15', 6_000_000, { face: 500_000 }),
  ];

  it('a partial sale relieves the oldest close first and realizes proceeds over its cost', () => {
    const result = run([...closes, event('sale', 'SELL', '2026-09-01', 9_000_000, { face: 600_000 })]);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 400_000, cost: 4_000_000 }, { id: 'close2', shares: 500_000, cost: 6_000_000 }]);
    expect(balance(result, '4500')).toBe(-3_000_000);
    expect(result.reliefs).toHaveLength(1);
    expect(result.reliefs[0]).toMatchObject({ lotId: 'close1', face: 600_000, cost: 6_000_000, proceeds: 9_000_000, gain: 3_000_000 });
  });

  it('a sale can name the close it comes out of, and the lot relief election changes which it is', () => {
    const named = run([...closes, event('sale', 'SELL', '2026-09-01', 4_500_000, { face: 300_000, lotIds: ['close2'] })], GAAP,
      { policies: [{ basis: 'GAAP', key: 'LOT_RELIEF', value: 'SPECIFIC', bookId: null, positionId: null, validFrom: '2020-01-01' }] });
    expect(named.reliefs[0]).toMatchObject({ lotId: 'close2', cost: 3_600_000, gain: 900_000 });
    const average = run([...closes, event('sale', 'SELL', '2026-09-01', 4_500_000, { face: 300_000 })], GAAP,
      { policies: [{ basis: 'GAAP', key: 'LOT_RELIEF', value: 'AVERAGE', bookId: null, positionId: null, validFrom: '2020-01-01' }] });
    expect(money(average.reliefs.reduce((sum, relief) => sum + relief.cost, 0))).toBe(3_200_000);
  });

  it('a mark is unrealized, and a partial sale reverses the unrealized on the shares sold', () => {
    const result = run([...closes, event('mark', 'MARK', '2026-06-30', 24_000_000), event('sale', 'SELL', '2026-09-01', 9_000_000, { face: 600_000 })]);
    // 8,000,000 unrealized on 1,500,000 shares; 600,000 sold reverses 3,200,000.
    expect(balance(result, '1300')).toBe(4_800_000);
    expect(balance(result, '4600')).toBe(-4_800_000);
    expect(balance(result, '4500')).toBe(-3_000_000);
    expect(balanced(result)).toBe(true);
  });

  it('proceeds held in escrow are a receivable and part of the gain on GAAP; the release settles it and a shortfall is a loss', () => {
    const result = run([
      ...closes,
      event('sale', 'SELL', '2026-09-01', 8_100_000, { face: 600_000, deferredProceeds: 900_000 }),
      event('release', 'ESCROW_RELEASE', '2026-11-01', 700_000),
      event('claim', 'ESCROW_WRITE_OFF', '2026-11-02', 200_000),
    ]);
    expect(result.reliefs[0]).toMatchObject({ proceeds: 9_000_000, gain: 3_000_000 });
    expect(balance(result, '1140')).toBe(0);
    // 3,000,000 on the sale less 200,000 of escrow that was claimed.
    expect(balance(result, '4500')).toBe(-2_800_000);
    expect(balance(result, '1000')).toBe(-16_000_000 + 8_100_000 + 700_000);
    expect(result.entries.find((entry) => entry.eventId === 'sale')?.description).toMatch(/held in escrow/);
    expect(kinds(result)).toEqual([]);
  });

  it('Cash takes escrow when it comes in: the same total gain, later, and the write-off posts nothing', () => {
    const result = run([
      ...closes,
      event('sale', 'SELL', '2026-09-01', 8_100_000, { face: 600_000, deferredProceeds: 900_000 }),
      event('release', 'ESCROW_RELEASE', '2026-11-01', 700_000),
      event('claim', 'ESCROW_WRITE_OFF', '2026-11-02', 200_000),
    ], CASH);
    expect(result.reliefs[0]).toMatchObject({ proceeds: 8_100_000, gain: 2_100_000 });
    expect(balance(result, '1140')).toBe(0);
    expect(balance(result, '4500')).toBe(-2_800_000);
    expect(kinds(result)).toEqual([]);
  });

  it('an escrow release beyond what the sale booked is more gain, and so is an earn-out; a cost of selling is less', () => {
    const result = run([
      ...closes,
      event('sale', 'SELL', '2026-09-01', 8_100_000, { face: 600_000, deferredProceeds: 900_000 }),
      event('release', 'ESCROW_RELEASE', '2026-11-01', 1_000_000),
      event('earnout', 'EARNOUT', '2026-12-01', 250_000),
      event('fees', 'SALE_COST', '2026-09-01', 50_000),
    ]);
    expect(balance(result, '1140')).toBe(0);
    expect(balance(result, '4500')).toBe(-(3_000_000 + 100_000 + 250_000 - 50_000));
  });

  it('a return of capital comes off each lot by its shares and moves no shares; beyond a lot\'s cost it is a gain', () => {
    const result = run([...closes, event('roc', 'RETURN_OF_CAPITAL', '2026-08-01', 3_000_000)]);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 1_000_000, cost: 8_000_000 }, { id: 'close2', shares: 500_000, cost: 5_000_000 }]);
    expect(balance(result, '4500')).toBe(0);
    expect(balance(result, '1200')).toBe(13_000_000);

    // A cheap first close: its lot's cost runs out before the dear second close's does.
    const cheap = run([
      event('close1', 'BUY', '2026-01-15', 1_000_000, { face: 1_000_000 }),
      event('close2', 'BUY', '2026-04-15', 6_000_000, { face: 500_000 }),
      event('recap', 'RETURN_OF_CAPITAL', '2026-08-01', 3_000_000),
    ]);
    expect(lotsOf(cheap)).toEqual([{ id: 'close1', shares: 1_000_000, cost: 0 }, { id: 'close2', shares: 500_000, cost: 5_000_000 }]);
    expect(balance(cheap, '4500')).toBe(-1_000_000);
    expect(cheap.reliefs.map((relief) => [relief.lotId, relief.face, relief.cost, relief.gain])).toEqual([['close1', 0, 1_000_000, 1_000_000], ['close2', 0, 1_000_000, 0]]);
    expect(money(cheap.lots.reduce((sum, lot) => sum + lot.cost, 0))).toBe(balance(cheap, '1200'));
    expect(balanced(cheap)).toBe(true);
  });

  it('a redemption is a sale to the issuer', () => {
    const result = run([...closes, event('redeem', 'REDEMPTION', '2026-09-01', 5_500_000, { face: 500_000 })]);
    expect(result.reliefs[0]).toMatchObject({ lotId: 'close1', cost: 5_000_000, gain: 500_000 });
  });

  it('a write-off that names no shares takes all of them for nothing, and reverses the unrealized loss', () => {
    const result = run([...closes, event('mark', 'MARK', '2026-06-30', 2_000_000), event('gone', 'WRITE_OFF', '2026-10-01', 0)]);
    expect(result.lots.every((lot) => lot.face === 0 && lot.cost === 0)).toBe(true);
    expect(balance(result, '1200')).toBe(0);
    expect(balance(result, '1300')).toBe(0);
    expect(balance(result, '4500')).toBe(16_000_000);
    expect(balance(result, '4600')).toBe(0);
    expect(kinds(result)).toEqual([]);
  });

  it('a full exit after partial realizations leaves nothing held, and the books balance', () => {
    const result = run([
      event('legal', 'TRANSACTION_COST', '2026-01-10', 150_000),
      ...closes,
      event('roc', 'RETURN_OF_CAPITAL', '2026-05-01', 1_500_000),
      event('sale1', 'SELL', '2026-07-01', 7_000_000, { face: 500_000 }),
      event('mark', 'MARK', '2026-09-30', 20_000_000),
      event('exit', 'SELL', '2026-11-15', 19_000_000, { face: 1_000_000, deferredProceeds: 1_000_000 }),
      event('release', 'ESCROW_RELEASE', '2026-12-15', 1_000_000),
    ]);
    expect(result.lots.every((lot) => lot.face === 0 && lot.cost === 0)).toBe(true);
    expect(balance(result, '1200')).toBe(0);
    expect(balance(result, '1300')).toBe(0);
    expect(balance(result, '1140')).toBe(0);
    const cashIn = money(1_500_000 + 7_000_000 + 19_000_000 + 1_000_000 - 16_150_000);
    expect(balance(result, '1000')).toBe(cashIn);
    expect(balance(result, '4500')).toBe(-cashIn);
    expect(balanced(result)).toBe(true);
    expect(kinds(result)).toEqual([]);
  });
});

describe('shares that change with no cost', () => {
  const closes = [
    event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 }),
    event('close2', 'BUY', '2026-04-15', 6_000_000, { face: 500_000 }),
  ];

  it('a split adds shares to each lot pro rata, posts nothing, and a later sale relieves at the new cost a share', () => {
    const result = run([...closes, event('split', 'STOCK_SPLIT', '2026-06-01', 0, { face: 1_500_000 }), event('sale', 'SELL', '2026-09-01', 5_000_000, { face: 1_000_000 })]);
    expect(result.entries.some((entry) => entry.eventId === 'split')).toBe(false);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 1_000_000, cost: 5_000_000 }, { id: 'close2', shares: 1_000_000, cost: 6_000_000 }]);
    expect(result.reliefs[0]).toMatchObject({ cost: 5_000_000, gain: 0 });
  });

  it('a reverse split takes shares out pro rata and leaves cost; one that would take them all is refused', () => {
    const result = run([...closes, event('reverse', 'REVERSE_SPLIT', '2026-06-01', 0, { face: 750_000 })]);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 500_000, cost: 10_000_000 }, { id: 'close2', shares: 250_000, cost: 6_000_000 }]);
    const all = run([...closes, event('reverse', 'REVERSE_SPLIT', '2026-06-01', 0, { face: 1_500_000 })]);
    expect(kinds(all)).toEqual(['OVER_RELIEVED']);
    expect(lotsOf(all).map((lot) => lot.shares)).toEqual([1_000_000, 500_000]);
  });

  it('a split with no number of shares is flagged and changes nothing', () => {
    expect(kinds(run([...closes, event('split', 'STOCK_SPLIT', '2026-06-01', 0)]))).toEqual(['NO_SHARES']);
  });

  it('a split cash flow needs no amount, and a write-off cash flow none either', () => {
    const flow = (id: string, type: string, extra: Partial<CashFlowFact> = {}): CashFlowFact => ({ id, code: id, positionId: 'COMMON', bookId: 'B1', date: '2026-06-01', type, amount: Number.NaN, currency: 'USD', ...extra });
    const made = eventsFromCashFlows([flow('s', 'Stock split', { face: 1_500_000 }), flow('w', 'WRITE_OFF'), flow('d', 'DIVIDEND'), flow('e', 'SALE', { amount: 100, face: 10, deferredProceeds: 25 })], STANDARD_EVENT_TYPES);
    expect(made.events.map((item) => [item.typeCode, item.amount, item.face, item.deferredProceeds ?? null])).toEqual([['STOCK_SPLIT', 0, 1_500_000, null], ['WRITE_OFF', 0, null, null], ['SELL', 100, 10, 25]]);
    expect(made.skipped.map((item) => item.reason)).toEqual(['No amount.']);
  });
});

describe('dividends', () => {
  const held = event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 });

  it('GAAP takes a dividend when declared; the cash and the tax withheld settle the receivable', () => {
    const result = run([held, event('declared', 'DIVIDEND_DECLARED', '2026-03-01', 100_000), event('paid', 'DIVIDEND', '2026-03-20', 85_000), event('tax', 'WITHHOLDING_TAX', '2026-03-20', 15_000)]);
    expect(balance(result, '4200')).toBe(-100_000);
    expect(balance(result, '1130')).toBe(0);
    expect(balance(result, '5700')).toBe(15_000);
    expect(balance(result, '1000')).toBe(-10_000_000 + 85_000);
    expect(result.entries.find((entry) => entry.eventId === 'declared')?.accountingDate).toBe('2026-03-01');
  });

  it('a dividend nobody declared is income when it is received, on both bases', () => {
    for (const basis of [GAAP, CASH]) {
      const result = run([held, event('paid', 'DIVIDEND', '2026-03-20', 85_000), event('tax', 'WITHHOLDING_TAX', '2026-03-20', 15_000)], basis);
      expect(balance(result, '4200'), basis.code).toBe(-100_000);
      expect(balance(result, '1130'), basis.code).toBe(0);
      expect(balance(result, '5700'), basis.code).toBe(15_000);
    }
  });

  it('Cash ignores the declaration, and more cash than was declared is income for the rest', () => {
    const events = [held, event('declared', 'DIVIDEND_DECLARED', '2026-03-01', 100_000), event('paid', 'DIVIDEND', '2026-03-20', 120_000)];
    const cash = run(events, CASH);
    expect(cash.entries.some((entry) => entry.eventId === 'declared')).toBe(false);
    expect(balance(cash, '4200')).toBe(-120_000);
    const gaap = run(events);
    expect(balance(gaap, '4200')).toBe(-120_000);
    expect(balance(gaap, '1130')).toBe(0);
  });

  it('a declared dividend that is never paid is written off against income', () => {
    const result = run([held, event('declared', 'DIVIDEND_DECLARED', '2026-03-01', 100_000), event('paid', 'DIVIDEND', '2026-03-20', 60_000), event('off', 'DIVIDEND_WRITE_OFF', '2026-06-30', 40_000)]);
    expect(balance(result, '1130')).toBe(0);
    expect(balance(result, '4200')).toBe(-60_000);
    expect(kinds(run([held, event('off', 'DIVIDEND_WRITE_OFF', '2026-06-30', 40_000)], CASH))).toEqual([]);
  });

  it('a dividend paid in shares at a value is income and cost on GAAP; a stock dividend is a split', () => {
    const result = run([held, event('inkind', 'PIK_DIVIDEND', '2026-06-30', 500_000, { face: 50_000 })]);
    expect(lotsOf(result)).toEqual([{ id: 'close1', shares: 1_050_000, cost: 10_500_000 }]);
    expect(balance(result, '4210')).toBe(-500_000);
    const cash = run([held, event('inkind', 'PIK_DIVIDEND', '2026-06-30', 500_000, { face: 50_000 })], CASH);
    expect(lotsOf(cash)).toEqual([{ id: 'close1', shares: 1_050_000, cost: 10_000_000 }]);
    expect(cash.entries.some((entry) => entry.eventId === 'inkind')).toBe(false);
  });
});

describe('share classes: each is a position, and one converts into another at carrying value', () => {
  it('preferred converts into common with its cost, trade date and unrealized, and a new number of shares', () => {
    const result = run([
      event('pref', 'BUY', '2026-01-15', 5_000_000, { positionId: 'PREF', face: 50_000 }),
      event('common', 'BUY', '2026-02-01', 2_000_000, { face: 400_000 }),
      event('mark', 'MARK', '2026-06-30', 6_500_000, { positionId: 'PREF' }),
      event('out', 'CONVERSION_OUT', '2026-09-01', 0, { positionId: 'PREF', face: 50_000 }),
      event('in', 'CONVERSION_IN', '2026-09-01', 0, { carryFrom: 'out', face: 1_000_000 }),
    ]);
    expect(lotsOf(result, 'PREF')).toEqual([{ id: 'pref', shares: 0, cost: 0 }]);
    expect(lotsOf(result)).toEqual([{ id: 'common', shares: 400_000, cost: 2_000_000 }, { id: 'in:pref', shares: 1_000_000, cost: 5_000_000 }]);
    expect(result.lots.find((lot) => lot.id === 'in:pref')?.tradeDate).toBe('2026-01-15');
    expect(balance(result, '1200', 'PREF')).toBe(0);
    expect(balance(result, '1200', 'COMMON')).toBe(7_000_000);
    expect(balance(result, '1300', 'COMMON')).toBe(1_500_000);
    expect(balance(result, '1190')).toBe(0);
    expect(balance(result, '4500')).toBe(0);
    expect(kinds(result)).toEqual([]);
  });
});

describe('warrants', () => {
  const warrantTerms = new Map([['WARRANT', equityTerms('WARRANT', { security: security('WARRANT') })], ['COMMON', equityTerms('COMMON')]]);
  const held = [
    event('common', 'BUY', '2026-01-15', 2_000_000, { face: 400_000 }),
    event('warrant', 'BUY', '2026-01-15', 300_000, { positionId: 'WARRANT', face: 100_000 }),
  ];
  const go = (events: AccountingEvent[], basis = GAAP) => run(events, basis, { terms: warrantTerms });

  it('an exercise for cash puts the warrant\'s cost and the strike into the shares received, held from the exercise, and leaves the other lots alone', () => {
    const result = go([
      ...held,
      event('mark', 'MARK', '2026-06-30', 500_000, { positionId: 'WARRANT' }),
      event('out', 'EXERCISE_OUT', '2026-09-01', 0, { positionId: 'WARRANT', face: 100_000 }),
      event('in', 'EXERCISE_IN', '2026-09-01', 1_000_000, { carryFrom: 'out', face: 100_000 }),
    ]);
    expect(lotsOf(result, 'WARRANT')).toEqual([{ id: 'warrant', shares: 0, cost: 0 }]);
    expect(lotsOf(result)).toEqual([{ id: 'common', shares: 400_000, cost: 2_000_000 }, { id: 'in:warrant', shares: 100_000, cost: 1_300_000 }]);
    expect(result.lots.find((lot) => lot.id === 'in:warrant')?.tradeDate).toBe('2026-09-01');
    expect(balance(result, '1200', 'COMMON')).toBe(3_300_000);
    expect(balance(result, '1300', 'COMMON')).toBe(200_000);
    expect(balance(result, '1000')).toBe(-(2_000_000 + 300_000 + 1_000_000));
    expect(balance(result, '1190')).toBe(0);
    expect(balance(result, '4500')).toBe(0);
    expect(balanced(result)).toBe(true);
    expect(kinds(result)).toEqual([]);
  });

  it('a cashless exercise carries the cost into fewer shares and pays nothing; its cash flows need no amount', () => {
    const flow = (id: string, type: string, extra: Partial<CashFlowFact>): CashFlowFact => ({ id, code: id, positionId: 'COMMON', bookId: 'B1', date: '2026-09-01', type, amount: Number.NaN, currency: 'USD', ...extra });
    const made = eventsFromCashFlows([flow('o', 'EXERCISE_OUT', { positionId: 'WARRANT', face: 100_000 }), flow('i', 'EXERCISE_IN', { face: 60_000, carryFrom: 'o' })], STANDARD_EVENT_TYPES);
    expect(made.skipped).toEqual([]);
    const result = go([...held, ...made.events]);
    expect(lotsOf(result)).toEqual([{ id: 'common', shares: 400_000, cost: 2_000_000 }, { id: 'cf:i:warrant', shares: 60_000, cost: 300_000 }]);
    expect(balance(result, '1000')).toBe(-2_300_000);
  });

  it('part of the warrants can be exercised, and the rest expire worthless', () => {
    const result = go([
      ...held,
      event('out', 'EXERCISE_OUT', '2026-09-01', 0, { positionId: 'WARRANT', face: 40_000 }),
      event('in', 'EXERCISE_IN', '2026-09-01', 400_000, { carryFrom: 'out', face: 40_000 }),
      event('expired', 'WRITE_OFF', '2026-12-01', 0, { positionId: 'WARRANT' }),
    ]);
    expect(lotsOf(result).at(-1)).toEqual({ id: 'in:warrant', shares: 40_000, cost: 520_000 });
    expect(lotsOf(result, 'WARRANT')).toEqual([{ id: 'warrant', shares: 0, cost: 0 }]);
    expect(balance(result, '4500')).toBe(180_000);
    expect(balanced(result)).toBe(true);
  });

  it('a conversion still keeps the original trade date, and Cash books the exercise the same way', () => {
    const cash = go([...held, event('out', 'EXERCISE_OUT', '2026-09-01', 0, { positionId: 'WARRANT', face: 100_000 }), event('in', 'EXERCISE_IN', '2026-09-01', 1_000_000, { carryFrom: 'out', face: 100_000 })], CASH);
    expect(lotsOf(cash).at(-1)).toEqual({ id: 'in:warrant', shares: 100_000, cost: 1_300_000 });
    expect(balance(cash, '1200', 'COMMON')).toBe(3_300_000);
  });
});

describe('preferred equity that accrues by a contract', () => {
  const contract = (attributes: Record<string, string>) => ({ id: 'C1', attributes: { CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_DAY_COUNT: 'ACT_360', ...attributes } });
  const pref = (contracts: ReturnType<typeof contract>[]) => new Map([['PREF', equityTerms('PREF', { security: security('PREFERRED_EQUITY'), contracts })]]);
  const bought = event('pref', 'BUY', '2026-01-01', 4_800_000, { positionId: 'PREF', face: 5_000_000 });

  it('accrues its cash dividend each day into dividends receivable, and the dividend paid settles it in full', () => {
    const terms = pref([contract({ CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '9' })]);
    expect(terms.get('PREF')).toMatchObject({ equity: true, termsFrom: 'CONTRACT' });
    const result = run([bought, event('paid', 'DIVIDEND', '2026-04-01', 112_500, { positionId: 'PREF' })], GAAP, { terms, through: '2026-04-30' });
    // 5,000,000 at 9% for the 120 days of January to April, ACT/360.
    const accrued = money(5_000_000 * 0.09 * 120 / 360);
    expect(balance(result, '4200')).toBe(-accrued);
    expect(balance(result, '4000')).toBe(0);
    expect(balance(result, '1100')).toBe(0);
    expect(balance(result, '1130')).toBe(money(accrued - 112_500));
    // Bought below its liquidation preference: equity does not accrete to it.
    expect(balance(result, '1210')).toBe(0);
    expect(result.flags.filter((flag) => flag.kind === 'NO_MATURITY' || flag.kind === 'NO_POSTING_RULE')).toEqual([]);
    expect(balanced(result)).toBe(true);
  });

  it('a dividend in kind accrues as dividend income and is capitalized into what is held at each period end', () => {
    const terms = pref([contract({ CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '0', CONTRACT_PIK_RATE: '12', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY' })]);
    const result = run([bought], GAAP, { terms, through: '2026-06-30' });
    const income = -balance(result, '4210');
    expect(income).toBeGreaterThan(290_000);
    expect(balance(result, '4300')).toBe(0);
    // What accrued is either still in the PIK receivable or capitalized into cost and face.
    const capitalized = money(balance(result, '1200') - 4_800_000);
    expect(money(capitalized + balance(result, '1150'))).toBe(money(income));
    expect(capitalized).toBeGreaterThan(0);
    expect(money(result.lots[0].face - 5_000_000)).toBe(capitalized);
  });

  it('Cash accrues nothing and takes the dividend when it is paid', () => {
    const terms = pref([contract({ CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '9' })]);
    const result = run([bought, event('paid', 'DIVIDEND', '2026-04-01', 112_500, { positionId: 'PREF' })], CASH, { terms, through: '2026-04-30' });
    expect(balance(result, '4200')).toBe(-112_500);
    expect(balance(result, '1130')).toBe(0);
  });
});

describe('the position roll-forward ties for an equity holding', () => {
  it('cost, receivables, cash and P&L agree through closes, costs, distributions, a declared dividend and a sale with escrow', () => {
    const result = run([
      event('legal', 'TRANSACTION_COST', '2026-01-10', 150_000),
      event('close1', 'BUY', '2026-01-15', 10_000_000, { face: 1_000_000 }),
      event('close2', 'BUY', '2026-04-15', 6_000_000, { face: 500_000 }),
      event('split', 'STOCK_SPLIT', '2026-05-01', 0, { face: 1_500_000 }),
      event('declared', 'DIVIDEND_DECLARED', '2026-05-15', 100_000),
      event('roc', 'RETURN_OF_CAPITAL', '2026-06-01', 1_500_000),
      event('mark', 'MARK', '2026-06-30', 24_000_000),
      event('sale', 'SELL', '2026-09-01', 8_100_000, { face: 1_200_000, deferredProceeds: 900_000 }),
    ]);
    const lines = result.entries.flatMap((entry) => entry.lines.map((line) => ({ bookId: 'B1', positionId: line.positionId, account: line.account, cause: line.cause, amount: line.amount })));
    const rolls = positionRolls({
      basis: 'GAAP', from: '2026-01-01', to: '2026-12-31', opening: [], moves: lines, faceOpening: [],
      faceMoves: result.faceMoves.map((move) => ({ bookId: 'B1', positionId: move.positionId, cause: move.cause, face: move.face })),
      books: [{ bookId: 'B1', bookName: 'Fund', lockedThrough: null }],
    }, STANDARD_ACCOUNTS, STANDARD_ACCOUNT_MAP);
    const roll = rolls.find((item) => item.positionId === 'COMMON')!;
    const closing = (key: string) => roll.balances.find((row) => row.key === key)!.closing;
    expect(roll.untied).toBe(0);
    expect(closing('par')).toBe(1_800_000);
    expect(closing('dividendReceivable')).toBe(100_000);
    expect(closing('escrowReceivable')).toBe(900_000);
    expect(closing('cost')).toBe(money(result.lots.reduce((sum, lot) => sum + lot.cost, 0)));
  });
});
