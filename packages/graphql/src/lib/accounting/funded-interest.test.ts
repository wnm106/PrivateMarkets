import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { positionCommitment } from './commitments';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;

// A 10% fixed loan paying monthly, whose contract pays its interest from the undrawn commitment.
const contract = (fromCommitment: boolean) => [{
  id: 'C1', name: 'Funded', attributes: {
    CONTRACT_KIND: 'FUNDED', CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31',
    CONTRACT_PAYMENT_FREQUENCY: 'MONTHLY', ...(fromCommitment ? { CONTRACT_INTEREST_PAID_FROM: 'COMMITMENT' } : {}),
  },
}];

const event = (id: string, typeCode: string, date: string, amount: number, kind = 'POSITION_CASHFLOW'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face: amount, currency: 'USD', source: { kind, id: null },
});
const OPENING = event('open:B1:P1', 'OPENING', '2025-12-31', 4_000_000, 'OPENING_BALANCE');

function run(undrawn: number | null, extra: AccountingEvent[] = [], fromCommitment = true) {
  const contracts = contract(fromCommitment);
  const terms = positionAccrualTerms({ positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, contracts, maturity: '2030-12-31' });
  return computeLedger({
    basis: gaap, bookId: 'B1', events: [OPENING, ...extra], eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-04-15', terms: new Map([['P1', terms]]), market: { curves: [], flat: null } },
    commitments: new Map([['P1', positionCommitment({ positionId: 'P1', openingDate: '2025-12-31', undrawnAtOpening: undrawn, undrawnOnFile: null, maturity: '2030-12-31', nonAccrual: false, security: { id: 'S1', attributes: {} }, contracts })]]),
  });
}

const balance = (result: ReturnType<typeof run>, account: string) =>
  money(result.entries.flatMap((entry) => entry.lines).filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));
const funded = (result: ReturnType<typeof run>) => result.lots.filter((lot) => lot.id !== OPENING.id).map((lot) => [lot.tradeDate, lot.face]);
const kinds = (result: ReturnType<typeof run>) => result.flags.map((flag) => flag.kind).filter((kind) => kind.startsWith('INTEREST_FUND'));

describe('a contract that pays its interest from the commitment', () => {
  it('draws each period\'s interest on its pay date, and later periods accrue on the new principal', () => {
    const result = run(6_000_000);
    // 30 days on 4,000,000, then 28 days on 4,033,333.33, then 31 days on 4,064,703.70.
    expect(funded(result)).toEqual([['2026-01-31', 33_333.33], ['2026-02-28', 31_370.37], ['2026-03-31', 35_001.61]]);
    expect(kinds(result)).toEqual(['INTEREST_FUNDED_BY_ENGINE', 'INTEREST_FUNDED_BY_ENGINE', 'INTEREST_FUNDED_BY_ENGINE']);
    const draw = result.entries.find((entry) => entry.eventId === 'interest-funded:P1:2026-01-31')!;
    expect(draw.lines.map((line) => [line.account, line.amount])).toEqual([['1200', 33_333.33], ['1100', -33_333.33]]);
    expect(draw.description).toBe('Loan-funded interest by the engine (none on file)');
    // The receivable holds only what has accrued since the last pay date; the rest is principal.
    expect(balance(result, '1100')).toBe(18_220.91);
    expect(balance(result, '1200')).toBe(4_099_705.31);
  });

  it('uses the undrawn and leaves the commitment as it was', () => {
    const last = run(6_000_000).commitments.at(-1)!;
    expect(last).toMatchObject({ commitment: 10_000_000, funded: 4_099_705.31, undrawn: 5_900_294.69 });
  });

  it('counts as the payment received, so nothing reads as unpaid', () => {
    expect(run(6_000_000).trueUps.filter((row) => row.paymentEnd <= '2026-03-31').map((row) => [row.accrued, row.received, row.difference])).toEqual([
      [33_333.33, 33_333.33, 0], [31_370.37, 31_370.37, 0], [35_001.61, 35_001.61, 0],
    ]);
  });

  it('never takes the loan past its commitment: the rest stays receivable, due in cash', () => {
    const result = run(50_000);
    // January fits; February takes the 16,666.67 left; March has nothing to draw on.
    expect(funded(result)).toEqual([['2026-01-31', 33_333.33], ['2026-02-28', 16_666.67]]);
    expect(kinds(result)).toEqual(['INTEREST_FUNDED_BY_ENGINE', 'INTEREST_FUNDING_SHORT', 'INTEREST_FUNDING_SHORT']);
    expect(result.commitments.at(-1)).toMatchObject({ commitment: 4_050_000, funded: 4_050_000, undrawn: 0 });
    expect(result.flags.map((flag) => flag.kind)).not.toContain('DRAW_OVER_COMMITMENT');
    // March accrues on 4,050,000, not on principal the commitment could not fund.
    expect(result.trueUps.map((row) => [row.paymentEnd, row.accrued, row.received, row.status]).slice(1, 3)).toEqual([
      ['2026-02-28', 31_370.37, 16_666.67, 'SHORT'], ['2026-03-31', 34_875, 0, 'UNPAID'],
    ]);
    expect(balance(result, '1200')).toBe(4_050_000);
  });

  it('with nothing undrawn, draws nothing', () => {
    const result = run(null);
    expect(funded(result)).toEqual([]);
    expect(kinds(result)[0]).toBe('INTEREST_FUNDING_SHORT');
  });

  it('lets one on file stand in place of the engine\'s, and says when it differs from what accrued', () => {
    const result = run(6_000_000, [event('cf:lfi', 'LOAN_FUNDED_INTEREST', '2026-02-28', 30_000)]);
    expect(funded(result).slice(0, 2)).toEqual([['2026-01-31', 33_333.33], ['2026-02-28', 30_000]]);
    expect(result.entries.some((entry) => entry.eventId === 'interest-funded:P1:2026-02-28')).toBe(false);
    expect(result.flags.find((flag) => flag.kind === 'INTEREST_FUNDING_DIFFERS')?.message).toContain('1,370.37 stays in interest receivable');
  });
});

describe('loan-funded interest posted on a contract that does not ask for it', () => {
  it('is cut to the undrawn too', () => {
    const result = run(20_000, [event('cf:lfi', 'LOAN_FUNDED_INTEREST', '2026-01-31', 30_000)], false);
    expect(funded(result)).toEqual([['2026-01-31', 20_000]]);
    expect(result.entries.find((entry) => entry.eventId === 'cf:lfi')!.lines.map((line) => [line.account, line.amount])).toEqual([['1200', 20_000], ['1100', -20_000]]);
    expect(kinds(result)).toEqual(['INTEREST_FUNDING_SHORT']);
    expect(result.commitments.at(-1)).toMatchObject({ commitment: 4_020_000, undrawn: 0 });
  });

  it('and the engine draws nothing by itself', () => {
    expect(funded(run(6_000_000, [], false))).toEqual([]);
  });
});
