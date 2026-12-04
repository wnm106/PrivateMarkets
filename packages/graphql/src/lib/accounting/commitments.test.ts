import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { positionCommitment, unfundedFeeTerms, type PositionCommitment } from './commitments';
import { computeLedger } from './ledger';
import { money } from './money';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const cash = STANDARD_BASES.find((basis) => basis.code === 'CASH')!;
const market = { curves: [], flat: null };

// A 10% fixed loan, with an unfunded contract charging 0.50% a year on what is undrawn.
const contracts = [
  { id: 'C1', name: 'Funded', attributes: { CONTRACT_KIND: 'FUNDED', CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31' } },
  { id: 'C2', name: 'Unfunded', attributes: { CONTRACT_KIND: 'UNFUNDED', CONTRACT_UNFUNDED_RATE: '0.5', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_LABEL: 'Unused fee' } },
];
const terms = positionAccrualTerms({ positionId: 'P1', name: 'Revolver', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false, contracts, maturity: '2030-12-31' });

const commitmentOf = (over: Partial<PositionCommitment> = {}): PositionCommitment => ({
  ...positionCommitment({
    positionId: 'P1', openingDate: '2025-12-31', undrawnAtOpening: 6_000_000, undrawnOnFile: null, maturity: '2030-12-31', nonAccrual: false,
    security: { id: 'S1', attributes: { IS_REVOLVER: 'true' } }, contracts,
  }),
  ...over,
});

const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'POSITION_CASHFLOW'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
});

const EVENTS = [
  event('open:B1:P1', 'OPENING', '2025-12-31', 4_000_000, 4_000_000, 'OPENING_BALANCE'),
  event('cf:draw', 'BUY', '2026-01-16', 2_000_000, 2_000_000),
  event('cf:lfi', 'LOAN_FUNDED_INTEREST', '2026-01-31', 50_000, 50_000),
  event('cf:fee', 'COMMITMENT_FEE', '2026-02-05', 2_138.19),
  event('cf:pay', 'PAYDOWN', '2026-02-10', 1_000_000, 1_000_000),
];

function run(basis = gaap, commitment = commitmentOf(), events = EVENTS) {
  return computeLedger({
    basis, bookId: 'B1', events, eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
    accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    accrual: { from: '2026-01-01', through: '2026-02-28', terms: new Map([['P1', terms]]), market },
    commitments: new Map([['P1', commitment]]),
  });
}

const balance = (result: ReturnType<typeof run>, account: string) =>
  money(result.entries.flatMap((entry) => entry.lines).filter((line) => line.account === account).reduce((sum, line) => sum + line.amount, 0));

describe('unfunded fee terms', () => {
  it('come from the unfunded contract, as a fraction a year, and run to maturity when open-ended', () => {
    expect(unfundedFeeTerms(contracts, '2030-12-31')).toEqual([{ from: '2025-12-31', to: '2030-12-31', rate: 0.005, dayCount: 'ACT_360', contractId: 'C2', label: 'Unused fee' }]);
  });

  it('take any contract that states a rate when none is kept apart, each to the next one\'s start', () => {
    const funded = [
      { id: 'A', attributes: { CONTRACT_UNFUNDED_RATE: '0.375', CONTRACT_EFFECTIVE_DATE: '2026-01-01' } },
      { id: 'B', attributes: { CONTRACT_UNFUNDED_RATE: '0.5', CONTRACT_EFFECTIVE_DATE: '2026-04-01' } },
    ];
    expect(unfundedFeeTerms(funded, null).map((term) => [term.from, term.to, term.rate])).toEqual([['2026-01-01', '2026-04-01', 0.00375], ['2026-04-01', '9999-12-31', 0.005]]);
  });

  it('an unfunded contract accrues no interest of its own', () => {
    expect(terms.rateTerms.map((term) => term.contractId)).toEqual(['C1']);
  });
});

describe('the commitment through the ledger', () => {
  const result = run();
  const undrawn = result.commitments.map((row) => [row.startsOn, row.undrawn, row.fee]);

  it('a draw and loan-funded interest take the undrawn down; a revolver\'s repayment puts it back', () => {
    expect(undrawn).toEqual([
      ['2026-01-01', 6_000_000, 1_250],
      ['2026-01-16', 4_000_000, 833.33],
      ['2026-01-31', 3_950_000, 54.86],
      ['2026-02-01', 3_950_000, 493.75],
      ['2026-02-10', 4_950_000, 1_306.25],
    ]);
    expect(result.commitments.every((row) => row.commitment === 10_000_000 && row.revolving)).toBe(true);
  });

  it('the fee accrues into the fee receivable, and a commitment fee received settles it', () => {
    // January's fee was received in February; February's is still owed.
    expect(balance(result, '1120')).toBe(1_800);
    expect(balance(result, '4110')).toBe(-money(2_138.19 + 1_800));
    expect(result.flags.filter((flag) => flag.kind === 'NO_POSTING_RULE')).toEqual([]);
  });

  it('loan-funded interest settles the interest receivable with new face, at par', () => {
    const lfi = result.entries.find((entry) => entry.eventId === 'cf:lfi')!;
    expect(lfi.lines.map((line) => [line.account, line.amount])).toEqual([['1200', 50_000], ['1100', -50_000]]);
    expect(result.lots.find((lot) => lot.id === 'cf:lfi')).toMatchObject({ originalFace: 50_000, originalCost: 50_000 });
  });

  it('on a cash basis loan-funded interest is income when the draw pays it, and no fee accrues', () => {
    const onCash = run(cash);
    expect(onCash.entries.find((entry) => entry.eventId === 'cf:lfi')!.lines.map((line) => [line.account, line.amount])).toEqual([['1200', 50_000], ['4000', -50_000]]);
    expect(onCash.commitments.every((row) => row.fee === 0)).toBe(true);
    expect(onCash.commitments.at(-1)!.undrawn).toBe(4_950_000);
    expect(balance(onCash, '1120')).toBe(0);
  });

  it('a term loan\'s repayment takes the commitment down, so the undrawn stays', () => {
    const term = run(gaap, commitmentOf({ revolving: false }));
    expect(term.commitments.at(-1)).toMatchObject({ startsOn: '2026-02-10', commitment: 9_000_000, funded: 5_050_000, undrawn: 3_950_000 });
  });

  it('PIK adds face and commitment together, without using the undrawn', () => {
    const pik = run(gaap, commitmentOf(), [...EVENTS.slice(0, 1), event('cf:pik', 'PIK', '2026-01-20', 100_000, 100_000)]);
    expect(pik.commitments.map((row) => [row.startsOn, row.commitment, row.undrawn])).toContainEqual(['2026-01-20', 10_100_000, 6_000_000]);
  });
});

describe('commitment checks', () => {
  it('a draw past the undrawn raises the commitment and says so', () => {
    const over = run(gaap, commitmentOf(), [EVENTS[0], event('cf:big', 'BUY', '2026-01-16', 7_000_000, 7_000_000)]);
    expect(over.flags.map((flag) => flag.kind)).toContain('DRAW_OVER_COMMITMENT');
    expect(over.commitments.at(-1)).toMatchObject({ commitment: 11_000_000, undrawn: 0 });
  });

  it('a decrease never takes the commitment below what is drawn', () => {
    const cut = run(gaap, commitmentOf(), [EVENTS[0], event('cf:cut', 'COMMITMENT_DECREASE', '2026-02-01', 7_000_000)]);
    expect(cut.flags.map((flag) => flag.kind)).toContain('COMMITMENT_BELOW_FUNDED');
    expect(cut.commitments.at(-1)).toMatchObject({ commitment: 4_000_000, undrawn: 0, fee: 0 });
    expect(cut.entries.some((entry) => entry.eventId === 'cf:cut')).toBe(false);
  });

  it('an increase adds to the undrawn, and an undrawn that differs from the one on file is flagged', () => {
    const up = run(gaap, commitmentOf({ undrawnOnFile: 6_000_000 }), [EVENTS[0], event('cf:up', 'COMMITMENT_INCREASE', '2026-02-01', 2_500_000)]);
    expect(up.commitments.at(-1)).toMatchObject({ commitment: 12_500_000, undrawn: 8_500_000 });
    expect(up.flags.find((flag) => flag.kind === 'UNDRAWN_DIFFERS')?.message).toContain('8,500,000.00');
  });

  it('an undrawn with no unfunded rate accrues nothing and says why', () => {
    const none = run(gaap, commitmentOf({ feeTerms: [] }), [EVENTS[0]]);
    expect(none.flags.filter((flag) => flag.kind === 'NO_FEE_RATE')).toHaveLength(1);
    expect(none.commitments.every((row) => row.fee === 0 && row.note)).toBe(true);
  });

  it('a position with nothing undrawn keeps no commitment rows', () => {
    const funded = run(gaap, commitmentOf({ undrawnAtOpening: null }), [EVENTS[0]]);
    expect(funded.commitments).toEqual([]);
    expect(funded.flags.map((flag) => flag.kind)).not.toContain('NO_FEE_RATE');
  });
});
