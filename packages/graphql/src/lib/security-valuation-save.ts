/**
 * Saving a model valuation as a mark.
 *
 * The model's figure is written as values of one source of its own, Valuation Model
 * (source_registry VALUATION_MODEL, supabase/seed/security_valuation_source.sql), on the security
 * and on each fund's position, dated at the As Of date of the run. Nothing another source sent is
 * changed and nothing is forced to win: which source's value is the mark is still decided by
 * golden_master.preference_decision (the template, attribute and source sequences, or a pin), so a
 * model value fills a security no pricing source covers and stands behind one that is covered until
 * the preference says otherwise.
 *
 * What is written (valuationWrites, pure):
 *   - loan or bond: the security's PRICE (the DCF clean price per 100); each live position's price
 *     and fair value (price x funded par / 100), under the codes that position already keeps them in.
 *   - interest in a fund: each live position's fair value, its share of the model value by the fair
 *     value on file. A fund interest has no unit price, so nothing is written on the security.
 *
 * The server runs the valuation again from the inputs; a figure sent by the screen is never stored.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SecurityBook } from './security-book';
import { ManualOverrideError } from './source-write';
import { loadSecurityValuationWithBook } from './security-valuation-store';
import type { SecurityValuation } from './security-valuation';

export const VALUATION_SOURCE_CODE = 'VALUATION_MODEL';
export const VALUATION_SOURCE_NAME = 'Valuation Model';

export interface ValuationWrite {
  entityId: string;
  entityName: string;
  domain: 'SECURITY' | 'POSITION';
  attributeCode: string;
  /** What the figure is, as the screen names it. */
  label: string;
  value: number;
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** The values a save writes, or why nothing can be saved. */
export function valuationWrites(
  valuation: SecurityValuation | { model: 'NONE'; ok: false; reason: string },
  book: Pick<SecurityBook, 'security' | 'positions'>,
): { ok: true; writes: ValuationWrite[] } | { ok: false; reason: string } {
  if (!valuation.ok) return { ok: false, reason: valuation.reason || 'The valuation did not run.' };
  if (!book.security) return { ok: false, reason: 'No security with that id.' };
  const live = book.positions.filter((p) => !p.hypothetical);
  const writes: ValuationWrite[] = [];

  if (valuation.model === 'DCF') {
    const price = valuation.price;
    if (price == null || !Number.isFinite(price)) return { ok: false, reason: 'The valuation has no price.' };
    writes.push({ entityId: book.security.id, entityName: book.security.name, domain: 'SECURITY', attributeCode: 'PRICE', label: 'Price', value: round(price, 4) });
    for (const p of live) {
      writes.push({ entityId: p.id, entityName: p.name, domain: 'POSITION', attributeCode: p.priceCode ?? 'FAIR_MARKET_PRICE', label: 'Price', value: round(price, 4) });
      if (p.par != null) writes.push({ entityId: p.id, entityName: p.name, domain: 'POSITION', attributeCode: p.fairValueCode ?? 'MARKET_VALUE', label: 'Fair value', value: round((price * p.par) / 100, 2) });
    }
    return { ok: true, writes };
  }

  if (valuation.model === 'TAKAHASHI_ALEXANDER') {
    const value = valuation.value;
    if (value == null || !Number.isFinite(value)) return { ok: false, reason: 'The valuation has no value.' };
    if (!live.length) return { ok: false, reason: 'No fund holds this interest, so there is no position to mark.' };
    const onFile = live.reduce((s, p) => s + Math.max(0, p.fairValue ?? 0), 0);
    if (onFile <= 0 && live.length > 1) return { ok: false, reason: 'More than one fund holds this interest and none has a fair value on file, so the model value cannot be shared between them.' };
    let left = round(value, 2);
    live.forEach((p, i) => {
      // The last position takes what rounding left, so the shares add up to the model value.
      const share = i === live.length - 1 ? left : round(onFile > 0 ? (value * Math.max(0, p.fairValue ?? 0)) / onFile : value, 2);
      left = round(left - share, 2);
      writes.push({ entityId: p.id, entityName: p.name, domain: 'POSITION', attributeCode: p.fairValueCode ?? 'MARKET_VALUE', label: 'Fair value', value: share });
    });
    return { ok: true, writes };
  }

  return { ok: false, reason: 'Valuation runs for loans, bonds and interests in other funds.' };
}

export interface SavedValuationMark {
  ok: boolean;
  reason: string | null;
  source: string;
  asOfDate: string | null;
  writes: ValuationWrite[];
}

export async function saveSecurityValuationMark(
  supabase: SupabaseClient,
  args: { securityId: string; assetClass?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; assumptions?: Record<string, unknown> | null },
): Promise<SavedValuationMark> {
  const refuse = (reason: string): SavedValuationMark => ({ ok: false, reason, source: VALUATION_SOURCE_NAME, asOfDate: null, writes: [] });
  const { valuation, book } = await loadSecurityValuationWithBook(supabase, args);
  if (!book) return refuse(valuation.reason || 'No security with that id.');
  const plan = valuationWrites(valuation, book);
  if (!plan.ok) return refuse(plan.reason);

  const { data: source, error: sourceError } = await supabase.schema('entity_instances' as never).from('source_registry')
    .select('id, precedence_rank').eq('source_code', VALUATION_SOURCE_CODE).maybeSingle();
  if (sourceError) throw new Error(sourceError.message);
  if (!source?.id) throw new ManualOverrideError('NOT_SET_UP', `There is no ${VALUATION_SOURCE_NAME} source.`);

  const codes = [...new Set(plan.writes.map((w) => w.attributeCode))];
  const { data: attrs, error: attrError } = await supabase.from('attribute_register')
    .select('id, attribute_code, domain_code').in('attribute_code', codes).in('domain_code', ['SECURITY', 'POSITION']);
  if (attrError) throw new Error(attrError.message);
  const attributeId = new Map((attrs || []).map((a) => [`${a.domain_code}:${a.attribute_code}`, a.id as string]));
  const missing = plan.writes.find((w) => !attributeId.has(`${w.domain}:${w.attributeCode}`));
  if (missing) throw new ManualOverrideError('NOT_SET_UP', `${missing.attributeCode} is not set up.`);

  const v = valuation as SecurityValuation;
  const metadata = {
    enteredFor: 'MODEL_VALUATION',
    model: v.model,
    securityId: book.security?.id,
    asOfDate: book.asOfDate,
    inputs: v.inputs,
    ...(v.model === 'DCF' ? { spreadBps: v.spreadBps, spreadFrom: v.inputs.spreadFrom } : {}),
  };
  // One call, one transaction: every value is saved or none is. Runs as the caller, so row security
  // refuses a record the caller may not write.
  const { error } = await supabase.schema('golden_master' as never).rpc('write_values', {
    p_items: plan.writes.map((w) => ({
      entity_id: w.entityId,
      attribute_id: attributeId.get(`${w.domain}:${w.attributeCode}`),
      source_id: source.id,
      valid_from: book.asOfDate,
      value: {
        golden_value: String(w.value),
        golden_value_numeric: w.value,
        golden_value_date: null,
        precedence_rank: Number(source.precedence_rank ?? 100),
        is_manual_override: false,
        override_reason: null,
        metadata,
      },
    })),
  });
  if (error) {
    if (error.code === '42501' || /row-level security|permission denied/i.test(error.message || '')) throw new ManualOverrideError('NO_ACCESS', 'You cannot change this security or its positions.');
    throw new Error(error.message || 'The valuation was not saved.');
  }
  // What is worked out from a mark (unrealized gain and the like) follows it. Bounded per record.
  for (const entityId of new Set(plan.writes.map((w) => w.entityId))) {
    const refreshed = await supabase.rpc('process_entity_calculated_attributes', { p_entity_id: entityId, p_limit: 20 });
    if (refreshed.error) console.error('Calculated attributes were not refreshed:', refreshed.error.message);
  }
  return { ok: true, reason: null, source: VALUATION_SOURCE_NAME, asOfDate: book.asOfDate, writes: plan.writes };
}
