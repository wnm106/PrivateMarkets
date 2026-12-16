import { describe, expect, it } from 'vitest';
import { principalSchedule, type PrincipalScheduleInput } from './principal-schedule';

const contract = (over: Record<string, string> = {}) => ({
  id: 'c1', name: 'Term loan',
  attributes: {
    CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '8', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY', CONTRACT_DAY_COUNT: '30/360', ...over,
  },
});
const security = (over: Record<string, string> = {}) => ({ id: 's1', name: 'Loan', attributes: { MATURITY_DATE: '2028-12-31', CURRENCY: 'USD', ...over } });
const input = (over: Partial<PrincipalScheduleInput> = {}): PrincipalScheduleInput => ({
  name: 'Loan', asOf: '2026-12-31', par: 9_500_000, unfunded: null, indexRate: null, firstHeld: '2026-01-01',
  moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }],
  terms: { security: security(), contracts: [contract()], schedule: [] },
  ...over,
});
const amortizing = { CONTRACT_AMORTIZATION_METHOD: 'PCT_ORIGINAL', CONTRACT_AMORTIZATION_RATE: '5' };
/** Four quarterly installments of 125,000 on 10m, booked as they fell due in 2026. */
const installments = ['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'].map((date) => ({ date, face: -125_000, cause: 'PAYDOWN' }));
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

describe('principal schedule', () => {
  it('a bullet repays our par at maturity and names itself', () => {
    const out = principalSchedule(input({ par: 10_000_000 }));
    expect(out.type?.code).toBe('BULLET');
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({ kind: 'BALLOON', repaid: 10_000_000, balance: 0 });
    expect(out.prepayments).toEqual([]);
    expect(out.compare).toBeNull();
  });

  it('1% a year of original is named, and the installments to come are scaled to our par', () => {
    const out = principalSchedule(input({
      par: 4_950_000, // we hold half: 5m bought, two installments of 12,500 a quarter... four booked
      moves: [{ date: '2026-01-01', face: 5_000_000, cause: 'PURCHASE' }, ...['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'].map((date) => ({ date, face: -12_500, cause: 'PAYDOWN' }))],
      terms: { security: security(), contracts: [contract({ CONTRACT_AMORTIZATION_METHOD: 'PCT_ORIGINAL', CONTRACT_AMORTIZATION_RATE: '1' })], schedule: [] },
    }));
    expect(out.type).toMatchObject({ code: 'PERCENT_ORIGINAL', label: 'Amortizing, 1% a year', ratePctAYear: 1 });
    expect(out.prepayments).toEqual([]);
    const scheduled = out.rows.filter((row) => row.kind === 'SCHEDULED');
    expect(scheduled).toHaveLength(7);
    for (const row of scheduled) expect(row.repaid).toBeCloseTo(12_500, 2);
    expect(out.totals.repaid).toBeCloseTo(4_950_000, 2);
    expect(out.rows[out.rows.length - 1]).toMatchObject({ kind: 'BALLOON', balance: 0 });
  });

  it('finds a booked paydown ahead of the schedule and takes it off the final payment in inverse order', () => {
    const out = principalSchedule(input({
      par: 10_000_000 - 4 * 125_000 - 2_000_000,
      moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }, ...installments, { date: '2026-08-15', face: -2_000_000, cause: 'PAYDOWN' }],
      terms: { security: security(), contracts: [contract(amortizing)], schedule: [] },
    }));
    expect(out.prepayments).toHaveLength(1);
    expect(out.prepayments[0]).toMatchObject({ date: '2026-08-15', source: 'BOOKED' });
    expect(out.prepayments[0].amount).toBeCloseTo(2_000_000, 0);
    expect(out.prepaymentTerm).toMatchObject({ code: 'INVERSE_ORDER', stated: false });
    const compare = out.compare!;
    expect(compare.differ).toBe(true);
    // Installments stay 125,000; the final payment falls by the 2m.
    expect(compare.measures.INVERSE_ORDER.nextInstallment?.amount).toBeCloseTo(125_000, 0);
    expect(compare.measures.before.finalPayment - compare.measures.INVERSE_ORDER.finalPayment).toBeCloseTo(2_000_000, 0);
    // Pro rata recasts each installment on the lower balance.
    expect(compare.measures.PRO_RATA.nextInstallment!.amount).toBeLessThan(125_000);
    // Direct order skips the next installments: 2m covers all seven left.
    expect(compare.measures.DIRECT_ORDER.nextInstallment).toBeNull();
    // Each treatment repays the par it would have left us with: the one in force is the par we hold.
    for (const code of ['INVERSE_ORDER', 'DIRECT_ORDER', 'PRO_RATA'] as const) expect(compare.totals[code]).toBeCloseTo(compare.measures[code].par, 0);
    expect(compare.measures.INVERSE_ORDER.par).toBeCloseTo(7_500_000, 0);
    // Direct order would have skipped the two installments since, so par would be higher today.
    expect(compare.measures.DIRECT_ORDER.par).toBeCloseTo(7_750_000, 0);
    expect(compare.totals.before).toBeCloseTo(9_500_000, 0);
    expect(compare.effect).toContain('final payment');
  });

  it('reads the contract\'s Prepayments term and marks it in force', () => {
    const out = principalSchedule(input({
      par: 10_000_000 - 4 * 125_000 - 2_000_000,
      moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }, ...installments, { date: '2026-08-15', face: -2_000_000, cause: 'PAYDOWN' }],
      terms: { security: security(), contracts: [contract({ ...amortizing, CONTRACT_PREPAYMENT_APPLICATION: 'PRO_RATA' })], schedule: [] },
    }));
    expect(out.prepaymentTerm).toMatchObject({ code: 'PRO_RATA', stated: true });
    expect(out.compare!.treatments.find((item) => item.inForce)?.code).toBe('PRO_RATA');
    expect(out.measures!.nextInstallment!.amount).toBeLessThan(125_000);
    expect(sum(out.rows.map((row) => row.repaid))).toBeCloseTo(7_500_000, 0);
  });

  it('a prepayment on a bullet only shrinks the bullet, the same under every treatment', () => {
    const out = principalSchedule(input({
      par: 8_000_000,
      moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }, { date: '2026-08-15', face: -2_000_000, cause: 'PAYDOWN' }],
    }));
    expect(out.prepayments).toHaveLength(1);
    expect(out.compare!.differ).toBe(false);
    expect(out.compare!.measures.before.finalPayment).toBeCloseTo(10_000_000, 0);
    expect(out.measures!.finalPayment).toBeCloseTo(8_000_000, 0);
    expect(out.prepaymentTerm!.matters).toBe(false);
  });

  it('tries a prepayment against the schedule as it stands', () => {
    const out = principalSchedule(input({
      par: 9_500_000,
      moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }, ...installments],
      terms: { security: security(), contracts: [contract(amortizing)], schedule: [] },
      whatIf: { date: '2027-05-15', amount: 1_000_000 },
    }));
    expect(out.whatIf).toEqual({ date: '2027-05-15', amount: 1_000_000 });
    expect(out.prepayments).toEqual([expect.objectContaining({ source: 'TRIED', amount: 1_000_000 })]);
    expect(out.compare!.tried).toBe(true);
    expect(out.compare!.totals.before).toBeCloseTo(9_500_000, 0);
    expect(out.compare!.totals.after).toBeCloseTo(9_500_000, 0);
    expect(out.rows.find((row) => row.kind === 'PREPAY')).toMatchObject({ date: '2027-05-15', repaid: 1_000_000 });
    expect(out.compare!.measures.before.finalPayment - out.compare!.measures.INVERSE_ORDER.finalPayment).toBeCloseTo(1_000_000, 0);
  });

  it('dated rows of differing amounts are an ad hoc schedule, scaled by the security\'s original principal', () => {
    const row = (id: string, date: string, amount: number, type = 'SCHEDULED') => ({ id, name: id, attributes: { AMORT_DATE: date, AMORT_TYPE: type, AMORT_PRINCIPAL_AMOUNT: String(amount) } });
    const out = principalSchedule(input({
      par: 5_000_000, // half of a 10m facility
      moves: [{ date: '2026-01-01', face: 5_000_000, cause: 'PURCHASE' }],
      terms: { security: security({ ORIGINAL_PRINCIPAL_AMOUNT: '10000000' }), contracts: [contract()], schedule: [row('a', '2027-03-31', 500_000), row('b', '2027-11-15', 2_000_000), row('d', '2028-06-30', 1_000_000, 'DELAYED_DRAW')] },
    }));
    expect(out.type?.code).toBe('AD_HOC');
    expect(out.rows.filter((item) => item.kind === 'SCHEDULED').map((item) => item.repaid)).toEqual([250_000, 1_000_000]);
    expect(out.rows.find((item) => item.kind === 'DRAW')).toMatchObject({ date: '2028-06-30', added: 500_000 });
    expect(out.rows[out.rows.length - 1].balance).toBe(0);
  });

  it('says so when nothing is outstanding or no terms are read', () => {
    expect(principalSchedule(input({ par: 0 })).note).toContain('Nothing is outstanding');
    expect(principalSchedule(input({ terms: null })).available).toBe(false);
  });
});

describe('trying a prepayment after one already made', () => {
  it('varies only the tried prepayment\'s treatment', () => {
    const out = principalSchedule({
      name: 'Loan', asOf: '2026-12-31', unfunded: null, indexRate: null, firstHeld: '2026-01-01',
      par: 10_000_000 - 4 * 125_000 - 2_000_000,
      moves: [{ date: '2026-01-01', face: 10_000_000, cause: 'PURCHASE' }, ...['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'].map((date) => ({ date, face: -125_000, cause: 'PAYDOWN' })), { date: '2026-08-15', face: -2_000_000, cause: 'PAYDOWN' }],
      terms: { security: { id: 's1', name: 'Loan', attributes: { MATURITY_DATE: '2028-12-31' } }, contracts: [{ id: 'c1', name: 'Term loan', attributes: { CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '8', CONTRACT_PAYMENT_FREQUENCY: 'QUARTERLY', CONTRACT_AMORTIZATION_METHOD: 'PCT_ORIGINAL', CONTRACT_AMORTIZATION_RATE: '5' } }], schedule: [] },
      whatIf: { date: '2027-05-15', amount: 200_000 },
    });
    const compare = out.compare!;
    // Every column starts from the par we hold, and the installment before the tried one is untouched.
    for (const code of ['INVERSE_ORDER', 'DIRECT_ORDER', 'PRO_RATA'] as const) expect(compare.measures[code].par).toBeCloseTo(7_500_000, 0);
    const first = compare.rows.find((row) => row.date === '2027-03-31')!;
    expect([first.before, first.INVERSE_ORDER, first.DIRECT_ORDER, first.PRO_RATA].map(Math.round)).toEqual([125_000, 125_000, 125_000, 125_000]);
    // Direct order: 200,000 covers the next installment and 75,000 of the one after.
    expect(compare.rows.find((row) => row.date === '2027-06-30')!.DIRECT_ORDER).toBeCloseTo(0, 0);
    expect(compare.rows.find((row) => row.date === '2027-09-30')!.DIRECT_ORDER).toBeCloseTo(50_000, 0);
  });
});
