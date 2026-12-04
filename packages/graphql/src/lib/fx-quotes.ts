/**
 * FX market quotes on file (FX_RATE records): one reader for the NAV pack's market-rate check and the
 * ledger's translation. Each record is one quote: so many units of the quote currency for one unit of
 * the base currency, on its quote date. Forward tenors are left out: only spot (or none given) counts.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalCurrency } from './cashflow-engine';
import { loadEntitiesOfDomain, numeric, read, text, valuesFor, type Def } from './fund-surface';

const CODES = ['FX_BASE_CURRENCY', 'FX_QUOTE_CURRENCY', 'FX_MARKET_RATE', 'FX_MARKET_DATE', 'FX_MARKET_TENOR', 'FX_MARKET_SOURCE'] as const;

/** At most this many quote records are read. */
export const FX_QUOTE_LIMIT = 5000;

export interface FxQuoteRecord {
  id: string;
  name: string;
  base: string;
  quote: string;
  date: string;
  rate: number;
  source: string | null;
}

/** A tenor that means spot: none given, or SPOT, SP, S, 0D, ON or TN. */
export const isSpotTenor = (tenor: string) => !tenor || /^(SPOT|SP|S|0D|ON|TN)$/.test(tenor.toUpperCase());

/** Every spot quote on file, as known at `knowledge`, read as of `asOf`. Quotes dated after `asOf` are left out. */
export async function loadFxQuotes(supabase: SupabaseClient, asOf: string, knowledge: string): Promise<FxQuoteRecord[]> {
  const rows = (await loadEntitiesOfDomain(supabase, 'FX_RATE')).slice(0, FX_QUOTE_LIMIT);
  if (!rows.length) return [];
  const { data: register, error: registerError } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
  if (registerError) throw new Error(registerError.message);
  const defs = new Map<string, Def>((register || []).map((row) => [row.attribute_code as string, { id: row.id as string, code: row.attribute_code as string }]));
  const values = await valuesFor(supabase, rows.map((row) => row.id), defs, asOf, knowledge, { concurrency: 4 });
  const out: FxQuoteRecord[] = [];
  for (const row of rows) {
    const value = (code: string) => read(values, row.id, defs.get(code));
    if (!isSpotTenor(text(value('FX_MARKET_TENOR')))) continue;
    const base = normalCurrency(text(value('FX_BASE_CURRENCY')));
    const quote = normalCurrency(text(value('FX_QUOTE_CURRENCY')));
    const date = text(value('FX_MARKET_DATE')).slice(0, 10);
    const rate = numeric(value('FX_MARKET_RATE'));
    if (!base || !quote || !rate || !date || date > asOf) continue;
    out.push({ id: row.id, name: row.entity_name, base, quote, date, rate, source: text(value('FX_MARKET_SOURCE')) || null });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
