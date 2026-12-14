/**
 * The journal desk read (Accounting > Journals): accounting_journal_desk, accounting_journal_schedules and
 * accounting_pending_postings, with book and position names through the shared record reader and each
 * book's currency through the shared value reader. The tabs are built by journal-desk.ts, the one
 * builder the page publishes and read_surface reads. See docs/JOURNALS.md.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEntityStates, read, text, valuesFor } from '../fund-surface';
import { journalDeskTabs, type DeskPending, type DeskSchedule, type JournalDeskRead, type JournalDeskView } from './journal-desk';
import { knownOf } from './read';
import type { Account } from './types';

const DATE = /^\d{4}-\d{2}-\d{2}/;
/** A database without the journal desk functions yet. */
const MISSING = new Set(['PGRST202', '42883']);

async function rpcOr<T>(supabase: SupabaseClient, name: string, args: Record<string, unknown>, fallback: T): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (MISSING.has(String(error.code))) return fallback;
    throw Object.assign(new Error(error.message), { code: error.code });
  }
  return (data ?? fallback) as T;
}

export async function bookCurrencies(supabase: SupabaseClient, bookIds: string[], asOf: string, knowledge: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!bookIds.length) return out;
  try {
    const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').eq('attribute_code', 'FUND_BASE_CURRENCY');
    if (error || !data?.length) return out;
    const defs = new Map(data.map((row: { id: string; attribute_code: string }) => [row.attribute_code, { id: row.id, code: row.attribute_code }]));
    const values = await valuesFor(supabase, bookIds, defs, asOf, knowledge, { concurrency: 4 });
    for (const id of bookIds) {
      const value = text(read(values, id, defs.get('FUND_BASE_CURRENCY')));
      if (value && /^[A-Za-z]{3}$/.test(value.trim())) out[id] = value.trim().toUpperCase();
    }
  } catch {
    // The desk still lists every book; its currency reads as USD.
  }
  return out;
}

/** Everything the Journals area draws, on the As Of day and as known at the Known date. */
export async function loadJournalDesk(supabase: SupabaseClient, asOfDate?: string | null, knowledgeDate?: string | null): Promise<JournalDeskView> {
  const date = asOfDate && DATE.test(asOfDate) ? asOfDate.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const known = knownOf(knowledgeDate);
  const [desk, schedules, pending, setup] = await Promise.all([
    rpcOr<JournalDeskRead | null>(supabase, 'accounting_journal_desk', { p_to: date, p_knowledge: known, p_limit: 300 }, null),
    rpcOr<DeskSchedule[] | null>(supabase, 'accounting_journal_schedules', { p_to: date }, null),
    rpcOr<DeskPending[] | null>(supabase, 'accounting_pending_postings', { p_limit: 200 }, null),
    rpcOr<{ setup?: { accounts?: Account[] } } | null>(supabase, 'accounting_setup', { p_client_id: null }, null),
  ]);
  const bookIds = [...new Set((desk?.books || []).map((book) => book.bookId))];
  const ids = new Set<string>(bookIds);
  for (const book of desk?.books || []) for (const id of book.positions || []) ids.add(id);
  for (const journal of [...(desk?.journals || []), ...(desk?.scheduled || [])]) {
    if (journal.positionId) ids.add(journal.positionId);
    for (const line of journal.lines || []) if (line.positionId) ids.add(line.positionId);
  }
  for (const item of [...(schedules || []), ...(pending || [])]) ids.add(item.bookId);
  const [states, currencies] = await Promise.all([
    loadEntityStates(supabase, [...ids].filter(Boolean)),
    bookCurrencies(supabase, bookIds, date, known || new Date().toISOString()),
  ]);
  const names: Record<string, string> = {};
  for (const row of states) names[row.id] = row.entity_name || row.entity_code;
  const accounts = (setup?.setup?.accounts || []).map((account) => ({
    code: account.code, name: account.name, type: account.type, isControl: Boolean(account.isControl), isHeader: Boolean(account.isHeader),
  }));
  return { date, desk, schedules, pending, names, currencies, accounts };
}

/** read_surface for the Journals item: every tab on the As Of day, as known at Known. */
export async function readAccountingJournalTabs(supabase: SupabaseClient, asOfDate?: string | null, knowledgeDate?: string | null) {
  return journalDeskTabs(await loadJournalDesk(supabase, asOfDate, knowledgeDate));
}
