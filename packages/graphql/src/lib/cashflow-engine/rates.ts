/**
 * The curve provider and the rate build for one accrual period:
 * index (from the curve, a fixing, or a flat level), then the floor or cap on the index,
 * plus the credit adjustment and the spread, then the floor or cap on the all-in rate, then rounding.
 */

import { addOpenDays, CALENDAR_LABELS, openOnOrBefore, type CalendarCode } from './calendars';
import { addDays, daysBetween } from './dates';
import { indexConvention, indexFamily, normalTenor } from './indexes';
import type { Curve, MarketData, RateLeg } from './types';

/** The curve family an index code reads, such as TERM_SOFR_3M and SOFR_COMPOUNDED to SOFR. */
export function curveIndexOf(index: string | null): string | null {
  return indexFamily(index);
}

/**
 * The curve an index reads: its family, in the leg's currency, of the index's tenor. A curve whose
 * points carry several tenors is narrowed to the index's own (3M for TERM_SOFR_3M, ON for daily SOFR)
 * when it has any; a curve of the family with no such tenor is used as it is.
 */
export function findCurve(curves: Curve[], index: string | null, currency: string): Curve | null {
  const family = curveIndexOf(index);
  if (!family) return null;
  const tenor = indexConvention(index)?.tenor || null;
  const inCurrency = (curve: Curve) => !currency || !curve.currency || curve.currency.toUpperCase() === currency.toUpperCase();
  const matches = curves
    .filter((curve) => curveIndexOf(curve.index) === family && curve.points.length > 0)
    .map((curve) => {
      const own = tenor ? curve.points.filter((point) => normalTenor(point.tenor) === tenor) : [];
      return { curve: own.length && own.length < curve.points.length ? { ...curve, points: own } : curve, tenorMatch: own.length > 0 };
    });
  const ranked = [...matches].sort((a, b) => Number(inCurrency(b.curve)) - Number(inCurrency(a.curve)) || Number(b.tenorMatch) - Number(a.tenorMatch));
  return ranked[0]?.curve || null;
}

/** Points ordered by start, each running to the next point's start (or its own end). */
function steps(curve: Curve): Array<{ start: string; end: string; rate: number; id: string | null }> {
  const sorted = [...curve.points].sort((a, b) => a.start.localeCompare(b.start));
  return sorted.map((point, index) => ({
    start: point.start,
    end: sorted[index + 1]?.start || point.end || '9999-12-31',
    rate: point.rate,
    id: point.id,
  }));
}

/** The forward rate in force on a date. Before the first point the first applies; after the last, the last. */
export function forwardAt(curve: Curve, date: string): { rate: number; pointId: string | null } {
  const list = steps(curve);
  if (!list.length) return { rate: 0, pointId: null };
  const hit = list.find((step) => step.start <= date && date < step.end);
  const pick = hit || (date < list[0].start ? list[0] : list[list.length - 1]);
  return { rate: pick.rate, pointId: pick.id };
}

/** The rate over a span from the curve's steps: day-weighted, or compounded daily in arrears. */
export function rateOver(curve: Curve, start: string, end: string, compounded: boolean): number {
  const total = daysBetween(start, end);
  if (total <= 0) return forwardAt(curve, start).rate;
  const list = steps(curve);
  let cursor = start;
  let weighted = 0;
  let growth = 1;
  for (let guard = 0; guard < 1000 && cursor < end; guard += 1) {
    const current = list.find((step) => step.start <= cursor && cursor < step.end);
    const rate = forwardAt(curve, cursor).rate;
    const boundary = current ? current.end : list.find((step) => step.start > cursor)?.start || end;
    const next = boundary < end ? boundary : end;
    const days = Math.max(1, daysBetween(cursor, next));
    weighted += rate * days;
    growth *= (1 + (rate * days) / 360);
    cursor = next > cursor ? next : addDays(cursor, 1);
  }
  return compounded ? ((growth - 1) * 360) / total : weighted / total;
}

/** What a daily index came to over a period: the rate and the days it was read over. */
export interface DailyObservation {
  rate: number;
  /** The first and last-plus-one days observed: the period, or the period moved back under an observation shift. */
  from: string;
  to: string;
  /** In words, for the screen: the method, the lookback and the calendar it counted on. */
  method: string;
}

/**
 * An overnight index over an interest period, day by day on the index's calendar, by the contract's
 * method (the ARRC's conventions for daily compounded SOFR, which SONIA and the others share):
 * - Lookback (and in arrears with a lookback): each day of the period takes the rate published the
 *   lookback's open days before it, weighted by the period's own days.
 * - Observation shift: the whole window moves back the lookback's open days, and each rate is weighted
 *   by the shifted window's days.
 * - Lockout: each day takes its own rate, until the cut-off the lookback's open days before the end;
 *   from then on every day takes the cut-off day's rate.
 * - Payment delay: each day takes its own rate; the lookback delays the payment, not the observation.
 * A day the index does not publish (a weekend or holiday) takes the rate of the open day before it.
 * Compounded, the product of (1 + rate x days / basis) less one, over the window, on the index's
 * basis (365 for SONIA); averaged, the day-weighted mean.
 */
export function observeDaily(
  curve: Curve,
  period: { start: string; end: string },
  options: { method: RateLeg['resetMethod']; lookback: number; calendar: CalendarCode; basis: number; compounded: boolean; calendarDays?: boolean },
): DailyObservation {
  const p = Math.max(0, options.lookback);
  // The lookback counts the index's open days, or calendar days when the contract says so.
  const back = (date: string, days: number) => (options.calendarDays ? addDays(date, -days) : addOpenDays(date, -days, options.calendar));
  const shift = options.method === 'OBSERVATION_SHIFT' && p > 0;
  const lockout = options.method === 'LOCKOUT' && p > 0;
  const lag = options.method === 'LOOKBACK' || options.method === 'IN_ARREARS' ? p : 0;
  const from = shift ? back(period.start, p) : period.start;
  const to = shift ? back(period.end, p) : period.end;
  const cutoff = lockout ? openOnOrBefore(back(period.end, p), options.calendar) : null;
  const total = daysBetween(from, to);
  if (total <= 0) return { rate: forwardAt(curve, from).rate, from, to, method: describe() };

  let growth = 1;
  let weighted = 0;
  let group: { day: string; days: number } | null = null;
  const close = () => {
    if (!group) return;
    const rate = forwardAt(curve, group.day).rate;
    growth *= 1 + (rate * group.days) / options.basis;
    weighted += rate * group.days;
  };
  for (let day = from; day < to; day = addDays(day, 1)) {
    const own = openOnOrBefore(day, options.calendar);
    let rateDay = lag ? openOnOrBefore(back(own, lag), options.calendar) : own;
    if (cutoff && own >= cutoff) rateDay = cutoff;
    if (group && group.day === rateDay) group.days += 1;
    else { close(); group = { day: rateDay, days: 1 }; }
  }
  close();
  const rate = options.compounded ? ((growth - 1) * options.basis) / total : weighted / total;
  return { rate, from, to, method: describe() };

  function describe(): string {
    const way = options.compounded ? 'compounded daily' : 'averaged daily';
    const on = `${options.calendarDays ? 'counting calendar days, rates ' : ''}on ${CALENDAR_LABELS[options.calendar]}, ${options.basis}-day basis`;
    if (!p) return `${way} in arrears ${on}`;
    if (shift) return `${way}, observation shifted back ${p} days ${on}`;
    if (lockout) return `${way}, rate locked ${p} days before the end ${on}`;
    if (options.method === 'PAYMENT_DELAY') return `${way}, paid ${p} days after the period ${on}`;
    return `${way} with a ${p}-day lookback ${on}`;
  }
}

export interface RateBuild {
  kind: 'FIXED' | 'FLOATING';
  /** The index before any floor or cap, or null for a fixed rate. */
  index: number | null;
  /** Where the index came from: a curve, the contract's fixing, or a flat level. */
  indexFrom: 'CURVE' | 'FIXING' | 'FLAT' | 'NONE';
  curveId: string | null;
  curvePointId: string | null;
  /** The date or span the index was observed over. */
  observedFrom: string | null;
  observedTo: string | null;
  floor: number | null;
  floorBound: boolean;
  cap: number | null;
  capBound: boolean;
  /** Index after its floor and cap. */
  effectiveIndex: number | null;
  adjustment: number;
  spread: number;
  fixed: number | null;
  /** The cash rate after every step and the PIK election. */
  allIn: number;
  /** The rate paid in kind, after the PIK election. */
  pik: number;
  /** The rate after every step, before the PIK election splits it into cash and PIK. */
  stated?: number;
}

function round(rate: number, method: RateLeg['rounding'], decimals: number | null): number {
  if (decimals == null || method === 'NONE') return rate;
  const factor = 10 ** decimals;
  const percent = rate * 100 * factor;
  let value: number;
  if (method === 'TRUNCATE') value = Math.trunc(percent);
  else if (method === 'HALF_DOWN') value = Math.ceil(percent - 0.5);
  else if (method === 'HALF_EVEN') {
    const floor = Math.floor(percent);
    const diff = percent - floor;
    value = Math.abs(diff - 0.5) < 1e-9 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(percent);
  } else value = Math.round(percent);
  return value / factor / 100;
}

/**
 * The cash and PIK rates of a stretch, from its stated rate and the borrower's election: Cash pays
 * the stated rate in cash; Full pays the stated rate plus any PIK rate in kind; Partial pays the PIK
 * rate in kind out of the stated rate and the rest in cash; Mandatory or none pays PIK on top.
 */
export function electedRates(stated: number, leg: Pick<RateLeg, 'pikRate' | 'pikElection'>): { cash: number; pik: number } {
  const pik = leg.pikRate || 0;
  if (leg.pikElection === 'CASH') return { cash: stated, pik: 0 };
  if (leg.pikElection === 'FULL') return { cash: 0, pik: stated + pik };
  if (leg.pikElection === 'PARTIAL') return { cash: Math.max(0, stated - pik), pik: Math.min(pik, Math.max(stated, 0)) };
  return { cash: stated, pik };
}

/** Build one period's rate from its leg and the market. */
export function buildRate(leg: RateLeg, market: MarketData, period: { start: string; end: string }): RateBuild {
  if (leg.kind === 'FIXED') {
    const fixed = leg.fixedRate ?? 0;
    const elected = electedRates(round(fixed, leg.rounding, leg.decimals), leg);
    return {
      kind: 'FIXED', index: null, indexFrom: 'NONE', curveId: null, curvePointId: null, observedFrom: null, observedTo: null,
      floor: null, floorBound: false, cap: null, capBound: false, effectiveIndex: null,
      adjustment: 0, spread: 0, fixed, allIn: elected.cash, pik: elected.pik, stated: round(fixed, leg.rounding, leg.decimals),
    };
  }

  let index = 0;
  let indexFrom: RateBuild['indexFrom'] = 'NONE';
  let curveId: string | null = null;
  let curvePointId: string | null = null;
  let observedFrom: string | null = null;
  let observedTo: string | null = null;
  const curve = findCurve(market.curves, leg.index, leg.currency);
  if (leg.fixing != null) {
    index = leg.fixing;
    indexFrom = 'FIXING';
    observedFrom = period.start;
  } else if (curve) {
    curveId = curve.id;
    const convention = indexConvention(leg.index);
    const calendar = convention?.calendar || 'WEEKENDS';
    const lookback = Math.max(0, leg.lookbackDays || 0);
    const inAdvance = leg.resetMethod === 'IN_ADVANCE' || leg.resetMethod === 'LAST_RESET' || leg.resetMethod === 'NOT_APPLICABLE';
    if (inAdvance && leg.accrualMethod === 'SIMPLE') {
      // Set before the period: the lookback counts the index's open days back from the period's start.
      observedFrom = !lookback ? period.start : leg.lookbackDayType === 'CALENDAR' ? addDays(period.start, -lookback) : addOpenDays(period.start, -lookback, calendar);
      const hit = forwardAt(curve, observedFrom);
      index = hit.rate;
      curvePointId = hit.pointId;
    } else {
      const observed = observeDaily(curve, period, {
        method: leg.resetMethod, lookback, calendar, basis: convention?.basis || 360, compounded: leg.accrualMethod === 'COMPOUNDED', calendarDays: leg.lookbackDayType === 'CALENDAR',
      });
      index = observed.rate;
      observedFrom = observed.from;
      observedTo = observed.to;
    }
    indexFrom = 'CURVE';
  } else if (market.flat) {
    index = market.flat.rate;
    indexFrom = 'FLAT';
  }

  let effective = index;
  let floorBound = false;
  let capBound = false;
  if (leg.floor != null && leg.floorAppliesTo === 'INDEX' && effective < leg.floor) { effective = leg.floor; floorBound = true; }
  if (leg.cap != null && leg.capAppliesTo === 'INDEX' && effective > leg.cap) { effective = leg.cap; capBound = true; }
  let allIn = effective + leg.adjustment + leg.spread;
  if (leg.floor != null && leg.floorAppliesTo === 'ALL_IN' && allIn < leg.floor) { allIn = leg.floor; floorBound = true; }
  if (leg.cap != null && leg.capAppliesTo === 'ALL_IN' && allIn > leg.cap) { allIn = leg.cap; capBound = true; }

  return {
    kind: 'FLOATING', index, indexFrom, curveId, curvePointId, observedFrom, observedTo,
    floor: leg.floor, floorBound, cap: leg.cap, capBound, effectiveIndex: effective,
    adjustment: leg.adjustment, spread: leg.spread, fixed: null,
    ...(() => { const stated = round(allIn, leg.rounding, leg.decimals); const elected = electedRates(stated, leg); return { allIn: elected.cash, pik: elected.pik, stated }; })(),
  };
}
