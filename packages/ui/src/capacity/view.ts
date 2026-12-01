/**
 * Where a fund stands on a compliance rule, read from the capacity the
 * allocation preview already loads: the current figure, the room left for
 * this deal, and the figure once this allocation is in. No positions are
 * written and no rule is run.
 *
 * The one reader of capacity readings: the deal page's allocation (apps/web)
 * and surfaces (the OCIO deal page) both read them here. Pure TypeScript, so
 * it loads in the web app, the MCP server and the worker.
 */

export interface CapacityReading {
  fundId: string;
  ruleCode: string;
  ruleName: string;
  groupValue?: string | null;
  /** What a group of the rule is called (Issuer, Sector), from the rule itself. */
  groupLabel?: string | null;
  /** MAX: stay at or below the limit. MIN: stay at or above it. Missing is MAX. */
  limitDirection?: string | null;
  trancheIds: string[];
  room: number;
  numerator?: number | null;
  denominator?: number | null;
  hardLimit?: number | null;
  softLimit?: number | null;
  resultUnit?: string | null;
  denominatorGrows: boolean;
}

export type CapacityTone = 'ok' | 'near' | 'breach' | 'na' | 'blocked';

export interface CapacityStanding {
  reading: CapacityReading;
  /** The fund that holds the reading, when it is not the fund asked about (a sleeve of a portfolio). */
  ownerId: string | null;
  /** The figure on the booked book, in the rule's unit. Null when the rule reports only room. */
  current: number | null;
  /** The figure with this allocation in. */
  proForma: number | null;
  /** What this allocation places in the tranches the rule counts. */
  used: number;
  /** used over room. Above 1 when the allocation takes more than the room. */
  roomUsed: number | null;
  /** proForma over the hard limit, the gauge's fill. */
  utilisation: number | null;
  tone: CapacityTone;
  label: string;
  currentTone: CapacityTone;
  currentLabel: string;
  /**
   * A limit set on some of a portfolio's sub-portfolios, shown on the
   * portfolio. It binds that sub-portfolio only: the portfolio's other
   * sub-portfolios may still take the security.
   */
  sleeveOnly: boolean;
  /** A limit of 0 set on every sub-portfolio of the portfolio: the portfolio may not hold it at all. */
  everySleeve: boolean;
}

function scale(unit?: string | null): number {
  return unit === 'PERCENTAGE' ? 100 : 1;
}

function isShare(unit?: string | null): boolean {
  return unit === 'PERCENTAGE' || unit === 'RATIO';
}

/** The figure the rule reports for a numerator and denominator. */
export function figure(reading: CapacityReading, added: number): number | null {
  if (reading.numerator == null) return null;
  const numerator = reading.numerator + added;
  if (!isShare(reading.resultUnit)) return numerator;
  if (reading.denominator == null) return null;
  const denominator = reading.denominator + (reading.denominatorGrows ? added : 0);
  if (denominator <= 0) return null;
  return (numerator / denominator) * scale(reading.resultUnit);
}

/** A limit of 0: the fund may not hold this at all. */
export function isProhibition(reading: CapacityReading): boolean {
  return reading.hardLimit === 0;
}

/**
 * Breach and pass are decided exactly as compliance.evaluate_rule decides them:
 * a hard breach only when the figure is past the hard limit (above it for a
 * ceiling, below it for a floor), a soft breach only when it is past the soft
 * limit. A figure exactly at the limit passes. EPSILON only absorbs floating
 * point error in the sums made here; it is not a tolerance the evaluator has.
 *
 * "Near" and "At limit" are warnings within a pass. They never turn a figure
 * the evaluator passes into a breach.
 */
const EPSILON = 1e-9;
const NEAR_SHARE = 0.85;
const AT_LIMIT_SHARE = 0.995;

function past(value: number, limit: number, direction: 'MAX' | 'MIN'): boolean {
  const slack = EPSILON * Math.max(1, Math.abs(limit));
  return direction === 'MIN' ? value < limit - slack : value > limit + slack;
}

export function standingTone(value: number | null, reading: CapacityReading): { tone: CapacityTone; label: string } {
  if (isProhibition(reading)) {
    return value != null && value > 1e-6 ? { tone: 'breach', label: 'Not permitted, held' } : { tone: 'blocked', label: 'Not permitted' };
  }
  if (value == null || reading.hardLimit == null) return { tone: 'na', label: 'Not measured' };
  const hard = reading.hardLimit;
  const soft = reading.softLimit;
  if (reading.limitDirection === 'MIN') {
    // A floor: the figure must stay at or above the limit.
    if (past(value, hard, 'MIN')) return { tone: 'breach', label: 'Below limit' };
    if (value <= hard / AT_LIMIT_SHARE) return { tone: 'near', label: 'At limit' };
    if (soft != null && past(value, soft, 'MIN')) return { tone: 'near', label: 'Below soft limit' };
    if (value <= hard / NEAR_SHARE) return { tone: 'near', label: 'Near limit' };
    return { tone: 'ok', label: 'Within limit' };
  }
  if (past(value, hard, 'MAX')) return { tone: 'breach', label: 'Over limit' };
  if (value >= hard * AT_LIMIT_SHARE) return { tone: 'near', label: 'At limit' };
  if (soft != null && past(value, soft, 'MAX')) return { tone: 'near', label: 'Over soft limit' };
  if (value >= hard * NEAR_SHARE) return { tone: 'near', label: 'Near limit' };
  return { tone: 'ok', label: 'Within limit' };
}

export function standing(reading: CapacityReading, used: number, ownerId: string | null = null): CapacityStanding {
  const current = figure(reading, 0);
  const proForma = figure(reading, used);
  const roomUsed = reading.room > 0 ? used / reading.room : used > 0 ? Number.POSITIVE_INFINITY : 0;
  const now = standingTone(current, reading);
  let after = standingTone(proForma, reading);
  // A rule that reports only room (a composite ratio) is read from the room.
  // Using exactly the room passes, as the evaluator passes a figure at the limit.
  if (proForma == null && !isProhibition(reading)) {
    const slack = EPSILON * Math.max(1, Math.abs(reading.room));
    if (used > reading.room + slack) after = { tone: 'breach', label: reading.room <= 0 ? 'No room' : 'Over limit' };
    else if (reading.room <= 0 || roomUsed >= AT_LIMIT_SHARE) after = { tone: 'near', label: 'At limit' };
    else if (roomUsed >= NEAR_SHARE) after = { tone: 'near', label: 'Near limit' };
    else after = { tone: 'ok', label: 'Within limit' };
  }
  const utilisation = isProhibition(reading)
    ? 1
    : proForma != null && reading.hardLimit
      ? (reading.limitDirection === 'MIN' ? (proForma > 0 ? reading.hardLimit / proForma : 1) : proForma / reading.hardLimit)
      : Number.isFinite(roomUsed) ? roomUsed : 1;
  return {
    reading,
    ownerId,
    current,
    proForma,
    used,
    roomUsed: Number.isFinite(roomUsed) ? roomUsed : null,
    utilisation,
    tone: after.tone,
    label: after.label,
    currentTone: now.tone,
    currentLabel: now.label,
    sleeveOnly: false,
    everySleeve: false,
  };
}

interface FundAmounts {
  fundId: string;
  parentFundId?: string | null;
  cells: Array<{ trancheId: string; amount: number }>;
}

function usedBy(fund: FundAmounts | undefined, trancheIds: string[]): number {
  if (!fund) return 0;
  return fund.cells.filter((cell) => trancheIds.includes(cell.trancheId)).reduce((total, cell) => total + (cell.amount || 0), 0);
}

const TONE_RANK: Record<CapacityTone, number> = { breach: 0, blocked: 1, near: 2, ok: 3, na: 4 };

/**
 * The fund's own readings, then its sleeves' readings for rules the fund has
 * none of, as the deal surface shows a limit set only on a sleeve. The
 * tightest come first.
 *
 * A sleeve's limit binds that sleeve, not the portfolio. A limit of 0 on some
 * sleeves reads as theirs ("Sub-portfolio only", after every limit that binds
 * the portfolio), since the other sleeves may still take the security. Only a
 * limit of 0 on every sleeve reads as the portfolio's own "Not permitted".
 */
export function standingsForFund(
  fundId: string,
  readings: CapacityReading[],
  funds: FundAmounts[],
): CapacityStanding[] {
  const byId = new Map(funds.map((fund) => [fund.fundId, fund]));
  const own = readings.filter((reading) => reading.fundId === fundId);
  const covered = new Set(own.map((reading) => reading.ruleCode));
  const sleeves = new Set(funds.filter((fund) => fund.parentFundId === fundId && fund.fundId !== fundId).map((fund) => fund.fundId));
  const extra = readings.filter((reading) => sleeves.has(reading.fundId) && !covered.has(reading.ruleCode));
  const key = (reading: CapacityReading) => `${reading.ruleCode}|${reading.groupValue ?? ''}`;
  const bannedIn = new Map<string, Set<string>>();
  for (const reading of extra) {
    if (!isProhibition(reading)) continue;
    const set = bannedIn.get(key(reading)) || new Set<string>();
    set.add(reading.fundId);
    bannedIn.set(key(reading), set);
  }
  const shown = new Set<string>();
  const fromSleeves: CapacityStanding[] = [];
  for (const reading of extra) {
    const item = standing(reading, usedBy(byId.get(reading.fundId), reading.trancheIds), reading.fundId);
    if (!isProhibition(reading)) {
      fromSleeves.push({ ...item, sleeveOnly: true });
      continue;
    }
    if ((bannedIn.get(key(reading))?.size ?? 0) >= sleeves.size) {
      // Banned on every sleeve: the portfolio cannot hold it. Shown once.
      if (shown.has(key(reading))) continue;
      shown.add(key(reading));
      const used = [...sleeves].reduce((total, id) => total + usedBy(byId.get(id), reading.trancheIds), 0);
      fromSleeves.push({ ...standing(reading, used), everySleeve: true });
      continue;
    }
    fromSleeves.push({ ...item, sleeveOnly: true, tone: item.tone === 'breach' ? 'breach' : 'na', label: item.tone === 'breach' ? item.label : 'Sub-portfolio only' });
  }
  return [
    ...own.map((reading) => standing(reading, usedBy(byId.get(fundId), reading.trancheIds))),
    ...fromSleeves,
  ].sort((left, right) => (
    TONE_RANK[left.tone] - TONE_RANK[right.tone]
    || Number(left.sleeveOnly) - Number(right.sleeveOnly)
    || (right.utilisation ?? 0) - (left.utilisation ?? 0)
  ));
}

export interface RoomLine {
  standing: CapacityStanding;
  /** Room before this allocation. */
  room: number;
  /** What this allocation places in the tranches the rule counts. */
  used: number;
  /** Room left after this allocation. Negative when the allocation goes past the limit. */
  left: number;
  /** The tranches the rule counts, when it does not count every tranche the fund is offered. */
  partialTrancheIds: string[] | null;
}

export interface TightestRoom extends RoomLine {
  /**
   * Limits that count only some tranches and leave less room than the
   * headline: each caps those tranches, not the fund. Tightest first, one per
   * set of tranches.
   */
  trancheCaps: RoomLine[];
}

/**
 * The most constraining headroom for a fund: the least room before this
 * allocation, across the limits that bind the fund and count every tranche it
 * is offered. That is the most the fund can be allocated on this deal,
 * whatever the grid places now. A limit that counts only some tranches (an
 * unfunded-commitment limit on the revolver) caps those tranches instead, and
 * is listed under the headline when it is tighter. When no limit counts every
 * tranche, the tightest one is the headline. A limit of 0 (a ban, which
 * always has no room) and a limit set on one sub-portfolio only (which does
 * not cap the portfolio) are left out; they are listed on their own. Null
 * when no limit gives room.
 */
export function tightestRoom(standings: CapacityStanding[], offeredTrancheIds: string[]): TightestRoom | null {
  const lines: RoomLine[] = [];
  for (const item of standings) {
    if (item.sleeveOnly || isProhibition(item.reading) || !Number.isFinite(item.reading.room)) continue;
    const room = Math.max(0, item.reading.room);
    const counted = new Set(item.reading.trancheIds);
    const partial = offeredTrancheIds.length > 0 && offeredTrancheIds.some((id) => !counted.has(id));
    lines.push({ standing: item, room, used: item.used, left: room - item.used, partialTrancheIds: partial ? offeredTrancheIds.filter((id) => counted.has(id)) : null });
  }
  const tightest = (list: RoomLine[]) => [...list].sort((left, right) => left.room - right.room || left.left - right.left)[0] || null;
  const whole = lines.filter((line) => !line.partialTrancheIds);
  const head = tightest(whole.length ? whole : lines);
  if (!head) return null;
  const caps = new Map<string, RoomLine>();
  for (const line of lines) {
    if (line === head || !line.partialTrancheIds || line.room >= head.room) continue;
    const key = [...line.partialTrancheIds].sort().join(',');
    const known = caps.get(key);
    if (!known || line.room < known.room) caps.set(key, line);
  }
  return { ...head, trancheCaps: [...caps.values()].sort((left, right) => left.room - right.room) };
}

/** The bans that bind the fund itself: a limit of 0 on it, or on every sub-portfolio. */
export function fundBans(standings: CapacityStanding[]): CapacityStanding[] {
  return standings.filter((item) => isProhibition(item.reading) && !item.sleeveOnly);
}

/** A rule's figure in its unit. */
export function formatReading(value: number | null | undefined, unit?: string | null): string {
  if (value == null || Number.isNaN(value)) return '—';
  if (unit === 'PERCENTAGE') return `${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  if (unit === 'CURRENCY') return money(value);
  if (unit === 'COUNT') return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Dollars as $M, two decimals. */
export function money(value: number): string {
  return `$${(value / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
}

/**
 * The limits an allocation goes past for one fund: its own readings, and limits of 0 on every
 * sub-portfolio, where this allocation places more than the room left. A limit set on one
 * sub-portfolio only binds that sub-portfolio and is read on its own row.
 */
export function overRoom(standings: CapacityStanding[]): CapacityStanding[] {
  return standings.filter((item) => !item.sleeveOnly && item.used > Math.max(0, item.reading.room) + 0.5);
}
