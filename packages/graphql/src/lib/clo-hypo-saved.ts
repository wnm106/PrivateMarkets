/**
 * The hypos kept for a CLO (public.clo_hypos, supabase/migrations/20270460100000_clo_hypos.sql): a name
 * and the trades as typed. Read and written as the caller, so RLS keeps each client to its own.
 * The pro forma is not kept: loadCloHypo scores the trades again each time a hypo is opened.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEntities } from './fund-surface';
import type { HypoTradeInput } from './clo-hypo-store';

/** A trade as the Hypo tab holds it. */
export interface SavedTrade extends HypoTradeInput { key: string; query: string; from: 'chat' | 'idea' }

export interface SavedHypo {
  id: string; fundId: string; name: string; trades: SavedTrade[];
  createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string;
}

const COLUMNS = 'id, fund_id, name, trades, created_by_name, updated_by_name, created_at, updated_at';
interface Row { id: string; fund_id: string; name: string; trades: unknown; created_by_name: string | null; updated_by_name: string | null; created_at: string; updated_at: string }

const MAX_TRADES = 100;

/** Only what a trade is made of is kept, so a stored hypo cannot carry anything else back to the screen. */
export function cleanTrades(input: unknown): SavedTrade[] {
  if (!Array.isArray(input)) return [];
  const out: SavedTrade[] = [];
  for (const t of input.slice(0, MAX_TRADES)) {
    if (!t || typeof t !== 'object') continue;
    const r = t as Record<string, unknown>;
    const query = typeof r.query === 'string' ? r.query.trim().slice(0, 200) : '';
    const key = typeof r.key === 'string' ? r.key.slice(0, 120) : '';
    if (!query || !key) continue;
    const par = typeof r.par === 'number' && Number.isFinite(r.par) && r.par !== 0 ? r.par : null;
    const max = r.max === true;
    if (!max && par == null) continue;
    const price = typeof r.price === 'number' && Number.isFinite(r.price) && r.price > 0 ? r.price : null;
    const securityId = typeof r.securityId === 'string' && /^[0-9a-f-]{36}$/i.test(r.securityId) ? r.securityId : null;
    out.push({ key, query, securityId, par: max ? null : par, max, price, from: r.from === 'idea' ? 'idea' : 'chat' });
  }
  return out;
}

const fail = (error: { message: string; code?: string }) =>
  new Error(error.code === '23505' ? 'This CLO already has a hypo with that name.' : error.code === '42501' ? 'You cannot change hypos for this CLO.' : error.message);

function shape(row: Row): SavedHypo {
  return {
    id: row.id, fundId: row.fund_id, name: row.name, trades: cleanTrades(row.trades),
    createdBy: row.created_by_name, updatedBy: row.updated_by_name, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** A CLO's kept hypos, most recently changed first. */
export async function listCloHypos(supabase: SupabaseClient, fundId: string): Promise<SavedHypo[]> {
  const { data, error } = await supabase.from('clo_hypos').select(COLUMNS).eq('fund_id', fundId).order('updated_at', { ascending: false }).limit(200);
  if (error) throw fail(error);
  return ((data || []) as Row[]).map(shape);
}

/** The next free "Hypo N" for a CLO. */
export function nextName(existing: readonly string[]): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  for (let n = 1; ; n += 1) if (!taken.has(`hypo ${n}`)) return `Hypo ${n}`;
}

/**
 * Keep a hypo: a new one when no id is given (named "Hypo N" unless a name is), else the trades and
 * name of the one given. The client is the CLO's own.
 */
export async function saveCloHypo(
  supabase: SupabaseClient,
  args: { fundId: string; hypoId?: string | null; name?: string | null; trades?: unknown; userId: string | null; userName: string | null; clientId: string },
): Promise<SavedHypo> {
  const now = new Date().toISOString();
  const name = (args.name || '').trim().slice(0, 120);
  if (args.hypoId) {
    const patch: Record<string, unknown> = { updated_by: args.userId, updated_by_name: args.userName, updated_at: now };
    if (args.trades !== undefined) { const trades = cleanTrades(args.trades); patch.trades = trades; patch.summary = { trades: trades.length }; }
    if (name) patch.name = name;
    const { data, error } = await supabase.from('clo_hypos').update(patch).eq('id', args.hypoId).eq('fund_id', args.fundId).select(COLUMNS).maybeSingle();
    if (error) throw fail(error);
    if (!data) throw new Error('That hypo no longer exists.');
    return shape(data as Row);
  }
  const trades = cleanTrades(args.trades);
  const finalName = name || nextName((await listCloHypos(supabase, args.fundId)).map((h) => h.name));
  const { data, error } = await supabase.from('clo_hypos').insert({
    client_id: args.clientId, fund_id: args.fundId, name: finalName, trades, summary: { trades: trades.length },
    created_by: args.userId, created_by_name: args.userName, updated_by: args.userId, updated_by_name: args.userName,
  }).select(COLUMNS).single();
  if (error || !data) throw error ? fail(error) : new Error('The hypo was not kept.');
  return shape(data as Row);
}

export async function deleteCloHypo(supabase: SupabaseClient, hypoId: string): Promise<boolean> {
  const { data, error } = await supabase.from('clo_hypos').delete().eq('id', hypoId).select('id');
  if (error) throw fail(error);
  return (data || []).length > 0;
}

/** The client a CLO belongs to, read as the caller. */
export async function fundClientId(supabase: SupabaseClient, fundId: string): Promise<string | null> {
  const rows = await loadEntities(supabase, [fundId]);
  return (rows[0] as { client_id?: string | null } | undefined)?.client_id ?? null;
}
