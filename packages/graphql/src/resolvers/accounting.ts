import type { Context } from '../context';
import { facilityTabs, positionTabs } from '../lib/accounting/position-tabs';
import { loadAccountingBook, loadAccountingBooks, loadAccountingFacilities, loadAccountingFacility, loadAccountingPosition, loadAccountingSetup, periodFor } from '../lib/accounting/read';
import { setupTabs } from '../lib/accounting/setup-tabs';
import { accountingBooksTab, accountingTabs } from '../lib/accounting/tabs';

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

async function change(context: Context, fn: string, args: Record<string, unknown>) {
  const { data, error } = await context.supabase.rpc(fn, args);
  if (error) return { ok: false, data: null, errors: [mutationError(error)] };
  return { ok: true, data: data ?? null, errors: [] };
}

export const accountingResolvers = {
  Query: {
    accountingBooks: async (_: unknown, __: unknown, context: Context) => {
      const [books, bases] = await Promise.all([loadAccountingBooks(context.supabase), context.supabase.rpc('accounting_bases')]);
      if (bases.error) throw new Error(bases.error.message);
      return { books, bases: bases.data || [], tab: accountingBooksTab(books) };
    },
    accountingBook: async (_: unknown, args: { bookId: string; basis: string; from?: string | null; to?: string | null }, context: Context) => {
      const period = periodFor(args.from, args.to, new Date().toISOString().slice(0, 10));
      const view = await loadAccountingBook(context.supabase, args.bookId, args.basis, period.from, period.to);
      return { view, tabs: accountingTabs(view) };
    },
    accountingPosition: async (_: unknown, args: { bookId: string; positionId: string; basis: string; from?: string | null; to?: string | null }, context: Context) => {
      const period = periodFor(args.from, args.to, new Date().toISOString().slice(0, 10));
      if (!period.from || !period.to) return null;
      const view = await loadAccountingPosition(context.supabase, { bookId: args.bookId, positionId: args.positionId, basis: args.basis, from: period.from, to: period.to });
      return { view, tabs: positionTabs(view) };
    },
    accountingFacilities: (_: unknown, args: { asOf?: string | null }, context: Context) => loadAccountingFacilities(context.supabase, args.asOf),
    accountingFacility: async (_: unknown, args: { securityId: string; basis?: string | null; from?: string | null; to?: string | null }, context: Context) => {
      const period = periodFor(args.from, args.to, new Date().toISOString().slice(0, 10));
      if (!period.from || !period.to) return null;
      const view = await loadAccountingFacility(context.supabase, { securityId: args.securityId, basis: args.basis, from: period.from, to: period.to });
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
