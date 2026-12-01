import { valuesAgree, type ResolutionField } from '@/lib/conflict-resolution';
import { RESOLVE_CONSENSUS_MUTATION, SUBMIT_MANUAL_OVERRIDE_MUTATION, graphqlMutation } from '@/lib/graphql';

export const RESOLUTION_REASONS = ['Steward decision', 'Source error', 'Confirmed against a document', 'Normalization'];

export const DEFAULT_RESOLUTION_NOTE = 'Resolved a source conflict.';

type Outcome = { success: boolean; errors: Array<{ message: string }> };

/**
 * Settles one field's source conflict. Keeping the golden value accepts the
 * variance and writes no value. Any other value is written as a manual override
 * first, and the variance is then accepted. Used by Resolve conflicts and by the
 * Consensus tab, so both settle a conflict the same way.
 */
export async function keepConsensusValue({ entityId, field, value, sourceName, reason, note, asOf }: {
  entityId: string;
  field: ResolutionField;
  value: string;
  /** The source the value was taken from, or null for a typed value. */
  sourceName: string | null;
  reason: string;
  note: string;
  asOf: string;
}): Promise<{ error: string | null; wroteOverride: boolean }> {
  const golden = field.candidates.find((row) => row.golden);
  const keepsGolden = Boolean(golden && valuesAgree(golden.value, value));
  if (!keepsGolden) {
    const result = await graphqlMutation<{ submitManualOverride: Outcome }>(
      SUBMIT_MANUAL_OVERRIDE_MUTATION,
      {
        input: {
          entityId,
          attributeCode: field.attributeCode,
          value,
          validFrom: asOf,
          overrideReason: `${reason}. ${note.trim()}${sourceName ? ` Kept ${sourceName}.` : ''}`,
        },
      },
    );
    const saveError = result.error?.message || result.data?.submitManualOverride?.errors?.[0]?.message;
    if (saveError || !result.data?.submitManualOverride?.success) {
      return { error: saveError || `Could not keep the value for ${field.attributeName}.`, wroteOverride: false };
    }
  }
  const resolved = await graphqlMutation<{ resolveConsensus: Outcome }>(
    RESOLVE_CONSENSUS_MUTATION,
    { input: { entityId, attributeCode: field.attributeCode, asOf, keptValue: value, reason, note: note.trim() } },
  );
  const resolveError = resolved.error?.message || resolved.data?.resolveConsensus?.errors?.[0]?.message;
  if (resolveError || !resolved.data?.resolveConsensus?.success) {
    return { error: resolveError || `Could not accept the variance on ${field.attributeName}.`, wroteOverride: !keepsGolden };
  }
  return { error: null, wroteOverride: !keepsGolden };
}
