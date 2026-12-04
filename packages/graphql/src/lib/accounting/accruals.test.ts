import { describe, expect, it } from 'vitest';
import { accrue, positionAccrualTerms, pricedCoupon, type PositionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { money } from './money';
import { trialBalance } from './reports';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES,
} from './standard-setup';
import type { AccountingEvent, FaceMove } from './types';

const terms = (coupon: string, extra: Partial<Parameters<typeof positionAccrualTerms>[0]> = {}): PositionAccrualTerms =>
  positionAccrualTerms({ positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon, security: null, contracts: [], nonAccrual: false, ...extra });

const open = (face: number, date = '2025-12-31'): FaceMove => ({ lotId: 'L1', positionId: 'P1', eventId: 'open', date, face, cause: 'OPENING' });
const market = { curves: [], flat: null };

describe('accrual segments', () => {
  it('accrues a fixed coupon on the lot face, to the cent, day by day', () => {
    const result = accrue({ from: '2026-01-01', through: '2026-01-31', moves: [open(1_000_000)], terms: new Map([['P1', terms('12% fixed', { contracts: [{ id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_DAY_COUNT: 'ACT_360' } }] })]]), market });
    expect(result.flags).toEqual([]);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0]).toMatchObject({ startsOn: '2026-01-01', endsOn: '2026-02-01', days: 31, face: 1_000_000, allInRate: 0.12, cash: 10333.33, termsFrom: 'CONTRACT' });
    expect(result.days).toHaveLength(31);
    expect(money(result.days.reduce((sum, day) => sum + day.cash, 0))).toBe(10333.33);
  });

  it('splits at a month end and at a face move, and face moved on a day counts that day', () => {
    const moves = [open(1_000_000), { lotId: 'L1', positionId: 'P1', eventId: 'pay', date: '2026-02-10', face: -400_000, cause: 'PAYDOWN' as const }];
    const result = accrue({ from: '2026-01-15', through: '2026-02-19', moves, terms: new Map([['P1', terms('10% fixed')]]), market });
    expect(result.segments.map((segment) => [segment.startsOn, segment.endsOn, segment.face])).toEqual([
      ['2026-01-15', '2026-02-01', 1_000_000],
      ['2026-02-01', '2026-02-10', 1_000_000],
      ['2026-02-10', '2026-02-20', 600_000],
    ]);
    const total = result.segments.reduce((sum, segment) => sum + segment.cash, 0);
    expect(money(total)).toBe(money(result.days.reduce((sum, day) => sum + day.cash, 0)));
  });

  it('accrues nothing on a floating coupon with no index on file, and says so once', () => {
    const result = accrue({ from: '2026-01-01', through: '2026-03-31', moves: [open(5_000_000)], terms: new Map([['P1', terms('S+575')]]), market });
    expect(result.days).toEqual([]);
    expect(result.segments.every((segment) => segment.allInRate === null && segment.cash === 0)).toBe(true);
    expect(result.flags.map((flag) => flag.kind)).toEqual(['NO_RATE']);
  });

  it('a contract fixing prices a floating coupon: index plus spread', () => {
    const contract = { id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FLOATING', CONTRACT_BASE_RATE: 'TERM_SOFR_3M', CONTRACT_BASE_RATE_FIXING: '4.30', CONTRACT_SPREAD_BPS: '500', CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_END_DATE: '2026-04-01', CONTRACT_DAY_COUNT: 'ACT_360' } };
    const result = accrue({ from: '2026-01-01', through: '2026-01-31', moves: [open(1_000_000)], terms: new Map([['P1', terms('S+500', { contracts: [contract] })]]), market });
    expect(result.segments[0]).toMatchObject({ kind: 'FLOATING', indexRate: 0.043, spread: 0.05, indexFrom: 'FIXING', contractId: 'C1' });
    expect(result.segments[0].allInRate).toBeCloseTo(0.093, 10);
    expect(result.segments[0].cash).toBe(money(1_000_000 * 0.093 * 31 / 360));
  });

  it('a position on non-accrual earns nothing, and one with no priced coupon has no terms', () => {
    expect(pricedCoupon('Repaid')).toBe(false);
    expect(terms('Repaid').rateTerms).toEqual([]);
    const result = accrue({ from: '2026-01-01', through: '2026-01-31', moves: [open(1_000_000)], terms: new Map([['P1', terms('12% fixed', { nonAccrual: true })]]), market });
    expect(result.days).toEqual([]);
    expect(result.segments[0].note).toMatch(/non-accrual/);
  });
});

describe('a GAAP book built from the position up', () => {
  const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
  const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
  const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'TEST'): AccountingEvent => ({
    id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
  });
  const events = [
    event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
    event('openaccrued:B1:P1', 'OPENING_ACCRUED', '2025-12-31', 5_000, null, 'OPENING_BALANCE'),
    event('openmark:B1:P1', 'OPENING_MARK', '2025-12-31', 990_000, null, 'OPENING_BALANCE'),
    event('cf:int', 'INTEREST', '2026-01-20', 12_000),
    event('mark:jan', 'MARK', '2026-01-31', 1_000_000),
    event('cf:pay', 'PAYDOWN', '2026-02-10', 500_000),
  ];
  const run = (basis = gaap) => computeLedger({
    basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-02-28', terms: new Map([['P1', terms('12% fixed', { contracts: [{ id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_DAY_COUNT: 'ACT_360' } }] })]]), market },
  });
  const balance = (result: ReturnType<typeof run>, account: string) =>
    trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
      .rows.find((row) => row.account === account)?.balance ?? 0;

  it('posts a balanced entry for every day and every event', () => {
    const result = run();
    // Bought at 98 with no maturity on file: the discount cannot amortize, and that is said once.
    expect(result.flags.map((flag) => flag.kind)).toEqual(['NO_MATURITY']);
    expect(result.amortization).toEqual([]);
    for (const entry of result.entries) expect(money(entry.lines.reduce((sum, line) => sum + line.amount, 0))).toBe(0);
    expect(result.entries.filter((entry) => entry.kind === 'ACCRUAL')).toHaveLength(31 + 28);
  });

  it('ties each balance: receivable, cost and unrealized', () => {
    const result = run();
    const accrued = money(result.segments.reduce((sum, segment) => sum + segment.cash, 0));
    // January on 1,000,000 for 31 days, February on 1,000,000 for 9 days and 500,000 for 19.
    expect(accrued).toBe(money(1_000_000 * 0.12 * 31 / 360 + 1_000_000 * 0.12 * 9 / 360 + 500_000 * 0.12 * 19 / 360));
    expect(balance(result, '1100')).toBe(money(5_000 + accrued - 12_000));
    expect(balance(result, '1200')).toBe(490_000);
    // Unrealized: 10,000 at the opening, 20,000 after the January mark, half reversed by the paydown.
    expect(balance(result, '1300')).toBe(10_000);
    expect(balance(result, '4600')).toBe(0);
    // Realized: 500,000 received for 490,000 of cost.
    expect(balance(result, '4500')).toBe(-10_000);
    expect(result.faceMoves.map((move) => [move.cause, move.face])).toEqual([['OPENING', 1_000_000], ['PAYDOWN', -500_000]]);
  });

  it('PIK capitalized goes into the lots\' cost, so selling everything clears the cost account', () => {
    const flow = [
      event('open:B1:P1', 'OPENING', '2025-12-31', 1_000_000, 1_000_000, 'OPENING_BALANCE'),
      event('cf:pik', 'PIK', '2026-01-31', 20_000),
      event('cf:sell', 'SELL', '2026-02-15', 1_030_000, 1_020_000),
    ];
    const result = computeLedger({
      basis: gaap, bookId: 'B1', events: flow, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
      accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS, accrual: null,
    });
    expect(result.flags).toEqual([]);
    expect(result.lots[0]).toMatchObject({ face: 0, cost: 0 });
    expect(balance(result as ReturnType<typeof run>, '1200')).toBe(0);
    expect(balance(result as ReturnType<typeof run>, '4500')).toBe(-10_000);
    // The Cash basis posts no PIK, so its lots keep their cost and the sale relieves only that.
    const onCash = computeLedger({
      basis: cash, bookId: 'B1', events: flow, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
      accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS, accrual: null,
    });
    expect(balance(onCash as ReturnType<typeof run>, '1200')).toBe(0);
    expect(balance(onCash as ReturnType<typeof run>, '4500')).toBe(-30_000);
  });

  it('a cash basis takes no accruals and no marks from the same events', () => {
    const result = run(cash);
    expect(result.segments).toEqual([]);
    expect(result.entries.some((entry) => entry.kind === 'ACCRUAL')).toBe(false);
    expect(balance(result, '4000')).toBe(-12_000);
    expect(balance(result, '1300')).toBe(0);
  });
});

describe('a PIK toggle: one contract per interest period, at the rate set for the election made', () => {
  // As the user set Bluewater up: 13% when paid in cash, 16% when paid in kind. The coupon on file names
  // a 3% PIK, which must not be added on top of a period's own election.
  const contract = (id: string, from: string, to: string | null, rate: string, election: string) => ({
    id, name: id, attributes: { CONTRACT_LABEL: id, CONTRACT_EFFECTIVE_DATE: from, ...(to ? { CONTRACT_END_DATE: to } : {}), CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: rate, CONTRACT_PIK_ELECTION: election, CONTRACT_DAY_COUNT: 'THIRTY_360' },
  });
  const toggle = (contracts: ReturnType<typeof contract>[]) => terms('Fixed (3.00% PIK), 13.00%', { security: { id: 'S1', name: null, attributes: { COUPON_RATE: '13' } }, maturity: '2031-07-31', contracts });
  const sums = (result: ReturnType<typeof accrue>, from: string, to: string) => {
    const total = result.days.filter((day) => day.date >= from && day.date <= to)
      .reduce((acc, day) => ({ cash: acc.cash + day.cash, pik: acc.pik + day.pik }), { cash: 0, pik: 0 });
    return { cash: money(total.cash), pik: money(total.pik) };
  };
  const quarters = [contract('Q1 cash', '2025-12-31', '2026-03-31', '13', 'CASH'), contract('Q2 PIK', '2026-03-31', '2026-06-30', '16', 'FULL')];

  it('pays 13% in cash, then 16% in kind, and PIK compounds: the engine capitalizes it when none is booked', () => {
    const result = accrue({ from: '2025-12-31', through: '2026-09-30', moves: [open(25_000_000)], market, terms: new Map([['P1', toggle(quarters)]]) });
    // 30/360: a quarter is 90 days on 25,000,000, to the cent, though its months are rounded apart.
    expect(sums(result, '2025-12-31', '2026-03-30')).toEqual({ cash: 812_500, pik: 0 });
    expect(sums(result, '2026-03-31', '2026-06-29')).toEqual({ cash: 0, pik: 1_000_000 });
    // The PIK contract rolls on past its end; the 1,000,000 went into principal on 2026-06-30, so Q3 earns on 26,000,000.
    expect(sums(result, '2026-06-30', '2026-09-29')).toEqual({ cash: 0, pik: 1_040_000 });
    expect(result.capitalizations).toEqual([
      { positionId: 'P1', date: '2026-06-30', amount: 1_000_000, periodStart: '2026-03-31', periodEnd: '2026-06-30' },
      { positionId: 'P1', date: '2026-09-30', amount: 1_040_000, periodStart: '2026-06-30', periodEnd: '2026-09-30' },
    ]);
    expect(result.flags.map((flag) => flag.kind)).toEqual(['PIK_BY_ENGINE', 'PIK_BY_ENGINE']);
  });

  it('a PIK capitalization booked from the cash flows closes its period, and a different amount is said', () => {
    const pikMove = (face: number, date = '2026-06-30'): FaceMove => ({ lotId: 'L1', positionId: 'P1', eventId: 'cf:pik', date, face, cause: 'PIK' });
    const booked = accrue({ from: '2025-12-31', through: '2026-06-30', moves: [open(25_000_000), pikMove(1_000_000)], market, terms: new Map([['P1', toggle(quarters)]]) });
    expect(booked.capitalizations).toEqual([]);
    expect(booked.flags).toEqual([]);
    // Booked a few days late, it still closes the period it follows.
    const late = accrue({ from: '2025-12-31', through: '2026-07-10', moves: [open(25_000_000), pikMove(990_000, '2026-07-06')], market, terms: new Map([['P1', toggle(quarters)]]) });
    expect(late.capitalizations).toEqual([]);
    expect(late.flags.map((flag) => [flag.kind, flag.eventId])).toEqual([['PIK_DIFFERS', 'cf:pik']]);
  });

  it('splits a partial election, and treats a PIK rate type with no election as all paid in kind', () => {
    const partial = { ...contract('Partial', '2025-12-31', null, '16', 'PARTIAL') };
    partial.attributes = { ...partial.attributes, CONTRACT_PIK_RATE: '6' } as typeof partial.attributes;
    const split = accrue({ from: '2025-12-31', through: '2026-03-30', moves: [open(25_000_000)], market, terms: new Map([['P1', toggle([partial])]]) });
    expect(sums(split, '2025-12-31', '2026-03-30')).toEqual({ cash: 625_000, pik: 375_000 });

    const pikType = { id: 'P', name: 'P', attributes: { CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_RATE_TYPE: 'PIK', CONTRACT_FIXED_RATE: '16', CONTRACT_DAY_COUNT: 'THIRTY_360' } };
    const full = accrue({ from: '2025-12-31', through: '2026-03-30', moves: [open(25_000_000)], market, terms: new Map([['P1', toggle([pikType as never])]]) });
    expect(sums(full, '2025-12-31', '2026-03-30')).toEqual({ cash: 0, pik: 1_000_000 });
  });

  it('a GAAP book posts the engine\'s capitalization and clears PIK receivable for every ended period', () => {
    const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
    const result = computeLedger({
      basis: gaap, bookId: 'B1', eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
      events: [{ id: 'open', typeCode: 'OPENING', bookId: 'B1', positionId: 'P1', effectiveDate: '2025-12-31', settleDate: '2025-12-31', amount: 25_000_000, face: 25_000_000, currency: 'USD', source: { kind: 'OPENING_BALANCE', id: null } }],
      accrual: { from: '2025-12-31', through: '2026-08-15', terms: new Map([['P1', toggle(quarters)]]), market },
    });
    const engine = result.entries.filter((entry) => entry.eventId?.startsWith('pik-capitalized:'));
    expect(engine.map((entry) => [entry.accountingDate, entry.description])).toEqual([['2026-06-30', 'PIK capitalized by the engine (none on file)']]);
    expect(result.faceMoves.filter((move) => move.cause === 'PIK').map((move) => [move.date, move.face])).toEqual([['2026-06-30', 1_000_000]]);
    const tb = (account: string) => trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
      .rows.find((row) => row.account === account)?.balance ?? 0;
    // What is left in PIK receivable is the open period's: 26,000,000 at 16% from 2026-06-30 through 2026-08-15 (46 days on 30/360).
    expect(tb('1150')).toBe(money(26_000_000 * 0.16 * 46 / 360));
    expect(tb('1200')).toBe(26_000_000);
    expect(result.flags.filter((flag) => flag.kind === 'PIK_BY_ENGINE').map((flag) => flag.eventId)).toEqual(['pik-capitalized:P1:2026-06-30']);
  });
});

describe('interest periods', () => {
  const curve = { id: 'SOFR', name: 'SOFR', index: 'SOFR', currency: 'USD', asOf: null, points: [
    { id: 'jan', start: '2026-01-01', end: null, tenor: '1M', rate: 0.04 },
    { id: 'feb', start: '2026-02-01', end: null, tenor: '1M', rate: 0.05 },
    { id: 'mar', start: '2026-03-01', end: null, tenor: '1M', rate: 0.06 },
    { id: 'apr', start: '2026-04-01', end: null, tenor: '1M', rate: 0.07 },
  ] };
  const floating = (reset: string, accrual: string) => terms('S+500', { maturity: '2030-12-31', contracts: [{ id: 'C1', attributes: {
    CONTRACT_RATE_TYPE: 'FLOATING', CONTRACT_BASE_RATE: 'TERM_SOFR_3M', CONTRACT_SPREAD_BPS: '500', CONTRACT_EFFECTIVE_DATE: '2025-12-31',
    CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_RESET_METHOD: reset, CONTRACT_ACCRUAL_METHOD: accrual, CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY',
  } }] });
  const sofr = { curves: [curve], flat: null };

  it('fall on calendar quarter ends when no roll day is on file, cut at each contract', () => {
    const laid = terms('12% fixed', { startDate: '2026-02-14', maturity: '2027-02-14', contracts: [
      { id: 'A', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_EFFECTIVE_DATE: '2026-02-14', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY', CONTRACT_ACCRUAL_ADJUSTED: 'false' } },
      { id: 'B', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '14', CONTRACT_EFFECTIVE_DATE: '2026-05-10' } },
    ] });
    expect(laid.periods?.map((period) => [period.start, period.end])).toEqual([
      ['2026-02-14', '2026-03-31'], ['2026-03-31', '2026-05-10'], ['2026-05-10', '2026-06-30'], ['2026-06-30', '2026-09-30'],
      ['2026-09-30', '2026-12-31'], ['2026-12-31', '2027-02-14'],
    ]);
    expect(laid.periodBasis).toMatch(/calendar period ends/);
  });

  it('accrue each contract on its own day count', () => {
    const result = accrue({ from: '2026-01-01', through: '2026-06-29', moves: [open(1_000_000)], market, terms: new Map([['P1', terms('12% fixed', { maturity: '2030-12-31', contracts: [
      { id: 'A', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_DAY_COUNT: 'ACT_360' } },
      { id: 'B', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '12', CONTRACT_EFFECTIVE_DATE: '2026-03-31', CONTRACT_DAY_COUNT: 'THIRTY_360' } },
    ] })]]) });
    expect([...new Set(result.segments.map((segment) => `${segment.contractId} ${segment.dayCount}`))]).toEqual(['A ACT_360', 'B THIRTY_360']);
    // The second quarter on 30/360 is 90 days, whatever its calendar days.
    expect(money(result.segments.filter((segment) => segment.contractId === 'B').reduce((sum, segment) => sum + segment.cash, 0))).toBe(30_000);
  });

  it('set a term rate once, in advance, for the whole quarter rather than each month', () => {
    const result = accrue({ from: '2026-01-01', through: '2026-03-31', moves: [open(1_000_000)], market: sofr, terms: new Map([['P1', floating('IN_ADVANCE', 'SIMPLE')]]) });
    // The quarter began on 2025-12-31, before the first point, so the first point's 4% applies to all three months.
    // 2026-03-31 starts the next quarter, set from March's 6%.
    const rate = (from: string, to: string) => [...new Set(result.segments.filter((segment) => segment.startsOn >= from && segment.startsOn < to).map((segment) => segment.indexRate))];
    expect(rate('2026-01-01', '2026-03-31')).toEqual([0.04]);
    expect(rate('2026-03-31', '2026-04-01')).toEqual([0.06]);
  });

  it('compound an overnight rate over the whole quarter in arrears', () => {
    const result = accrue({ from: '2026-01-01', through: '2026-03-31', moves: [open(1_000_000)], market: sofr, terms: new Map([['P1', floating('IN_ARREARS', 'COMPOUNDED')]]) });
    const rates = [...new Set(result.segments.filter((segment) => segment.startsOn < '2026-03-31').map((segment) => segment.indexRate))];
    expect(rates).toHaveLength(1);
    // Between the lowest and highest of the quarter's daily rates, and the same in every month of it.
    expect(rates[0]!).toBeGreaterThan(0.04);
    expect(rates[0]!).toBeLessThan(0.06);
  });
});
