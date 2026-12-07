/**
 * What a brief pays attention to, and what counts as material.
 *
 * A focus area is a question a reader keeps asking of their book: how are
 * returns moving, what did we deploy and realize, how are the companies doing.
 * Each area names
 *   - the surface tabs that already tell its story (read with read_surface,
 *     the same builders the pages publish), compared at two dates;
 *   - the field sections that count (attribute display sections), so a change
 *     to a contract, a memo or an identifier is not news to a portfolio manager;
 *   - when a move is material: a relative change, or a change in points for
 *     figures that are already rates, shares or multiples. A change of status
 *     (PASS to SOFT_BREACH) is always material.
 *
 * Personas (brief-personas.ts) turn areas on by default; a person can turn
 * them on or off, pin them (always a card) and change the thresholds. Their
 * choices are rows in ops.brief_focus.
 */

export type FocusCompare = 'WINDOW' | 'QUARTER' | 'YEAR';
export const FOCUS_COMPARES: FocusCompare[] = ['WINDOW', 'QUARTER', 'YEAR'];

/** Extra evidence the worker gathers when an area is on. BORROWER_FINANCIALS: new borrower financials, quarter over quarter and year over year (brief-credit-pass.ts). */
export type FocusPassCode = 'BORROWER_FINANCIALS';
export const FOCUS_PASSES: FocusPassCode[] = ['BORROWER_FINANCIALS'];

export interface FocusArea {
  code: string;
  name: string;
  description: string;
  /** Surface tab keys whose story this area compares (fund surface and CLO surface keys). */
  surfaceTabs: string[];
  /** Attribute display sections whose changes count for this area. */
  sections: string[];
  /** Kinds of record whose new records count for this area. */
  domains: string[];
  /** A move this large, relative to the earlier value, is material. Percent. */
  minChangePct: number;
  /** For rates, shares and multiples: a move of this many points (or turns) is material. */
  minChangePoints: number;
  /** What each surface tab is compared against. */
  compare: FocusCompare[];
  /** Extra evidence gathered when the area is on. */
  passes: FocusPassCode[];
}

export const FOCUS_AREAS: Record<string, FocusArea> = {
  RETURNS: {
    code: 'RETURNS',
    name: 'Returns and valuation',
    description: 'NAV, IRR, TVPI, DPI and marks: what moved, by how much, and why.',
    surfaceTabs: ['returns', 'nav', 'kpis'],
    sections: ['Returns', 'Valuation', 'Performance'],
    domains: ['FUND', 'NAV_STATEMENT', 'PRICE'],
    minChangePct: 1,
    minChangePoints: 0.25,
    compare: ['WINDOW', 'QUARTER'],
    passes: [],
  },
  DEPLOYMENT: {
    code: 'DEPLOYMENT',
    name: 'Deployment and realizations',
    description: 'New investments, fundings, repayments, sales and exits, and capital called against plan.',
    surfaceTabs: ['pacing', 'activity'],
    sections: ['Principal', 'Holding', 'Cost Basis', 'Funding', 'Capital', 'Terms'],
    domains: ['POSITION', 'DEAL', 'DEAL_TRANCHE', 'CASH_FLOW', 'SECURITY', 'ISSUER'],
    minChangePct: 1,
    minChangePoints: 0.5,
    compare: ['WINDOW', 'QUARTER'],
    passes: [],
  },
  CREDIT: {
    code: 'CREDIT',
    name: 'Company financials and covenants',
    description: 'New borrower financials quarter over quarter and year over year: revenue, EBITDA, leverage, coverage, covenant headroom.',
    // Borrower financials are read by the worker itself (the BORROWER_FINANCIALS pass), not from a surface tab.
    surfaceTabs: [],
    sections: ['Income statement', 'Balance sheet', 'Cash flow statement', 'Covenant', 'Highlights'],
    domains: ['STATEMENT_PERIOD', 'FINANCIAL_PERIOD', 'DEAL_COVENANT'],
    minChangePct: 5,
    minChangePoints: 0.25,
    compare: ['QUARTER', 'YEAR'],
    passes: ['BORROWER_FINANCIALS'],
  },
  CONCENTRATION: {
    code: 'CONCENTRATION',
    name: 'Concentration and limits',
    description: 'Sector, issuer and strategy exposure against limits, and compliance tests that moved toward or past a level.',
    surfaceTabs: ['exposure', 'indenture'],
    sections: ['40 Act', 'Mandate'],
    domains: [],
    minChangePct: 5,
    minChangePoints: 0.5,
    compare: ['WINDOW', 'QUARTER'],
    passes: [],
  },
  LIQUIDITY: {
    code: 'LIQUIDITY',
    name: 'Liquidity',
    description: 'Cash, facility availability, unfunded commitments and the cash forecast.',
    surfaceTabs: ['liquidity', 'liabilities'],
    sections: ['Liquidity', 'Funding'],
    domains: [],
    minChangePct: 5,
    minChangePoints: 1,
    compare: ['WINDOW', 'QUARTER'],
    passes: [],
  },
  INVESTORS: {
    code: 'INVESTORS',
    name: 'Investors and capital',
    description: 'Commitments, closes, calls and distributions, and capital accounts.',
    surfaceTabs: ['investors', 'accounts', 'activity'],
    sections: ['Capital', 'Close'],
    domains: ['INVESTOR', 'INVESTOR_COMMITMENT', 'CAPITAL_ACTIVITY', 'CAPITAL_ACCOUNT', 'FUND_CLOSE'],
    minChangePct: 1,
    minChangePoints: 0.5,
    compare: ['WINDOW', 'QUARTER'],
    passes: [],
  },
  CLO_DRIFT: {
    code: 'CLO_DRIFT',
    name: 'CLO portfolio drift',
    description: 'How a CLO’s collateral quality, spread and test cushions are drifting quarter to quarter.',
    surfaceTabs: ['drift', 'collateral'],
    sections: [],
    domains: ['CLO_NOTE_CLASS', 'CLO_ACCOUNT'],
    minChangePct: 2,
    minChangePoints: 0.25,
    compare: ['WINDOW'],
    passes: [],
  },
  CLOSE: {
    code: 'CLOSE',
    name: 'Close and data',
    description: 'NAV statement review, filings, and files that failed or wait for review.',
    surfaceTabs: ['review', 'filings'],
    sections: [],
    domains: ['NAV_STATEMENT', 'FUND_CLOSE'],
    minChangePct: 0,
    minChangePoints: 0,
    compare: ['WINDOW'],
    passes: [],
  },
};

export const FOCUS_AREA_CODES = Object.keys(FOCUS_AREAS);

/** A focus area as it applies to one person: the area, whether it is on, pinned, and their thresholds. */
export interface FocusChoice {
  area: FocusArea;
  enabled: boolean;
  /** Always a card, even when nothing material moved. */
  pinned: boolean;
  minChangePct: number;
  minChangePoints: number;
}

export interface FocusDefault {
  area: string;
  pinned?: boolean;
}

/** A person's saved row in ops.brief_focus. Null thresholds keep the area's own. */
export interface FocusRow {
  areaCode: string;
  enabled: boolean;
  pinned: boolean;
  minChangePct: number | null;
  minChangePoints: number | null;
}

/**
 * The persona's areas, overlaid with the person's own choices. An area they saved but the persona does not turn on is added.
 * `areas` is the client's set (brief-config.ts); an area it does not have is left out.
 */
export function resolveFocus(defaults: FocusDefault[], saved: FocusRow[] | null | undefined, areas: Record<string, FocusArea> = FOCUS_AREAS): FocusChoice[] {
  const rows = new Map((saved || []).filter((row) => areas[row.areaCode]).map((row) => [row.areaCode, row]));
  const codes = [...defaults.map((item) => item.area), ...[...rows.keys()].filter((code) => !defaults.some((item) => item.area === code))];
  const seen = new Set<string>();
  const out: FocusChoice[] = [];
  for (const code of codes) {
    const area = areas[code];
    if (!area || seen.has(code)) continue;
    seen.add(code);
    const row = rows.get(code);
    const fallback = defaults.find((item) => item.area === code);
    out.push({
      area,
      enabled: row ? row.enabled : !!fallback,
      pinned: row ? row.pinned : fallback?.pinned === true,
      minChangePct: row?.minChangePct ?? area.minChangePct,
      minChangePoints: row?.minChangePoints ?? area.minChangePoints,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Comparing a surface tab's story at two dates
// ---------------------------------------------------------------------------

/** Field names that hold rates, shares and multiples: their change is read in points, not percent. */
const POINT_FIELD = /pct|percent|share|rate|irr|yield|tvpi|dpi|rvpi|moic|multiple|leverage|cushion|coverage|margin|warf|was|wal|ratio|bps|spread/i;
/**
 * Fields that identify a row in a list, in order of preference. A bucket (an
 * industry, a rating, a measure in a series, a date) names its row, so a list
 * that is re-sorted is not read as every row moving. Only a row with none of
 * these is keyed by its place in the list.
 */
const ROW_KEYS = [
  'key', 'code', 'label', 'name', 'test', 'loan', 'investor', 'issuer', 'obligor', 'fund', 'id',
  'industry', 'sector', 'rating', 'bucket', 'measure', 'class', 'tranche', 'date', 'period',
];
const MAX_TEXT = 80;

function rowKey(row: Record<string, unknown>, index: number): string {
  for (const key of ROW_KEYS) {
    const value = row[key];
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number') return String(value);
  }
  return `#${index + 1}`;
}

/** One row key per row: a second row with the same key gets "#2", so neither overwrites the other. */
function rowKeys(items: unknown[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const key = item && typeof item === 'object' && !Array.isArray(item) ? rowKey(item as Record<string, unknown>, index) : `#${index + 1}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? key : `${key}#${count}`;
  });
}

/** Every figure and short text in a tab's data, by path. List rows are keyed by their label, so a row is compared with itself. */
export function flattenStory(value: unknown, path = '', out: Map<string, number | string> = new Map(), depth = 0): Map<string, number | string> {
  if (depth > 6 || value === null || value === undefined) return out;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out.set(path, value);
    return out;
  }
  if (typeof value === 'string') {
    if (value.length <= MAX_TEXT) out.set(path, value);
    return out;
  }
  if (typeof value === 'boolean') {
    out.set(path, value ? 'yes' : 'no');
    return out;
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, 200);
    const keys = rowKeys(items);
    items.forEach((item, index) => flattenStory(item, `${path}[${keys[index]}]`, out, depth + 1));
    return out;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) flattenStory(item, path ? `${path}.${key}` : key, out, depth + 1);
  }
  return out;
}

/** A row key with case, spacing and punctuation dropped: "Hotel, Gaming & Leisure" and HOTEL_GAMING_LEISURE are one row. */
const sameRow = (path: string) => path.replace(/\[([^\]]*)\]/g, (_match, key: string) => `[${key.toUpperCase().replace(/[^A-Z0-9#]/g, '')}]`);

/**
 * Both readings of a tab, flattened, with the earlier reading's row keys spelled
 * as the later one spells them. A value saved again as a code instead of its
 * label (the same industry) then lines up with itself.
 */
export function alignStories(before: unknown, after: unknown): { a: Map<string, number | string>; b: Map<string, number | string> } {
  const b = flattenStory(after);
  const spelled = new Map<string, string>();
  for (const path of b.keys()) spelled.set(sameRow(path), path);
  const a = new Map<string, number | string>();
  for (const [path, value] of flattenStory(before)) a.set(b.has(path) ? path : spelled.get(sameRow(path)) ?? path, value);
  return { a, b };
}

export interface StoryMove {
  path: string;
  before: number | string | null;
  after: number | string | null;
  /** Relative change in percent, for figures read relatively. */
  changePct: number | null;
  /** Change in points, for rates, shares and multiples. */
  changePoints: number | null;
  kind: 'changed' | 'added' | 'removed' | 'status';
}

/** Rows that are only labels, ids or row numbers are not news by themselves. */
const IDENTITY_FIELD = /(^|\.)(id|key|code|href|label|name)$/i;

/** A row's figures, field by field, as one string: two rows with the same figures read the same. */
function rowFigures(flat: Map<string, number | string>, row: string): string {
  const fields: string[] = [];
  for (const [path, value] of flat) {
    if (path.startsWith(`${row}.`) && typeof value === 'number') fields.push(`${path.slice(row.length + 1)}=${value}`);
  }
  return fields.sort().join(';');
}

/**
 * A row that is gone and a new row with the same figures, in the same list, is
 * one row under a new name (an industry saved as FIRE_FINANCE instead of its
 * label), not a sale and a purchase. Each such pair is dropped.
 */
function dropRelabelled(moves: StoryMove[], a: Map<string, number | string>, b: Map<string, number | string>): void {
  const list = (row: string) => row.replace(/\[[^\]]*\]$/, '');
  const added = new Map<string, number[]>();
  moves.forEach((move, index) => {
    if (move.kind !== 'added') return;
    const figures = rowFigures(b, move.path);
    if (!figures) return;
    const key = `${list(move.path)}|${figures}`;
    added.set(key, [...(added.get(key) ?? []), index]);
  });
  const drop = new Set<number>();
  moves.forEach((move, index) => {
    if (move.kind !== 'removed') return;
    const figures = rowFigures(a, move.path);
    const match = figures ? added.get(`${list(move.path)}|${figures}`) : undefined;
    if (!match?.length) return;
    drop.add(index);
    drop.add(match.shift()!);
  });
  for (let index = moves.length - 1; index >= 0; index -= 1) if (drop.has(index)) moves.splice(index, 1);
}

/** What moved between two readings of a tab, kept only where it clears the thresholds. Largest moves first. */
export function materialMoves(before: unknown, after: unknown, thresholds: { minChangePct: number; minChangePoints: number }, limit = 15): StoryMove[] {
  const { a, b } = alignStories(before, after);
  const moves: Array<StoryMove & { weight: number }> = [];
  const lastField = (path: string) => path.replace(/\[[^\]]*\]/g, '').split('.').pop() || '';
  for (const [path, next] of b) {
    if (IDENTITY_FIELD.test(path)) continue;
    const prev = a.has(path) ? (a.get(path) as number | string) : null;
    if (prev === null) {
      // A new row: report it once, by its first figure, not field by field.
      const row = path.match(/^(.*\[[^\]]+\])/)?.[1];
      if (row && ![...a.keys()].some((key) => key.startsWith(row)) && !moves.some((move) => move.kind === 'added' && move.path === row)) {
        moves.push({ path: row, before: null, after: typeof next === 'number' ? next : String(next), changePct: null, changePoints: null, kind: 'added', weight: 50 });
      }
      continue;
    }
    if (prev === next) continue;
    if (typeof prev === 'number' && typeof next === 'number') {
      const points = POINT_FIELD.test(lastField(path));
      const changePoints = next - prev;
      const changePct = prev !== 0 ? ((next - prev) / Math.abs(prev)) * 100 : null;
      const material = points
        ? Math.abs(changePoints) >= thresholds.minChangePoints && Math.abs(changePoints) > 0
        : changePct === null
          ? next !== 0
          : Math.abs(changePct) >= thresholds.minChangePct && changePct !== 0;
      if (!material) continue;
      const weight = points ? Math.abs(changePoints) / Math.max(thresholds.minChangePoints, 0.01) : Math.abs(changePct ?? 100) / Math.max(thresholds.minChangePct, 0.1);
      moves.push({ path, before: prev, after: next, changePct: points ? null : changePct, changePoints: points ? changePoints : null, kind: 'changed', weight });
    } else if (typeof prev === 'string' && typeof next === 'string') {
      // A change of state is always material; other text (a description) is not.
      if (/status|state|stage|flag|breach|result/i.test(lastField(path))) {
        moves.push({ path, before: prev, after: next, changePct: null, changePoints: null, kind: 'status', weight: 1000 });
      }
    }
  }
  for (const path of a.keys()) {
    const row = path.match(/^(.*\[[^\]]+\])/)?.[1];
    if (row && ![...b.keys()].some((key) => key.startsWith(row)) && !moves.some((move) => move.path === row)) {
      moves.push({ path: row, before: String(a.get(path)), after: null, changePct: null, changePoints: null, kind: 'removed', weight: 40 });
    }
  }
  dropRelabelled(moves, a, b);
  return moves
    .sort((x, y) => y.weight - x.weight)
    .slice(0, limit)
    .map(({ weight: _weight, ...move }) => move);
}

const round = (value: number) => (Math.abs(value) >= 1000 ? Math.round(value).toLocaleString('en-US') : String(Math.round(value * 100) / 100));

/** One move as a line the analyst can read. */
export function moveLine(move: StoryMove): string {
  const show = (value: number | string | null) => (value === null ? 'none' : typeof value === 'number' ? round(value) : value);
  if (move.kind === 'added') return `${move.path}: new (${show(move.after)})`;
  if (move.kind === 'removed') return `${move.path}: gone`;
  if (move.kind === 'status') return `${move.path}: ${show(move.before)} -> ${show(move.after)}`;
  const change = move.changePoints !== null ? `${move.changePoints > 0 ? '+' : ''}${round(move.changePoints)} pts` : move.changePct !== null ? `${move.changePct > 0 ? '+' : ''}${round(move.changePct)}%` : '';
  return `${move.path}: ${show(move.before)} -> ${show(move.after)} (${change})`;
}

/** The last day of the quarter before the one `date` is in, and the same day a year before that. */
export function comparisonDates(now: Date): { quarterEnd: string; yearEarlier: string } {
  const month = now.getUTCMonth();
  const quarterStartMonth = month - (month % 3);
  const quarterEnd = new Date(Date.UTC(now.getUTCFullYear(), quarterStartMonth, 0));
  const yearEarlier = new Date(Date.UTC(quarterEnd.getUTCFullYear() - 1, quarterEnd.getUTCMonth() + 1, 0));
  return { quarterEnd: quarterEnd.toISOString().slice(0, 10), yearEarlier: yearEarlier.toISOString().slice(0, 10) };
}
