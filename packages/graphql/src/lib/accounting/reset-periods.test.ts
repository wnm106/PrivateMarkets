import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;

const contract = {
  CONTRACT_RATE_TYPE: 'FLOATING', CONTRACT_BASE_RATE: 'TERM_SOFR_1M', CONTRACT_SPREAD_BPS: '300', CONTRACT_PIK_RATE: '2',
  CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31', CONTRACT_RESET_METHOD: 'IN_ADVANCE',
  CONTRACT_RESET_FREQUENCY: 'MONTHLY', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY', CONTRACT_INTEREST_PAYMENT_DAY: '10',
};
const terms = positionAccrualTerms({
  positionId: 'P1', name: 'Leverage', startDate: '2025-12-31', coupon: null, security: null, nonAccrual: false,
  contracts: [{ id: 'C1', name: 'Leverage', attributes: contract }], maturity: '2026-12-31',
});
// One-month Term SOFR steps up each month, so each monthly period has its own rate.
const market = {
  curves: [{
    id: 'c', name: 'Term SOFR 1M', index: 'TERM_SOFR_1M', currency: 'USD', asOf: null,
    points: ['2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'].map((start, i) => ({ id: `p${i}`, start, end: null, tenor: '1M', rate: 0.04 + i * 0.001 })),
  }],
  flat: null,
};
const buy: AccountingEvent = {
  id: 'cf:buy', typeCode: 'BUY', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-01-02', settleDate: '2026-01-02',
  amount: 1_000_000, face: 1_000_000, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null },
};

describe('a contract that resets monthly and pays quarterly', () => {
  it('lays out monthly periods paid on the interest payment day after each quarter', () => {
    // A floating contract accrues on business-day adjusted dates: 31 January 2026 is a Saturday.
    expect(terms.periods?.slice(0, 3).map((period) => [period.end, period.paymentEnd, period.payDate])).toEqual([
      ['2026-01-30', '2026-03-31', '2026-04-10'], ['2026-02-27', '2026-03-31', '2026-04-10'], ['2026-03-31', '2026-03-31', '2026-04-10'],
    ]);
  });

  it('sets a rate for each month and capitalizes PIK once a quarter', () => {
    const result = computeLedger({
      basis: gaap, bookId: 'B1', events: [buy], eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES,
      accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
      accrual: { from: '2026-01-01', through: '2026-06-30', terms: new Map([['P1', terms]]), market },
    });
    const rates = [...new Set(result.segments.filter((segment) => segment.startsOn < '2026-03-31').map((segment) => segment.allInRate))];
    expect(rates).toHaveLength(3);
    const pik = result.faceMoves.filter((move) => move.cause === 'PIK');
    expect(pik.map((move) => move.date)).toEqual(['2026-03-31', '2026-06-30']);
    const accruedPik = result.segments.filter((segment) => segment.startsOn < '2026-03-31').reduce((sum, segment) => sum + segment.pik, 0);
    expect(pik[0].face).toBeCloseTo(accruedPik, 2);
    expect(result.flags.filter((flag) => flag.kind === 'PIK_BY_ENGINE').map((flag) => flag.message)[0]).toContain('2025-12-31 to 2026-03-31');
  });
});
