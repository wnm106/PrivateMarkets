/**
 * Elections on the record they are for: a book's, a facility's (its security's) or a position's own
 * choice of a policy is a dated attribute on that record, ACCT_<BASIS>_<POLICY>
 * (supabase/migrations/20261213140000_accounting_elections.sql). They are read here through the shared
 * reader, as known at a knowledge instant, and turned into the same policy rows the client's own
 * policies are, so one resolver (policies.ts) picks the one in force.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { valuesFor, type Def, type ValueRow } from '../fund-surface';
import { dayBefore } from './days';
import type { PolicyRow } from './types';

/** The records whose elections are read: each kind narrows a policy differently. */
export interface ElectionRecords {
  books?: readonly string[];
  positions?: readonly string[];
  securities?: readonly string[];
}

export interface ElectionDef extends Def {
  basis: string;
  key: string;
}

/** The attribute a basis keeps an election in, as accounting.measure_attribute names it. */
export function electionCode(basis: string, key: string): string {
  return `ACCT_${basis.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_${key}`;
}

/** A value read back as a policy row, narrowed to the record it is on. Null for a blank value. */
export function electionRow(value: ValueRow, def: ElectionDef, records: ElectionRecords): PolicyRow | null {
  const choice = (value.golden_value || '').trim().toUpperCase();
  if (!choice) return null;
  const on = value.entity_id;
  return {
    basis: def.basis,
    key: def.key,
    value: choice,
    bookId: records.books?.includes(on) ? on : null,
    positionId: records.positions?.includes(on) ? on : null,
    securityId: records.securities?.includes(on) ? on : null,
    validFrom: String(value.valid_from || '1900-01-01').slice(0, 10),
  };
}

async function electionDefs(supabase: SupabaseClient, bases: readonly string[]): Promise<ElectionDef[]> {
  if (!bases.length) return [];
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code, metadata').not('metadata->>accounting_policy', 'is', null);
  if (error) throw new Error(error.message);
  return ((data || []) as Array<{ id: string; attribute_code: string; metadata: { accounting_policy?: string; basis?: string } | null }>)
    .filter((row) => row.metadata?.basis && row.metadata.accounting_policy && bases.includes(row.metadata.basis))
    .map((row) => ({ id: row.id, code: row.attribute_code, basis: row.metadata!.basis!, key: row.metadata!.accounting_policy! }));
}

/**
 * Every election on the records, as known at the instant, in force on any day up to the day given: the
 * one in force on that day, then each one it replaced, back to the first. Elections rarely change, so
 * this is one read, or a few.
 */
export async function loadElections(
  supabase: SupabaseClient,
  records: ElectionRecords,
  bases: readonly string[],
  through: string,
  knowledge: string,
): Promise<PolicyRow[]> {
  const ids = [...new Set([...(records.books || []), ...(records.positions || []), ...(records.securities || [])])].filter(Boolean);
  if (!ids.length) return [];
  const defs = await electionDefs(supabase, bases);
  if (!defs.length) return [];
  const byId = new Map(defs.map((def) => [def.id, def]));
  const out: PolicyRow[] = [];
  // Each record and election still to read, by the day to read it on.
  let pending = new Map<string, Array<[string, string]>>([[through, ids.flatMap((id) => defs.map((def) => [id, def.id] as [string, string]))]]);
  for (let pass = 0; pass < 20 && pending.size; pass += 1) {
    const next = new Map<string, Array<[string, string]>>();
    for (const [day, pairs] of pending) {
      const entityIds = [...new Set(pairs.map(([id]) => id))];
      const wanted = new Map([...new Set(pairs.map(([, attribute]) => attribute))].map((attribute) => [attribute, byId.get(attribute)!] as [string, Def]));
      const values = await valuesFor(supabase, entityIds, wanted, day, knowledge);
      for (const [id, attribute] of pairs) {
        const value = values.get(`${id}|${attribute}`);
        if (!value) continue;
        const row = electionRow(value, byId.get(attribute)!, records);
        if (row) out.push(row);
        const from = String(value.valid_from || '').slice(0, 10);
        if (from && from > '1900-01-01') {
          const before = dayBefore(from);
          next.set(before, [...(next.get(before) || []), [id, attribute]]);
        }
      }
    }
    pending = next;
  }
  return out;
}

/** The policies with the records' elections in front of them. */
export async function withElections(
  supabase: SupabaseClient,
  policies: readonly PolicyRow[] | undefined,
  records: ElectionRecords,
  bases: readonly string[],
  through: string,
  knowledge: string,
): Promise<PolicyRow[]> {
  const elections = await loadElections(supabase, records, bases, through, knowledge);
  return [...elections, ...(policies || [])];
}
