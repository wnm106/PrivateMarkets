import type { SupabaseClient } from '@supabase/supabase-js';
import type { MatchRule } from '../../../graphql/src/lib/entity-resolution/match';
import { matchRuleFromRows } from '../../../graphql/src/lib/entity-resolution/resolve';

/**
 * The match rules with their clauses, read for a load (resolve.ts reads the rows). Each scores names only for
 * the record types it lists. A database without the tables, or a reader without access, matches exactly only.
 */
export async function loadMatchRules(db: SupabaseClient): Promise<MatchRule[]> {
  const [rules, clauses] = await Promise.all([
    db.schema('metadata_register').from('match_rules').select('*'),
    db.schema('metadata_register').from('match_rule_clauses').select('*'),
  ]);
  if (rules.error || clauses.error) return [];
  return (rules.data || []).map((row: any) => matchRuleFromRows(row, clauses.data || []));
}
