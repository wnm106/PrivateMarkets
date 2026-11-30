import { flattenStory, type StoryMove } from './brief-focus';

/**
 * A brief reads top down: each followed fund (or CLO, or deal) is one card, and
 * its drill-in goes from the fund to its issuers to its positions:
 *
 *   Fund summary              NAV, returns, deployment and pacing, liquidity
 *   Issuer financial review   borrowers the fund holds that reported new financials
 *   Positional movement       positions whose move matters to the fund's NAV
 *   Limits and concentration  exposure against limits, CLO tests and drift
 *   Investors and capital     commitments, calls, distributions, capital accounts
 *   Close and data            NAV statement review, filings, files
 *
 * A position is judged by what it does to its fund, not by its own move: a
 * mark that moved 3% on a position worth 0.1% of NAV is not news. Smaller moves
 * are rolled into one line per fund.
 */

export type BriefLevel = 'FUND' | 'ISSUERS' | 'POSITIONS' | 'LIMITS' | 'INVESTORS' | 'CLOSE';

export const BRIEF_LEVELS: Array<{ code: BriefLevel; title: string; description: string }> = [
  { code: 'FUND', title: 'Fund summary', description: 'NAV, returns, deployment and pacing, liquidity: the fund as a whole.' },
  { code: 'ISSUERS', title: 'Issuer financial review', description: 'The borrowers this fund holds that reported new financials, quarter over quarter and year over year, with covenant headroom.' },
  { code: 'POSITIONS', title: 'Positional movement', description: 'Positions whose move changed the fund’s NAV by at least the threshold, and the rest rolled up.' },
  { code: 'LIMITS', title: 'Limits and concentration', description: 'Exposure against limits, compliance and CLO tests, and drift.' },
  { code: 'INVESTORS', title: 'Investors and capital', description: 'Commitments, calls and distributions, capital accounts.' },
  { code: 'CLOSE', title: 'Close and data', description: 'NAV statement review, filings and files.' },
];

export const LEVEL_TITLE: Record<BriefLevel, string> = Object.fromEntries(BRIEF_LEVELS.map((level) => [level.code, level.title])) as Record<BriefLevel, string>;
export const LEVEL_ORDER: BriefLevel[] = BRIEF_LEVELS.map((level) => level.code);

/** Where a focus area's fund-level figures go. Its list rows (positions, holdings) go to POSITIONS when the area is about value. */
const AREA_LEVEL: Record<string, BriefLevel> = {
  RETURNS: 'FUND',
  DEPLOYMENT: 'FUND',
  LIQUIDITY: 'FUND',
  CREDIT: 'ISSUERS',
  CONCENTRATION: 'LIMITS',
  CLO_DRIFT: 'LIMITS',
  INVESTORS: 'INVESTORS',
  CLOSE: 'CLOSE',
};
const VALUE_AREAS = new Set(['RETURNS', 'DEPLOYMENT']);

/** The level of one move: a fund figure, or a row of a list (a position, a holding, an investor). */
export function levelOf(areaCode: string, move: StoryMove): BriefLevel {
  const base = AREA_LEVEL[areaCode] || 'FUND';
  const isRow = move.path.includes('[');
  return isRow && VALUE_AREAS.has(areaCode) ? 'POSITIONS' : base;
}

/** Fields that hold a row's value in dollars. */
const AMOUNT_FIELD = /^(fairValue|marketValue|amount|par|parAmount|value|nav|commitment|exposure|cost)$/i;
/** Top-level fields that are the fund's size, in order of preference. */
const BASIS_FIELDS = ['nav', 'investmentsFairValue', 'totalPar', 'collateralPar', 'par', 'fairValue'];

/** The fund's size from its tabs (NAV first), for judging a position's move. Null when none is published. */
export function fundBasis(tabs: Record<string, { data?: unknown } | undefined>): number | null {
  for (const field of BASIS_FIELDS) {
    for (const tab of Object.values(tabs)) {
      const data = tab?.data;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const value = (data as Record<string, unknown>)[field];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
      }
    }
  }
  return null;
}

function rowOf(path: string): string | null {
  return path.match(/^(.*?\[[^\]]+\])/)?.[1] ?? null;
}

/** A row's dollar value in one reading: its first amount field. */
function rowAmount(flat: Map<string, number | string>, row: string): number | null {
  for (const [path, value] of flat) {
    if (!path.startsWith(`${row}.`) || typeof value !== 'number') continue;
    const field = path.slice(row.length + 1);
    if (!field.includes('.') && !field.includes('[') && AMOUNT_FIELD.test(field)) return value;
  }
  return null;
}

export interface RolledUp {
  count: number;
  /** The net change in dollars of the rows rolled up, where they have an amount. */
  net: number;
}

/**
 * Row moves judged against the fund: a row is kept when its dollar change (or its
 * whole value, for a new or gone row) is at least `minNavBps` of the fund's basis,
 * or when its status changed. The rest are counted and netted. Without a basis
 * every move is kept, as before.
 */
export function judgeRows(
  moves: StoryMove[],
  before: unknown,
  after: unknown,
  basis: number | null,
  minNavBps: number,
): { kept: StoryMove[]; rolledUp: RolledUp } {
  const rolledUp: RolledUp = { count: 0, net: 0 };
  if (!basis) return { kept: moves, rolledUp };
  const a = flattenStory(before);
  const b = flattenStory(after);
  const floor = (basis * minNavBps) / 10_000;
  const verdict = new Map<string, { keep: boolean; delta: number }>();
  const judge = (row: string, kind: StoryMove['kind']) => {
    const known = verdict.get(row);
    if (known) return known;
    const was = rowAmount(a, row);
    const now = rowAmount(b, row);
    const delta = kind === 'added' ? now ?? 0 : kind === 'removed' ? -(was ?? 0) : (now ?? 0) - (was ?? 0);
    const result = { keep: Math.abs(delta) >= floor, delta };
    verdict.set(row, result);
    return result;
  };
  const kept: StoryMove[] = [];
  const counted = new Set<string>();
  for (const move of moves) {
    const row = rowOf(move.path);
    if (!row || move.kind === 'status') {
      kept.push(move);
      continue;
    }
    const { keep, delta } = judge(row, move.kind);
    if (keep) kept.push(move);
    else if (!counted.has(row)) {
      counted.add(row);
      rolledUp.count += 1;
      rolledUp.net += delta;
    }
  }
  return { kept, rolledUp };
}

/** The default floor: a position matters when it moves the fund's NAV by this many basis points. */
export const DEFAULT_MIN_NAV_BPS = 5;

/** Issuer names a fund's tabs list: its exposure by issuer and each position's issuer, with the amount held. */
export function issuersHeld(tabs: Record<string, { data?: unknown } | undefined>): Map<string, number> {
  const held = new Map<string, number>();
  const add = (name: unknown, amount: unknown) => {
    if (typeof name !== 'string' || !name.trim()) return;
    const key = name.trim().toLowerCase();
    held.set(key, (held.get(key) ?? 0) + (typeof amount === 'number' && Number.isFinite(amount) ? amount : 0));
  };
  const exposure = tabs.exposure?.data as Record<string, unknown> | undefined;
  const byIssuer = exposure && Array.isArray(exposure.byIssuer) ? (exposure.byIssuer as Array<Record<string, unknown>>) : [];
  for (const row of byIssuer) add(row.label, row.amount);
  if (byIssuer.length === 0) {
    for (const tab of Object.values(tabs)) {
      const data = tab?.data as Record<string, unknown> | undefined;
      const rows = data && Array.isArray(data.positions) ? (data.positions as Array<Record<string, unknown>>) : data && Array.isArray(data.holdings) ? (data.holdings as Array<Record<string, unknown>>) : [];
      for (const row of rows) add(row.issuer ?? row.obligor, row.fairValue ?? row.par);
    }
  }
  return held;
}

const LEGAL_SUFFIX = /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|lp|llp|sa|ag|gmbh|holdings?|group)\b/g;

/** A company name without punctuation and legal suffixes, so "Brightwater Health, Inc." and "Brightwater Health" are one name. */
export function companyKey(name: string): string {
  return name.toLowerCase().replace(/[.,]/g, ' ').replace(LEGAL_SUFFIX, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Whether a borrower is one of the issuers a fund holds, by name. Only legal suffixes and punctuation may differ: "Brightwater" is not "Brightwater Health". */
export function holdsIssuer(held: Map<string, number>, borrower: string): { amount: number } | null {
  const key = companyKey(borrower);
  if (!key) return null;
  let amount: number | null = null;
  for (const [issuer, value] of held) if (companyKey(issuer) === key) amount = (amount ?? 0) + value;
  return amount === null ? null : { amount };
}
