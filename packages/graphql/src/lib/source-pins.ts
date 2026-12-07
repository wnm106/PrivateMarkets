import type { Context } from '../context';

/** A pin as golden_master.explain_golden_source returns it. */
export interface ExplainedPin {
  source: string;
  sourceId?: string;
  reason: string;
  pinnedBy: string | null;
  pinnedAt: string | null;
  inForce?: boolean | null;
  /** The gating rule holding the pinned source's value, when it is held. */
  heldBy?: string | null;
}

/** A pin as golden_master.record_source_pins returns it. */
interface RecordPinRow {
  attribute_code: string;
  source_code: string;
  reason: string;
  pinned_by: string | null;
  pinned_at: string | null;
}

export interface SourcePin {
  sourceCode: string;
  reason: string;
  pinnedBy: string | null;
  pinnedAt: string | null;
  inForce: boolean | null;
  /** The gating rule holding the pinned source's value, when it is held. */
  heldBy?: string | null;
}

function missingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function|record_source_pins/i.test(error.message || '');
}

/** Display names for the people who pinned, from tenancy.profiles. */
async function personNames(context: Context, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (unique.length === 0) return names;
  const { data } = await context.supabase.schema('tenancy').from('profiles').select('id, display_name').in('id', unique);
  for (const profile of (data || []) as Array<{ id: string; display_name: string | null }>) {
    if (profile.display_name) names.set(profile.id, profile.display_name);
  }
  return names;
}

export async function pinFromExplanation(context: Context, pin: ExplainedPin | null | undefined): Promise<SourcePin | null> {
  if (!pin?.source) return null;
  const names = await personNames(context, [pin.pinnedBy]);
  return {
    sourceCode: pin.source,
    reason: pin.reason,
    pinnedBy: (pin.pinnedBy && names.get(pin.pinnedBy)) || (pin.pinnedBy ? 'Unknown user' : 'System'),
    pinnedAt: pin.pinnedAt,
    inForce: pin.inForce ?? null,
    heldBy: pin.heldBy ?? null,
  };
}

/**
 * The pins on one record known at the Knowledge date (now when null), by attribute code.
 * Whether each decided the winner is not known here: the stored rule on the value says so.
 */
export async function loadRecordPins(context: Context, entityId: string, knownAt: string | null): Promise<Map<string, SourcePin>> {
  const { data, error } = await context.supabase
    .schema('golden_master')
    .rpc('record_source_pins', { p_entity_id: entityId, p_knowledge: knownAt });
  if (error) {
    // Before 20261221100000_pinned_golden_source.sql is applied the function does not exist:
    // the record shows no pins rather than failing its Sources panel.
    if (missingFunction(error)) return new Map();
    throw error;
  }
  const rows = (data || []) as RecordPinRow[];
  const names = await personNames(context, rows.map((row) => row.pinned_by));
  const pins = new Map<string, SourcePin>();
  for (const row of rows) {
    pins.set(row.attribute_code, {
      sourceCode: row.source_code,
      reason: row.reason,
      pinnedBy: (row.pinned_by && names.get(row.pinned_by)) || (row.pinned_by ? 'Unknown user' : 'System'),
      pinnedAt: row.pinned_at,
      inForce: null,
    });
  }
  return pins;
}
