/**
 * Answers worked out in the app from many reads (the Operations book, the Fund rec board),
 * kept the way the database keeps its own heavy answers: until anything the question reads
 * changes (and within the day), shared by callers with the same access
 * (supabase/migrations/20270630100000_kept_warm.sql, docs/PERFORMANCE_TESTS.md "Kept answers").
 *
 * The database gives the key and token under the caller's own access, and the answer if one
 * is kept. Only the app server keeps one, with the service-role client, so a browser cannot
 * plant an answer for anyone else. A past Knowledge date is answered live and not kept.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingFunction } from './missing-function';

export interface KeptAppContext {
  supabase: SupabaseClient;
  supabaseAdmin: SupabaseClient | null;
  runAfter?: (task: () => Promise<unknown>) => void;
}

/** True when a Knowledge argument means "now": none, today or later, or within a minute of now. */
export function knowledgeIsNow(knowledge: unknown, now: Date = new Date()): boolean {
  if (knowledge == null || knowledge === '') return true;
  const text = String(knowledge).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text >= now.toISOString().slice(0, 10);
  const at = Date.parse(text);
  if (Number.isNaN(at)) return false;
  return at >= now.getTime() - 60_000;
}

export async function keptAppAnswer<T>(
  context: KeptAppContext,
  question: string,
  args: Record<string, unknown>,
  compute: () => Promise<T>,
): Promise<T> {
  if (!knowledgeIsNow(args.knowledgeDate)) return compute();
  const { data, error } = await context.supabase.rpc('kept_app_answer', { p_question: question, p_args: { ...args, knowledgeDate: null } });
  if (error) {
    if (!isMissingFunction(error)) console.warn(`kept_app_answer(${question}) failed: ${error.message}`);
    return compute();
  }
  const kept = (data || {}) as { key?: string | null; token?: string | null; result?: unknown };
  if (kept.result != null) return kept.result as T;
  const result = await compute();
  if (kept.key && kept.token && context.supabaseAdmin) {
    const admin = context.supabaseAdmin;
    const keep = async () => {
      const { error: keepError } = await admin.rpc('kept_app_keep', { p_key: kept.key, p_token: kept.token, p_result: result });
      if (keepError) console.warn(`kept_app_keep(${question}) failed: ${keepError.message}`);
    };
    if (context.runAfter) context.runAfter(keep);
    else await keep();
  }
  return result;
}

/**
 * The caller's token for each kept question named ({ CODE: token }). Empty when the
 * database has no kept answers yet, so a page then never uses a browser copy.
 */
export async function keptTokens(supabase: SupabaseClient, questions: string[]): Promise<Record<string, string>> {
  const asked = [...new Set((questions || []).filter((code) => typeof code === 'string' && /^[A-Z_]{1,60}$/.test(code)))].slice(0, 20);
  if (!asked.length) return {};
  const { data, error } = await supabase.rpc('kept_tokens', { p_questions: asked });
  if (error) {
    if (!isMissingFunction(error)) console.warn(`kept_tokens failed: ${error.message}`);
    return {};
  }
  return (data || {}) as Record<string, string>;
}

/** GraphQL operation name -> kept question, for browser copies (kept.questions.operation). */
export async function keptOperations(supabase: SupabaseClient): Promise<Record<string, string>> {
  const { data, error } = await supabase.rpc('kept_operations');
  if (error) {
    if (!isMissingFunction(error)) console.warn(`kept_operations failed: ${error.message}`);
    return {};
  }
  return (data || {}) as Record<string, string>;
}

/** One kept answer and whether a client keeps it ready (public.client_warm_list). */
export interface ClientWarmRow {
  question: string;
  label: string;
  shownOn: string | null;
  note: string | null;
  canWarm: boolean;
  sharedWarm: boolean;
  clientWarm: boolean | null;
  warm: boolean;
  chosenAt: string | null;
  askedLastWeek: number;
}

export async function clientWarmList(supabase: SupabaseClient, clientId: string): Promise<ClientWarmRow[]> {
  const { data, error } = await supabase.rpc('client_warm_list', { p_client_id: clientId });
  if (error) throw error;
  return (data || []) as ClientWarmRow[];
}

/** Sets a client's choice for one kept answer; null follows the shared default. */
export async function setClientWarm(supabase: SupabaseClient, clientId: string, question: string, warm: boolean | null): Promise<void> {
  const { error } = await supabase.rpc('set_client_warm', { p_client_id: clientId, p_question: question, p_warm: warm });
  if (error) throw error;
}
