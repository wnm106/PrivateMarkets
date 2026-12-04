import { describe, expect, it } from 'vitest';
import { positionAccrualTerms, termsIn } from './accruals';
import { FxRates, revaluationDates } from './fx';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, JournalEntry } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const market = { curves: [], flat: null };

// A EUR loan held in a USD book: 12% fixed, Actual/360.
const contracts = [
  { id: 'C1', name: 'Fixed', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_CURRENCY: 'EUR' } },
];
const terms = positionAccrualTerms({ positionId: 'P1', name: 'Euro loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, contracts, maturity: '2030-12-31' });

// USD per EUR.
const QUOTES = [
  { base: 'EUR', quote: 'USD', date: '2026-01-01', rate: 1.10 },
  { base: 'EUR', quote: 'USD', date: '2026-01-31', rate: 1.12 },
  { base: 'EUR', quote: 'USD', date: '2026-02-15', rate: 1.15 },
  { base: 'EUR', quote: 'USD', date: '2026-02-28', rate: 1.08 },
];

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, currency = 'EUR'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency, source: { kind: 'POSITION_CASHFLOW', id: null },
});

const EVENTS = [
  event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000),
  event('cf:int', 'INTEREST', '2026-02-15', 14_666.67),
  event('cf:pay', 'PAYDOWN', '2026-02-20', 500_000, 500_000),
];

function run(basis = gaap, events = EVENTS, quotes = QUOTES, currency = 'EUR') {
  return computeLedger({
    basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-02-28', terms: new Map([['P1', terms]]), market },
    bookCurrency: 'USD', currencies: new Map([['P1', currency]]), fx: new FxRates(quotes, 'USD'),
  });
}

const lines = (entries: readonly JournalEntry[]) => entries.flatMap((entry) => entry.lines);
const balance = (entries: readonly JournalEntry[], account: string) => money(lines(entries).filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));
const localBalance = (entries: readonly JournalEntry[], account: string) => money(lines(entries).filter((line) => line.account === account).reduce((sum, line) => sum + (line.localAmount || 0), 0));
const entryOf = (entries: readonly JournalEntry[], eventId: string) => entries.find((entry) => entry.eventId === eventId)!;
const on = (entry: JournalEntry, account: string) => money(entry.lines.filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));

describe('FX rates', () => {
  const rates = new FxRates([...QUOTES, { base: 'USD', quote: 'GBP', date: '2026-01-15', rate: 0.8 }], 'USD');

  it('are the latest quote on or before the day, inverted when quoted the other way', () => {
    expect(rates.rate('EUR', '2026-01-30')).toEqual({ rate: 1.10, date: '2026-01-01' });
    expect(rates.rate('EUR', '2026-01-31')).toEqual({ rate: 1.12, date: '2026-01-31' });
    expect(rates.rate('GBP', '2026-02-01')?.rate).toBeCloseTo(1.25, 10);
    expect(rates.rate('USD', '2026-02-01')).toEqual({ rate: 1, date: '2026-02-01' });
    expect(rates.rate('EUR', '2025-12-31')).toBeNull();
  });

  it('cross through USD for a book in another currency', () => {
    const gbpBook = new FxRates([...QUOTES, { base: 'GBP', quote: 'USD', date: '2026-01-01', rate: 1.25 }], 'GBP');
    expect(gbpBook.rate('EUR', '2026-01-10')?.rate).toBeCloseTo(1.10 / 1.25, 10);
  });

  it('revalue at each month end and the last day', () => {
    expect(revaluationDates('2026-01-01', '2026-03-15')).toEqual(['2026-01-31', '2026-02-28', '2026-03-15']);
    expect(revaluationDates('2026-01-01', '2026-01-31')).toEqual(['2026-01-31']);
  });
});

describe('a EUR loan in a USD book', () => {
  const result = run();
  const { entries } = result;

  it('every entry balances in book currency', () => {
    for (const entry of entries) expect(Math.abs(money(entry.lines.reduce((sum, line) => sum + line.amount, 0)))).toBe(0);
    expect(result.flags.filter((flag) => flag.kind === 'NO_FX_RATE' || flag.kind === 'UNBALANCED')).toEqual([]);
  });

  it('a purchase is booked at the day\'s rate, and its lines keep the euro amount', () => {
    const buy = entryOf(entries, 'cf:buy');
    const costLine = buy.lines.find((line) => line.account === '1200')!;
    expect(costLine).toMatchObject({ amount: 1_100_000, localAmount: 1_000_000, currency: 'EUR' });
    expect(on(buy, '1000')).toBe(-1_100_000);
    expect(result.lots[0]).toMatchObject({ currency: 'EUR', cost: 500_000, face: 500_000 });
  });

  it('a paydown relieves cost at the rate it was booked at; the gap to today\'s rate is realized FX', () => {
    const pay = entryOf(entries, 'cf:pay');
    expect(on(pay, '1000')).toBe(575_000);
    expect(on(pay, '1200')).toBe(-550_000);
    expect(on(pay, '4510')).toBe(-25_000);
    expect(on(pay, '4500')).toBe(0);
    expect(result.reliefs[0]).toMatchObject({ gain: 0, fxGain: 25_000 });
    // Half the unrealized FX on the loan goes with the half repaid.
    expect(pay.lines.filter((line) => line.cause === 'FX_UNREALIZED_REVERSED').map((line) => [line.account, line.amount])).toEqual([['1300', -10_000], ['4610', 10_000]]);
  });

  it('interest received settles the receivable at the rates it accrued at; the difference is realized FX', () => {
    const received = entryOf(entries, 'cf:int');
    expect(on(received, '1000')).toBe(16_866.67);
    // About 633.33: 9,666.67 accrued at 1.10 and 5,000.00 at 1.12, received at 1.15; each day's accrual is translated to the cent.
    expect(Math.abs(on(received, '4510') + 633.33)).toBeLessThan(0.2);
    // The January revaluation of what was receivable is reversed with it.
    expect(received.lines.some((line) => line.account === '1100' && line.cause === 'FX_UNREALIZED_REVERSED')).toBe(true);
  });

  it('what is held at a month end is revalued: the loan through unrealized appreciation, the receivable in its own account', () => {
    const january = entries.find((entry) => entry.key === 'fx-revaluation:2026-01-31')!;
    expect(january.lines.filter((line) => line.account === '1300').map((line) => line.amount)).toEqual([20_000]);
    const february = entries.find((entry) => entry.key === 'fx-revaluation:2026-02-28')!;
    expect(february.lines.filter((line) => line.account === '1300').map((line) => line.amount)).toEqual([-20_000]);
    // At the end the loan is worth its euros at the last rate; the receivable too.
    expect(money(balance(entries, '1200') + balance(entries, '1300'))).toBe(540_000);
    expect(balance(entries, '1100')).toBe(money(localBalance(entries, '1100') * 1.08));
  });

  it('the book currency P&L adds up: interest at the rates it accrued, FX realized and unrealized', () => {
    const fx = money(-(balance(entries, '4510') + balance(entries, '4610')));
    const income = money(-balance(entries, '4000'));
    const assets = money(['1000', '1100', '1200', '1300'].reduce((sum, account) => sum + balance(entries, account), 0));
    expect(money(income + fx)).toBe(assets);
  });

  it('a cash basis converts at each day\'s rate and revalues nothing', () => {
    const cashEntries = run(cash).entries;
    expect(cashEntries.some((entry) => entry.key.startsWith('fx-revaluation'))).toBe(false);
    expect(on(entryOf(cashEntries, 'cf:int'), '4000')).toBe(-16_866.67);
    expect(on(entryOf(cashEntries, 'cf:pay'), '4510')).toBe(-25_000);
  });

  it('a day with no rate on file is left out and flagged', () => {
    const late = run(gaap, EVENTS, QUOTES.filter((quote) => quote.date >= '2026-01-31'));
    expect(late.flags.some((flag) => flag.kind === 'NO_FX_RATE')).toBe(true);
    expect(late.entries.some((entry) => entry.eventId === 'cf:buy')).toBe(false);
  });

  it('a book with nothing in another currency is left as it was', () => {
    const usd = run(gaap, EVENTS.map((item) => ({ ...item, currency: 'USD' })), [], 'USD');
    expect(usd.flags.some((flag) => flag.kind === 'NO_FX_RATE')).toBe(false);
    expect(usd.entries.every((entry) => entry.lines.every((line) => line.currency === 'USD' && line.localAmount === line.amount))).toBe(true);
    expect(entryOf(usd.entries, 'cf:pay').lines.some((line) => line.account === '4510')).toBe(false);
  });
});

describe('a multi-currency revolver', () => {
  const both = [
    { id: 'U', name: 'USD', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_CURRENCY: 'USD' } },
    { id: 'E', name: 'EUR', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '8', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_CURRENCY: 'EUR' } },
  ];
  const revolver = positionAccrualTerms({ positionId: 'P1', name: 'Revolver', startDate: '2025-12-31', coupon: null, security: { id: 'S', attributes: { CURRENCY: 'USD' } }, nonAccrual: false, contracts: both, maturity: '2030-12-31' });

  it('keeps each currency\'s contracts running side by side', () => {
    expect(revolver.rateTerms.map((term) => term.contractId)).toEqual(['U']);
    expect(termsIn(revolver, 'EUR').map((term) => [term.contractId, term.leg.currency])).toEqual([['E', 'EUR']]);
    expect(termsIn(revolver, 'USD').map((term) => term.contractId)).toEqual(['U']);
  });

  it('accrues each lot on the contracts in its own currency', () => {
    const result = computeLedger({
      basis: gaap, bookId: 'B1', eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
      accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
      events: [event('cf:usd', 'BUY', '2026-01-02', 1_000_000, 1_000_000, 'USD'), event('cf:eur', 'BUY', '2026-01-02', 500_000, 500_000, 'EUR')],
      accrual: { from: '2026-01-01', through: '2026-01-31', terms: new Map([['P1', revolver]]), market },
      bookCurrency: 'USD', currencies: new Map([['P1', 'USD']]), fx: new FxRates(QUOTES, 'USD'),
    });
    const rateOf = (lotId: string) => result.segments.find((segment) => segment.lotId === lotId)?.allInRate;
    expect(rateOf('cf:usd')).toBe(0.1);
    expect(rateOf('cf:eur')).toBe(0.08);
    // EUR interest is booked in euros and translated; USD as it is.
    const accrual = result.entries.find((entry) => entry.key === 'accrual:2026-01-02')!;
    expect(accrual.lines.filter((line) => line.account === '1100').map((line) => line.currency).sort()).toEqual(['EUR', 'USD']);
  });
});
