/**
 * Discount and premium amortization down to the tax lot: the one place a lot's amortized cost moves
 * towards its face (Guardrails rule 2). Pure and deterministic.
 *
 * A lot bought below par holds a discount that accretes into income; one bought above par holds a
 * premium that amortizes against it. Either way the lot's amortized cost (cost plus the amortization
 * so far) reaches its redemption at maturity: its face, plus the exit fee when the loan carries one (a
 * back-end fee accretes over the life like a discount). An up-front fee taken into cost lowers cost, so
 * it accretes the same way.
 *
 * Methods, chosen per basis by the AMORTIZATION_METHOD policy:
 * - EFFECTIVE_INTEREST (the GAAP default): income at one yield on amortized cost, less the cash
 *   coupon on face. With carrying C, face F, coupon c and yield y (continuous, a 365-day year),
 *   dC/dt = y*C - c*F, so C(t) = C0*e^(yt) - c*F*(e^(yt) - 1)/y. y is solved so C reaches F at
 *   maturity. With no discount or premium, y is the coupon and nothing amortizes.
 * - STRAIGHT_LINE: the discount or premium left, in equal amounts a day to maturity.
 * - NONE: nothing amortizes; amortized cost is cost.
 *
 * Conventions, the same as the accruals': a stretch never crosses a month end or a change to the lot,
 * so a month's stretches add up to the month; each day's amount is the change in the stretch's
 * cumulative amortization to the cent; a day belongs to the lot as it stands after that day's events.
 * Each stretch is worked out from the carrying value at its start (the prospective method), so a PIK,
 * a partial relief or a new coupon carries forward without restating what is booked. The
 * AMORTIZATION_RECAST policy can choose the retrospective method instead: when a lot's expected cash
 * flows change (a PIK, a principal change that is not a pro rata relief, a new coupon, maturity or exit
 * fee), the yield is re-solved from the lot's first day over what actually happened since and what is
 * expected now, and amortized cost catches up to where that yield would have it, in the first day of
 * the stretch. A pro rata paydown alone changes nothing: carrying and face fall together.
 */

import { nextDay } from './days';
import { cents, money } from './money';
import type { AmortizationSegment, LedgerFlag, Lot } from './types';

export type AmortizationMethod = 'EFFECTIVE_INTEREST' | 'STRAIGHT_LINE' | 'NONE';
export const AMORTIZATION_METHODS: readonly AmortizationMethod[] = ['EFFECTIVE_INTEREST', 'STRAIGHT_LINE', 'NONE'];

export const AMORTIZATION_METHOD_INFO: Record<AmortizationMethod, { label: string; description: string }> = {
  EFFECTIVE_INTEREST: {
    label: 'Effective interest',
    description: "Income at one yield on amortized cost, less the coupon accrued (cash and PIK): the discount accretes slowly at first and faster as it nears maturity. The yield is solved so amortized cost reaches face at maturity.",
  },
  STRAIGHT_LINE: { label: 'Straight line', description: 'The discount or premium left accretes in equal amounts each day to maturity.' },
  NONE: { label: 'None', description: 'Nothing amortizes: amortized cost is cost, and the discount or premium shows up as gain or loss when the lot is relieved.' },
};

export type AmortizationRecast = 'PROSPECTIVE' | 'RETROSPECTIVE';
export const AMORTIZATION_RECASTS: readonly AmortizationRecast[] = ['PROSPECTIVE', 'RETROSPECTIVE'];
export const AMORTIZATION_RECAST_INFO: Record<AmortizationRecast, { label: string; description: string }> = {
  PROSPECTIVE: { label: 'Prospective', description: 'A change in expected cash flows is taken from today: the yield is re-solved from amortized cost now over the life left, and nothing booked moves.' },
  RETROSPECTIVE: { label: 'Retrospective catch-up', description: "A change in expected cash flows re-solves the yield from the day the lot was bought, over what happened since and what is expected now; amortized cost catches up to that yield's in one day, and the lot carries on at it." },
};

export const amortizationRecast = (value: string | null | undefined): AmortizationRecast => (String(value || '').trim().toUpperCase() === 'RETROSPECTIVE' ? 'RETROSPECTIVE' : 'PROSPECTIVE');

export function amortizationMethod(value: string | null | undefined, fallback: AmortizationMethod): AmortizationMethod {
  const key = String(value || '').trim().toUpperCase() as AmortizationMethod;
  return AMORTIZATION_METHODS.includes(key) ? key : fallback;
}

const YEAR = 365;
const daysBetween = (start: string, end: string) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);

/** Carrying after `years` at yield `y`, from `start`, on face `face` paying coupon `coupon`. */
export function carryingAt(start: number, face: number, coupon: number, y: number, years: number): number {
  const x = y * years;
  if (Math.abs(y) < 1e-12) return start - coupon * face * years;
  return start * Math.exp(x) - (coupon * face * Math.expm1(x)) / y;
}

/** The yield that takes carrying `start` to `target` (face unless given) in `years`, paying `coupon` on face. Null if none in range. */
export function solveYield(start: number, face: number, coupon: number, years: number, target: number = face): number | null {
  if (years <= 0 || start <= 0 || face <= 0) return null;
  const gap = (y: number) => carryingAt(start, face, coupon, y, years) - target;
  let low = -0.95;
  let high = 3;
  let atLow = gap(low);
  const atHigh = gap(high);
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow * atHigh > 0) return null;
  for (let step = 0; step < 200; step += 1) {
    const mid = (low + high) / 2;
    const atMid = gap(mid);
    if (Math.abs(atMid) < 1e-7 || high - low < 1e-14) return mid;
    if (atLow * atMid <= 0) high = mid;
    else { low = mid; atLow = atMid; }
  }
  return (low + high) / 2;
}

export interface LotSchedule {
  method: AmortizationMethod;
  maturity: string | null;
  /** The first day not yet amortized. */
  from: string;
  /** The yield of the latest stretch, for the lot view. */
  lastYield: number | null;
  /** Carrying when the lot's first stretch began: the retrospective method solves from it. */
  origin?: { date: string; carrying: number } | null;
  /** Each effective interest stretch so far, with the change to carrying before it from anything but amortization. */
  history?: Array<{ days: number; face: number; coupon: number; scale: number; add: number }>;
  /** The latest stretch's end: face, carrying, coupon and redemption, to see what changed. */
  last?: { face: number; carrying: number; coupon: number; target: number } | null;
  /** A stretch could not be priced (no coupon): the history no longer adds up, so the method is prospective. */
  broken?: boolean;
}

export interface AmortizedDay {
  date: string;
  positionId: string;
  lotId: string;
  amount: number;
}

export interface AmortizerOptions {
  /** The first day of the books: nothing before it amortizes. */
  from: string;
  /** The coupon a position earns on a day in a currency, cash and PIK (an annual rate), or null when none can be read. */
  couponOn: (positionId: string, date: string, currency?: string) => number | null;
  /** The exit fee a position pays on principal repaid, as a decimal (0.02 for 2%); 0 or absent when none. */
  exitFeeOf?: (positionId: string) => number;
  /** The day a position matures, or null when none is on file. */
  maturityOf: (positionId: string) => string | null;
  /** The method the basis uses for a position. */
  methodOf: (positionId: string, date: string) => AmortizationMethod;
  /** Prospective or retrospective when a position's expected cash flows change; prospective when absent. */
  recastOf?: (positionId: string, date: string) => AmortizationRecast;
  /** Days a position is on non-accrual (nothing accretes or amortizes), and the days it goes on or comes off between two days. */
  nonAccrual?: { on: (positionId: string, date: string) => boolean; cuts: (positionId: string, from: string, to: string) => string[] };
}

function monthStartsBetween(from: string, endExclusive: string): string[] {
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    const day = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    if (day >= endExclusive) return out;
    out.push(day);
  }
}

/**
 * Keeps every lot's amortization up to a day. The ledger calls `to` before an event touches a
 * position, so the lots carry their amortized cost into the sale, paydown or mark, and once more at
 * the end of the books.
 */
export class Amortizer {
  readonly segments: AmortizationSegment[] = [];
  readonly days: AmortizedDay[] = [];
  readonly flags: LedgerFlag[] = [];
  private schedules = new Map<string, LotSchedule>();
  private flagged = new Set<string>();

  constructor(private options: AmortizerOptions) {}

  /** Start a lot's schedule when it opens. It amortizes from its trade day, or the books' first day if later. */
  /**
   * Start a lot's schedule. A lot carried in from another book or tranche keeps its own trade date (for
   * its holding period) but amortizes only from the day it arrived, `startsOn`, from the amortization it
   * brought with it.
   */
  open(lot: Lot, startsOn?: string): void {
    const opened = startsOn && startsOn > lot.tradeDate ? startsOn : lot.tradeDate;
    const method = this.options.methodOf(lot.positionId, opened);
    const maturity = this.options.maturityOf(lot.positionId);
    const from = opened > this.options.from ? opened : this.options.from;
    lot.amortized = lot.amortized || 0;
    this.schedules.set(lot.id, { method, maturity, from, lastYield: null });
    const redemption = money(lot.face * (1 + (this.options.exitFeeOf?.(lot.positionId) || 0)));
    lot.amortization = { method, maturity, yield: null, redemption };
    const gap = cents(redemption - lot.cost);
    if (method !== 'NONE' && gap !== 0 && !maturity) {
      this.flagOnce(`maturity:${lot.positionId}`, {
        eventId: null, positionId: lot.positionId, kind: 'NO_MATURITY',
        message: `A lot holds a ${gap > 0 ? 'discount' : 'premium'}${redemption !== money(lot.face) ? ' (with its exit fee)' : ''} of ${(Math.abs(gap) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} and no maturity date is on file, so it does not amortize.`,
      });
    }
  }

  /** Amortize the lots given up to, not including, `date`. */
  to(lots: readonly Lot[], date: string): void {
    for (const lot of lots) this.lotTo(lot, date);
  }

  /**
   * The retrospective method's yield and carrying for a stretch: null to amortize prospectively (the
   * policy says so, it is the lot's first stretch, nothing changed, or no yield fits).
   */
  private retrospective(lot: Lot, schedule: LotSchedule, now: { startsOn: string; face: number; carrying: number; coupon: number | null; target: number; remaining: number }): { y: number; carrying: number } | null {
    if (!schedule.origin) schedule.origin = { date: now.startsOn, carrying: now.carrying };
    if (now.coupon == null) schedule.broken = true;
    const recast = this.options.recastOf?.(lot.positionId, now.startsOn) || 'PROSPECTIVE';
    const history = schedule.history || [];
    if (recast !== 'RETROSPECTIVE' || schedule.broken || !history.length || now.coupon == null) return null;
    const jump = jumpOf(schedule.last, now.face, now.carrying);
    const last = schedule.last!;
    const changed = Math.abs(jump.add) >= 0.005 || last.coupon !== now.coupon || last.target !== now.target;
    // Nothing changed: carry on at the yield in force, which is where the history already has it.
    if (!changed && schedule.lastYield != null) return null;
    const origin = schedule.origin.carrying;
    const carryingNow = (y: number) => {
      let value = origin;
      for (const item of history) value = carryingAt(value * item.scale + item.add, item.face, item.coupon, y, item.days / YEAR);
      return value * jump.scale + jump.add;
    };
    const gap = (y: number) => carryingAt(carryingNow(y), now.face, now.coupon!, y, now.remaining / YEAR) - now.target;
    let low = -0.95;
    let high = 3;
    let atLow = gap(low);
    const atHigh = gap(high);
    if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow * atHigh > 0) return null;
    let y = (low + high) / 2;
    for (let step = 0; step < 200; step += 1) {
      y = (low + high) / 2;
      const atMid = gap(y);
      if (Math.abs(atMid) < 1e-7 || high - low < 1e-14) break;
      if (atLow * atMid <= 0) high = y;
      else { low = y; atLow = atMid; }
    }
    return { y, carrying: money(carryingNow(y)) };
  }

  /** Keep the stretch for the retrospective method: what it amortized at, and the change before it. */
  private remember(schedule: LotSchedule, stretch: { days: number; face: number; coupon: number | null; carryingStart: number; carryingEnd: number; target: number; method: AmortizationSegment['method'] }) {
    if (stretch.method !== 'EFFECTIVE_INTEREST' || stretch.coupon == null) {
      schedule.broken = true;
      return;
    }
    const jump = jumpOf(schedule.last ?? null, stretch.face, stretch.carryingStart);
    // The first stretch starts from the origin itself.
    const first = !(schedule.history || []).length;
    schedule.history = [...(schedule.history || []), { days: stretch.days, face: stretch.face, coupon: stretch.coupon, scale: first ? 1 : jump.scale, add: first ? 0 : jump.add }];
    schedule.last = { face: stretch.face, carrying: stretch.carryingEnd, coupon: stretch.coupon, target: stretch.target };
  }

  private flagOnce(key: string, flag: LedgerFlag) {
    if (this.flagged.has(key)) return;
    this.flagged.add(key);
    this.flags.push(flag);
  }

  private lotTo(lot: Lot, end: string): void {
    const schedule = this.schedules.get(lot.id);
    if (!schedule || schedule.from >= end) return;
    const start = schedule.from;
    schedule.from = end;
    if (schedule.method === 'NONE' || !schedule.maturity || lot.face <= 0) return;
    // Days from `start` up to maturity: amortized cost is face by the maturity day, and nothing amortizes after.
    const last = schedule.maturity < end ? schedule.maturity : end;
    if (last <= start) return;
    const pauses = (this.options.nonAccrual?.cuts(lot.positionId, start, last) || []).filter((day) => day > start && day < last);
    const cuts = [...new Set([start, ...monthStartsBetween(start, last), ...pauses, last])].sort();
    for (let index = 0; index < cuts.length - 1; index += 1) this.stretch(lot, schedule, cuts[index], cuts[index + 1]);
  }

  private stretch(lot: Lot, schedule: LotSchedule, startsOn: string, endsOn: string): void {
    const maturity = schedule.maturity!;
    const face = lot.face;
    const exitFee = this.options.exitFeeOf?.(lot.positionId) || 0;
    const target = money(face * (1 + exitFee));
    const carrying = money(lot.cost + (lot.amortized || 0));
    if (cents(target - carrying) === 0) return;
    const count = daysBetween(startsOn, endsOn);
    const remaining = daysBetween(startsOn, maturity);
    if (count <= 0 || remaining <= 0) return;
    const toMaturity = endsOn >= maturity;
    // On non-accrual nothing accretes or amortizes; it picks up from the carrying it stopped at.
    if (this.options.nonAccrual?.on(lot.positionId, startsOn)) {
      this.segments.push({
        lotId: lot.id, positionId: lot.positionId, startsOn, endsOn, days: count, face, carryingStart: carrying, carryingEnd: carrying, amount: 0,
        method: schedule.method === 'STRAIGHT_LINE' ? 'STRAIGHT_LINE' : 'EFFECTIVE_INTEREST', yield: null, couponRate: null, maturity, redemption: target,
        note: 'On non-accrual: nothing accretes or amortizes.',
      });
      // A pause is not a yield the retrospective method can re-solve over: it goes on prospectively.
      schedule.broken = true;
      return;
    }

    let method: AmortizationSegment['method'] = schedule.method === 'STRAIGHT_LINE' ? 'STRAIGHT_LINE' : 'EFFECTIVE_INTEREST';
    let note: string | null = null;
    let y: number | null = null;
    const coupon = method === 'EFFECTIVE_INTEREST' ? this.options.couponOn(lot.positionId, startsOn, lot.currency) : null;
    // The carrying this stretch amortizes from: today's, or under the retrospective method where the re-solved yield has it.
    let from = carrying;
    if (method === 'EFFECTIVE_INTEREST') {
      const retro = this.retrospective(lot, schedule, { startsOn, face, carrying, coupon, target, remaining });
      if (retro) {
        y = retro.y;
        from = retro.carrying;
        if (cents(from - carrying) !== 0) {
          note = `Retrospective: the yield was re-solved from ${schedule.origin!.date} at ${(retro.y * 100).toFixed(4)}% over what happened since and what is expected now; amortized cost caught up by ${money(from - carrying).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} on ${startsOn}.`;
        }
      } else {
        y = coupon == null ? null : solveYield(carrying, face, coupon, remaining / YEAR, target);
      }
      if (y == null) {
        method = 'STRAIGHT_LINE';
        note = coupon == null
          ? 'No coupon could be read for the effective interest method; amortized straight line.'
          : `No yield takes amortized cost to ${exitFee ? 'face plus the exit fee' : 'face'} at maturity; amortized straight line.`;
      }
    }
    const through = (days: number) => {
      if (toMaturity && days === count) return money(target - carrying);
      if (method === 'STRAIGHT_LINE') return money(((target - carrying) * days) / remaining);
      return money(carryingAt(from, face, coupon || 0, y!, days / YEAR) - carrying);
    };

    let before = 0;
    let day = startsOn;
    for (let step = 1; step <= count; step += 1) {
      const to = through(step);
      const amount = money(to - before);
      if (cents(amount) !== 0) this.days.push({ date: day, positionId: lot.positionId, lotId: lot.id, amount });
      before = to;
      day = nextDay(day);
    }
    lot.amortized = money((lot.amortized || 0) + before);
    schedule.lastYield = y;
    this.remember(schedule, { days: count, face, coupon, carryingStart: carrying, carryingEnd: money(carrying + before), target, method });
    lot.amortization = { method: schedule.method, maturity, yield: y == null ? lot.amortization?.yield ?? null : Math.round(y * 1e10) / 1e10, redemption: target };
    this.segments.push({
      lotId: lot.id, positionId: lot.positionId, startsOn, endsOn, days: count, face,
      carryingStart: carrying, carryingEnd: money(carrying + before), amount: before, method,
      yield: y == null ? null : Math.round(y * 1e10) / 1e10, couponRate: coupon, maturity, redemption: target, note,
    });
  }
}

/** The change to carrying since the last stretch from anything but amortization: a pro rata relief scales it, a PIK or fee adds to it. */
function jumpOf(last: LotSchedule['last'], face: number, carrying: number): { scale: number; add: number } {
  if (!last || last.face <= 0) return { scale: 1, add: 0 };
  const scale = face / last.face;
  return { scale, add: money(carrying - last.carrying * scale) };
}

/** A day's amortization for each position, added up across its lots. */
export function amortizationByDay(days: readonly AmortizedDay[]): Array<{ date: string; positionId: string; amount: number }> {
  const held = new Map<string, { date: string; positionId: string; amount: number }>();
  for (const day of days) {
    const key = `${day.date}|${day.positionId}`;
    const row = held.get(key) || { date: day.date, positionId: day.positionId, amount: 0 };
    row.amount = money(row.amount + day.amount);
    held.set(key, row);
  }
  return [...held.values()].filter((row) => cents(row.amount) !== 0).sort((a, b) => a.date.localeCompare(b.date) || a.positionId.localeCompare(b.positionId));
}
