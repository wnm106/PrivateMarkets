import { describe, expect, it } from 'vitest';
import { couponPeriodOn, couponPeriods, couponSchedule, describeCoupons } from './coupons';
import { yearFraction } from './dates';

const icma = (period: { start: string; end: string; quasi: string[] }, perYear = 2) =>
  yearFraction(period.start, period.end, 'ACT_ACT_ICMA', { periodStart: period.start, periodEnd: period.end, perYear, quasi: period.quasi });

describe('a bond coupon schedule', () => {
  it('works the regular dates back from maturity, to the coupon on or before the day it is needed from', () => {
    const schedule = couponSchedule({ maturity: '2030-06-15', frequency: 'SEMI_ANNUAL', from: '2026-01-01' })!;
    expect(schedule.dates[0]).toBe('2025-12-15');
    expect(schedule.dates[1]).toBe('2026-06-15');
    expect(schedule.dates.at(-1)).toBe('2030-06-15');
    expect(schedule.dates).toHaveLength(10);
    expect(couponPeriods(schedule).every((period) => !period.odd)).toBe(true);
  });

  it('keeps every coupon on a month end under the end-of-month rule, and only then', () => {
    expect(couponSchedule({ maturity: '2030-02-28', frequency: 'SEMI_ANNUAL', endOfMonth: true, from: '2029-01-01' })!.dates)
      .toEqual(['2028-08-31', '2029-02-28', '2029-08-31', '2030-02-28']);
    expect(couponSchedule({ maturity: '2030-02-28', frequency: 'SEMI_ANNUAL', endOfMonth: false, from: '2029-01-01' })!.dates)
      .toEqual(['2028-08-28', '2029-02-28', '2029-08-28', '2030-02-28']);
    // The rule needs a month-end anchor: a mid-month maturity ignores it.
    expect(couponSchedule({ maturity: '2030-06-15', frequency: 'SEMI_ANNUAL', endOfMonth: true, from: '2029-01-01' })!.endOfMonth).toBe(false);
  });

  it('a short first coupon runs from the dated date, measured on Actual/Actual ICMA against its regular period', () => {
    const schedule = couponSchedule({ maturity: '2028-06-15', frequency: 'SEMI_ANNUAL', datedDate: '2026-03-01', firstCoupon: '2026-06-15', from: '2026-03-01' })!;
    expect(schedule.dates.slice(0, 3)).toEqual(['2026-03-01', '2026-06-15', '2026-12-15']);
    const [first, second] = couponPeriods(schedule);
    expect(first).toEqual({ start: '2026-03-01', end: '2026-06-15', quasi: ['2025-12-15', '2026-06-15'], odd: true });
    expect(second.odd).toBe(false);
    // 106 days of a 182-day regular half year.
    expect(icma(first)).toBeCloseTo(106 / 364, 12);
    expect(icma(second)).toBeCloseTo(0.5, 12);
  });

  it('a long first coupon is measured over each regular period it spans', () => {
    const schedule = couponSchedule({ maturity: '2028-06-15', frequency: 'SEMI_ANNUAL', datedDate: '2025-11-01', firstCoupon: '2026-06-15', from: '2025-11-01' })!;
    const first = couponPeriods(schedule)[0];
    expect(first).toEqual({ start: '2025-11-01', end: '2026-06-15', quasi: ['2025-06-15', '2025-12-15', '2026-06-15'], odd: true });
    // 44 days of the 183-day half year to 15 December, then the whole half year to 15 June.
    expect(icma(first)).toBeCloseTo(44 / 366 + 0.5, 12);
  });

  it('a dated date inside the first regular period starts it, and a first coupon with no dated date starts a regular period before', () => {
    const dated = couponSchedule({ maturity: '2028-06-15', frequency: 'SEMI_ANNUAL', datedDate: '2026-02-01', from: '2026-02-01' })!;
    expect(couponPeriods(dated)[0]).toMatchObject({ start: '2026-02-01', end: '2026-06-15', quasi: ['2025-12-15', '2026-06-15'], odd: true });
    const first = couponSchedule({ maturity: '2028-06-15', frequency: 'SEMI_ANNUAL', firstCoupon: '2026-06-15', from: '2026-04-01' })!;
    expect(first.dates.slice(0, 2)).toEqual(['2025-12-15', '2026-06-15']);
    expect(couponPeriods(first)[0].odd).toBe(false);
  });

  it('an odd last period runs from the penultimate coupon, its regular periods stepping forward', () => {
    const schedule = couponSchedule({ maturity: '2028-08-15', frequency: 'SEMI_ANNUAL', penultimateCoupon: '2028-06-15', from: '2027-01-01' })!;
    expect(schedule.dates).toEqual(['2026-12-15', '2027-06-15', '2027-12-15', '2028-06-15', '2028-08-15']);
    const last = couponPeriods(schedule).at(-1)!;
    expect(last).toEqual({ start: '2028-06-15', end: '2028-08-15', quasi: ['2028-06-15', '2028-12-15'], odd: true });
    expect(icma(last)).toBeCloseTo(61 / 366, 12);
  });

  it('finds the coupon period a day falls in, and says the schedule in words', () => {
    const schedule = couponSchedule({ maturity: '2030-06-15', frequency: 'SEMI_ANNUAL', datedDate: '2025-06-15', from: '2026-01-01' })!;
    expect(couponPeriodOn(schedule, '2026-03-12')).toMatchObject({ start: '2025-12-15', end: '2026-06-15' });
    expect(couponPeriodOn(schedule, '2026-06-15')).toMatchObject({ start: '2026-06-15', end: '2026-12-15' });
    expect(couponPeriodOn(schedule, '2030-06-15')).toBeNull();
    expect(describeCoupons(schedule)).toMatch(/semi-annual coupons, worked back from maturity 2030-06-15/);
  });
});
