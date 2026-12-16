/**
 * The CRM's email lookups for the Outlook pane (docs/CRM.md, "Outlook add-in"). The pane's
 * full context, with the CRM's cards, is built in apps/web/lib/outlook-context.ts.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context } from '../context';

/** The interaction published from an email with this message id, or null. */
export async function syncedEmail(supabase: SupabaseClient, internetMessageId: string | null | undefined): Promise<Record<string, unknown> | null> {
  const id = String(internetMessageId || '').trim();
  if (!id) return null;
  const { data, error } = await supabase.rpc('crm_interaction_by_external', { p_external_id: id });
  // Before the lookup exists the pane still works, without the synced state.
  if (error) return null;
  return (data as Record<string, unknown> | null) || null;
}

/** Add or remove records an interaction is tagged to; the people on it stay. */
export async function tagInteraction(context: Context, input: { id: string; add?: string[] | null; remove?: string[] | null }) {
  const { data, error } = await context.supabase.rpc('crm_tag_interaction', {
    p_id: input.id, p_add: input.add?.length ? input.add : null, p_remove: input.remove?.length ? input.remove : null,
  });
  if (error) {
    if (/crm_tag_interaction/.test(error.message)) throw new Error('Tagging after publishing is not set up in this database yet.');
    throw new Error(error.message);
  }
  return data;
}
