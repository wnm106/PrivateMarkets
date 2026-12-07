import { describe, expect, it } from 'vitest';
import type { Curve } from '../cashflow-engine';
import { planNewLoan, type NewLoanInput } from './new-loan';
import { checksOf, summaryOf, type WorkflowsView } from './workflow-tabs';

// Term SOFR 3M as the Halyard sample curve has it: 3.95% through the third quarter, 3.85% from September 30.
const sofr: Curve = {
  id: 'curve', name: 'USD Term SOFR 3M', index: 'TERM_SOFR', currency: 'USD', asOf: '2026-11-30',
  points: [
    { id: 'p1', start: '2025-12-31', end: '2026-03-31', tenor: '3M', rate: 0.0395 },
    { id: 'p2', start: '2026-03-31', end: '2026-06-30', tenor: '3M', rate: 0.0395 },
    { id: 'p3', start: '2026-06-30', end: '2026-09-30', tenor: '3M', rate: 0.0395 },
    { id: 'p4', start: '2026-09-30', end: '2026-12-31', tenor: '3M', rate: 0.0385 },
    { id: 'p5', start: '2026-12-31', end: '2027-03-31', tenor: '3M', rate: 0.037 },
  ],
};
const book = { bookId: 'fund', bookName: 'Halyard Senior Credit Fund II', bookCode: 'HSCF2-FUND', bases: ['CASH', 'GAAP'], startsOn: '2026-01-01' };
const context = { book, issuer: null, market: { curves: [sofr], flat: null } };

// The PIK toggle: cash pay SOFR + 850 at 98 with a $40,000 origination fee, PIK SOFR + 1000 for the third quarter, then cash again.
const loan: NewLoanInput = {
  bookId: 'fund', borrower: 'Osprey Cold Chain Holdings', name: 'Osprey Cold Chain second lien term loan', date: '2026-04-07', face: 4_000_000, price: 98,
  fees: [{ type: 'ORIGINATION_FEE', amount: 40_000 }], maturityDate: '2031-04-07', baseRate: 'TERM_SOFR_3M', dayCount: 'ACT_360', frequency: 'QUARTERLY',
  lien: 'SECOND_LIEN',
  pricing: [
    { from: '2026-04-07', pays: 'CASH', spreadBps: 850 },
    { from: '2026-06-30', pays: 'PIK', spreadBps: 1000 },
    { from: '2026-09-30', pays: 'CASH', spreadBps: 850 },
  ],
  paydowns: [{ date: '2026-11-07', amount: 20_000 }],
  pastPayments: true,
};

describe('planNewLoan', () => {
  it('books the facility, a contract per pricing period, the position, the purchase at its price and the fee', () => {
    const plan = planNewLoan(loan, context, '2026-12-07');
    expect(plan.blocking).toEqual([]);
    expect(plan.securities).toHaveLength(1);
    expect(plan.securities[0].issuer).toEqual({ key: 'issuer' });
    expect(plan.securities[0].attributes).toMatchObject({ MATURITY_DATE: '2031-04-07', IS_FIXED_RATE: 'false', SPREAD_BPS: '850', LIEN_PRIORITY: 'SECOND_LIEN' });
    expect(plan.contracts.map((row) => [row.attributes.CONTRACT_EFFECTIVE_DATE, row.attributes.CONTRACT_END_DATE ?? null, row.attributes.CONTRACT_SPREAD_BPS, row.attributes.CONTRACT_PIK_ELECTION, row.attributes.CONTRACT_STATUS])).toEqual([
      ['2026-04-07', '2026-06-30', '850', 'CASH', 'ROLLED'],
      ['2026-06-30', '2026-09-30', '1000', 'FULL', 'ROLLED'],
      ['2026-09-30', null, '850', 'CASH', 'ACTIVE'],
    ]);
    expect(plan.positions).toHaveLength(1);
    const purchase = plan.flows.find((flow) => flow.type === 'PURCHASE');
    expect(purchase).toMatchObject({ date: '2026-04-07', amount: 3_920_000, face: 4_000_000 });
    expect(plan.flows.find((flow) => flow.type === 'ORIGINATION_FEE')).toMatchObject({ amount: 40_000, face: null });
    expect(plan.bookIds).toEqual(['fund']);
  });

  it('books each period paid by today at what the ledger accrues, and the paydown', () => {
    const plan = planNewLoan(loan, context, '2026-12-07');
    const since = plan.flows.filter((flow) => !['PURCHASE', 'ORIGINATION_FEE'].includes(flow.type)).map((flow) => [flow.type, flow.date, flow.amount]);
    // 12.45% on $4.0m for the 84 days to June 30; 13.95% PIK for the 92 days to September 30; the fourth quarter is not due.
    expect(since).toEqual([
      ['INTEREST', '2026-06-30', 116_200],
      ['PIK', '2026-09-30', 142_600],
      ['PREPAYMENT', '2026-11-07', 20_000],
    ]);
    const view = { date: '2026-12-07', books: [], facilities: [], rolls: [], window: { from: '2026-11-01', to: '2027-01-01' }, batches: [], inbox: { attention: [] }, locks: [], approval: [], approvers: [] } as unknown as WorkflowsView;
    expect(summaryOf(plan, view).loan).toEqual({ face: 4_000_000, paid: 3_920_000, oid: 80_000, fees: 40_000, interestReceived: 116_200, pikCapitalized: 142_600, paidDown: 20_000, faceNow: 4_122_600 });
    expect(checksOf(plan, view).filter((row) => row.level === 'stop')).toEqual([]);
  });

  it('leaves the payments to the engine when not asked, and says so for an ended PIK period', () => {
    const plan = planNewLoan({ ...loan, pastPayments: false, paydowns: [] }, context, '2026-12-07');
    expect(plan.flows.map((flow) => flow.type)).toEqual(['PURCHASE', 'ORIGINATION_FEE']);
    expect(plan.warnings.some((line) => line.includes('no PIK capitalization booked'))).toBe(true);
  });

  it('uses a borrower on file and refuses what cannot be booked', () => {
    const onFile = planNewLoan(loan, { ...context, issuer: { id: 'iss-1', name: 'Osprey Cold Chain Holdings' } }, '2026-12-07');
    expect(onFile.securities[0].issuer).toEqual({ id: 'iss-1' });
    const bad = planNewLoan({ ...loan, date: '2025-11-01', pricing: [{ from: '2026-04-08', pays: 'CASH', spreadBps: null }], paydowns: [{ date: '2026-12-20', amount: 5 }] }, context, '2026-12-07');
    expect(bad.blocking.join(' ')).toMatch(/books start 2026-01-01/);
    expect(bad.blocking.join(' ')).toMatch(/must start on the funding day/);
    expect(bad.blocking.join(' ')).toMatch(/give its spread/);
    expect(bad.blocking.join(' ')).toMatch(/must fall after funding and by today/);
    expect(planNewLoan(loan, { ...context, book: null }, '2026-12-07').blocking).toContain('Choose a fund the engine keeps books for.');
  });
});

describe('planNewLoan: the borrower and facility pieces shared with New security', () => {
  it('adds the loan to a borrower picked on file', () => {
    const plan = planNewLoan({ ...loan, borrower: '', borrowerId: 'issuer-1' }, { ...context, issuer: { id: 'issuer-1', name: 'Osprey Cold Chain Holdings' } }, '2026-12-07');
    expect(plan.blocking).toEqual([]);
    expect(plan.securities[0].issuer).toEqual({ id: 'issuer-1' });
    expect(plan.securities[0].issuerName).toBe('Osprey Cold Chain Holdings');
  });

  it("asks for a new borrower's required fields, and writes its fields and code", () => {
    expect(planNewLoan(loan, { ...context, borrowerMissing: ['Country'] }, '2026-12-07').blocking).toEqual(['New borrower: give Country.']);
    const plan = planNewLoan({ ...loan, borrowerCode: 'ISS-OSPREY', borrowerAttributes: { COUNTRY_OF_DOMICILE: 'US', LEI: ' ' } }, context, '2026-12-07');
    expect(plan.securities[0]).toMatchObject({ issuerCode: 'ISS-OSPREY', issuerAttributes: { COUNTRY_OF_DOMICILE: 'US' } });
  });

  it("takes the facility's More fields, the loan's own terms winning", () => {
    const plan = planNewLoan({ ...loan, securityAttributes: { CUSIP: '12345X', MATURITY_DATE: '2040-01-01' } }, context, '2026-12-07');
    expect(plan.securities[0].attributes).toMatchObject({ CUSIP: '12345X', MATURITY_DATE: '2031-04-07' });
  });

  it('refuses a picked borrower that is not on file', () => {
    expect(planNewLoan({ ...loan, borrowerId: 'gone' }, context, '2026-12-07').blocking).toContain('The borrower picked is not an issuer on file, or you cannot see it.');
  });
});
