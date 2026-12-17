/**
 * The Income tab's story: what the ledger booked as income and gain over the window, on each
 * accounting basis (Cash, GAAP), by deal, fund or sector, with the other basis beside it. Pure, server-safe:
 * the page draws it and publish.ts tells it, from the same function.
 *
 * Returns (IRR, MOIC) on the other tabs are worked out from cash and fair value, so they are the same
 * on every basis. The basis decides when income is recognized: on GAAP a discount (OID, an origination
 * fee, a purchase below par) accretes into income month by month; on Cash nothing accretes and the
 * discount is realized gain when principal is repaid or the loan is sold. Over a loan's whole life the
 * two add to the same; in a window they differ by what has accreted and not yet been repaid, and by the
 * marks (Cash keeps none).
 */
import type { Book } from './data';

export interface IncomePosition { bookId: string; positionId: string | null; pnl: Record<string, number>; total: number }
export interface IncomeBook { bookId: string; bookName: string; status: 'LIVE' | 'READY' | 'PENDING' | 'NONE' | 'FAILED'; startsOn: string | null; lastRunAt: string | null; lockedThrough: string | null; reason: string | null }
export interface IncomeBasis { code: string; label: string; kind: string; books: IncomeBook[]; positions: IncomePosition[] }
/** What the performanceIncome query returns. */
export interface IncomeData { from: string | null; to: string; knowledgeDate: string | null; lines: Array<{ key: string; label: string }>; bases: IncomeBasis[] }

/** The lines the tab shows, in order, with the words a PM reads. Borrowing costs sit on the fund's facilities, not its positions. */
export const INCOME_LINES: Array<{ key: string; label: string; short: string }> = [
  { key: 'interest', label: 'Interest income', short: 'Interest' },
  { key: 'pik', label: 'PIK interest', short: 'PIK' },
  { key: 'amortization', label: 'OID and discount accretion', short: 'Accretion' },
  { key: 'fees', label: 'Fee and dividend income', short: 'Fees' },
  { key: 'realized', label: 'Realized gain', short: 'Realized' },
  { key: 'unrealized', label: 'Change in unrealized', short: 'Unrealized' },
  { key: 'fx', label: 'FX gain (loss)', short: 'FX' },
  { key: 'other', label: 'Other', short: 'Other' },
];
const SHOWN_KEYS = new Set(INCOME_LINES.map((line) => line.key));
const lineOf = (key: string) => (SHOWN_KEYS.has(key) ? key : key === 'borrowing' ? null : 'other');

const round = (v: number) => Math.round(v * 100) / 100;

/** One position's P&L on each basis, named as the Performance book names it. */
export interface IncomeHolding {
  key: string;
  positionId: string;
  name: string;
  fundId: string;
  fundName: string;
  /** Line key to amount, per basis code. */
  byBasis: Record<string, Record<string, number>>;
  totals: Record<string, number>;
}

/** How the Income tab groups positions. */
export type IncomeGroupBy = 'deal' | 'fund' | 'sector';
export const INCOME_GROUP_BY: Array<{ key: IncomeGroupBy; label: string; one: string; many: string }> = [
  { key: 'deal', label: 'Deal', one: 'deal', many: 'deals' },
  { key: 'fund', label: 'Fund', one: 'fund', many: 'funds' },
  { key: 'sector', label: 'Sector', one: 'sector', many: 'sectors' },
];
export const incomeGroupBy = (value: string | null | undefined): IncomeGroupBy => (value === 'fund' || value === 'sector' ? value : 'deal');

export interface IncomeGroup {
  key: string;
  /** The record the row opens: a deal or a fund. Sectors and positions on no deal have none. */
  path: string | null;
  /** The deal's, fund's or sector's name; for a position on no deal, the position's own name. */
  label: string;
  /** A short note under the name, e.g. "No deal on file". */
  note: string | null;
  holdings: IncomeHolding[];
  byBasis: Record<string, Record<string, number>>;
  totals: Record<string, number>;
  /** Primary basis total less the other basis's: what the timing of recognition moves. */
  diff: number | null;
  /** The parts of the difference: accretion booked on one basis only, and realized gain on one only. */
  diffAccretion: number;
  diffRealized: number;
  diffUnrealized: number;
  /** Interest and PIK: accrued as earned on a basis that accrues, taken when received on Cash. */
  diffInterest: number;
}
export interface IncomeStory {
  from: string | null;
  to: string;
  bases: Array<{ code: string; label: string; kind: string }>;
  /** The basis the rows are shown on, and the one it is compared with. */
  basis: string | null;
  groupBy: IncomeGroupBy;
  other: string | null;
  lines: Array<{ key: string; label: string; short: string; byBasis: Record<string, number>; diff: number | null }>;
  totals: Record<string, number>;
  diff: number | null;
  /** Rows by the chosen grouping, largest on the shown basis first. */
  groups: IncomeGroup[];
  fundsWithBooks: number;
  fundsMeasured: number;
  /** Ledger P&L on no position the Performance book measures (book-level lines, facilities, positions outside the funds read). */
  unmatched: Record<string, number>;
  unmatchedCount: number;
}

const add = (target: Record<string, number>, key: string, amount: number) => { target[key] = round((target[key] || 0) + amount); };

/** The default basis the deals are shown on: GAAP when kept, else the first. */
export function defaultIncomeBasis(data: IncomeData | null): string | null {
  if (!data?.bases.length) return null;
  return (data.bases.find((basis) => basis.kind === 'GAAP') ?? data.bases[0]).code;
}

export function incomeStory(book: Book, data: IncomeData, chosen: string | null, by: IncomeGroupBy = 'deal'): IncomeStory {
  const bases = data.bases.map((basis) => ({ code: basis.code, label: basis.label, kind: basis.kind }));
  const basis = bases.find((b) => b.code === chosen)?.code ?? defaultIncomeBasis(data);
  const other = bases.find((b) => b.code !== basis)?.code ?? null;
  const positions = new Map(book.positions.map((p) => [p.id, p]));
  const funds = new Map(book.funds.map((f) => [f.id, f]));
  const dealName = new Map(book.deals.map((d) => [d.id, d.name]));

  const holdings = new Map<string, IncomeHolding>();
  const unmatched: Record<string, number> = {};
  let unmatchedCount = 0;
  for (const b of data.bases) {
    for (const row of b.positions) {
      const position = row.positionId ? positions.get(row.positionId) : undefined;
      if (!position || position.fundId !== row.bookId) {
        add(unmatched, b.code, row.total);
        unmatchedCount += 1;
        continue;
      }
      const key = `${row.bookId}|${position.id}`;
      let h = holdings.get(key);
      if (!h) {
        h = { key, positionId: position.id, name: position.name, fundId: row.bookId, fundName: funds.get(row.bookId)?.name ?? row.bookId, byBasis: {}, totals: {} };
        holdings.set(key, h);
      }
      const lines = (h.byBasis[b.code] ||= {});
      for (const [group, amount] of Object.entries(row.pnl)) {
        const line = lineOf(group);
        if (!line) continue;
        add(lines, line, amount);
        add(h.totals, b.code, amount);
      }
    }
  }

  const dealSector = new Map(book.deals.map((d) => [d.id, d.sector]));
  const where = (h: IncomeHolding): Pick<IncomeGroup, 'key' | 'path' | 'label' | 'note'> => {
    const position = positions.get(h.positionId);
    const dealId = position?.dealId ?? null;
    if (by === 'fund') return { key: `fund:${h.fundId}`, path: `/funds/${h.fundId}/overview?view=fund`, label: h.fundName, note: null };
    if (by === 'sector') {
      const sector = position?.sector || (dealId ? dealSector.get(dealId) : null) || null;
      return { key: `sector:${sector ?? ''}`, path: null, label: sector ?? 'No sector on file', note: null };
    }
    return dealId
      ? { key: `deal:${dealId}`, path: `/deals/${dealId}`, label: dealName.get(dealId) ?? 'Unnamed deal', note: null }
      : { key: `position:${h.key}`, path: null, label: h.name, note: 'No deal on file' };
  };
  const groups = new Map<string, IncomeGroup>();
  for (const h of holdings.values()) {
    const at = where(h);
    let g = groups.get(at.key);
    if (!g) {
      g = { ...at, holdings: [], byBasis: {}, totals: {}, diff: null, diffAccretion: 0, diffRealized: 0, diffUnrealized: 0, diffInterest: 0 };
      groups.set(at.key, g);
    }
    g.holdings.push(h);
    for (const [code, lines] of Object.entries(h.byBasis)) {
      const target = (g.byBasis[code] ||= {});
      for (const [line, amount] of Object.entries(lines)) add(target, line, amount);
    }
    for (const [code, amount] of Object.entries(h.totals)) add(g.totals, code, amount);
  }
  const part = (g: IncomeGroup, line: string) => round((g.byBasis[basis!]?.[line] || 0) - (other ? g.byBasis[other]?.[line] || 0 : 0));
  for (const g of groups.values()) {
    g.holdings.sort((a, b) => Math.abs(b.totals[basis ?? ''] || 0) - Math.abs(a.totals[basis ?? ''] || 0) || a.fundName.localeCompare(b.fundName) || a.name.localeCompare(b.name));
    if (basis && other) {
      g.diff = round((g.totals[basis] || 0) - (g.totals[other] || 0));
      g.diffAccretion = part(g, 'amortization');
      g.diffRealized = part(g, 'realized');
      g.diffUnrealized = part(g, 'unrealized');
      g.diffInterest = round(part(g, 'interest') + part(g, 'pik'));
    }
  }
  const groupList = [...groups.values()].sort((a, b) => Math.abs(b.totals[basis ?? ''] || 0) - Math.abs(a.totals[basis ?? ''] || 0) || a.label.localeCompare(b.label));

  const totals: Record<string, number> = {};
  const lines = INCOME_LINES.map((line) => {
    const byBasis: Record<string, number> = {};
    for (const b of bases) {
      const sum = round(groupList.reduce((acc, d) => acc + (d.byBasis[b.code]?.[line.key] || 0), 0));
      byBasis[b.code] = sum;
      add(totals, b.code, sum);
    }
    return { ...line, byBasis, diff: basis && other ? round(byBasis[basis] - byBasis[other]) : null };
  }).filter((line) => line.key !== 'other' || Object.values(line.byBasis).some((v) => Math.abs(v) >= 0.5));

  const bookIds = new Set(data.bases.flatMap((b) => b.books.map((x) => x.bookId)));

  return {
    from: data.from,
    to: data.to,
    bases,
    basis,
    other,
    groupBy: by,
    lines,
    totals,
    diff: basis && other ? round((totals[basis] || 0) - (totals[other] || 0)) : null,
    groups: groupList,
    fundsWithBooks: bookIds.size,
    fundsMeasured: book.funds.length,
    unmatched,
    unmatchedCount,
  };
}

/** Why one row's income differs between the bases, in a sentence. */
export function differsWhy(d: IncomeGroup, basisLabel: string, otherLabel: string): string {
  const parts: string[] = [];
  const amt = (v: number) => `$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;
  if (Math.abs(d.diffAccretion) >= 0.5) parts.push(`${d.diffAccretion > 0 ? basisLabel : otherLabel} accreted ${amt(d.diffAccretion)} of discount into income`);
  if (Math.abs(d.diffRealized) >= 0.5) parts.push(`${d.diffRealized > 0 ? basisLabel : otherLabel} realized ${amt(d.diffRealized)} more gain on repayment or sale`);
  if (Math.abs(d.diffUnrealized) >= 0.5) parts.push(`${d.diffUnrealized > 0 ? basisLabel : otherLabel} carries ${amt(d.diffUnrealized)} more in unrealized from the marks`);
  if (Math.abs(d.diffInterest) >= 0.5) parts.push(`${d.diffInterest > 0 ? basisLabel : otherLabel} has ${amt(d.diffInterest)} more interest and PIK, accrued as earned rather than taken when paid`);
  const rest = round((d.diff || 0) - d.diffAccretion - d.diffRealized - d.diffUnrealized - d.diffInterest);
  if (Math.abs(rest) >= 0.5) parts.push(`${amt(rest)} from fees and other lines recognized at different times`);
  return parts.length ? `${parts.join('; ')}.` : 'No difference.';
}
