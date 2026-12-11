/**
 * The one interpreter for how a holder accounts for an entity it holds (docs/FUND_ACCOUNTING.md,
 * section 3): what a period's pickup books in the holder's book under each method. Pure. The
 * records and rules are in supabase/migrations/20270110150000_accounting_entity_holdings.sql.
 *
 *   FAIR_VALUE     the stake at its share of the investee's net assets; the change, after the
 *                  capital that moved between them, is one line of unrealized change.
 *   EQUITY_PICKUP  cost plus the holder's share of the investee's net result, as one line.
 *   PASS_THROUGH   the holder's share of each class of the investee's income and expense, kept
 *                  apart on the same accounts, beside the one asset.
 *   COST           what was put in less taken out; no result is picked up.
 *
 * Lines are debit positive and add to zero. Roles are data: the holder's account map says where
 * each goes; a pass-through line names the investee's own account.
 */
export const HOLDING_METHODS = ['FAIR_VALUE', 'EQUITY_PICKUP', 'PASS_THROUGH', 'COST'] as const;
export type HoldingMethod = (typeof HOLDING_METHODS)[number];
export const HOLDING_METHOD_LABELS: Record<HoldingMethod, string> = { FAIR_VALUE: 'Fair value', EQUITY_PICKUP: 'Equity pickup', PASS_THROUGH: 'Pass-through', COST: 'Cost' };
export const HOLDING_METHOD_MEANING: Record<HoldingMethod, string> = {
  FAIR_VALUE: "One asset at the holder's share of the investee's net assets. The change is unrealized.",
  EQUITY_PICKUP: "One asset at cost plus the holder's share of the investee's net result, which is one line: equity in earnings.",
  PASS_THROUGH: "The holder's share of each class of the investee's income and expense, kept apart as if earned directly, beside the one asset.",
  COST: 'What was put in less what was taken out. No result is picked up.',
};

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;

export interface InvesteeFigures {
  openingNetAssets: number;
  closingNetAssets: number;
  /** What the investee's owners put in less took out in the period. */
  capital: number;
  /** The period's result by account: income positive, expense negative. */
  result: Array<{ account: string; name: string; type: string; amount: number }>;
  lockedThrough: string | null;
}

export interface PickupInput {
  method: HoldingMethod;
  /** The fraction of the investee held. */
  share: number;
  figures: InvesteeFigures;
  /** The holder's carrying amount booked before the period. */
  carryingBefore: number;
  /** What the holder itself put in less took out in the period. */
  capital: number;
}

export interface PickupLine { role: string; label: string; amount: number }

/** A period's pickup: the lines it books, the carrying amount after, and how each figure was reached. */
export function pickup(input: PickupInput) {
  const { method, share, figures } = input;
  const capital = round(input.capital);
  const before = round(input.carryingBefore);
  const netResult = round(figures.result.reduce((sum, row) => sum + row.amount, 0));
  const lines: PickupLine[] = [];
  let income = 0;
  let steps: Array<{ label: string; value: number }> = [];
  if (method === 'FAIR_VALUE') {
    const closing = round(figures.closingNetAssets * share);
    const change = round(closing - before);
    income = round(change - capital);
    steps = [{ label: "Investee's net assets at the end", value: figures.closingNetAssets }, { label: '× Share held', value: share }, { label: '= Stake at the end', value: closing }, { label: '− Carrying amount before', value: before }, { label: '− Capital put in less taken out', value: capital }, { label: '= Change in value', value: income }];
    if (income !== 0) lines.push({ role: 'AFFILIATE_UNREALIZED', label: 'Change in value of the stake', amount: -income });
  } else if (method === 'EQUITY_PICKUP') {
    income = round(netResult * share);
    steps = [{ label: "Investee's net result", value: netResult }, { label: '× Share held', value: share }, { label: '= Equity in earnings', value: income }];
    if (income !== 0) lines.push({ role: 'EQUITY_IN_EARNINGS', label: 'Equity in earnings', amount: -income });
  } else if (method === 'PASS_THROUGH') {
    for (const row of figures.result) {
      const amount = round(row.amount * share);
      if (amount === 0) continue;
      income = round(income + amount);
      lines.push({ role: row.account, label: `${row.account} ${row.name}`, amount: -amount });
    }
    steps = [{ label: "Investee's net result, by class", value: netResult }, { label: '× Share held', value: share }, { label: '= Picked up, each class apart', value: income }];
  }
  if (capital !== 0) lines.push({ role: 'AFFILIATE_CAPITAL', label: 'Capital put in less taken out', amount: -capital });
  const moved = round(income + capital);
  if (moved !== 0) lines.unshift({ role: 'AFFILIATE_INVESTMENT', label: 'Investment in the entity', amount: moved });
  const total = round(lines.reduce((sum, line) => sum + line.amount, 0));
  return { method, income, capital, carryingBefore: before, carryingAfter: round(before + moved), investeeNetResult: netResult, shareOfNetAssets: round(figures.closingNetAssets * share), lines, balances: total === 0, steps };
}
export type Pickup = ReturnType<typeof pickup>;

export interface StructureRead {
  from: string;
  to: string;
  canManage: boolean;
  investmentAccount: string | null;
  holds: Array<{
    investeeId: string; investee: string; method: HoldingMethod; share: number; startsOn: string; note: string | null; canSee: boolean; keptHere: boolean;
    figures: InvesteeFigures | null; carrying: number; carryingBefore: number;
    /** Read at a past Known and the investee's books as known then are not worked out yet: no figures. */
    knownRunMissing?: boolean;
    pickups: Array<{ periodEnd: string; from: string | null; method: string | null; amount: number; version: number; bookedAt: string }>;
  }>;
  heldBy: Array<{ holderId: string; holder: string; canSee?: boolean; method: HoldingMethod; share: number; startsOn: string }>;
  entities: Array<{ id: string; name: string }>;
}

/** A book's place in the structure: what it holds with each period's pickup worked out, and who holds it. */
export function structureStory(read: StructureRead | null | undefined) {
  if (!read) return null;
  const holds = read.holds.map((row) => {
    const share = Number(row.share) || 0;
    const figures = row.figures ? { ...row.figures, openingNetAssets: Number(row.figures.openingNetAssets) || 0, closingNetAssets: Number(row.figures.closingNetAssets) || 0, capital: Number(row.figures.capital) || 0, result: (row.figures.result || []).map((item) => ({ ...item, amount: Number(item.amount) || 0 })) } : null;
    const assumedCapital = figures ? round(figures.capital * share) : 0;
    const worked = figures ? pickup({ method: row.method, share, figures, carryingBefore: Number(row.carryingBefore) || 0, capital: assumedCapital }) : null;
    const booked = row.pickups.find((item) => item.periodEnd === read.to) || null;
    const locked = Boolean(figures?.lockedThrough && figures.lockedThrough >= read.to);
    const waitingOn = !row.canSee ? 'You cannot see this entity\'s books.' : !row.keptHere ? 'Its books are not kept here on this basis, so there is nothing to pick up from.' : !locked ? `Lock ${row.investee} through ${read.to} first: a pickup carries figures that can no longer move.` : null;
    return {
      investeeId: row.investeeId, investee: row.investee, method: row.method, methodLabel: HOLDING_METHOD_LABELS[row.method], share, sharePercent: round(share * 100), since: row.startsOn, note: row.note,
      investeeNetAssets: figures ? figures.closingNetAssets : null,
      investeeLockedThrough: figures?.lockedThrough || null,
      carrying: round(Number(row.carrying) || 0),
      pickup: worked,
      assumedCapital,
      booked: booked ? { periodEnd: booked.periodEnd, amount: Number(booked.amount) || 0, version: booked.version, bookedAt: booked.bookedAt } : null,
      canBook: Boolean(read.canManage && worked && worked.lines.length >= 2 && !waitingOn),
      waitingOn,
      pickups: row.pickups,
    };
  });
  return {
    period: { from: read.from, to: read.to },
    canManage: Boolean(read.canManage),
    holds,
    heldBy: read.heldBy.map((row) => ({ ...row, share: Number(row.share) || 0, sharePercent: round((Number(row.share) || 0) * 100), methodLabel: HOLDING_METHOD_LABELS[row.method] })),
    heldByOthers: round(read.heldBy.reduce((sum, row) => sum + (Number(row.share) || 0), 0) * 100),
    totals: { entitiesHeld: holds.length, carrying: round(holds.reduce((sum, row) => sum + row.carrying, 0)), toPickUp: round(holds.reduce((sum, row) => sum + (row.pickup && !row.booked ? row.pickup.income : 0), 0)), waiting: holds.filter((row) => row.waitingOn).length },
    entities: read.entities,
  };
}
export type StructureStory = NonNullable<ReturnType<typeof structureStory>>;
