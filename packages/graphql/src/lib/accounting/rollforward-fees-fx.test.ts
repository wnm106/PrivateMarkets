import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { FxRates } from './fx';
import { computeLedger } from './ledger';
import { money } from './money';
import { positionRolls, type RollforwardData } from './rollforward';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

type LedgerResult = ReturnType<typeof computeLedger>;

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const market = { curves: [], flat: null };
const terms = (extra: Record<string, string> = {}) => positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, maturity: '2026-12-31',
  contracts: [{ id: 'C1', name: 'Loan', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', ...extra } }],
});
const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, currency = 'USD'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency, source: { kind: 'POSITION_CASHFLOW', id: null },
});

/** The roll-forward read for [from, to], made in memory from a run. */
function rollOf(result: LedgerResult, from: string, to: string): RollforwardData {
  const sum = <T extends { amount: number }>(map: Map<string, T>, key: string, make: () => T, amount: number) => {
    const held = map.get(key) || make();
    held.amount = money(held.amount + amount);
    map.set(key, held);
  };
  const opening = new Map<string, { bookId: string; positionId: string | null; account: string; amount: number }>();
  const moves = new Map<string, { bookId: string; positionId: string | null; account: string; cause: string; amount: number }>();
  for (const entry of result.entries) {
    for (const line of entry.lines) {
      if (entry.accountingDate < from) sum(opening, `${line.positionId}|${line.account}`, () => ({ bookId: 'B1', positionId: line.positionId, account: line.account, amount: 0 }), line.amount);
      else if (entry.accountingDate <= to) sum(moves, `${line.positionId}|${line.account}|${line.cause}`, () => ({ bookId: 'B1', positionId: line.positionId, account: line.account, cause: line.cause, amount: 0 }), line.amount);
    }
  }
  return {
    basis: 'GAAP', from, to, opening: [...opening.values()], moves: [...moves.values()],
    faceOpening: result.faceMoves.filter((move) => move.date < from).map((move) => ({ bookId: 'B1', positionId: move.positionId, face: move.face })),
    faceMoves: result.faceMoves.filter((move) => move.date >= from && move.date <= to).map((move) => ({ bookId: 'B1', positionId: move.positionId, cause: move.cause, face: move.face })),
    books: [{ bookId: 'B1', bookName: 'Fund', lockedThrough: null }],
  };
}
const rolled = (result: LedgerResult, from: string, to: string) => positionRolls(rollOf(result, from, to), STANDARD_ACCOUNTS, STANDARD_ACCOUNT_MAP).find((roll) => roll.positionId === 'P1')!;
const balance = (roll: ReturnType<typeof rolled>, key: string) => roll.balances.find((row) => row.key === key)!;

function run(events: AccountingEvent[], through: string, options: { exit?: string; fx?: boolean } = {}) {
  return computeLedger({
    basis: gaap, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through, terms: new Map([['P1', terms(options.exit ? { CONTRACT_EXIT_FEE_RATE: options.exit } : {})]]), market },
    ...(options.fx ? {
      bookCurrency: 'USD', currencies: new Map([['P1', 'EUR']]),
      fx: new FxRates([
        { base: 'EUR', quote: 'USD', date: '2026-01-01', rate: 1.1 }, { base: 'EUR', quote: 'USD', date: '2026-01-31', rate: 1.12 },
        { base: 'EUR', quote: 'USD', date: '2026-02-10', rate: 1.05 }, { base: 'EUR', quote: 'USD', date: '2026-02-28', rate: 1.08 },
      ], 'USD'),
    } : {}),
  });
}

describe('the roll-forward with fees and currencies', () => {
  it('holds an up-front fee received before funding in deferred fee income, and ties', () => {
    const roll = rolled(run([event('cf:fee', 'UPFRONT_FEE', '2026-01-02', 20_000)], '2026-01-05'), '2026-01-01', '2026-01-05');
    expect(balance(roll, 'deferredFee').closing).toBe(-20_000);
    expect(roll.netCash).toBe(20_000);
    expect(roll.untied).toBe(0);
  });

  it('takes the fee into cost when the loan funds: a negative purchase on cost, deferred fee income relieved', () => {
    const roll = rolled(run([event('cf:fee', 'UPFRONT_FEE', '2026-01-02', 20_000), event('cf:buy', 'BUY', '2026-01-10', 1_000_000, 1_000_000)], '2026-01-31'), '2026-01-06', '2026-01-31');
    expect(balance(roll, 'deferredFee').moves.relieved).toBe(20_000);
    expect(balance(roll, 'cost').moves.added).toBe(980_000);
    expect(balance(roll, 'deferredFee').closing).toBe(0);
    expect(roll.pnl.amortization).toBeGreaterThan(0);
    expect(roll.untied).toBe(0);
  });

  it('counts an exit fee received with no rate on file as fee income', () => {
    const roll = rolled(run([
      event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000), event('cf:pay', 'PAYDOWN', '2026-01-31', 1_000_000, 1_000_000), event('cf:exit', 'EXIT_FEE', '2026-01-31', 20_000),
    ], '2026-01-31'), '2026-01-01', '2026-01-31');
    expect(roll.pnl.fees).toBe(20_000);
    expect(roll.untied).toBe(0);
  });

  it('puts FX gain and loss in its own group, and a EUR loan in a USD book ties in USD', () => {
    const result = run([event('cf:buy', 'BUY', '2026-01-02', 1_000_000, 1_000_000, 'EUR'), event('cf:pay', 'PAYDOWN', '2026-02-10', 500_000, 500_000, 'EUR')], '2026-02-28', { fx: true });
    const january = rolled(result, '2026-01-01', '2026-01-31');
    // The loan's 1,000,000 revalued from 1.10 to 1.12, plus the euro interest receivable revalued in its own account.
    expect(balance(january, 'unrealized').moves.revalued).toBe(20_000);
    expect(january.pnl.fx).toBe(money(20_000 + balance(january, 'interestReceivable').moves.revalued));
    expect(balance(january, 'interestReceivable').moves.revalued).toBeGreaterThan(0);
    expect(january.untied).toBe(0);
    const february = rolled(result, '2026-02-01', '2026-02-28');
    expect(february.pnl.fx).toBeLessThan(0);
    expect(february.untied).toBe(0);
  });
});
