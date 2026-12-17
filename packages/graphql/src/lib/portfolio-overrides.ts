/**
 * Portfolio overrides: a manager's own value for a record's attribute, in one portfolio.
 *
 * The compliance engine reads them in the database (compliance.group_membership and
 * compliance.clo_diversity_rows, supabase/migrations/20270550100000_portfolio_overrides.sql), so every test,
 * pro forma and capacity agrees with them. This module is the other half: it lists the attributes open to
 * override, reads the overrides in force for a CLO as of the user's dates, and sets and ends them as the
 * caller (row security keeps each client to its own). The book reads the same rows so a holding shows the
 * industry the tests used, and says it was overridden.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { attributeListLabels } from './industry';
import { loadEntities } from './fund-surface';

/** An attribute a manager may override, with the values it accepts when it is a list. */
export interface OverrideAttribute { code: string; name: string; options: Array<{ code: string; label: string }> }

/** One override in force: this portfolio reads `value` for the record's attribute in place of the global value. */
export interface PortfolioOverride {
  id: string; fundId: string; entityId: string; entityName: string | null;
  attributeCode: string; attributeName: string;
  value: string; valueLabel: string;
  reason: string; validFrom: string; validTo: string | null;
  by: string | null; since: string;
}

export const overrideKey = (entityId: string, attributeCode: string) => `${entityId}|${attributeCode}`;

/** The end of time in a valid period: shown as "no end". */
const OPEN = '9999-12-31';

interface Row {
  id: string; fund_id: string; entity_id: string; attribute_id: string; value: string; reason: string;
  valid_from: string; valid_to: string; system_from: string; created_by_name: string | null;
}

const refuse = (error: { message: string; code?: string }) =>
  new Error(error.code === '42501' ? 'You cannot change overrides for this CLO.' : error.message);

/** The attributes open to override, each with the values on its reference list, in the list's order. */
export async function listOverrideAttributes(supabase: SupabaseClient): Promise<OverrideAttribute[]> {
  const open = await supabase.schema('metadata_register').from('override_attributes').select('attribute_id');
  if (open.error) throw refuse(open.error);
  const ids = ((open.data || []) as Array<{ attribute_id: string }>).map((r) => r.attribute_id);
  if (!ids.length) return [];
  const reg = await supabase.from('attribute_register').select('id, attribute_code, attribute_name').in('id', ids);
  if (reg.error) throw refuse(reg.error);
  const out: OverrideAttribute[] = [];
  for (const row of (reg.data || []) as Array<{ id: string; attribute_code: string; attribute_name: string | null }>) {
    const labels = await attributeListLabels(supabase, row.attribute_code);
    const options = [...labels.entries()].sort((a, b) => a[1].order - b[1].order || a[1].label.localeCompare(b[1].label)).map(([code, e]) => ({ code, label: e.label }));
    out.push({ code: row.attribute_code, name: row.attribute_name || row.attribute_code, options });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The overrides in force for some CLOs: valid on the As Of date and known by the Knowledge date, the same
 * two dates the engine reads them at. Keyed by CLO, then by record and attribute.
 */
export async function loadFundOverrides(
  supabase: SupabaseClient, fundIds: string[], asOf: string, knowledge: string,
): Promise<Map<string, Map<string, PortfolioOverride>>> {
  const out = new Map<string, Map<string, PortfolioOverride>>();
  const ids = [...new Set(fundIds)].filter(Boolean);
  if (!ids.length) return out;
  const { data, error } = await supabase.schema('compliance').from('portfolio_overrides')
    .select('id, fund_id, entity_id, attribute_id, value, reason, valid_from, valid_to, system_from, created_by_name')
    .in('fund_id', ids).lte('valid_from', asOf).gte('valid_to', asOf).lte('system_from', knowledge).gt('system_to', knowledge)
    .order('valid_from', { ascending: true }).limit(5000);
  if (error) throw refuse(error);
  const rows = (data || []) as Row[];
  if (!rows.length) return out;

  const attrIds = [...new Set(rows.map((r) => r.attribute_id))];
  const reg = await supabase.from('attribute_register').select('id, attribute_code, attribute_name').in('id', attrIds);
  if (reg.error) throw refuse(reg.error);
  const attr = new Map(((reg.data || []) as Array<{ id: string; attribute_code: string; attribute_name: string | null }>).map((a) => [a.id, a]));
  const labels = new Map<string, Awaited<ReturnType<typeof attributeListLabels>>>();
  for (const a of attr.values()) labels.set(a.attribute_code, await attributeListLabels(supabase, a.attribute_code));
  const names = new Map((await loadEntities(supabase, [...new Set(rows.map((r) => r.entity_id))])).map((e) => [e.id, e.entity_name as string]));

  // Rows come oldest start first, so a later start replaces an earlier one that is still in force.
  for (const r of rows) {
    const a = attr.get(r.attribute_id);
    if (!a) continue;
    const list = labels.get(a.attribute_code);
    const o: PortfolioOverride = {
      id: r.id, fundId: r.fund_id, entityId: r.entity_id, entityName: names.get(r.entity_id) ?? null,
      attributeCode: a.attribute_code, attributeName: a.attribute_name || a.attribute_code,
      value: r.value, valueLabel: list?.get(r.value)?.label ?? r.value,
      reason: r.reason, validFrom: r.valid_from, validTo: r.valid_to >= OPEN ? null : r.valid_to,
      by: r.created_by_name, since: r.system_from,
    };
    if (!out.has(r.fund_id)) out.set(r.fund_id, new Map());
    out.get(r.fund_id)!.set(overrideKey(r.entity_id, a.attribute_code), o);
  }
  return out;
}

/** A CLO's overrides in force, newest start first, for its Overrides tab. */
export async function listPortfolioOverrides(supabase: SupabaseClient, fundId: string, asOf: string, knowledge: string): Promise<PortfolioOverride[]> {
  const byFund = await loadFundOverrides(supabase, [fundId], asOf, knowledge);
  return [...(byFund.get(fundId)?.values() ?? [])].sort((a, b) => b.validFrom.localeCompare(a.validFrom) || (a.entityName || '').localeCompare(b.entityName || ''));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Set a portfolio's value for a record's attribute from a date. The database checks the attribute is open, the value is on its list and a reason is given. */
export async function setPortfolioOverride(
  supabase: SupabaseClient,
  args: { fundId: string; entityId: string; attributeCode: string; value: string; reason: string; validFrom: string; byName: string | null },
): Promise<string> {
  if (!DAY.test(args.validFrom)) throw new Error('Give the date the override starts as YYYY-MM-DD.');
  const { data, error } = await supabase.rpc('set_portfolio_override', {
    p_fund_id: args.fundId, p_entity_id: args.entityId, p_attribute_code: args.attributeCode, p_value: args.value,
    p_reason: args.reason, p_valid_from: args.validFrom, p_by_name: args.byName,
  });
  if (error) throw refuse(error);
  return data as string;
}

/** End a portfolio's override from a date: the global value reads again from then. */
export async function clearPortfolioOverride(
  supabase: SupabaseClient,
  args: { fundId: string; entityId: string; attributeCode: string; from: string; byName: string | null },
): Promise<number> {
  if (!DAY.test(args.from)) throw new Error('Give the date the override ends as YYYY-MM-DD.');
  const { data, error } = await supabase.rpc('clear_portfolio_override', {
    p_fund_id: args.fundId, p_entity_id: args.entityId, p_attribute_code: args.attributeCode, p_from: args.from, p_by_name: args.byName,
  });
  if (error) throw refuse(error);
  return Number(data) || 0;
}
