/**
 * The order a fund's family of entities closes in (docs/FUND_ACCOUNTING.md, section 3). Pure. An
 * entity held closes before its holder, because the holder's pickup carries the investee's locked
 * figures: a blocker before the master, the master before its feeders. The family and its locks
 * are read by supabase/migrations/20270110200000_accounting_close_order.sql.
 */
import { HOLDING_METHOD_LABELS, type HoldingMethod } from './holdings';

export interface CloseOrderRead {
  to: string;
  bookId: string;
  entities: Array<{ id: string; name?: string; canSee: boolean; keptHere: boolean; lockedThrough: string | null }>;
  holdings: Array<{ holderId: string; investeeId: string; method: HoldingMethod; share: number; pickedUp: boolean }>;
}

export type CloseStanding = 'LOCKED' | 'READY' | 'WAITING' | 'OUTSIDE';
export const CLOSE_STANDING_LABELS: Record<CloseStanding, string> = { LOCKED: 'Locked', READY: 'Ready to lock', WAITING: 'Waiting', OUTSIDE: 'Not kept here' };

/** Each entity of the family in the order it closes, with what it waits on. */
export function closeOrderStory(read: CloseOrderRead | null | undefined) {
  if (!read) return null;
  const entity = new Map(read.entities.map((row) => [row.id, row]));
  const name = (id: string) => { const row = entity.get(id); return !row ? 'An entity' : row.canSee === false ? 'An entity you cannot see' : row.name || 'An entity'; };
  const held = new Map<string, CloseOrderRead['holdings']>();
  for (const row of read.holdings) if (entity.has(row.holderId) && entity.has(row.investeeId)) held.set(row.holderId, [...(held.get(row.holderId) || []), row]);

  // An entity's level is one more than the deepest entity it holds; a loop cannot be saved, and is cut here if one is read.
  const levels = new Map<string, number>();
  const levelOf = (id: string, path: Set<string>): number => {
    if (levels.has(id)) return levels.get(id)!;
    if (path.has(id)) return 0;
    path.add(id);
    const level = (held.get(id) || []).reduce((deepest, row) => Math.max(deepest, levelOf(row.investeeId, path) + 1), 0);
    path.delete(id);
    levels.set(id, level);
    return level;
  };
  const locked = (id: string) => { const row = entity.get(id); return Boolean(row?.lockedThrough && row.lockedThrough >= read.to); };

  const steps = read.entities.map((row) => {
    const holds = (held.get(row.id) || []).map((holding) => {
      const investee = entity.get(holding.investeeId)!;
      const share = Number(holding.share) || 0;
      // A holding at cost picks up no result, and an entity whose books are kept elsewhere has nothing to lock here.
      const needsPickup = holding.method !== 'COST' && investee.keptHere;
      const waitingOn = !investee.keptHere ? null : !locked(holding.investeeId) ? `Lock ${name(holding.investeeId)} through ${read.to}` : needsPickup && !holding.pickedUp ? `Book the pickup from ${name(holding.investeeId)}` : null;
      return { investeeId: holding.investeeId, investee: name(holding.investeeId), method: holding.method, methodLabel: HOLDING_METHOD_LABELS[holding.method] || holding.method, sharePercent: Math.round(share * 1e6) / 1e4, investeeLocked: locked(holding.investeeId), pickedUp: Boolean(holding.pickedUp), needsPickup, waitingOn };
    });
    const waitingOn = holds.map((item) => item.waitingOn).filter((item): item is string => Boolean(item));
    const standing: CloseStanding = !row.keptHere ? 'OUTSIDE' : locked(row.id) ? 'LOCKED' : waitingOn.length ? 'WAITING' : 'READY';
    return {
      id: row.id, name: name(row.id), isThisFund: row.id === read.bookId, canSee: row.canSee !== false, level: levelOf(row.id, new Set()),
      lockedThrough: row.lockedThrough, standing, standingLabel: CLOSE_STANDING_LABELS[standing],
      holds, waitingOn: standing === 'LOCKED' || standing === 'OUTSIDE' ? [] : waitingOn,
      /** Locked while something it holds was not: its pickup may carry figures that have since moved. */
      lockedEarly: standing === 'LOCKED' && waitingOn.length > 0,
      canSeeBook: row.canSee !== false && row.keptHere,
    };
  }).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((row, index) => ({ ...row, step: index + 1 }));

  const next = steps.filter((row) => row.standing === 'READY');
  const count = (standing: CloseStanding) => steps.filter((row) => row.standing === standing).length;
  const flags = steps.filter((row) => row.lockedEarly).map((row) => `${row.name} is locked through ${read.to} before what it holds was ready: ${row.holds.map((item) => item.waitingOn).filter(Boolean).join('; ')}.`);
  return {
    to: read.to,
    alone: steps.length <= 1,
    steps,
    next: next.map((row) => ({ id: row.id, name: row.name })),
    /** Pickups that can be booked now: the investee is locked through the end day and the holder has not picked it up. */
    readyPickups: steps.flatMap((row) => row.holds.filter((item) => item.needsPickup && item.investeeLocked && !item.pickedUp).map((item) => ({ holderId: row.id, holder: row.name, investeeId: item.investeeId, investee: item.investee }))),
    totals: { entities: steps.length, locked: count('LOCKED'), ready: count('READY'), waiting: count('WAITING'), outside: count('OUTSIDE'), levels: steps.reduce((deepest, row) => Math.max(deepest, row.level), 0) + 1 },
    done: steps.every((row) => row.standing === 'LOCKED' || row.standing === 'OUTSIDE'),
    flags,
  };
}
export type CloseOrderStory = NonNullable<ReturnType<typeof closeOrderStory>>;

/**
 * Why a book's month cannot be submitted or closed yet: something it holds is not locked through
 * the month end, or its pickup is not booked. A note on the step lets it go ahead, and is kept
 * with the step as the reason.
 */
export function holderCloseRefusal(story: CloseOrderStory | null | undefined, note: string | null | undefined): string | null {
  if (!story || story.alone || (note || '').trim()) return null;
  const waiting = story.steps.find((row) => row.isThisFund)?.holds.map((item) => item.waitingOn).filter((item): item is string => Boolean(item)) || [];
  if (!waiting.length) return null;
  return `This book holds ${waiting.length === 1 ? 'an entity that is' : 'entities that are'} not ready for ${story.to}: ${waiting.join('; ')}. Do that first (Fund, Close order shows the order), or give a note saying why this month goes ahead without it.`;
}
