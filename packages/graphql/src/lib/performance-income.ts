/**
 * Income by accounting basis for Performance: each position's P&L over a window, by line (interest,
 * PIK, accretion, fees, realized, unrealized, FX), on every basis the engine keeps, read from the
 * ledger the same way Accounting reads a position's roll-forward (accounting_rollforward, grouped by
 * PNL_GROUPS). Returns (IRR, MOIC) stay on cash and fair value in performance.ts: the basis decides when
 * income is recognized, not the cash or the value, so this is where Cash and GAAP differ.
 *
 * A past Known reads each book as known then (its as-known run), like the Accounting page; a book whose
 * as-known run is still being worked out, or has none, says so and adds nothing.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { knownBooksFor, knownOf, loadAccountingBooks, type KnownBooks } from './accounting/read';
import { PNL_GROUPS, positionRolls, type RollforwardData } from './accounting/rollforward';
import { money } from './accounting/money';

/** One position's P&L in one book on one basis: income positive, loss negative. */
export interface IncomePosition {
  bookId: string;
  /** Null for lines the book keeps on no position (book-level). */
  positionId: string | null;
  pnl: Record<string, number>;
  total: number;
}

export type IncomeBookStatus = 'LIVE' | 'READY' | 'PENDING' | 'NONE' | 'FAILED';

export interface IncomeBook {
  bookId: string;
  bookName: string;
  status: IncomeBookStatus;
  /** The first day the engine keeps the book on this basis. */
  startsOn: string | null;
  lastRunAt: string | null;
  lockedThrough: string | null;
  /** Why a book reads nothing, when it does not. */
  reason: string | null;
}

export interface IncomeBasis {
  code: string;
  label: string;
  kind: string;
  /** Books the engine keeps on this basis among the funds asked for. */
  books: IncomeBook[];
  positions: IncomePosition[];
}

export interface PerformanceIncome {
  /** The window's first day; null is inception (each book from its own first day). */
  from: string | null;
  to: string;
  knowledgeDate: string | null;
  /** The P&L lines in the order a fund accountant reads them. */
  lines: Array<{ key: string; label: string }>;
  bases: IncomeBasis[];
}

export const INCOME_LINES: Array<{ key: string; label: string }> = [...PNL_GROUPS.map((group) => ({ key: group.key, label: group.label })), { key: 'other', label: 'Other' }];

/** Each position's P&L by line from one roll-forward read. Pure. */
export function incomeFromRollforward(data: RollforwardData): IncomePosition[] {
  const accounts = data.setup?.accounts || [];
  const map = data.setup?.accountMap || [];
  return positionRolls(data, accounts, map)
    .filter((roll) => Object.values(roll.pnl).some((value) => Math.abs(value) >= 0.005))
    .map((roll) => ({ bookId: roll.bookId, positionId: roll.positionId, pnl: { ...roll.pnl }, total: money(roll.pnlTotal) }));
}

const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });

/** Run a few reads at a time: one per book and basis. */
async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  return out;
}

export async function loadPerformanceIncome(
  supabase: SupabaseClient,
  input: { fundIds: string[]; from?: string | null; to: string; knowledgeDate?: string | null },
): Promise<PerformanceIncome> {
  const wanted = new Set(input.fundIds);
  const [listed, basesRead] = await Promise.all([loadAccountingBooks(supabase), supabase.rpc('accounting_bases')]);
  if (basesRead.error) throw fail(basesRead.error);
  const bases = ((basesRead.data || []) as Array<{ code: string; label: string; kind: string; engineReady: boolean }>).filter((basis) => basis.engineReady);
  const kept = listed.filter((book) => wanted.has(book.bookId));
  // A Known of now (or none) reads the live books; an earlier one, each book as known then.
  const knowledge = knownOf(input.knowledgeDate);

  const reads = bases.flatMap((basis) => kept.filter((book) => book.basis === basis.code).map((book) => ({ basis, book })));
  const results = await inBatches(reads, 4, async ({ basis, book }) => {
    const known: KnownBooks = await knownBooksFor(supabase, book.bookId, basis.code, knowledge);
    const status = known.status as IncomeBookStatus;
    const row: IncomeBook = {
      bookId: book.bookId,
      bookName: book.bookName,
      status,
      startsOn: book.startsOn || null,
      lastRunAt: known.status === 'READY' ? known.finishedAt : book.lastRun?.finishedAt ?? null,
      lockedThrough: book.lockedThrough,
      reason: known.status === 'NONE' || known.status === 'FAILED' ? known.reason : known.status === 'PENDING' ? 'The books as known then are being worked out.' : null,
    };
    if (status !== 'LIVE' && status !== 'READY') return { basis: basis.code, book: row, positions: [] as IncomePosition[] };
    const from = input.from || book.startsOn || input.to;
    if (from > input.to) return { basis: basis.code, book: row, positions: [] as IncomePosition[] };
    const roll = await supabase.rpc('accounting_rollforward', {
      p_basis_code: basis.code, p_from: from, p_to: input.to, p_book_id: book.bookId,
      ...(known.status === 'READY' ? { p_run_id: known.runId } : {}),
    });
    if (roll.error) throw fail(roll.error);
    return { basis: basis.code, book: row, positions: incomeFromRollforward(roll.data as RollforwardData) };
  });

  return {
    from: input.from || null,
    to: input.to,
    knowledgeDate: knowledge,
    lines: INCOME_LINES,
    bases: bases.map((basis) => ({
      code: basis.code,
      label: basis.label,
      kind: basis.kind,
      books: results.filter((r) => r.basis === basis.code).map((r) => r.book),
      positions: results.filter((r) => r.basis === basis.code).flatMap((r) => r.positions),
    })),
  };
}
