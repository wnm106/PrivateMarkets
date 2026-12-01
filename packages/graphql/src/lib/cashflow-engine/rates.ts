/**
 * The curve provider and the rate build for one accrual period:
 * index (from the curve, a fixing, or a flat level), then the floor or cap on the index,
 * plus the credit adjustment and the spread, then the floor or cap on the all-in rate, then rounding.
 */

import { addDays, daysBetween } from './dates';
import type { Curve, MarketData, RateLeg } from './types';

/** The curve family an index code reads, such as TERM_SOFR_3M and SOFR_COMPOUNDED to SOFR. */
export function curveIndexOf(index: string | null): string | null {
  if (!index) return null;
  const code = index.toUpperCase();
  if (code === 'FIXED' || code === 'NONE') return null;
  return code
    .replace(/^TERM_/, '')
    .replace(/_(COMPOUNDED|AVERAGE)$/, '')
    .replace(/_(OVERNIGHT|\d+[WMY])$/, '');
}

export function findCurve(curves: Curve[], index: string | null, currency: string): Curve | null {
  const family = curveIndexOf(index);
  if (!family) return null;
  const matches = curves.filter((curve) => curveIndexOf(curve.index) === family && curve.points.length > 0);
  return matches.find((curve) => !currency || !curve.currency || curve.currency.toUpperCase() === currency.toUpperCase()) || matches[0] || null;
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
  /** The cash rate after every step. */
  allIn: number;
  pik: number;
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

/** Build one period's rate from its leg and the market. */
export function buildRate(leg: RateLeg, market: MarketData, period: { start: string; end: string }): RateBuild {
  if (leg.kind === 'FIXED') {
    const fixed = leg.fixedRate ?? 0;
    return {
      kind: 'FIXED', index: null, indexFrom: 'NONE', curveId: null, curvePointId: null, observedFrom: null, observedTo: null,
      floor: null, floorBound: false, cap: null, capBound: false, effectiveIndex: null,
      adjustment: 0, spread: 0, fixed, allIn: round(fixed, leg.rounding, leg.decimals), pik: leg.pikRate,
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
    const lookback = leg.lookbackDays || 0;
    const inAdvance = leg.resetMethod === 'IN_ADVANCE' || leg.resetMethod === 'LAST_RESET' || leg.resetMethod === 'NOT_APPLICABLE';
    if (inAdvance && leg.accrualMethod === 'SIMPLE') {
      observedFrom = addDays(period.start, -lookback);
      const hit = forwardAt(curve, observedFrom);
      index = hit.rate;
      curvePointId = hit.pointId;
    } else {
      // In arrears: observed over the period, shifted back by the lookback.
      observedFrom = addDays(period.start, -lookback);
      observedTo = addDays(period.end, -lookback);
      index = rateOver(curve, observedFrom, observedTo, leg.accrualMethod === 'COMPOUNDED');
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
    allIn: round(allIn, leg.rounding, leg.decimals), pik: leg.pikRate,
  };
}
