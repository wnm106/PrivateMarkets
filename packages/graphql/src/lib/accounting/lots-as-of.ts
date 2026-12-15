/**
 * Lots as they stood at the end of a day. The ledger keeps each lot as it stands after the last thing
 * booked, so a page read as of an earlier day must not show a lot bought later, nor a later PIK, fee,
 * paydown or sale inside a lot's face and cost. One place, so a facility's, a position's, a lot's and a
 * book's views restate them the same way and agree with the balances read for that day. Pure.
 */

import { money } from './money';

interface LotLike { bookId?: string; id: string; positionId: string; tradeDate: string; face: number; cost: number; amortized?: number | null }
interface ReliefLike { bookId?: string; lotId: string; positionId: string; eventId?: string; date: string; face: number; cost: number; amortization?: number | null }
interface MoveLike { bookId?: string; lotId: string; positionId: string; eventId?: string; date: string; face: number; cost?: number | null; cause: string }
interface AmortizationLike { bookId?: string; lotId: string; positionId: string; startsOn: string; endsOn: string; days: number; amount: number }

const day = (value: string) => String(value || '').slice(0, 10);
const keyOf = (bookId: string | undefined, positionId: string, lotId: string) => `${bookId || ''}|${positionId}|${lotId}`;
const total = (values: number[]) => values.reduce((acc, value) => acc + value, 0);

function group<T>(rows: readonly T[] | null | undefined, key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows || []) out.set(key(row), [...(out.get(key(row)) || []), row]);
  return out;
}

/** A stretch's amortization up to the end of `to`: whole when it ends by then, by days when it runs past. */
export function amortizedBy(row: Pick<AmortizationLike, 'startsOn' | 'endsOn' | 'days' | 'amount'>, to: string): number {
  if (day(row.startsOn) > to) return 0;
  const end = Date.parse(`${to}T00:00:00Z`) + 86400000;
  const start = Date.parse(`${day(row.startsOn)}T00:00:00Z`);
  const inside = Math.round((Math.min(end, Date.parse(`${day(row.endsOn)}T00:00:00Z`)) - start) / 86400000);
  if (inside >= Number(row.days)) return Number(row.amount);
  return row.days ? money((Number(row.amount) * Math.max(0, inside)) / Number(row.days)) : 0;
}

/**
 * The lots, reliefs and face moves as of the end of `to`. A lot opened later is left out, as are later
 * reliefs and face moves; a lot that stays has later moves taken back out of its face and cost, and its
 * amortization restated to the day when its stretches are given.
 *
 * A position's read gives every face move and every stretch that starts by the day (`faceMoves`,
 * `amortization`). A book's read gives only what comes after the day (`laterFaceMoves`, and
 * `laterAmortization`: the stretches that run past it). Either is enough; with neither, only later
 * reliefs can be put back.
 */
export function lotsAsOf<L extends LotLike, R extends ReliefLike, M extends MoveLike>(
  input: {
    lots?: readonly L[] | null; reliefs?: readonly R[] | null; faceMoves?: readonly M[] | null; amortization?: readonly AmortizationLike[] | null;
    laterFaceMoves?: readonly MoveLike[] | null; laterAmortization?: readonly AmortizationLike[] | null;
  },
  to: string,
): { lots: L[]; reliefs: R[]; faceMoves: M[] } {
  const end = day(to);
  const reliefsOf = group(input.reliefs, (row) => keyOf(row.bookId, row.positionId, row.lotId));
  const movesGiven: readonly MoveLike[] | null | undefined = input.faceMoves || input.laterFaceMoves;
  const movesOf = group(movesGiven, (row) => keyOf(row.bookId, row.positionId, row.lotId));
  const stretchesOf = group(input.amortization || input.laterAmortization, (row) => keyOf(row.bookId, row.positionId, row.lotId));
  const lots = (input.lots || []).filter((lot) => day(lot.tradeDate) <= end).map((lot) => {
    const key = keyOf(lot.bookId, lot.positionId, lot.id);
    const reliefs = reliefsOf.get(key) || [];
    const moves = movesOf.get(key) || [];
    const laterReliefs = reliefs.filter((relief) => day(relief.date) > end);
    const laterMoves = moves.filter((move) => day(move.date) > end);
    // Face moves carry every change to a lot; without them only the reliefs can be put back.
    const face = movesGiven
      ? Number(lot.face) - total(laterMoves.map((move) => Number(move.face)))
      : Number(lot.face) + total(laterReliefs.map((relief) => Number(relief.face)));
    // Before amortization a face move kept no cost: fall back to its relief's.
    const moveCost = (move: MoveLike) => {
      if (move.cost != null && Number(move.cost) !== 0) return Number(move.cost);
      const relief = Number(move.face) < 0 ? laterReliefs.find((item) => item.eventId === move.eventId) : null;
      return relief ? -Number(relief.cost) : 0;
    };
    const cost = movesGiven
      ? Number(lot.cost) - total(laterMoves.map(moveCost))
      : Number(lot.cost) + total(laterReliefs.map((relief) => Number(relief.cost)));
    const stretches = stretchesOf.get(key) || [];
    const held = Number(lot.amortized || 0);
    const relievedLater = total(laterReliefs.map((relief) => Number(relief.amortization || 0)));
    // A lot that was never carried in holds exactly its stretches less what its reliefs took. One carried in
    // brought amortization with it, and a book's read has only the later stretches: those are worked back
    // from what the lot holds now.
    const fromStretches = input.amortization && stretches.length > 0 && !moves.some((move) => move.cause === 'TRANSFER_IN');
    const amortized = fromStretches
      ? total(stretches.map((row) => amortizedBy(row, end))) - total(reliefs.filter((relief) => day(relief.date) <= end).map((relief) => Number(relief.amortization || 0)))
      : held - total(stretches.map((row) => Number(row.amount) - amortizedBy(row, end))) + relievedLater;
    const unchanged = !laterReliefs.length && !laterMoves.length && money(amortized) === money(held);
    return unchanged ? lot : { ...lot, face: money(face), cost: money(cost), ...(lot.amortized == null && !amortized ? {} : { amortized: money(amortized) }) };
  });
  return {
    lots,
    reliefs: (input.reliefs || []).filter((relief) => day(relief.date) <= end),
    faceMoves: (input.faceMoves || []).filter((move) => day(move.date) <= end),
  };
}
