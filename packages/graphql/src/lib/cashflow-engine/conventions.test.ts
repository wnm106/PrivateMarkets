import { describe, expect, it } from 'vitest';
import { addOpenDays, easter, isOpen } from './calendars';
import { indexConvention, indexLabel } from './indexes';
import { dayOnOrAfter, interestPeriods, principalDates } from './periods';
import { buildRate, findCurve, observeDaily } from './rates';
import type { Curve, RateLeg, RateTerm } from './types';

const curve = (points: Array<[string, number, string?]>, index = 'SOFR'): Curve => ({
  id: index, name: index, index, currency: 'USD', asOf: null,
  points: points.map(([start, rate, tenor], i) => ({ id: `p${i}`, start, end: null, tenor: tenor || 'ON', rate })),
});

const leg = (over: Partial<RateLeg> = {}): RateLeg => ({
  kind: 'FLOATING', fixedRate: null, index: 'SOFR', currency: 'USD', resetMethod: 'IN_ARREARS', accrualMethod: 'COMPOUNDED', lookbackDays: 0,
  spread: 0, adjustment: 0, floor: null, floorAppliesTo: 'INDEX', cap: null, capAppliesTo: 'ALL_IN', rounding: 'NONE', decimals: null, pikRate: 0, fixing: null,
  ...over,
});

describe('holiday calendars', () => {
  it('know Easter and the U.S. Government Securities closes, moved off weekends', () => {
    expect(easter(2026)).toBe('2026-04-05');
    // Good Friday, Independence Day on a Saturday (observed Friday), Thanksgiving.
    for (const day of ['2026-04-03', '2026-07-03', '2026-11-26', '2026-01-19']) expect(isOpen(day, 'US_GOVT')).toBe(false);
    expect(isOpen('2026-07-06', 'US_GOVT')).toBe(true);
    // A New Year's Day on Saturday is not observed the Friday before.
    expect(isOpen('2021-12-31', 'US_GOVT')).toBe(true);
  });

  it('know London and TARGET2 closes, and count open days back over them', () => {
    // Boxing Day 2026 is a Saturday: London closes Monday the 28th. TARGET2 closes on 1 May, London does not.
    expect(isOpen('2026-12-28', 'UK')).toBe(false);
    expect(isOpen('2026-05-01', 'TARGET')).toBe(false);
    expect(isOpen('2026-05-01', 'UK')).toBe(true);
    // Two open days before Monday 6 July 2026: Friday the 3rd is closed, so Wednesday the 1st.
    expect(addOpenDays('2026-07-06', -2, 'US_GOVT')).toBe('2026-07-01');
    expect(addOpenDays('2026-07-06', -2, 'WEEKENDS')).toBe('2026-07-02');
  });
});

describe('index conventions', () => {
  it('say each index\'s calendar, day basis and tenor', () => {
    expect(indexConvention('SONIA')).toMatchObject({ family: 'SONIA', calendar: 'UK', basis: 365, overnight: true, tenor: 'ON' });
    expect(indexConvention('TERM_SOFR_3M')).toMatchObject({ family: 'SOFR', calendar: 'US_GOVT', basis: 360, overnight: false, tenor: '3M' });
    expect(indexConvention(`${String.fromCharCode(0x20ac)}STR`)).toMatchObject({ family: 'ESTR', calendar: 'TARGET', overnight: true });
    expect(indexConvention('EURIBOR_6M')).toMatchObject({ calendar: 'TARGET', tenor: '6M', overnight: false });
  });

  it('pick the curve, or the points, of the index\'s tenor', () => {
    const mixed = curve([['2026-01-01', 0.04, '1M'], ['2026-01-01', 0.045, '3M'], ['2026-04-01', 0.05, '3M']]);
    expect(findCurve([mixed], 'TERM_SOFR_3M', 'USD')?.points.map((point) => point.rate)).toEqual([0.045, 0.05]);
    expect(findCurve([mixed], 'TERM_SOFR_1M', 'USD')?.points.map((point) => point.rate)).toEqual([0.04]);
  });
});

describe('daily observation by method', () => {
  // SOFR 5% to Thursday 29 January 2026, then 10%.
  const sofr = curve([['2025-12-01', 0.05], ['2026-01-29', 0.10]]);
  const january = { start: '2026-01-01', end: '2026-02-01' };
  const options = { lookback: 5, calendar: 'US_GOVT' as const, basis: 360, compounded: false };

  it('weights a Friday\'s rate over the weekend, and a holiday takes the open day before it', () => {
    // No lookback, averaged: 28 days at 5% and 3 at 10%: Jan 29, 30 (Fri) and 31 (Sat, Friday's rate).
    const plain = observeDaily(sofr, january, { ...options, method: 'IN_ARREARS', lookback: 0 });
    expect(plain.rate).toBeCloseTo((0.05 * 28 + 0.10 * 3) / 31, 12);
  });

  it('a lookback reads each day\'s rate five open days earlier, so the jump comes in later', () => {
    const lookback = observeDaily(sofr, january, { ...options, method: 'LOOKBACK' });
    // The 10% first applies on Thursday 5 February less five open days, so none of January sees it.
    expect(lookback.rate).toBeCloseTo(0.05, 12);
    expect([lookback.from, lookback.to]).toEqual(['2026-01-01', '2026-02-01']);
  });

  it('an observation shift moves the window back five open days, on its own days', () => {
    const shifted = observeDaily(sofr, january, { ...options, method: 'OBSERVATION_SHIFT' });
    // 1 January less five open days, over Christmas: 24 December 2025; 1 February less five: 26 January.
    expect([shifted.from, shifted.to]).toEqual(['2025-12-24', '2026-01-26']);
    expect(shifted.rate).toBeCloseTo(0.05, 12);
  });

  it('a lockout freezes the rate from the cut-off, five open days before the end', () => {
    // Cut-off: 1 February less five open days is Monday 26 January, at 5%; the jump on the 29th is not taken.
    const locked = observeDaily(sofr, january, { ...options, method: 'LOCKOUT' });
    expect(locked.rate).toBeCloseTo(0.05, 12);
    // Without the lockout the same days see the jump.
    expect(observeDaily(sofr, january, { ...options, method: 'PAYMENT_DELAY' }).rate).toBeGreaterThan(0.05);
  });

  it('compounds SONIA on 365 days and SOFR on 360', () => {
    const flat = (index: string) => curve([['2025-01-01', 0.05]], index);
    const period = { start: '2026-03-02', end: '2026-03-09' };
    const sonia = buildRate(leg({ index: 'SONIA', currency: 'GBP' }), { curves: [flat('SONIA')], flat: null }, period);
    const sofr360 = buildRate(leg(), { curves: [flat('SOFR')], flat: null }, period);
    // Mon to Fri, the Friday rate counting three days; annualized on each index's own basis.
    const compounded = (basis: number) => ((1 + 0.05 / basis) ** 4 * (1 + (0.05 * 3) / basis) - 1) * basis / 7;
    expect(sonia.index).toBeCloseTo(compounded(365), 12);
    expect(sofr360.index).toBeCloseTo(compounded(360), 12);
  });

  it('a term rate set in advance is read the lookback\'s open days before the period', () => {
    const term = curve([['2026-01-01', 0.04, '3M'], ['2026-07-02', 0.06, '3M']]);
    // Period from Monday 6 July 2026, two-day lookback: Wednesday 1 July (the 3rd is closed), still 4%.
    const built = buildRate(leg({ index: 'TERM_SOFR_3M', resetMethod: 'IN_ADVANCE', accrualMethod: 'SIMPLE', lookbackDays: 2 }), { curves: [term], flat: null }, { start: '2026-07-06', end: '2026-10-06' });
    expect(built.observedFrom).toBe('2026-07-01');
    expect(built.index).toBe(0.04);
  });
});

describe('interest periods per contract', () => {
  const term = (from: string, to: string, over: Partial<RateLeg> = {}): RateTerm => ({ from, to, leg: leg({ kind: 'FIXED', fixedRate: 0.1, index: null, ...over }), contractId: from, label: from });
  const base = { startDate: '2025-12-31', maturityDate: '2026-12-31', frequency: 'QUARTERLY' as const, rollDay: null, businessDay: 'UNADJUSTED' as const, stub: 'SHORT_FINAL' as const, adjustAccrual: false, dayCount: 'ACT_360' as const };

  it('use a contract\'s own frequency and day count within it, the facility\'s elsewhere', () => {
    const { periods } = interestPeriods({ ...base, rateTerms: [term('2025-12-31', '2026-06-30'), term('2026-06-30', '2026-12-31', { frequency: 'MONTHLY', dayCount: 'THIRTY_360' })] }, { calendarEnds: true });
    expect(periods.map((period) => [period.start, period.end, period.dayCount])).toEqual([
      ['2025-12-31', '2026-03-31', 'ACT_360'], ['2026-03-31', '2026-06-30', 'ACT_360'],
      ['2026-06-30', '2026-07-31', 'THIRTY_360'], ['2026-07-31', '2026-08-31', 'THIRTY_360'], ['2026-08-31', '2026-09-30', 'THIRTY_360'],
      ['2026-09-30', '2026-10-31', 'THIRTY_360'], ['2026-10-31', '2026-11-30', 'THIRTY_360'], ['2026-11-30', '2026-12-31', 'THIRTY_360'],
    ]);
  });

  it('pay a payment delay the lookback\'s open days after the period', () => {
    const delayed = term('2025-12-31', '2026-12-31', { kind: 'FLOATING', fixedRate: null, index: 'SOFR', resetMethod: 'PAYMENT_DELAY', lookbackDays: 2 });
    const { periods } = interestPeriods({ ...base, rateTerms: [delayed] }, { calendarEnds: true });
    // Tuesday 31 March 2026 plus two open days: Thursday 2 April (Good Friday is the 3rd).
    expect(periods[0]).toMatchObject({ end: '2026-03-31', payDate: '2026-04-02' });
  });

  it('follow the reset frequency, and pay several reset periods together at the payment frequency', () => {
    const monthly = term('2025-12-31', '2026-12-31', { kind: 'FLOATING', fixedRate: null, index: 'TERM_SOFR_1M', resetMethod: 'IN_ADVANCE', resetFrequency: 'MONTHLY', frequency: 'QUARTERLY' });
    const { periods, basis } = interestPeriods({ ...base, rateTerms: [monthly] }, { calendarEnds: true });
    expect(periods).toHaveLength(12);
    expect(periods.slice(0, 4).map((period) => [period.start, period.end, period.paymentEnd, period.payDate])).toEqual([
      ['2025-12-31', '2026-01-31', '2026-03-31', '2026-03-31'],
      ['2026-01-31', '2026-02-28', '2026-03-31', '2026-03-31'],
      ['2026-02-28', '2026-03-31', '2026-03-31', '2026-03-31'],
      ['2026-03-31', '2026-04-30', '2026-06-30', '2026-06-30'],
    ]);
    expect(periods[0].perYear).toBe(12);
    expect(basis).toContain('paid together');
  });

  it('pay interest on the interest payment day after the payment period ends', () => {
    const monthly = term('2025-12-31', '2026-12-31', { resetFrequency: 'MONTHLY', frequency: 'MONTHLY', interestPaymentDay: 5 });
    const { periods } = interestPeriods({ ...base, businessDay: 'FOLLOWING', rateTerms: [monthly] }, { calendarEnds: true });
    // The January period ends on the 31st; interest is paid on 5 February, a Thursday.
    expect(periods[0]).toMatchObject({ end: '2026-01-31', paymentEnd: '2026-01-31', payDate: '2026-02-05' });
    // 5 April 2026 is a Sunday: following moves it to the 6th.
    expect(periods[2]).toMatchObject({ end: '2026-03-31', payDate: '2026-04-06' });
  });

  it('pay a contract on its stated interest payment date, and the roll on the schedule', () => {
    const stated = term('2025-12-31', '2026-03-31', { paymentDate: '2026-04-03' });
    const { periods } = interestPeriods({ ...base, rateTerms: [stated, term('2026-03-31', '2026-12-31')] }, { calendarEnds: true });
    expect(periods[0]).toMatchObject({ end: '2026-03-31', payDate: '2026-04-03' });
    expect(periods[1]).toMatchObject({ end: '2026-06-30', payDate: '2026-06-30' });
  });

  it('put scheduled principal on its own day and frequency', () => {
    expect(dayOnOrAfter('2026-01-31', 20)).toBe('2026-02-20');
    expect(dayOnOrAfter('2026-02-10', 31)).toBe('2026-02-28');
    const dates = principalDates({ ...base, rateTerms: [], principalFrequency: 'QUARTERLY', principalPaymentDay: 20 }, { calendarEnds: true });
    expect(dates.map((item) => item.due)).toEqual(['2026-04-20', '2026-07-20', '2026-10-20']);
    expect(principalDates({ ...base, rateTerms: [] }, { calendarEnds: true }).map((item) => item.due)).toEqual(['2026-03-31', '2026-06-30', '2026-09-30']);
  });
});

describe('index labels', () => {
  it('names an index as the list does, and an unlisted code with spaces', () => {
    expect(indexLabel('SOFR_COMPOUNDED')).toBe('Compounded SOFR');
    expect(indexLabel('term_sofr_3m')).toBe('Term SOFR 3 month');
    expect(indexLabel('MY_RATE')).toBe('MY RATE');
    expect(indexLabel(null)).toBe('');
  });
});
