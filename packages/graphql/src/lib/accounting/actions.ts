/**
 * Accounting changes the page and the assistant both make, so each is made one way: the resolver
 * (resolvers/accounting.ts) and the assistant's tool (mcp-server/src/tools/accounting-tools.ts) call these.
 * Each runs as the caller. The accounting_* database functions hold every one to accounting.manage and
 * write access to the book, so nothing here decides who may.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { bookCurrencies } from './journal-store';
import { loadAccountingEngine } from './read';

/** A database refusal as an error that keeps its code, so a caller can say what kind it is. */
const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });

/** The code a run refused because the client's engine is off carries. */
export const ENGINE_OFF = '55000';

/** Why the books cannot be run now (the client's engine is off), or null. Reads; writes nothing. */
export async function runRefusal(supabase: SupabaseClient): Promise<string | null> {
  const engine = await loadAccountingEngine(supabase).catch(() => null);
  return engine && !engine.on ? 'The accounting engine is off for this client. Turn it on at Accounting > Setup > Engine to run the books.' : null;
}

/**
 * Ask for a book to be run: its ledger worked out again from its records, on one basis or every basis it
 * keeps. A run asked for while the client's engine is off would only be skipped, so it is refused here.
 */
export async function requestBooksRun(supabase: SupabaseClient, bookId: string, basis: string | null = null): Promise<unknown> {
  const refused = await runRefusal(supabase);
  if (refused) throw Object.assign(new Error(refused), { code: ENGINE_OFF });
  const { data, error } = await supabase.rpc('accounting_request_run', { p_book_id: bookId, p_basis_code: basis || null });
  if (error) throw fail(error);
  return data ?? null;
}

/** A journal's options with the book's currency (FUND_BASE_CURRENCY on the day) when none was said. */
export async function journalOptions(supabase: SupabaseClient, bookId: string, day: string, options: Record<string, unknown> | null | undefined): Promise<Record<string, unknown>> {
  const given = options && typeof options === 'object' ? options : {};
  if (typeof given.currency === 'string' && given.currency) return given;
  const currencies = await bookCurrencies(supabase, [bookId], day, new Date().toISOString());
  return { ...given, currency: currencies[bookId] || 'USD' };
}

export interface ManualJournalInput {
  bookId: string;
  date: string;
  description: string;
  /** Lines of { account, amount, memo }: a debit is positive, and they add to zero. */
  lines: unknown;
  positionId?: string | null;
  /** currency, basis, reversesOn and the rest accounting_post_manual_journal takes. */
  options?: Record<string, unknown> | null;
}

/** What the database says of a journal it recorded: ACTIVE is booked at the next run, PROPOSED waits for a second person. */
export interface ManualJournalPosted { id: string; key: string; status: string; debits: number; reversesOn: string | null }

/** Record a manual journal on a book. The database checks the lines against the chart and that they balance. */
export async function postManualJournal(supabase: SupabaseClient, input: ManualJournalInput): Promise<ManualJournalPosted> {
  const { data, error } = await supabase.rpc('accounting_post_manual_journal', {
    p_book_id: input.bookId, p_date: input.date, p_description: input.description, p_lines: input.lines, p_position_id: input.positionId || null,
    p_options: await journalOptions(supabase, input.bookId, input.date, input.options),
  });
  if (error) throw fail(error);
  return data as ManualJournalPosted;
}
