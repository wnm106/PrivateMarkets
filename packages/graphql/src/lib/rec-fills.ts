import type { SupabaseClient } from '@supabase/supabase-js';
import { ManualOverrideError, OPEN_SYSTEM_TO, manualSourceId, refreshCalculations, writeManualOverride } from './source-write';

/*
 * Filling a gap in a NAV close's inputs by hand.
 *
 * When the administrator's pack (or the agent's prices) leaves a value out, a person types it on the close's Rec inputs
 * tab. The value is written on the record it belongs to as a Manual Entry value: a source of its own, so nothing a file
 * loaded is changed, with who saved it (stamped by golden_master.write_value), when (Known: system_from) and why (the
 * reason). It is dated at the period end (As Of). A mark holds for that date only; a fund term holds from then on.
 *
 * The close uses the file's own value whenever there is one, so an entry fills the gap only until the file supplies it
 * (fund-rec-store.ts). Withdrawing an entry ends what is known of it from now: it stays in the history, at earlier Known.
 */

/** What may be filled, by the record domain it lives on, and whether the value holds for the period end alone. */
const FILLABLE: Record<string, { domain: string; periodOnly: boolean }> = {
  POSITION_MARK: { domain: 'POSITION', periodOnly: true },
  POSITION_AGENT_MARK: { domain: 'POSITION', periodOnly: true },
  FUND_MGMT_FEE_RATE_PCT: { domain: 'FUND', periodOnly: false },
  FUND_TOTAL_COMMITMENTS: { domain: 'FUND', periodOnly: false },
  FUND_PREF_RETURN_PCT: { domain: 'FUND', periodOnly: false },
  FUND_CARRY_PCT: { domain: 'FUND', periodOnly: false },
};

export interface RecFillInput {
  fundId: string;
  periodEnd: string;
  /** The reconciliation input the value fills (marks, terms). */
  inputKey: string;
  entityId: string;
  attributeCode: string;
  value: string;
  reason: string;
}

const dateOnly = (value: string) => String(value || '').slice(0, 10);

export async function fillRecInput(supabase: SupabaseClient, input: RecFillInput): Promise<{ valueId: string }> {
  const spec = FILLABLE[input.attributeCode];
  if (!spec) throw new ManualOverrideError('INVALID_VALUE', 'That value cannot be entered from the close.');
  const periodEnd = dateOnly(input.periodEnd);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) throw new ManualOverrideError('INVALID_VALUE', 'The close has no period end.');
  if (!String(input.value ?? '').trim()) throw new ManualOverrideError('INVALID_VALUE', 'Enter a value.');

  const [record, attribute] = await Promise.all([
    supabase.from('entity_master').select('entity_id, domain_code').eq('entity_id', input.entityId).maybeSingle(),
    supabase.from('attribute_register').select('id, data_type').eq('attribute_code', input.attributeCode).maybeSingle(),
  ]);
  if (record.error) throw new Error(record.error.message);
  if (!record.data) throw new ManualOverrideError('NO_ACCESS', 'That record was not found, or you may not read it.');
  if (record.data.domain_code !== spec.domain) throw new ManualOverrideError('INVALID_VALUE', 'That value does not belong on this record.');
  if (spec.domain === 'FUND' && input.entityId !== input.fundId) throw new ManualOverrideError('INVALID_VALUE', 'Fund terms are entered on the fund being closed.');
  if (attribute.error) throw new Error(attribute.error.message);
  if (!attribute.data) throw new ManualOverrideError('NOT_SET_UP', `${input.attributeCode} is not set up.`);

  const written = await writeManualOverride(supabase as never, {
    entityId: input.entityId,
    attribute: attribute.data,
    value: input.value,
    validFrom: periodEnd,
    validTo: spec.periodOnly ? periodEnd : null,
    reason: input.reason,
    metadata: { enteredFor: 'NAV_CLOSE', fundId: input.fundId, periodEnd, input: input.inputKey },
  });
  await refreshCalculations(supabase as never, input.entityId);
  return { valueId: written.id };
}

/** Withdraw a value entered by hand: from now on it is not known, and the gap shows again. Earlier Known still sees it. */
export async function withdrawRecFill(supabase: SupabaseClient, valueId: string): Promise<{ withdrawn: true }> {
  const sourceId = await manualSourceId(supabase as never);
  // One conditional update, through the public view as clearing a manual override does, so row security applies to
  // the caller: only a current row of the Manual Entry source is ended.
  const ended = await supabase
    .from('entity_attribute_values')
    .update({ system_to: new Date().toISOString() })
    .eq('id', valueId)
    .eq('source_id', sourceId)
    .eq('system_to', OPEN_SYSTEM_TO)
    .select('id, entity_id');
  if (ended.error) throw new Error(ended.error.message);
  const row = ended.data?.[0];
  if (!row) throw new ManualOverrideError('NO_ACCESS', 'That entry was not found, was already replaced or withdrawn, or you may not change it.');
  await refreshCalculations(supabase as never, String(row.entity_id));
  return { withdrawn: true };
}
