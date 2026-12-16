/**
 * Load the records the cashflow engine projects a deal from, on the server, at one As Of date.
 * The page loads the same records through GraphQL (apps/web/lib/deal-tabs/cashflow.ts);
 * both hand them to projectDealTranches, so the stored model and the tabs read the same terms.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { curvesFrom, TERM_ATTRIBUTES, type ChildRecord, type Curve, type DealCashflowRecords, type TermRecord } from './cashflow-engine';
import { knowledgeInstant, links, loadEntities, loadEntitiesOfDomain } from './fund-surface';

const CURVE_ATTRIBUTES = ['CURVE_NAME', 'CURVE_CURRENCY', 'CURVE_INDEX', 'CURVE_AS_OF_DATE'];
const RATE_ATTRIBUTES = ['FORWARD_TENOR', 'FORWARD_RATE_VALUE', 'FORWARD_START_DATE', 'FORWARD_MATURITY_DATE'];

type Winning = { entity_id: string; attribute_id: string; golden_value: string | null; golden_value_numeric: number | null };

async function attributeIds(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', codes);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row) => [row.attribute_code as string, row.id as string]));
}

/** Each entity's winning values for these codes, as an attribute map, as known at an instant (now when none). */
async function attributesOf(supabase: SupabaseClient, entityIds: string[], ids: Map<string, string>, codes: readonly string[], asOf: string, knownAt?: string | null): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>(entityIds.map((id) => [id, {}]));
  const picked = codes.filter((code) => ids.has(code)).map((code) => ids.get(code) as string);
  if (!entityIds.length || !picked.length) return out;
  const codeOf = new Map([...ids].map(([code, id]) => [id, code]));
  const knowledge = knownAt || new Date().toISOString();
  for (let index = 0; index < entityIds.length; index += 150) {
    const { data, error } = await supabase.schema('golden_master').rpc('winning_attribute_values', {
      p_entity_ids: entityIds.slice(index, index + 150),
      p_attribute_ids: picked,
      p_as_of: asOf,
      p_knowledge: knowledge,
      p_require_text: false,
    });
    if (error) throw new Error(error.message);
    for (const row of (data || []) as Winning[]) {
      const code = codeOf.get(row.attribute_id);
      if (!code) continue;
      const map = out.get(row.entity_id) || {};
      map[code] = row.golden_value ?? (row.golden_value_numeric != null ? String(row.golden_value_numeric) : null);
      out.set(row.entity_id, map);
    }
  }
  return out;
}

/** Links in force on the date, as known at an instant (now when none), through the shared reader. */
async function childLinks(supabase: SupabaseClient, relationshipCode: string, parentIds: string[], asOf: string, knownAt?: string | null): Promise<Array<{ parent: string; child: string }>> {
  const rows = await links(supabase, relationshipCode, 'parent_entity_id', parentIds, asOf, knownAt || knowledgeInstant(null));
  return rows.map((row) => ({ parent: row.parent_entity_id, child: row.child_entity_id }));
}

/** The records behind these ids, through the shared reader. */
async function recordsOf(supabase: SupabaseClient, ids: string[]): Promise<Array<{ id: string; name: string }>> {
  const rows = await loadEntities(supabase, [...new Set(ids)]);
  return rows.map((row) => ({ id: row.id, name: row.entity_name || '' }));
}

/**
 * Securities with their interest contracts, and the forward curves, for accruing positions that hang off a
 * security rather than a deal: a fund's book. The same readers and attribute lists as a deal's records, so a
 * position's income is worked from the terms a deal's projection would read.
 *
 * `knowledge` reads the terms as they were on record at that instant (the top bar's Known, or an as-known
 * run's): a rate changed later is not in them. None reads them as known now.
 */
export async function loadSecurityTermRecords(
  supabase: SupabaseClient,
  input: { securityIds: string[]; asOf: string; knowledge?: string | null; schedule?: boolean; curves?: boolean },
): Promise<{ securities: Map<string, TermRecord>; contracts: Map<string, TermRecord[]>; curves: Curve[]; schedules: Map<string, TermRecord[]> }> {
  const securityIds = [...new Set(input.securityIds.filter(Boolean))];
  const known = input.knowledge || null;
  const [contractLinks, curveRows, schedules] = await Promise.all([
    securityIds.length ? childLinks(supabase, 'SECURITY_CONTRACT', securityIds, input.asOf, known) : Promise.resolve([]),
    input.curves === false ? Promise.resolve([]) : loadEntitiesOfDomain(supabase, 'FORWARD_CURVE').then((rows) => rows.map((row) => ({ id: row.id, name: row.entity_name || '' }))),
    input.schedule ? loadSecuritySchedules(supabase, securityIds, input.asOf, known) : Promise.resolve(new Map<string, TermRecord[]>()),
  ]);
  const rateLinks = curveRows.length ? await childLinks(supabase, 'CURVE_FORWARD_RATE', curveRows.map((row) => row.id), input.asOf, known) : [];
  const [contractRows, rateRows] = await Promise.all([
    recordsOf(supabase, contractLinks.map((link) => link.child)),
    recordsOf(supabase, rateLinks.map((link) => link.child)),
  ]);
  const ids = await attributeIds(supabase, [...TERM_ATTRIBUTES.INTEREST_CONTRACT, ...TERM_ATTRIBUTES.SECURITY, ...CURVE_ATTRIBUTES, ...RATE_ATTRIBUTES]);
  const [securityAttrs, contractAttrs, curveAttrs, rateAttrs] = await Promise.all([
    attributesOf(supabase, securityIds, ids, TERM_ATTRIBUTES.SECURITY, input.asOf, known),
    attributesOf(supabase, contractRows.map((row) => row.id), ids, TERM_ATTRIBUTES.INTEREST_CONTRACT, input.asOf, known),
    attributesOf(supabase, curveRows.map((row) => row.id), ids, CURVE_ATTRIBUTES, input.asOf, known),
    attributesOf(supabase, rateRows.map((row) => row.id), ids, RATE_ATTRIBUTES, input.asOf, known),
  ]);
  const securities = new Map<string, TermRecord>();
  for (const id of securityIds) {
    const attributes = securityAttrs.get(id) || {};
    // A security with no terms of its own adds nothing; the position's coupon is read instead.
    if (Object.values(attributes).some((value) => value != null && value !== '')) securities.set(id, { id, name: null, attributes });
  }
  const contracts = new Map<string, TermRecord[]>();
  for (const row of contractRows) {
    const parent = contractLinks.find((link) => link.child === row.id)?.parent;
    if (!parent) continue;
    contracts.set(parent, [...(contracts.get(parent) || []), { id: row.id, name: row.name, attributes: contractAttrs.get(row.id) || {} }]);
  }
  const curves = curvesFrom(
    curveRows.map((row) => ({ id: row.id, name: row.name, attributes: curveAttrs.get(row.id) || {} })),
    rateRows.map((row) => ({ id: row.id, name: row.name, attributes: rateAttrs.get(row.id) || {}, parentId: rateLinks.find((link) => link.child === row.id)?.parent || null })),
  );
  return { securities, contracts, curves, schedules };
}

/** Each security's AMORTIZATION rows (draws, installments, prepayments on file), as known at an instant. */
async function loadSecuritySchedules(supabase: SupabaseClient, securityIds: string[], asOf: string, known: string | null): Promise<Map<string, TermRecord[]>> {
  const out = new Map<string, TermRecord[]>();
  if (!securityIds.length) return out;
  const rowLinks = await childLinks(supabase, 'SECURITY_AMORTIZATION', securityIds, asOf, known);
  if (!rowLinks.length) return out;
  const [rows, ids] = await Promise.all([recordsOf(supabase, rowLinks.map((link) => link.child)), attributeIds(supabase, [...TERM_ATTRIBUTES.AMORTIZATION])]);
  const attrs = await attributesOf(supabase, rows.map((row) => row.id), ids, TERM_ATTRIBUTES.AMORTIZATION, asOf, known);
  for (const row of rows) {
    const parent = rowLinks.find((link) => link.child === row.id)?.parent;
    if (parent) out.set(parent, [...(out.get(parent) || []), { id: row.id, name: row.name, attributes: attrs.get(row.id) || {} }]);
  }
  return out;
}

/**
 * The interest contracts under credit facilities a book borrows on (FACILITY_CONTRACT), by facility, with
 * the attributes a loan's contracts are read with: a facility's reset frequency and pay days are a
 * contract's.
 */
export async function loadFacilityContracts(supabase: SupabaseClient, input: { facilityIds: string[]; asOf: string; knowledge?: string | null }): Promise<Map<string, TermRecord[]>> {
  const facilityIds = [...new Set(input.facilityIds.filter(Boolean))];
  const out = new Map<string, TermRecord[]>();
  if (!facilityIds.length) return out;
  const contractLinks = await childLinks(supabase, 'FACILITY_CONTRACT', facilityIds, input.asOf, input.knowledge);
  if (!contractLinks.length) return out;
  const contractRows = await recordsOf(supabase, contractLinks.map((link) => link.child));
  const ids = await attributeIds(supabase, [...TERM_ATTRIBUTES.INTEREST_CONTRACT]);
  const attrs = await attributesOf(supabase, contractRows.map((row) => row.id), ids, TERM_ATTRIBUTES.INTEREST_CONTRACT, input.asOf, input.knowledge);
  for (const row of contractRows) {
    const parent = contractLinks.find((link) => link.child === row.id)?.parent;
    if (parent) out.set(parent, [...(out.get(parent) || []), { id: row.id, name: row.name, attributes: attrs.get(row.id) || {} }]);
  }
  return out;
}

export async function loadDealCashflowRecords(
  supabase: SupabaseClient,
  input: { dealId: string; tranches: Array<{ id: string; securityId?: string | null }>; asOf: string },
): Promise<DealCashflowRecords> {
  const securityIds = [...new Set(input.tranches.map((tranche) => tranche.securityId).filter((id): id is string => Boolean(id)))];
  const trancheIds = [...new Set(input.tranches.map((tranche) => tranche.id))];
  const [contractLinks, scheduleLinks, curveRows] = await Promise.all([
    childLinks(supabase, 'SECURITY_CONTRACT', securityIds, input.asOf),
    childLinks(supabase, 'SECURITY_AMORTIZATION', securityIds, input.asOf),
    loadEntitiesOfDomain(supabase, 'FORWARD_CURVE').then((rows) => rows.map((row) => ({ id: row.id, name: row.entity_name || '' }))),
  ]);
  const rateLinks = await childLinks(supabase, 'CURVE_FORWARD_RATE', curveRows.map((row) => row.id), input.asOf);
  const [contractRows, scheduleRows, rateRows] = await Promise.all([
    recordsOf(supabase, contractLinks.map((link) => link.child)),
    recordsOf(supabase, scheduleLinks.map((link) => link.child)),
    recordsOf(supabase, rateLinks.map((link) => link.child)),
  ]);

  const codes = [
    ...TERM_ATTRIBUTES.INTEREST_CONTRACT, ...TERM_ATTRIBUTES.SECURITY, ...TERM_ATTRIBUTES.AMORTIZATION,
    ...TERM_ATTRIBUTES.DEAL_TRANCHE, ...TERM_ATTRIBUTES.DEAL, ...CURVE_ATTRIBUTES, ...RATE_ATTRIBUTES,
  ];
  const ids = await attributeIds(supabase, codes);
  const [dealAttrs, trancheAttrs, securityAttrs, contractAttrs, scheduleAttrs, curveAttrs, rateAttrs] = await Promise.all([
    attributesOf(supabase, [input.dealId], ids, TERM_ATTRIBUTES.DEAL, input.asOf),
    attributesOf(supabase, trancheIds, ids, TERM_ATTRIBUTES.DEAL_TRANCHE, input.asOf),
    attributesOf(supabase, securityIds, ids, TERM_ATTRIBUTES.SECURITY, input.asOf),
    attributesOf(supabase, contractRows.map((row) => row.id), ids, TERM_ATTRIBUTES.INTEREST_CONTRACT, input.asOf),
    attributesOf(supabase, scheduleRows.map((row) => row.id), ids, TERM_ATTRIBUTES.AMORTIZATION, input.asOf),
    attributesOf(supabase, curveRows.map((row) => row.id), ids, CURVE_ATTRIBUTES, input.asOf),
    attributesOf(supabase, rateRows.map((row) => row.id), ids, RATE_ATTRIBUTES, input.asOf),
  ]);

  const record = (id: string, name: string | null, attrs: Map<string, Record<string, unknown>>): TermRecord => ({ id, name, attributes: attrs.get(id) || {} });
  const child = (rows: Array<{ id: string; name: string }>, links: Array<{ parent: string; child: string }>, attrs: Map<string, Record<string, unknown>>): ChildRecord[] =>
    rows.map((row) => ({ ...record(row.id, row.name, attrs), parentId: links.find((link) => link.child === row.id)?.parent || null }));

  return {
    deal: record(input.dealId, null, dealAttrs),
    tranches: trancheIds.map((id) => record(id, null, trancheAttrs)),
    securities: securityIds.map((id) => record(id, null, securityAttrs)),
    contracts: child(contractRows, contractLinks, contractAttrs),
    schedule: child(scheduleRows, scheduleLinks, scheduleAttrs),
    curves: curveRows.map((row) => record(row.id, row.name, curveAttrs)),
    forwardRates: child(rateRows, rateLinks, rateAttrs),
  };
}
