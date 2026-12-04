import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { Amortizer, carryingAt, solveYield } from './amortization';
import { computeLedger } from './ledger';
import { daysHeld, relieve } from './lots';
import { money } from './money';
import { trialBalance } from './reports';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, Lot, PolicyRow } from './types';

const lot = (id: string, tradeDate: string, face: number, cost: number): Lot => ({ id, positionId: 'P1', openedBy: id, tradeDate, originalFace: face, originalCost: cost, face, cost, amortized: 0 });
const sum = (values: number[]) => money(values.reduce((acc, value) => acc + value, 0));

describe('the effective interest yield', () => {
  it('is the coupon when a lot is bought at par, and carries a discount to face at maturity', () => {
    expect(solveYield(1_000_000, 1_000_000, 0.08, 3)).toBeCloseTo(0.08, 8);
    const y = solveYield(950_000, 1_000_000, 0.08, 3)!;
    expect(y).toBeGreaterThan(0.08);
    expect(carryingAt(950_000, 1_000_000, 0.08, y, 3)).toBeCloseTo(1_000_000, 2);
    // A premium: the yield is under the coupon.
    expect(solveYield(1_030_000, 1_000_000, 0.08, 3)!).toBeLessThan(0.08);
  });
});

describe('the amortizer', () => {
  const options = (method: 'EFFECTIVE_INTEREST' | 'STRAIGHT_LINE', coupon: number | null = 0.1) => ({
    from: '2026-01-01', couponOn: () => coupon, maturityOf: () => '2027-01-01', methodOf: () => method,
  });

  it('straight line: equal amounts a day, to the cent, and face at maturity', () => {
    const amortizer = new Amortizer(options('STRAIGHT_LINE'));
    const held = lot('L1', '2025-12-31', 1_000_000, 980_000);
    amortizer.open(held);
    amortizer.to([held], '2026-02-01');
    expect(amortizer.segments).toHaveLength(1);
    expect(amortizer.segments[0]).toMatchObject({ startsOn: '2026-01-01', endsOn: '2026-02-01', days: 31, amount: money((20_000 * 31) / 365), method: 'STRAIGHT_LINE' });
    expect(sum(amortizer.days.map((day) => day.amount))).toBe(amortizer.segments[0].amount);
    amortizer.to([held], '2027-06-01');
    expect(held.amortized).toBe(20_000);
    expect(money(held.cost + held.amortized!)).toBe(1_000_000);
    expect(amortizer.segments.at(-1)!.endsOn).toBe('2027-01-01');
  });

  it('effective interest: slow at first and faster later, a stretch a month, and the whole discount by maturity', () => {
    const amortizer = new Amortizer(options('EFFECTIVE_INTEREST'));
    const held = lot('L1', '2025-12-31', 1_000_000, 980_000);
    amortizer.open(held);
    amortizer.to([held], '2027-01-01');
    expect(amortizer.segments).toHaveLength(12);
    expect(amortizer.segments.every((segment) => segment.method === 'EFFECTIVE_INTEREST' && segment.yield! > 0.1)).toBe(true);
    const daily = amortizer.days.map((day) => day.amount);
    expect(daily[daily.length - 2]).toBeGreaterThan(daily[0]);
    expect(sum(daily)).toBe(20_000);
    expect(held.amortized).toBe(20_000);
  });

  it('amortizes a premium down to face, and falls back to straight line, saying so, when no coupon can be read', () => {
    const amortizer = new Amortizer(options('EFFECTIVE_INTEREST', null));
    const held = lot('L1', '2025-12-31', 1_000_000, 1_012_000);
    amortizer.open(held);
    amortizer.to([held], '2027-01-01');
    expect(held.amortized).toBe(-12_000);
    expect(amortizer.segments[0].method).toBe('STRAIGHT_LINE');
    expect(amortizer.segments[0].note).toMatch(/No coupon could be read/);
  });

  it('says once that a lot with a discount and no maturity does not amortize', () => {
    const amortizer = new Amortizer({ ...options('EFFECTIVE_INTEREST'), maturityOf: () => null });
    const held = lot('L1', '2025-12-31', 1_000_000, 980_000);
    amortizer.open(held);
    amortizer.to([held], '2026-06-01');
    expect(amortizer.days).toEqual([]);
    expect(amortizer.flags.map((flag) => flag.kind)).toEqual(['NO_MATURITY']);
  });
});

describe('relief', () => {
  it('takes amortization out with the face, so the cost relieved is amortized cost', () => {
    const lots = [{ ...lot('A', '2026-01-01', 100, 90), amortized: 4 }];
    const { relieved } = relieve(lots, 50, 'FIFO');
    expect(relieved).toEqual([{ lotId: 'A', face: 50, cost: 45, amortized: 2 }]);
    expect(lots[0]).toMatchObject({ face: 50, cost: 45, amortized: 2 });
  });

  it('lowest tax: losses before gains, short-term losses first, long-term gains before short-term', () => {
    const lots = () => [
      lot('LONG_GAIN', '2024-01-01', 100, 90),
      lot('SHORT_GAIN', '2026-01-01', 100, 95),
      lot('SHORT_LOSS', '2026-02-01', 100, 105),
      lot('LONG_LOSS', '2024-06-01', 100, 102),
    ];
    const order = (face: number) => relieve(lots(), face, 'LOWEST_TAX', [], { date: '2026-06-01', price: 1 }).relieved.map((part) => part.lotId);
    expect(order(400)).toEqual(['SHORT_LOSS', 'LONG_LOSS', 'LONG_GAIN', 'SHORT_GAIN']);
    expect(daysHeld('2026-01-01', '2026-06-01')).toBe(151);
  });
});

describe('a GAAP book with a discount', () => {
  const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
  const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'TEST'): AccountingEvent => ({
    id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
  });
  const terms = positionAccrualTerms({
    positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, nonAccrual: false, maturity: '2027-01-01',
    security: null, contracts: [{ id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360' } }],
  });
  const run = (events: AccountingEvent[], policies: PolicyRow[] = []) => computeLedger({
    basis: gaap, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies, rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-12-31', terms: new Map([['P1', terms]]), market: { curves: [], flat: null } },
  });
  const balance = (result: ReturnType<typeof run>, account: string) =>
    trialBalance(result.entries.flatMap((entry) => entry.lines.map((line) => ({ ...line, entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: null, kind: entry.kind, status: 'COMPUTED' as const, eventId: entry.eventId, description: '' }))), STANDARD_ACCOUNTS, '2026-12-31')
      .rows.find((row) => row.account === account)?.balance ?? 0;

  it('accretes the discount into income every day and relieves it with a sale, so the gain is over amortized cost', () => {
    const result = run([
      event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
      event('cf:sell', 'SELL', '2026-07-01', 600_000, 600_000),
    ]);
    expect(result.flags).toEqual([]);
    for (const entry of result.entries) expect(money(entry.lines.reduce((acc, line) => acc + line.amount, 0))).toBe(0);
    const accreted = sum(result.amortization.map((segment) => segment.amount));
    // Income is the whole accretion; the account holds what is left on the 400,000 still held.
    expect(balance(result, '4050')).toBe(-accreted);
    const relief = result.reliefs[0];
    expect(relief.amortization).toBeGreaterThan(0);
    expect(relief.gain).toBe(money(600_000 - relief.cost - relief.amortization!));
    expect(balance(result, '1210')).toBe(money(accreted - relief.amortization!));
    expect(result.lots[0].amortized).toBe(balance(result, '1210'));
    // The books run to the day before maturity, so what is still held has reached par.
    expect(money(result.lots[0].cost + result.lots[0].amortized!)).toBe(400_000);
    expect(relief.method).toBe('FIFO');
  });

  it('a basis set to no amortization books the discount as gain on the sale instead', () => {
    const result = run([
      event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
      event('cf:sell', 'SELL', '2026-07-01', 1_000_000, 1_000_000),
    ], [{ basis: 'GAAP', key: 'AMORTIZATION_METHOD', value: 'NONE', bookId: null, positionId: null, validFrom: '1900-01-01' }]);
    expect(result.amortization).toEqual([]);
    expect(balance(result, '4500')).toBe(-20_000);
    expect(balance(result, '1210')).toBe(0);
  });

  it('a mark is unrealized over amortized cost', () => {
    const result = run([
      event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
      event('mark:jun', 'MARK', '2026-06-30', 1_000_000),
    ]);
    // The mark cuts June's stretch: it sees the lot's amortization through 29 June.
    expect(result.amortization.some((segment) => segment.endsOn === '2026-06-30')).toBe(true);
    const amortizedToMark = sum(result.amortization.filter((segment) => segment.endsOn <= '2026-06-30').map((segment) => segment.amount));
    expect(balance(result, '1300')).toBe(money(1_000_000 - 980_000 - amortizedToMark));
  });
});

describe('the retrospective method', () => {
  const lotOf = (): Lot => ({ id: 'L1', positionId: 'P1', openedBy: 'BUY', tradeDate: '2026-01-01', originalFace: 1_000_000, originalCost: 900_000, face: 1_000_000, cost: 900_000, amortized: 0 });
  const run = (recast: 'PROSPECTIVE' | 'RETROSPECTIVE') => {
    let coupon = 0.08;
    const amortizer = new Amortizer({
      from: '2026-01-01', couponOn: () => coupon, maturityOf: () => '2029-01-01', methodOf: () => 'EFFECTIVE_INTEREST', recastOf: () => recast,
    });
    const lot = lotOf();
    amortizer.open(lot);
    amortizer.to([lot], '2027-01-01');
    // The coupon steps up a year in: the lot's expected cash flows change.
    coupon = 0.1;
    amortizer.to([lot], '2027-02-01');
    return { amortizer, lot };
  };

  it('prospective carries on from today; retrospective re-solves from the first day and books a catch-up', () => {
    const prospective = run('PROSPECTIVE');
    const retrospective = run('RETROSPECTIVE');
    const stretch = (result: ReturnType<typeof run>) => result.amortizer.segments.find((segment) => segment.startsOn === '2027-01-01')!;
    expect(stretch(prospective).note).toBeNull();
    expect(stretch(retrospective).note).toContain('Retrospective');
    // A higher coupon from here raises the level yield from the first day: more of the discount should already
    // have accreted, so the catch-up adds to amortized cost, and the lot still reaches face at maturity.
    expect(stretch(retrospective).amount).toBeGreaterThan(stretch(prospective).amount);
    expect(stretch(retrospective).note).toMatch(/caught up by [\d,]+\.\d\d on 2027-01-01/);
  });

  it('a lot whose cash flows do not change amortizes the same either way', () => {
    const steady = (recast: 'PROSPECTIVE' | 'RETROSPECTIVE') => {
      const amortizer = new Amortizer({ from: '2026-01-01', couponOn: () => 0.08, maturityOf: () => '2029-01-01', methodOf: () => 'EFFECTIVE_INTEREST', recastOf: () => recast });
      const lot = lotOf();
      amortizer.open(lot);
      amortizer.to([lot], '2027-06-01');
      return lot.amortized;
    };
    expect(steady('RETROSPECTIVE')).toBe(steady('PROSPECTIVE'));
  });
});
