/**
 * Tax lots and relief: the one place a sale, paydown or call decides which lots
 * it comes out of (Guardrails rule 2). Pure.
 *
 * A lot carries its face, its cost and, on a basis that amortizes, the discount
 * accreted or premium amortized so far. Relief takes all three out together, so
 * a gain is always proceeds less the amortized cost of what was relieved.
 */

import { allocate, cents, money } from './money';
import type { Lot } from './types';

/** How a basis relieves lots. Paydowns and calls are pro rata on every basis by default. */
export type ReliefMethod = 'FIFO' | 'LIFO' | 'HIGHEST_COST' | 'LOWEST_COST' | 'AVERAGE' | 'PRO_RATA' | 'SPECIFIC' | 'LOWEST_TAX';

export const RELIEF_METHODS: readonly ReliefMethod[] = ['FIFO', 'LIFO', 'HIGHEST_COST', 'LOWEST_COST', 'AVERAGE', 'PRO_RATA', 'SPECIFIC', 'LOWEST_TAX'];

/** What each method does, in the words the Policies screen and the assistant use. */
export const RELIEF_METHOD_INFO: Record<ReliefMethod, { label: string; description: string }> = {
  FIFO: { label: 'First in, first out', description: 'The oldest lot is relieved first, then the next oldest.' },
  LIFO: { label: 'Last in, first out', description: 'The newest lot is relieved first, then the next newest.' },
  HIGHEST_COST: { label: 'Highest cost first', description: 'The lot with the highest amortized cost per unit of face is relieved first, which gives the smallest gain.' },
  LOWEST_COST: { label: 'Lowest cost first', description: 'The lot with the lowest amortized cost per unit of face is relieved first, which gives the largest gain.' },
  AVERAGE: { label: 'Average cost', description: 'Every open lot gives up the same share of its face, so the cost relieved is the average cost of what is held.' },
  PRO_RATA: { label: 'Pro rata', description: 'Every open lot gives up the same share of its face. The usual method for a paydown or call.' },
  SPECIFIC: { label: 'Specific lots', description: 'The lots named on the sale are relieved first, in the order named; any face left comes out first in, first out.' },
  LOWEST_TAX: {
    label: 'Lowest tax',
    description: 'At the sale price: lots at a loss first (short-term before long-term, the largest loss first), then lots at a gain (long-term before short-term, the smallest gain first).',
  },
};

/** Days a lot must be held for its gain to be long-term. */
export const LONG_TERM_DAYS = 365;

export function reliefMethod(value: string | null | undefined, fallback: ReliefMethod): ReliefMethod {
  const key = String(value || '').trim().toUpperCase() as ReliefMethod;
  return RELIEF_METHODS.includes(key) ? key : fallback;
}

export interface Relieved {
  lotId: string;
  face: number;
  cost: number;
  /** Accumulated amortization that went with the face. */
  amortized: number;
}

/** What a sale is at, for the methods that look at the gain: the day and the proceeds per unit of face. */
export interface ReliefContext {
  date: string;
  price: number | null;
}

const amortizedOf = (lot: Lot) => lot.amortized || 0;
const carryingPerFace = (lot: Lot) => (lot.face > 0 ? (lot.cost + amortizedOf(lot)) / lot.face : 0);

export function daysHeld(tradeDate: string, date: string): number {
  return Math.max(0, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${tradeDate}T00:00:00Z`)) / 86400000));
}

function ordered(lots: Lot[], method: ReliefMethod, specific: readonly string[], context: ReliefContext | null): Lot[] {
  const open = lots.filter((lot) => lot.face > 0);
  const byDate = (a: Lot, b: Lot) => a.tradeDate.localeCompare(b.tradeDate) || a.id.localeCompare(b.id);
  switch (method) {
    case 'LIFO':
      return [...open].sort((a, b) => byDate(b, a));
    case 'HIGHEST_COST':
      return [...open].sort((a, b) => carryingPerFace(b) - carryingPerFace(a) || byDate(a, b));
    case 'LOWEST_COST':
      return [...open].sort((a, b) => carryingPerFace(a) - carryingPerFace(b) || byDate(a, b));
    case 'SPECIFIC': {
      const named = specific.map((id) => open.find((lot) => lot.id === id)).filter((lot): lot is Lot => !!lot);
      const rest = open.filter((lot) => !specific.includes(lot.id)).sort(byDate);
      return [...named, ...rest];
    }
    case 'LOWEST_TAX': {
      if (!context || context.price == null) return [...open].sort((a, b) => carryingPerFace(b) - carryingPerFace(a) || byDate(a, b));
      const price = context.price;
      const rank = (lot: Lot) => {
        const gain = price - carryingPerFace(lot);
        const long = daysHeld(lot.tradeDate, context.date) > LONG_TERM_DAYS;
        if (gain < 0) return long ? 1 : 0;
        return long ? 2 : 3;
      };
      return [...open].sort((a, b) => {
        const byRank = rank(a) - rank(b);
        if (byRank) return byRank;
        // Losses: the largest first. Gains: the smallest first. Both are the highest carrying first.
        return carryingPerFace(b) - carryingPerFace(a) || byDate(a, b);
      });
    }
    default:
      return [...open].sort(byDate);
  }
}

/** The order a method relieves the open lots in, for the views; null for the methods that take from every lot at once. */
export function reliefOrder(lots: readonly Lot[], method: ReliefMethod, context: ReliefContext | null = null): string[] | null {
  if (method === 'AVERAGE' || method === 'PRO_RATA') return null;
  return ordered(lots.map((lot) => ({ ...lot })), method, [], context).map((lot) => lot.id);
}

/** Take a share of a lot: face, and the cost and amortization in proportion, whole when it is all of it. */
function take(lot: Lot, part: number): Relieved {
  const whole = cents(part) === cents(lot.face);
  const share = lot.face > 0 ? part / lot.face : 0;
  const cost = whole ? lot.cost : money(lot.cost * share);
  const amortized = whole ? amortizedOf(lot) : money(amortizedOf(lot) * share);
  lot.face = whole ? 0 : money(lot.face - part);
  lot.cost = whole ? 0 : money(lot.cost - cost);
  if (lot.amortized != null) lot.amortized = whole ? 0 : money(lot.amortized - amortized);
  return { lotId: lot.id, face: money(part), cost, amortized };
}

/**
 * Take `face` out of a position's lots. The lots are changed in place.
 * Returns what came out of each lot and any face that no lot held (`short`).
 */
export function relieve(
  lots: Lot[],
  face: number,
  method: ReliefMethod,
  specific: readonly string[] = [],
  context: ReliefContext | null = null,
): { relieved: Relieved[]; short: number } {
  const wanted = cents(face);
  if (wanted <= 0) return { relieved: [], short: 0 };
  const open = lots.filter((lot) => lot.face > 0);
  const held = open.reduce((acc, lot) => acc + cents(lot.face), 0);
  const taken = Math.min(wanted, held);
  const short = (wanted - taken) / 100;
  if (taken === 0) return { relieved: [], short };

  if (method === 'AVERAGE' || method === 'PRO_RATA') {
    const faces = allocate(taken / 100, open.map((lot) => lot.face));
    const relieved: Relieved[] = [];
    open.forEach((lot, index) => {
      if (faces[index] > 0) relieved.push(take(lot, faces[index]));
    });
    return { relieved, short };
  }

  let left = taken;
  const relieved: Relieved[] = [];
  for (const lot of ordered(open, method, specific, context)) {
    if (left <= 0) break;
    const part = Math.min(left, cents(lot.face));
    relieved.push(take(lot, part / 100));
    left -= part;
  }
  return { relieved, short };
}

/**
 * PIK and other additions to face: spread over the open lots by face. Capitalized PIK is posted to
 * investment cost, so the same amount is added to the lots' cost in the same shares, keeping the lots
 * and the cost account together for a later sale or paydown.
 */
export function addFace(lots: Lot[], face: number, cost = 0): Array<{ lotId: string; face: number; cost: number }> {
  const open = lots.filter((lot) => lot.face > 0);
  if (!open.length || cents(face) <= 0) return [];
  const parts = allocate(face, open.map((lot) => lot.face));
  const costs = cents(cost) > 0 ? allocate(cost, open.map((lot) => lot.face)) : open.map(() => 0);
  return open.map((lot, index) => {
    lot.face = money(lot.face + parts[index]);
    lot.cost = money(lot.cost + costs[index]);
    return { lotId: lot.id, face: parts[index], cost: costs[index] };
  }).filter((part) => part.face > 0);
}

/**
 * Take `amount` off the cost of the open lots, shared by face: an up-front fee taken into cost. The
 * lots' face does not move. Returns what each lot gave up (a positive amount).
 */
export function takeCost(lots: Lot[], amount: number): Array<{ lotId: string; cost: number }> {
  const open = lots.filter((lot) => lot.face > 0);
  if (!open.length || cents(amount) === 0) return [];
  const parts = allocate(amount, open.map((lot) => lot.face));
  return open.map((lot, index) => {
    lot.cost = money(lot.cost - parts[index]);
    return { lotId: lot.id, cost: parts[index] };
  }).filter((part) => cents(part.cost) !== 0);
}

/**
 * Add `amount` to the cost of the open lots, shared by face: a cost capitalized into a holding with no
 * shares of its own (deal costs, a price true-up). Returns what each lot took.
 */
export function addCost(lots: Lot[], amount: number): Array<{ lotId: string; cost: number }> {
  const open = lots.filter((lot) => lot.face > 0);
  if (!open.length || cents(amount) <= 0) return [];
  const parts = allocate(amount, open.map((lot) => lot.face));
  return open.map((lot, index) => {
    lot.cost = money(lot.cost + parts[index]);
    return { lotId: lot.id, cost: parts[index] };
  }).filter((part) => cents(part.cost) !== 0);
}

/**
 * A return of capital: every share receives the same, so `amount` is shared over the open lots by face.
 * Each lot's part comes off its cost; what it receives beyond its cost is a gain on that lot. The lots'
 * face does not move.
 */
export function returnCapital(lots: Lot[], amount: number): Array<{ lotId: string; proceeds: number; cost: number; gain: number }> {
  const open = lots.filter((lot) => lot.face > 0);
  if (!open.length || cents(amount) <= 0) return [];
  const parts = allocate(amount, open.map((lot) => lot.face));
  return open.map((lot, index) => {
    const cost = money(Math.min(parts[index], Math.max(0, lot.cost)));
    lot.cost = money(lot.cost - cost);
    return { lotId: lot.id, proceeds: parts[index], cost, gain: money(parts[index] - cost) };
  }).filter((part) => cents(part.proceeds) !== 0);
}

/**
 * Take `face` out of the open lots pro rata with no cost: a reverse split. Returns what each lot gave up
 * and any face no lot held (`short`).
 */
export function removeFace(lots: Lot[], face: number): { removed: Array<{ lotId: string; face: number }>; short: number } {
  const open = lots.filter((lot) => lot.face > 0);
  const wanted = cents(face);
  if (wanted <= 0) return { removed: [], short: 0 };
  const held = open.reduce((acc, lot) => acc + cents(lot.face), 0);
  const taken = Math.min(wanted, held);
  const short = (wanted - taken) / 100;
  if (!taken) return { removed: [], short };
  const parts = allocate(taken / 100, open.map((lot) => lot.face));
  const removed = open.map((lot, index) => {
    const part = Math.min(parts[index], lot.face);
    lot.face = money(lot.face - part);
    return { lotId: lot.id, face: part };
  }).filter((part) => part.face > 0);
  return { removed, short };
}
