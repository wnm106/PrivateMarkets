import { describe, expect, it } from 'vitest';
import { investorClose, type InvestorCloseInput } from './closes';

const base = (): InvestorCloseInput => ({
  date: '2026-07-01',
  owners: [
    { code: 'LP1', owner: 'First LP', commitment: 60_000_000, calledInside: 12_000_000, feeRate: 0.02 },
    { code: 'GP1', owner: 'The GP', commitment: 20_000_000, calledInside: 4_000_000, feeRate: null },
    { code: 'LP2', owner: 'Later LP', commitment: 0, calledInside: 0, feeRate: 0.02 },
  ],
  admissions: [{ interest: 'LP2', amount: 20_000_000 }],
  calls: [{ date: '2026-01-01', amount: 16_000_000 }],
  firstClose: '2026-01-01', rate: 0.08, interestTo: 'EARLIER_OWNERS', feeCatchUp: true,
});

describe('investorClose', () => {
  const close = investorClose(base());
  const of = (code: string) => close.owners.find((row) => row.code === code)!;
  it('resets called capital to the new shares and nets to zero', () => {
    // 16m called over 100m of commitments: 20% of each.
    expect(of('LP2')).toMatchObject({ paysIn: 3_200_000, calledAfter: 3_200_000, shareAfter: 20 });
    expect(of('LP1')).toMatchObject({ paidBack: 2_400_000, calledAfter: 9_600_000 });
    expect(of('GP1').paidBack).toBe(800_000);
    expect(close.totals).toMatchObject({ paysIn: 3_200_000, paidBack: 3_200_000, calledPercentBefore: 20, calledPercentAfter: 16 });
  });
  it('charges interest on what the later owner would have paid, for the days since each call', () => {
    // 3.2m at 8% for 181 days.
    expect(of('LP2').interestPaid).toBeCloseTo(3_200_000 * 0.08 * 181 / 365, 2);
    expect(of('LP1').interestReceived + of('GP1').interestReceived).toBeCloseTo(of('LP2').interestPaid, 2);
    expect(of('LP1').interestReceived / of('GP1').interestReceived).toBeCloseTo(3, 4);
  });
  it('catches up the fee at the owner\'s own rate', () => {
    expect(of('LP2').feeCatchUp).toBeCloseTo(20_000_000 * 0.02 * 181 / 365, 2);
    expect(of('LP1').feeCatchUp).toBe(0);
  });
  it('books events that balance', () => {
    expect(close.canBook).toBe(true);
    expect(close.events.map((event) => event.kind)).toEqual(['COMMITMENT', 'CALL', 'DISTRIBUTION', 'EQUALISATION', 'CALL']);
    const equalisation = close.events.find((event) => event.kind === 'EQUALISATION')!;
    expect(Math.round(equalisation.lines.reduce((sum, line) => sum + line.amount, 0) * 100) + 0).toBe(0);
    expect(close.events[2].detail.recallable).toBe(true);
  });
  it('sends interest to the fund when the terms say so', () => {
    const toFund = investorClose({ ...base(), interestTo: 'FUND', feeCatchUp: false });
    expect(toFund.events.map((event) => event.label)).toContain('Equalisation interest, to the fund');
    expect(toFund.events.some((event) => event.kind === 'EQUALISATION')).toBe(false);
  });
  it('handles an increase by an earlier owner and refuses an empty close', () => {
    const increase = investorClose({ ...base(), admissions: [{ interest: 'GP1', amount: 20_000_000 }], rate: 0, feeCatchUp: false });
    const gp = increase.owners.find((row) => row.code === 'GP1')!;
    expect(gp.paysIn).toBe(2_400_000);
    expect(increase.totals.paysIn).toBe(increase.totals.paidBack);
    expect(investorClose({ ...base(), admissions: [] }).canBook).toBe(false);
    expect(investorClose({ ...base(), admissions: [{ interest: 'NOPE', amount: 1 }] }).problems[0]).toContain('no interest');
  });
});
