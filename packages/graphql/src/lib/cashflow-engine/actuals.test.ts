import { describe, expect, it } from 'vitest';
import {
  monthlySchedule, projectInstrument, recordedKind,
  type InstrumentTerms, type MarketData, type RateLeg, type RecordedFlow,
} from './index';

const leg = (over: Partial<RateLeg> = {}): RateLeg => ({
  kind: 'FIXED', fixedRate: 0.1, index: null, currency: 'USD', resetMethod: 'IN_ADVANCE', accrualMethod: 'SIMPLE',
  lookbackDays: 0, spread: 0, adjustment: 0, floor: null, floorAppliesTo: 'INDEX', cap: null, capAppliesTo: 'ALL_IN',
  rounding: 'NONE', decimals: null, pikRate: 0, fixing: null, ...over,
});

const terms = (over: Partial<InstrumentTerms> = {}): InstrumentTerms => ({
  instrumentId: 'tl', name: 'Term loan', currency: 'USD', startDate: '2025-01-15', maturityDate: '2028-01-15',
  commitment: 100_000_000, fundedAtStart: 100_000_000,
  rateTerms: [{ from: '2025-01-15', to: '2028-01-15', leg: leg(), contractId: null, label: 'Security terms' }],
  dayCount: 'ACT_360', frequency: 'QUARTERLY', businessDay: 'UNADJUSTED', stub: 'SHORT_FINAL', rollDay: null,
  adjustAccrual: false, unfundedFeeRate: 0, principal: [], amortization: { method: 'BULLET', quarterlyRate: 0 },
  sources: {}, assumptions: [], ...over,
});

const market: MarketData = { curves: [], flat: null };

let next = 0;
const flow = (date: string, type: string, amount: number, over: Partial<RecordedFlow> = {}): RecordedFlow => ({
  id: `cf-${(next += 1)}`, name: `CF ${next}`, partKey: 'tl', positionId: 'pos-1', date, type, amount, ...over,
});

describe('actual months from the cash flows on file', () => {
  const loan = projectInstrument(terms(), market);
  const part = { projection: loan, share: 0.1, label: 'Term loan', key: 'tl' };
  const due = (index: number) => (loan.periods[index].cashInterest + loan.periods[index].fee) * 0.1;

  it('reads cash flow types the way the accounting engine does', () => {
    expect(recordedKind('PURCHASE')).toBe('DRAW');
    expect(recordedKind('Repayment')).toBe('REPAY');
    expect(recordedKind('SALE')).toBe('REPAY');
    expect(recordedKind('INTEREST')).toBe('INTEREST');
    expect(recordedKind('COMMITMENT_FEE')).toBe('FEE');
    expect(recordedKind('PIK')).toBe('PIK');
    expect(recordedKind('UPFRONT_FEE')).toBe('OTHER_CASH');
    expect(recordedKind('UNREALIZED')).toBe('NONE');
  });

  it('takes principal and cash from the records, keeps accruals from the terms, and sets received against due', () => {
    const recorded = [
      flow('2025-01-15', 'PURCHASE', 9_900_000, { face: 10_000_000 }),
      flow(loan.periods[0].payDate, 'INTEREST', due(0)),
      // The second payment comes in 100,000 short.
      flow(loan.periods[1].payDate, 'INTEREST', due(1) - 100_000),
      flow('2025-08-20', 'REPAYMENT', 1_000_000),
      // Recorded after As Of: left out.
      flow('2026-03-01', 'INTEREST', 50_000),
    ];
    const schedule = monthlySchedule([part], { start: '2025-01-15', asOfDate: '2025-12-10', funded: true, months: 36, recorded, showFrom: '2025-01' });
    expect(schedule.fromRecords).toBe(true);
    expect(schedule.recordedCount).toBe(4);
    const [jan] = schedule.months;
    expect(jan.actual).toBe(true);
    expect(jan.drawdown).toBeCloseTo(10_000_000, 6);
    expect(jan.cashFlow).toBeCloseTo(-9_900_000, 6);
    expect(jan.recorded.map((row) => row.type)).toEqual(['PURCHASE']);

    const april = schedule.months.find((month) => month.key === loan.periods[0].payDate.slice(0, 7))!;
    expect(april.paidCash).toBeCloseTo(due(0), 1);
    expect(april.status).toBe('SETTLED');
    expect(april.difference).toBeCloseTo(0, 1);

    const july = schedule.months.find((month) => month.key === loan.periods[1].payDate.slice(0, 7))!;
    expect(july.expected).toBeCloseTo(due(1), 1);
    expect(july.received).toBeCloseTo(due(1) - 100_000, 1);
    expect(july.difference).toBeCloseTo(-100_000, 1);
    expect(july.status).toBe('SHORT');
    // What was not received stays accrued, on top of what the next period has accrued since.
    const paidInFull = monthlySchedule([part], {
      start: '2025-01-15', asOfDate: '2025-12-10', funded: true, months: 36, showFrom: '2025-01',
      recorded: recorded.map((row) => (row.date === loan.periods[1].payDate ? { ...row, amount: due(1) } : row)),
    }).months.find((month) => month.key === july.key)!;
    expect((july.accruedCash || 0) - (paidInFull.accruedCash || 0)).toBeCloseTo(100_000, 1);

    const august = schedule.months.find((month) => month.key === '2025-08')!;
    expect(august.repayment).toBeCloseTo(1_000_000, 6);
    expect(august.closing).toBeCloseTo(9_000_000, 6);

    // October's payment: nothing came in.
    const october = schedule.months.find((month) => month.key === loan.periods[2].payDate.slice(0, 7))!;
    expect(october.paidCash).toBe(0);
    expect(october.status).toBe('UNPAID');

    // The As Of month is forecast, rescaled to the 9,000,000 held at the cut.
    const december = schedule.months.find((month) => month.key === '2025-12')!;
    expect(december.actual).toBe(false);
    expect(december.forecastStart).toBe(true);
    expect(december.opening).toBeCloseTo(9_000_000, 6);
    const january = schedule.months.find((month) => month.key === '2026-01')!;
    expect(january.paidCash).toBeCloseTo((loan.periods[3].cashInterest + loan.periods[3].fee) * 0.09, 2);

    const payment = schedule.payments.find((row) => row.date === loan.periods[1].payDate)!;
    expect(payment.projected).toBe(false);
    expect(payment.status).toBe('SHORT');
    expect(payment.received).toBeCloseTo(due(1) - 100_000, 1);
  });

  it('shows only the months from showFrom, with balances rolled from close', () => {
    const recorded = [flow('2025-01-15', 'PURCHASE', 10_000_000), flow('2025-03-10', 'REPAYMENT', 2_000_000)];
    const schedule = monthlySchedule([part], { start: '2025-01-15', asOfDate: '2025-12-10', funded: true, months: 36, recorded, showFrom: '2025-06' });
    expect(schedule.months[0].key).toBe('2025-06');
    expect(schedule.months[0].opening).toBeCloseTo(8_000_000, 6);
    expect(schedule.payments.every((row) => row.date >= '2025-06')).toBe(true);
  });

  it('is unchanged without records, as the Performance tab reads it', () => {
    const before = monthlySchedule([part], { start: '2025-01-15', asOfDate: '2025-12-10', funded: true, months: 13 });
    expect(before.fromRecords).toBe(false);
    expect(before.months[0].drawdown).toBeCloseTo(10_000_000, 6);
    expect(before.months[3].paidCash).toBeCloseTo(due(0), 1);
    expect(before.months[3].status).toBeNull();
  });
});
