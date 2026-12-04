/**
 * Tax lots as the ledger holds them, in the words the Tax lots tabs and a lot's own views use: each
 * lot's face, cost, amortization and amortized cost, how long it has been held, and each relief with
 * the method that chose it. One place, so a book's, a position's and a lot's views say the same. Pure.
 */

import { AMORTIZATION_METHOD_INFO, type AmortizationMethod } from './amortization';
import { daysHeld, LONG_TERM_DAYS, RELIEF_METHOD_INFO, type ReliefMethod } from './lots';
import { money } from './money';

export interface LotRecord {
  id: string;
  positionId: string;
  openedBy?: string;
  tradeDate: string;
  originalFace: number;
  originalCost: number;
  face: number;
  cost: number;
  amortized?: number | null;
  amortization?: { method: string; maturity: string | null; yield: number | null; redemption?: number | null } | null;
  /** The currency the lot is held in; its face, cost and amortization are in it. */
  currency?: string | null;
}

export interface ReliefRecord {
  lotId: string;
  positionId: string;
  eventId: string;
  date: string;
  face: number;
  cost: number;
  amortization?: number | null;
  proceeds: number;
  gain: number;
  method?: string | null;
  holdingDays?: number | null;
  /** Realized FX on what was relieved, in the book currency (zero for a lot in the book currency). */
  fxGain?: number | null;
}

export const termOf = (days: number) => (days > LONG_TERM_DAYS ? 'Long-term' : 'Short-term');
export const reliefMethodLabel = (method: string | null | undefined) => (method ? RELIEF_METHOD_INFO[method as ReliefMethod]?.label || method : 'Not recorded');
export const amortizationLabel = (method: string | null | undefined) => (method ? AMORTIZATION_METHOD_INFO[method as AmortizationMethod]?.label || method : 'None');

/** A lot as a person names it: the opening lot, or the lot bought on a day. */
export function lotLabel(lot: Pick<LotRecord, 'id' | 'tradeDate'>): string {
  return lot.id.startsWith('open:') ? `Opening lot, ${lot.tradeDate}` : `Bought ${lot.tradeDate}`;
}

/** One lot's line: what it opened with, what it holds now, and what came out of it. */
export function lotRow(lot: LotRecord, reliefs: readonly ReliefRecord[], asOf: string) {
  const own = reliefs.filter((relief) => relief.lotId === lot.id && relief.positionId === lot.positionId);
  const days = daysHeld(lot.tradeDate, asOf);
  const amortized = Number(lot.amortized || 0);
  const face = Number(lot.face);
  const cost = Number(lot.cost);
  return {
    lot: lot.id,
    label: lotLabel(lot),
    positionId: lot.positionId,
    openedBy: lot.id.startsWith('open:') ? 'Opening balance' : 'Purchase',
    opened: lot.tradeDate,
    open: face > 0,
    holdingDays: days,
    term: termOf(days),
    originalFace: Number(lot.originalFace),
    originalCost: Number(lot.originalCost),
    face,
    cost,
    amortized,
    amortizedCost: money(cost + amortized),
    /** Amortized cost per 100 of face, the price the lot is carried at. */
    carryingPrice: face > 0 ? Math.round(((cost + amortized) / face) * 1e6) / 1e4 : null,
    amortizationMethod: lot.amortization ? amortizationLabel(lot.amortization.method) : 'Not amortized',
    yieldPct: lot.amortization?.yield == null ? null : Math.round(Number(lot.amortization.yield) * 1e8) / 1e6,
    maturity: lot.amortization?.maturity || null,
    currency: lot.currency || null,
    /** What the lot accretes to by maturity when that is more than face: face plus the exit fee. */
    redemption: lot.amortization?.redemption != null && money(Number(lot.amortization.redemption)) !== money(face) && face > 0 ? Number(lot.amortization.redemption) : null,
    relievedFace: money(own.reduce((sum, relief) => sum + Number(relief.face), 0)),
    proceeds: money(own.reduce((sum, relief) => sum + Number(relief.proceeds), 0)),
    realizedGain: money(own.reduce((sum, relief) => sum + Number(relief.gain), 0)),
    realizedFx: money(own.reduce((sum, relief) => sum + Number(relief.fxGain || 0), 0)),
    reliefs: own.length,
  };
}

/** One relief: which lot gave up what, by which method, after how long, and the gain. */
export function reliefRow(relief: ReliefRecord) {
  const days = relief.holdingDays == null ? null : Number(relief.holdingDays);
  const cost = Number(relief.cost);
  const amortization = Number(relief.amortization || 0);
  return {
    date: relief.date,
    lot: relief.lotId,
    positionId: relief.positionId,
    event: relief.eventId,
    method: reliefMethodLabel(relief.method),
    face: Number(relief.face),
    cost,
    amortization,
    amortizedCost: money(cost + amortization),
    proceeds: Number(relief.proceeds),
    gain: Number(relief.gain),
    fxGain: Number(relief.fxGain || 0),
    holdingDays: days,
    term: days == null ? null : termOf(days),
  };
}
