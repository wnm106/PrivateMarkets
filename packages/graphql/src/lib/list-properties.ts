/**
 * Properties carried by the values of a reference list (a rating's Moody's factor, its ordinal,
 * whether it is in the CCC bucket). A list declares its properties once; each value holds a dated
 * value per property that follows As Of and Known. Values are written only through
 * public.set_list_value_property, which keeps what was on file before.
 *
 * Calculations read them with the LIST_PROPERTY and RATING calc kinds (see docs/CLO_RATINGS.md).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant } from './fund-surface';

export type PropertyType = 'NUMBER' | 'BOOLEAN' | 'STRING';

export interface ListProperty { id: string; code: string; name: string; dataType: PropertyType; description: string | null; displayOrder: number }

export interface PropertyCell { value: string; validFrom: string; validTo: string | null; knownSince: string; reason: string | null }

export interface ListProperties {
  listCode: string; asOfDate: string; knowledgeDate: string;
  properties: ListProperty[];
  /** Value id → property code → the value in force. */
  values: Record<string, Record<string, PropertyCell>>;
}

const OPEN_END = '9999-12-31';
const endOf = (d: string | null | undefined) => (!d || d.startsWith(OPEN_END) ? null : d.slice(0, 10));

export async function loadListProperties(supabase: SupabaseClient, args: { listCode: string; asOfDate?: string | null; knowledgeDate?: string | null }): Promise<ListProperties> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const { data: list, error: listError } = await supabase.from('reference_lists').select('id').eq('list_code', args.listCode).maybeSingle();
  if (listError) throw new Error(listError.message);
  if (!list) return { listCode: args.listCode, asOfDate: asOf, knowledgeDate: knowledge, properties: [], values: {} };
  const [{ data: props, error: propError }, { data: rows, error: rowError }] = await Promise.all([
    supabase.from('reference_list_properties').select('*').eq('list_id', list.id).order('display_order').order('property_code'),
    supabase.rpc('list_value_properties', { p_list_code: args.listCode, p_as_of: asOf, p_knowledge: knowledge }),
  ]);
  if (propError) throw new Error(propError.message);
  if (rowError) throw new Error(rowError.message);
  const values: ListProperties['values'] = {};
  for (const r of (rows || []) as any[]) {
    (values[r.value_id] ||= {})[r.property_code] = { value: r.property_value, validFrom: String(r.valid_from).slice(0, 10), validTo: endOf(r.valid_to), knownSince: r.system_from, reason: r.reason ?? null };
  }
  return {
    listCode: args.listCode, asOfDate: asOf, knowledgeDate: knowledge,
    properties: ((props || []) as any[]).map((p) => ({ id: p.id, code: p.property_code, name: p.property_name, dataType: p.data_type, description: p.description ?? null, displayOrder: p.display_order ?? 0 })),
    values,
  };
}

/** Every dated version of one value's properties, newest first. */
export async function loadListValuePropertyHistory(supabase: SupabaseClient, valueId: string) {
  const { data, error } = await supabase.rpc('list_value_property_history', { p_value_id: valueId });
  if (error) throw new Error(error.message);
  return ((data || []) as any[]).map((r) => ({
    property: r.property_code, value: r.property_value,
    validFrom: String(r.valid_from).slice(0, 10), validTo: endOf(r.valid_to),
    knownFrom: r.system_from, knownTo: endOf(r.system_to) ? r.system_to : null, reason: r.reason ?? null,
  }));
}

/** Sets one property of one value from a date on; an empty value ends it from that date. */
export async function setListValueProperty(supabase: SupabaseClient, args: { valueId: string; propertyCode: string; value?: string | null; validFrom?: string | null; reason?: string | null }) {
  const reason = args.reason?.trim();
  if (!reason) throw new Error('Say why the value changes');
  const { data, error } = await supabase.rpc('set_list_value_property', {
    p_value_id: args.valueId, p_property_code: args.propertyCode,
    p_value: args.value ?? null, p_valid_from: args.validFrom || null, p_reason: reason,
  });
  if (error) throw new Error(error.message);
  return { written: Number(data) || 0 };
}

export const PROPERTY_CODE = /^[a-z][a-z0-9_]*$/;

/** Declares a property on a list, or renames and re-describes one already declared (its code and type stay). */
export async function saveListProperty(supabase: SupabaseClient, args: { listId: string; propertyCode: string; propertyName: string; dataType: string; description?: string | null; displayOrder?: number | null }) {
  const code = args.propertyCode.trim();
  if (!PROPERTY_CODE.test(code)) throw new Error('A property code is lower case letters, digits and underscores, starting with a letter');
  const type = args.dataType.toUpperCase();
  if (!['NUMBER', 'BOOLEAN', 'STRING'].includes(type)) throw new Error('A property is a NUMBER, BOOLEAN or STRING');
  const name = args.propertyName.trim();
  if (!name) throw new Error('Name the property');
  const { data: existing, error: findError } = await supabase.from('reference_list_properties').select('id, data_type').eq('list_id', args.listId).eq('property_code', code).maybeSingle();
  if (findError) throw new Error(findError.message);
  if (existing) {
    if (existing.data_type !== type) throw new Error(`${code} is already a ${existing.data_type}; its type cannot change`);
    const patch: Record<string, unknown> = { property_name: name, description: args.description ?? null, updated_at: new Date().toISOString() };
    if (args.displayOrder != null) patch.display_order = args.displayOrder;
    const { error } = await supabase.from('reference_list_properties').update(patch).eq('id', existing.id);
    if (error) throw new Error(error.message);
    return { id: existing.id, created: false };
  }
  const { data, error } = await supabase.from('reference_list_properties').insert({
    list_id: args.listId, property_code: code, property_name: name, data_type: type,
    description: args.description ?? null, display_order: args.displayOrder ?? 0,
  }).select('id').single();
  if (error) throw new Error(error.message);
  return { id: data.id, created: true };
}
