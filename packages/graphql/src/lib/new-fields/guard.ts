/**
 * The duplicate check in front of every way a field is made by hand: the
 * assistant's create_attribute and the Admin attribute form. A field the check
 * judges to be an existing one is refused unless the person says why it is
 * different; that reason is kept on the field. A qualified version of a field
 * (Adjusted EBITDA beside EBITDA) is made, and linked to the field it
 * qualifies. docs/NEW_FIELDS.md.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { checkWording, type Judge } from './runner';
import type { Recommendation } from './check';

/** How sure the check must be before it stops a new field. */
export const REFUSE_AT = 0.8;

export interface FieldGuard {
  /** Why the field is refused, or null to go ahead. */
  refused: string | null;
  recommendation: Recommendation | null;
  /** The field this one qualifies, to keep on it. */
  relatedAttributeId: string | null;
}

export async function guardNewField(
  db: Pick<SupabaseClient, 'schema'>,
  input: { clientId: string | null; domainCode: string | null | undefined; name: string; dataType?: string | null; description?: string | null; notSameReason?: string | null },
  options: { judge?: Judge | null } = {},
): Promise<FieldGuard> {
  if (!input.domainCode) return { refused: null, recommendation: null, relatedAttributeId: null };
  let recommendation: Recommendation;
  try {
    recommendation = await checkWording(db, input.clientId, {
      wording: input.name,
      domainCode: input.domainCode,
      dataType: input.dataType,
      context: input.description || null,
    }, { judge: options.judge ?? null });
  } catch {
    // The check is a guard, not a gate on the catalog being readable: a failed check lets the field through.
    return { refused: null, recommendation: null, relatedAttributeId: null };
  }
  const related = recommendation.verdict === 'qualified' ? recommendation.attributeId : null;
  if (recommendation.verdict === 'alias' && recommendation.confidence >= REFUSE_AT && !String(input.notSameReason || '').trim()) {
    return {
      refused: `"${input.name}" is most likely ${recommendation.attributeName} (${recommendation.attributeCode}) already: ${recommendation.reason} Add it as an alias of that field, or say why it is a different field.`,
      recommendation,
      relatedAttributeId: null,
    };
  }
  return { refused: null, recommendation, relatedAttributeId: related };
}
