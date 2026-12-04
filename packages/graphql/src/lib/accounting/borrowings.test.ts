import { describe, expect, it } from 'vitest';
import { borrowingTerms } from './borrowings';
import { computeLedger } from './ledger';
import { money } from './money';
import { positionRolls } from './rollforward';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent, JournalEntry } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
// Fixed so the test needs no curve: 6% on what is drawn, 50 bps unused, 25 bps once more than 75% is used.
const facility = {
  FACILITY_COMMITMENT: '100000000', FACILITY_MATURITY: '2030-12-31', FACILITY_UNUSED_FEE_BPS: '50', FACILITY_UNUSED_FEE_STEP_BPS: '25', FACILITY_UNUSED_FEE_STEP_PCT: '75',
};
const contract = { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '6', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_RESET_FREQUENCY: 'MONTHLY', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY', CONTRACT_INTEREST_PAYMENT_DAY: '15' };
const termsOf = (attributes: Record<string, string> = facility, contracts = [{ id: 'C1', name: 'Facility', attributes: contract }]) =>
  borrowingTerms({ facilityId: 'F1', name: 'Facility', startDate: '2025-12-31', facility: { id: 'F1', name: 'Facility', attributes }, contracts });

const event = (id: string, typeCode: string, date: string, amount: number): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'F1', effectiveDate: date, settleDate: date, amount, face: null, currency: 'USD', source: { kind: 'FACILITY_DRAW', id: null },
});

function run(events: AccountingEvent[], basis = gaap, extra: Record<string, string> = {}) {
  return computeLedger({
    basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-03-31', terms: new Map(), market: { curves: [], flat: null }, borrowings: new Map([['F1', termsOf({ ...facility, ...extra })]]) },
  });
}
const balance = (entries: readonly JournalEntry[], account: string) => money(entries.flatMap((entry) => entry.lines).filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));

describe('a credit facility the book borrows on', () => {
  it('reads its terms from its contracts, else from its pricing on file', () => {
    expect(termsOf().termsFrom).toBe('CONTRACT');
    expect(termsOf().periods[0]).toMatchObject({ paymentEnd: '2026-03-31', payDate: '2026-04-15' });
    const priced = termsOf({ ...facility, FACILITY_BENCHMARK: 'Term SOFR', FACILITY_SPREAD_BPS: '250' }, []);
    expect(priced.termsFrom).toBe('FACILITY');
    expect(priced.rateTerms[0].leg).toMatchObject({ kind: 'FLOATING', index: 'TERM_SOFR_3M', spread: 0.025 });
    expect(termsOf({ FACILITY_COMMITMENT: '1' }, []).note).toContain('maturity');
  });

  it('borrows, accrues interest and the unused fee into one payable, pays and repays', () => {
    const result = run([
      event('d1', 'BORROWING_DRAW', '2026-01-01', 60_000_000),
      event('d2', 'BORROWING_DRAW', '2026-02-01', 20_000_000),
      event('i1', 'BORROWING_INTEREST_PAID', '2026-03-31', 500_000),
      event('r1', 'BORROWING_REPAYMENT', '2026-03-15', 10_000_000),
    ]);
    expect(balance(result.entries, '2200')).toBe(-70_000_000);
    const january = result.borrowings.filter((segment) => segment.startsOn < '2026-02-01');
    expect(january.reduce((sum, segment) => sum + segment.interest, 0)).toBeCloseTo(60_000_000 * 0.06 * 31 / 360, 1);
    // 60 of 100 drawn is not above 75%: 50 bps on 40 undrawn. From February 80 is drawn: 25 bps on 20.
    expect(january.reduce((sum, segment) => sum + segment.fee, 0)).toBeCloseTo(40_000_000 * 0.005 * 31 / 360, 1);
    expect(result.borrowings.find((segment) => segment.startsOn === '2026-02-01')?.feeRate).toBe(0.0025);
    const interest = result.borrowings.reduce((sum, segment) => sum + segment.interest, 0);
    const fees = result.borrowings.reduce((sum, segment) => sum + segment.fee, 0);
    expect(balance(result.entries, '5100')).toBeCloseTo(interest, 2);
    expect(balance(result.entries, '5110')).toBeCloseTo(fees, 2);
    expect(balance(result.entries, '2210')).toBeCloseTo(-(interest + fees - 500_000), 2);
    expect(balance(result.entries, '1000')).toBe(70_000_000 - 500_000);
  });

  it('ties in the roll-forward, with interest and fees on borrowings in the P&L', () => {
    const result = run([event('d1', 'BORROWING_DRAW', '2026-01-01', 60_000_000), event('i1', 'BORROWING_INTEREST_PAID', '2026-03-31', 500_000)]);
    const lines = result.entries.flatMap((entry) => entry.lines.map((line) => ({ bookId: 'B1', positionId: line.positionId, account: line.account, cause: line.cause, amount: line.amount })));
    const [roll] = positionRolls({ basis: 'GAAP', from: '2026-01-01', to: '2026-03-31', opening: [], moves: lines, faceOpening: [], faceMoves: [], books: [] }, STANDARD_ACCOUNTS, STANDARD_ACCOUNT_MAP);
    expect(roll.untied).toBe(0);
    expect(roll.pnl.borrowing).toBeLessThan(0);
    expect(roll.balances.find((row) => row.key === 'borrowings')?.closing).toBe(-60_000_000);
  });

  it('charges interest on the minimum use after the ramp-up', () => {
    const result = run([event('d1', 'BORROWING_DRAW', '2026-01-01', 10_000_000)], gaap, { FACILITY_MIN_UTILIZATION_PCT: '75', FACILITY_RAMP_END: '2026-03-01' });
    const march = result.borrowings.find((segment) => segment.startsOn === '2026-03-01');
    expect(march?.charged).toBe(75_000_000);
    expect(march?.note).toContain('minimum use');
    expect(result.borrowings.find((segment) => segment.startsOn === '2026-02-01')?.charged).toBe(10_000_000);
  });

  it('on a cash basis expenses interest when paid and accrues nothing', () => {
    const result = run([event('d1', 'BORROWING_DRAW', '2026-01-01', 60_000_000), event('i1', 'BORROWING_INTEREST_PAID', '2026-03-31', 500_000)], cash);
    expect(balance(result.entries, '5100')).toBe(500_000);
    expect(balance(result.entries, '2210')).toBe(0);
    expect(result.borrowings).toHaveLength(0);
  });

  it('measures principal the waterfall should sweep after the reinvestment period', () => {
    const loan = (id: string, typeCode: string, date: string, amount: number, face: number | null = null): AccountingEvent => ({ id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } });
    const result = run([
      event('d1', 'BORROWING_DRAW', '2026-01-01', 60_000_000),
      loan('buy', 'BUY', '2026-01-01', 50_000_000, 50_000_000),
      loan('pay', 'PAYDOWN', '2026-02-20', 5_000_000, 5_000_000),
      event('r1', 'BORROWING_REPAYMENT', '2026-02-25', 3_000_000),
    ], gaap, { FACILITY_REINVESTMENT_END: '2026-02-01' });
    expect(result.sweeps).toEqual([{ facilityId: 'F1', from: '2026-02-01', collected: 5_000_000, repaid: 3_000_000, due: 2_000_000, pool: 'BOOK' }]);
  });
});
