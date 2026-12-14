/**
 * The Income tab's story: what the ledger booked as income and gain over the window, on each
 * accounting basis (Cash, GAAP), by line and by deal, and where the bases differ. Pure, server-safe:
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

export interface IncomeDeal {
  key: string;
  dealId: string | null;
  /** The deal's name, or for a position on no deal, the position's own name. */
  label: string;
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
  /** The basis the deals are shown on, and the one it is compared with. */
  basis: string | null;
  other: string | null;
  lines: Array<{ key: string; label: string; short: string; byBasis: Record<string, number>; diff: number | null }>;
  totals: Record<string, number>;
  diff: number | null;
  deals: IncomeDeal[];
  /** Deals whose income differs most between the bases, largest first. */
  differs: IncomeDeal[];
  books: Array<{ bookId: string; name: string; bases: Array<{ code: string; label: string; status: IncomeBook['status']; lastRunAt: string | null; startsOn: string | null; reason: string | null }> }>;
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

export function incomeStory(book: Book, data: IncomeData, chosen: string | null): IncomeStory {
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

  const deals = new Map<string, IncomeDeal>();
  for (const h of holdings.values()) {
    const dealId = positions.get(h.positionId)?.dealId ?? null;
    const key = dealId ?? `position:${h.key}`;
    let d = deals.get(key);
    if (!d) {
      d = { key, dealId, label: dealId ? dealName.get(dealId) ?? 'Unnamed deal' : h.name, holdings: [], byBasis: {}, totals: {}, diff: null, diffAccretion: 0, diffRealized: 0, diffUnrealized: 0, diffInterest: 0 };
      deals.set(key, d);
    }
    d.holdings.push(h);
    for (const [code, lines] of Object.entries(h.byBasis)) {
      const target = (d.byBasis[code] ||= {});
      for (const [line, amount] of Object.entries(lines)) add(target, line, amount);
    }
    for (const [code, amount] of Object.entries(h.totals)) add(d.totals, code, amount);
  }
  const part = (d: IncomeDeal, line: string) => round((d.byBasis[basis!]?.[line] || 0) - (other ? d.byBasis[other]?.[line] || 0 : 0));
  for (const d of deals.values()) {
    d.holdings.sort((a, b) => a.fundName.localeCompare(b.fundName) || a.name.localeCompare(b.name));
    if (basis && other) {
      d.diff = round((d.totals[basis] || 0) - (d.totals[other] || 0));
      d.diffAccretion = part(d, 'amortization');
      d.diffRealized = part(d, 'realized');
      d.diffUnrealized = part(d, 'unrealized');
      d.diffInterest = round(part(d, 'interest') + part(d, 'pik'));
    }
  }
  const dealList = [...deals.values()].sort((a, b) => Math.abs(b.totals[basis ?? ''] || 0) - Math.abs(a.totals[basis ?? ''] || 0) || a.label.localeCompare(b.label));

  const totals: Record<string, number> = {};
  const lines = INCOME_LINES.map((line) => {
    const byBasis: Record<string, number> = {};
    for (const b of bases) {
      const sum = round(dealList.reduce((acc, d) => acc + (d.byBasis[b.code]?.[line.key] || 0), 0));
      byBasis[b.code] = sum;
      add(totals, b.code, sum);
    }
    return { ...line, byBasis, diff: basis && other ? round(byBasis[basis] - byBasis[other]) : null };
  }).filter((line) => line.key !== 'other' || Object.values(line.byBasis).some((v) => Math.abs(v) >= 0.5));

  const bookIds = [...new Set(data.bases.flatMap((b) => b.books.map((x) => x.bookId)))];
  const books = bookIds.map((bookId) => ({
    bookId,
    name: funds.get(bookId)?.name ?? data.bases.flatMap((b) => b.books).find((x) => x.bookId === bookId)?.bookName ?? bookId,
    bases: data.bases.flatMap((b) => b.books.filter((x) => x.bookId === bookId).map((x) => ({ code: b.code, label: b.label, status: x.status, lastRunAt: x.lastRunAt, startsOn: x.startsOn, reason: x.reason }))),
  })).sort((a, b) => a.name.localeCompare(b.name));

  const differs = basis && other
    ? dealList.filter((d) => d.diff != null && Math.abs(d.diff) >= 0.5).sort((a, b) => Math.abs(b.diff!) - Math.abs(a.diff!)).slice(0, 8)
    : [];

  return {
    from: data.from,
    to: data.to,
    bases,
    basis,
    other,
    lines,
    totals,
    diff: basis && other ? round((totals[basis] || 0) - (totals[other] || 0)) : null,
    deals: dealList,
    differs,
    books,
    fundsWithBooks: bookIds.length,
    fundsMeasured: book.funds.length,
    unmatched,
    unmatchedCount,
  };
}

/** Why one deal's income differs between the bases, in a sentence. */
export function differsWhy(d: IncomeDeal, basisLabel: string, otherLabel: string): string {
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
