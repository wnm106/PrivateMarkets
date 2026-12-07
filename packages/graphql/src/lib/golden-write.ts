/**
 * The two ways application code changes a golden value.
 *
 * writeGoldenValue records "this source says the value is X from this date",
 * through golden_master.write_value. Rows from that source that overlap the new
 * period stop being current knowledge and their parts outside it are written
 * again, so every other date keeps its value and every earlier knowledge date
 * keeps its answer.
 *
 * endGoldenValue records "this source has no value from this date", until its
 * next later value, through the same function called with no value. The part
 * of the row before the date stays current; nothing is deleted or edited.
 *
 * writeGoldenValues does a list of both in one call and one transaction.
 *
 * Both run with whatever client they are given, so row level security and the
 * guard_value_rows trigger decide for a signed-in caller.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export const OPEN_SYSTEM_TO = '9999-12-31 23:59:59';

/** Columns golden_master.write_value takes for the new row. Omitted ones keep their defaults. */
export interface GoldenValueColumns {
  golden_value?: string | null;
  golden_value_numeric?: number | null;
  golden_value_date?: string | null;
  golden_value_timestamp?: string | null;
  golden_value_boolean?: boolean | null;
  golden_value_jsonb?: unknown;
  precedence_rank?: number | null;
  is_manual_override?: boolean | null;
  override_reason?: string | null;
  confidence_score?: number | null;
  metadata?: Record<string, unknown> | null;
  period_grain?: string | null;
  statement_basis?: string | null;
  source_value_id?: string | null;
  load_batch_id?: string | null;
}

export interface GoldenWrite {
  entityId: string;
  attributeId: string;
  sourceId: string;
  /** First date the value holds (YYYY-MM-DD). */
  validFrom: string;
  value: GoldenValueColumns;
  /** Last date the value holds. Null: until this source's next later value, or open-ended. */
  validTo?: string | null;
}

function message(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return fallback;
}

/** The source a person names for a value they type; MANUAL when they name none or one that is not a code. */
export function personValueSourceCode(requested: unknown): string {
  const code = typeof requested === 'string' ? requested.trim().toUpperCase() : '';
  return /^[A-Z][A-Z0-9_]{0,48}$/.test(code) ? code : 'MANUAL';
}

/**
 * The columns a value a person types is written with: its text, the number it reads as, and its
 * rank. Typed in by hand (the MANUAL source) it is an override and outranks every source; from a
 * named source it takes that source's rank. Null when there is no text to write. Used by a record
 * save (updateEntity) and a bundle draft (bundle-store.ts), so both write the same value.
 */
export function personValueColumns(
  raw: unknown,
  source: { code: string; precedenceRank?: number | null },
): GoldenValueColumns | null {
  const text = typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : null;
  if (!text) return null;
  const numeric = typeof raw === 'number' ? raw : Number.isFinite(Number(text)) ? Number(text) : null;
  const manual = source.code === 'MANUAL';
  return {
    golden_value: text,
    golden_value_numeric: numeric,
    precedence_rank: manual ? 1 : (source.precedenceRank ?? 100),
    is_manual_override: manual,
  };
}

/** Writes one source's value for a period as current knowledge. Returns the new row id. */
export async function writeGoldenValue(supabase: SupabaseClient, input: GoldenWrite): Promise<string> {
  const value = definedColumns(input.value);
  const { data, error } = await supabase.schema('golden_master').rpc('write_value', {
    p_entity_id: input.entityId,
    p_attribute_id: input.attributeId,
    p_source_id: input.sourceId,
    p_valid_from: input.validFrom,
    p_value: value,
    p_valid_to: input.validTo ?? null,
  });
  if (error) throw new Error(message(error, 'The value could not be saved.'));
  if (typeof data !== 'string') throw new Error('The value was not saved.');
  return data;
}

/** One write for writeGoldenValues: a value from a date, or (value null) no value from that date. */
export interface GoldenListItem {
  entityId: string;
  attributeId: string;
  sourceId: string;
  validFrom: string;
  /** Null: the source has no value from validFrom until its next later value. */
  value: GoldenValueColumns | null;
  validTo?: string | null;
}

function definedColumns(value: GoldenValueColumns): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(value)) {
    if (column !== undefined) out[key] = column;
  }
  return out;
}

/**
 * Ends one source's current value on `from`, for the plain series (no period
 * grain or statement basis), through golden_master.write_value with no value.
 * The row covering `from` stops being current knowledge, so the source has no
 * value from `from` until its next later value; its part before `from` stays
 * current, with its receipt, and values dated after it are kept.
 */
export async function endGoldenValue(
  supabase: SupabaseClient,
  input: { entityId: string; attributeId: string; sourceId: string; from: string },
): Promise<void> {
  const { error } = await supabase.schema('golden_master').rpc('write_value', {
    p_entity_id: input.entityId,
    p_attribute_id: input.attributeId,
    p_source_id: input.sourceId,
    p_valid_from: input.from,
    p_value: null,
    p_valid_to: null,
  });
  if (error) throw new Error(message(error, 'The value could not be ended.'));
}

/**
 * Writes and ends values in order, in one call and one transaction
 * (golden_master.write_values): every item is applied, or none is. Each item is
 * what writeGoldenValue or endGoldenValue would do. Returns the new row id per
 * item, null for an end.
 */
export async function writeGoldenValues(supabase: SupabaseClient, items: GoldenListItem[]): Promise<Array<string | null>> {
  if (!items.length) return [];
  const { data, error } = await supabase.schema('golden_master').rpc('write_values', {
    p_items: items.map((item) => ({
      entity_id: item.entityId,
      attribute_id: item.attributeId,
      source_id: item.sourceId,
      valid_from: item.validFrom,
      value: item.value ? definedColumns(item.value) : null,
      valid_to: item.validTo ?? null,
    })),
  });
  if (error) throw new Error(message(error, 'The values could not be saved.'));
  // Before 20261215110000, write_values answered SQL null for a call with an end in it (appending a null id
  // nulled the array). The call is one transaction and raised nothing, so every item was applied.
  if (data == null && items.some((item) => !item.value)) return items.map(() => null);
  if (!Array.isArray(data) || data.length !== items.length) throw new Error('The values were not saved.');
  return data as Array<string | null>;
}
