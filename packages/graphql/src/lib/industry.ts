/**
 * Industry: the one classification reports, surfaces and the assistant group borrowers by.
 *
 * It is the issuer's Moody's industry (MOODYS_INDUSTRY_CODE, reference list MOODYS_INDUSTRY), the
 * platform's registered classification. Nothing registers an industry on a security or a position, and
 * other issuer fields that look like an industry (SECTOR, INDUSTRY, the GICS codes) are not it.
 *
 * A stored value counts only when it is on the list, read by its code or, for values loaded before the list
 * was enforced, its exact label. Anything else reads as unclassified: an industry is never shown as typed text.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** The registered attribute that holds a borrower's industry. */
export const INDUSTRY_ATTRIBUTE = 'MOODYS_INDUSTRY_CODE';
/** What a borrower with no industry on its list is shown as. */
export const UNCLASSIFIED = 'Unclassified';

export interface ListEntry { label: string; order: number }

/** The reference list an attribute is registered against, code to label, in its display order. */
export async function attributeListLabels(supabase: SupabaseClient, attributeCode: string): Promise<Map<string, ListEntry>> {
  const out = new Map<string, ListEntry>();
  const reg = await supabase.from('attribute_register').select('reference_list_code').eq('attribute_code', attributeCode).limit(1);
  const listCode = (reg.data?.[0] as { reference_list_code?: string } | undefined)?.reference_list_code;
  if (reg.error || !listCode) return out;
  const list = await supabase.schema('metadata_register').from('reference_lists').select('id').eq('list_code', listCode).limit(1);
  const listId = list.data?.[0]?.id;
  if (list.error || !listId) return out;
  const rows = await supabase.schema('metadata_register').from('reference_list_values').select('value_code, value_label, display_order').eq('list_id', listId);
  for (const row of rows.data || []) out.set(row.value_code as string, { label: row.value_label as string, order: Number(row.display_order) || 0 });
  return out;
}

/** The industry list, code to label. */
export const industryLabels = (supabase: SupabaseClient) => attributeListLabels(supabase, INDUSTRY_ATTRIBUTE);

/**
 * A stored industry value as its registered label, or null when it is not on the list.
 * A value written as the label itself (as early loads did) is accepted; anything else is not an industry.
 */
export function industryLabel(labels: ReadonlyMap<string, ListEntry>, value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  const byCode = labels.get(text);
  if (byCode) return byCode.label;
  for (const entry of labels.values()) if (entry.label === text) return entry.label;
  return null;
}
