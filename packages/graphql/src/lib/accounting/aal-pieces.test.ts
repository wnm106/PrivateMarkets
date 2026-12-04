import { describe, expect, it } from 'vitest';
import { projectDealTranches } from '../cashflow-engine';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
// The borrower pays a fixed 11% on the whole unitranche; the first-out holds 60% at a fixed 8%.
const security = { id: 'SEC', name: 'Unitranche', attributes: { MATURITY_DATE: '2027-12-31', AAL_FIRST_OUT_SHARE: '60', AAL_FIRST_OUT_FIXED_RATE: '8' } };
const contracts = [{ id: 'C1', name: 'Unitranche', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '11', CONTRACT_DAY_COUNT: 'ACT_360', CONTRACT_EFFECTIVE_DATE: '2025-12-31' } }];
const termsFor = (piece: string | null) => positionAccrualTerms({ positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, security, contracts, nonAccrual: false, piece });

describe('a piece of a loan split by an agreement among lenders', () => {
  it('accrues the last-out at the residual rate and says how it was worked out', () => {
    const last = termsFor('LAST_OUT');
    expect(last.rateTerms[0].leg.fixedRate).toBeCloseTo(0.155, 12);
    expect(last.rateTerms[0].label).toContain('last-out');
    expect(last.piece?.notes[0]).toContain('residual');
    expect(termsFor('FIRST_OUT').rateTerms[0].leg.fixedRate).toBeCloseTo(0.08, 12);
    expect(termsFor(null).rateTerms[0].leg.fixedRate).toBeCloseTo(0.11, 12);
    expect(termsFor(null).piece).toBeNull();
  });

  it('books the last-out holder\'s interest at its own rate', () => {
    const result = computeLedger({
      basis: gaap, bookId: 'B1', eventTypes: STANDARD_EVENT_TYPES, policies: [], rules: STANDARD_POSTING_RULES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
      events: [{ id: 'cf:buy', typeCode: 'BUY', bookId: 'B1', positionId: 'P1', effectiveDate: '2026-01-01', settleDate: '2026-01-01', amount: 4_000_000, face: 4_000_000, currency: 'USD', source: { kind: 'POSITION_CASHFLOW', id: null } }],
      accrual: { from: '2026-01-01', through: '2026-03-31', terms: new Map([['P1', termsFor('LAST_OUT')]]), market: { curves: [], flat: null } },
    });
    const interest = result.segments.reduce((sum, segment) => sum + segment.cash, 0);
    expect(interest).toBeCloseTo(4_000_000 * 0.155 * 90 / 360, 0);
  });

  it('projects a deal tranche marked last-out as its piece of the loan', () => {
    const [row] = projectDealTranches({
      closeDate: '2026-01-15', held: () => 10_000_000,
      tranches: [{ id: 'T1', name: 'Unitranche', size: 100_000_000, holdPct: 0, unfunded: false, securityId: 'SEC' }],
      records: {
        deal: null, tranches: [{ id: 'T1', name: 'Unitranche', attributes: { TRANCHE_AAL_PIECE: 'LAST_OUT' } }],
        securities: [security], contracts: contracts.map((contract) => ({ ...contract, parentId: 'SEC' })), schedule: [], curves: [], forwardRates: [],
      },
    });
    expect(row.terms?.commitment).toBe(40_000_000);
    expect(row.share).toBeCloseTo(0.25, 12);
    expect(row.projection?.periods[0].rate.allIn).toBeCloseTo(0.155, 9);
    expect(row.projection?.checks.every((check) => check.ok)).toBe(true);
  });
});
