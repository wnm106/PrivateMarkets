import type { Context } from '../context';
import { facilityTabs, positionTabs } from '../lib/accounting/position-tabs';
import { loadAccountingBook, loadAccountingBooks, loadAccountingFacilities, loadAccountingFacility, loadAccountingPosition, loadAccountingSetup, knownBooksFor, knownOf as knownAt, periodFor } from '../lib/accounting/read';
import { setupTabs } from '../lib/accounting/setup-tabs';
import { accountingBooksTab, accountingTabs } from '../lib/accounting/tabs';
import { idsInViewScope } from '../lib/view-scope';

/**
 * Accounting: a client's investment ledger (docs/INVESTMENT_ACCOUNTING.md).
 * Everything goes through the accounting_* database functions, which hold
 * reads to the book's own access and changes to accounting.manage. The
 * ledger itself is computed by the accounting.process job.
 */

function mutationError(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The request failed.';
  const pg = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message, code: pg === '42501' ? 'FORBIDDEN' : pg === 'P0002' ? 'NOT_FOUND' : pg === '22023' ? 'VALIDATION' : 'ACCOUNTING_FAILED' };
}

interface Dates { asOfDate?: string | null; knowledgeDate?: string | null }

const todayOf = (dates: Dates) => (dates.asOfDate && /^\d{4}-\d{2}-\d{2}/.test(dates.asOfDate) ? dates.asOfDate.slice(0, 10) : new Date().toISOString().slice(0, 10));
const knownOf = (dates: Dates) => knownAt(dates.knowledgeDate);

async function change(context: Context, fn: string, args: Record<string, unknown>) {
  const { data, error } = await context.supabase.rpc(fn, args);
  if (error) return { ok: false, data: null, errors: [mutationError(error)] };
  return { ok: true, data: data ?? null, errors: [] };
}

export const accountingResolvers = {
  Query: {
    // The list of books follows the caller's view scope (the FUND conditions, or My Follows); a book's own figures never do.
    accountingBooks: async (_: unknown, args: Dates, context: Context) => {
      const [all, bases] = await Promise.all([loadAccountingBooks(context.supabase), context.supabase.rpc('accounting_bases')]);
      if (bases.error) throw new Error(bases.error.message);
      const kept = await idsInViewScope(context, 'FUND', all.map((book) => book.bookId), { asOfDate: todayOf(args), knowledgeDate: knownOf(args) });
      const books = kept ? all.filter((book) => kept.has(book.bookId)) : all;
      const outsideScope = new Set(all.map((book) => book.bookId)).size - new Set(books.map((book) => book.bookId)).size;
      // The books the scope leaves out are not listed, but a link still opens one: the scope narrows lists, not a record's own page.
      const outside = kept ? all.filter((book) => !kept.has(book.bookId)) : [];
      return { books, outside, bases: bases.data || [], outsideScope, tab: accountingBooksTab(books, outsideScope) };
    },
    accountingBook: async (_: unknown, args: { bookId: string; basis: string; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      // A past Known reads the books as known then: the cached as-known run, or one queued to be worked out.
      const known = await knownBooksFor(context.supabase, args.bookId, args.basis, knownOf(args));
      if (known.status === 'PENDING') return { view: null, tabs: accountingTabs(null, { pending: known.knowledgeAt }), known };
      if (known.status === 'NONE' || known.status === 'FAILED') return { view: null, tabs: accountingTabs(null, { unavailable: { at: known.knowledgeAt, reason: known.reason } }), known };
      const view = await loadAccountingBook(context.supabase, args.bookId, args.basis, period.from, period.to, known.status === 'READY' ? known.runId : null);
      return { view, tabs: accountingTabs(view), known };
    },
    accountingPosition: async (_: unknown, args: { bookId: string; positionId: string; basis: string; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      if (!period.from || !period.to) return null;
      const knowledge = knownOf(args);
      const known = await knownBooksFor(context.supabase, args.bookId, args.basis, knowledge);
      if (known.status !== 'LIVE' && known.status !== 'READY') return { view: null, tabs: positionTabs(null), known };
      const view = await loadAccountingPosition(context.supabase, { bookId: args.bookId, positionId: args.positionId, basis: args.basis, from: period.from, to: period.to, knowledge, runId: known.status === 'READY' ? known.runId : null });
      return { view, tabs: positionTabs(view), known };
    },
    // The list of facilities follows the caller's view scope (the SECURITY conditions, or My Follows).
    accountingFacilities: async (_: unknown, args: { asOf?: string | null } & Dates, context: Context) => {
      const asOfDate = args.asOfDate || args.asOf || null;
      const all = await loadAccountingFacilities(context.supabase, asOfDate, knownOf(args));
      const kept = await idsInViewScope(context, 'SECURITY', all.map((row) => row.securityId), { asOfDate: todayOf({ asOfDate }), knowledgeDate: knownOf(args) });
      // Facilities outside the scope come back flagged, for a link to open; the page lists only the others.
      return kept ? all.map((row) => (kept.has(row.securityId) ? row : { ...row, outsideScope: true })) : all;
    },
    accountingFacility: async (_: unknown, args: { securityId: string; basis?: string | null; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      if (!period.from || !period.to) return null;
      const view = await loadAccountingFacility(context.supabase, { securityId: args.securityId, basis: args.basis, from: period.from, to: period.to, knowledge: knownOf(args) });
      return view ? { view, tabs: facilityTabs(view) } : null;
    },
    accountingSetup: async (_: unknown, __: unknown, context: Context) => {
      const view = await loadAccountingSetup(context.supabase);
      return { view, tabs: setupTabs(view) };
    },
  },
  Mutation: {
    setAccountingCoverage: (
      _: unknown,
      args: { bookId: string; basis: string; mode: string; startsOn: string; positionId?: string | null; note?: string | null },
      context: Context,
    ) => change(context, 'accounting_set_coverage', {
      p_book_id: args.bookId, p_basis_code: args.basis, p_mode: args.mode, p_starts_on: args.startsOn,
      p_position_id: args.positionId || null, p_note: args.note || null,
    }),
    runAccounting: (_: unknown, args: { bookId: string; basis?: string | null }, context: Context) =>
      change(context, 'accounting_request_run', { p_book_id: args.bookId, p_basis_code: args.basis || null }),
    lockAccountingDay: (_: unknown, args: { bookId: string; basis: string; through: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_lock_day', { p_book_id: args.bookId, p_basis_code: args.basis, p_through: args.through, p_note: args.note || null }),
    setAccountingPolicy: (
      _: unknown,
      args: { basis: string; key: string; value: string; bookId?: string | null; positionId?: string | null; validFrom?: string | null; securityId?: string | null },
      context: Context,
    ) => change(context, 'accounting_set_policy', {
      p_basis_code: args.basis, p_policy_key: args.key, p_value: args.value,
      p_book_id: args.bookId || null, p_position_id: args.positionId || null, p_valid_from: args.validFrom || null,
      p_security_id: args.securityId || null,
    }),
  },
};
