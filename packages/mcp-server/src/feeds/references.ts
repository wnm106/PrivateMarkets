/**
 * Reference fields point at another record. A file names that record by its id,
 * its entity code or its name. These helpers turn what the file says into the
 * record's master id.
 */

import type { MatchRule } from '../../../graphql/src/lib/entity-resolution/match';
import { resolveRecord, type MatchSuggestion, type RecordCandidate } from '../../../graphql/src/lib/entity-resolution/resolve';
import { normalizeName } from '../../../graphql/src/lib/entity-resolution/similarity';

export interface ReferenceCandidate {
  id: string;
  code: string | null;
  name: string | null;
  /** Other names of the record, and its identifiers by attribute code. Matched after id, code and name. */
  aliases?: string[];
  identifiers?: Record<string, string>;
}

export type ReferenceMatchType = 'id' | 'code' | 'name' | 'alias' | 'identifier' | 'fuzzy';

export interface ReferenceIndex {
  byId: Map<string, string>;
  byCode: Map<string, string>;
  /** Names shared by more than one record map to null: they cannot pick one. */
  byName: Map<string, string | null>;
  /** Stored records that may be what a value names when nothing matches it exactly, with their aliases and identifiers. */
  candidates: Map<string, RecordCandidate>;
  /** The match rules that score names. None: only exact, alias and identifier matches. */
  rules: MatchRule[];
  /** The attribute codes that identify a record of this type. */
  identifierCodes: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isEntityId(value: string): boolean {
  return UUID.test(value.trim());
}

function key(value: string | null | undefined): string {
  return (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function emptyReferenceIndex(rules: MatchRule[] = [], identifierCodes: string[] = []): ReferenceIndex {
  return { byId: new Map(), byCode: new Map(), byName: new Map(), candidates: new Map(), rules, identifierCodes };
}

/** Adds stored records a value may name though it matches none of them exactly. */
export function addCandidates(index: ReferenceIndex, candidates: RecordCandidate[]): ReferenceIndex {
  for (const candidate of candidates) {
    if (!candidate.id) continue;
    const held = index.candidates.get(candidate.id);
    index.candidates.set(candidate.id, held
      ? {
        ...held,
        aliases: [...new Set([...(held.aliases || []), ...(candidate.aliases || [])])],
        identifiers: { ...(held.identifiers || {}), ...(candidate.identifiers || {}) },
      }
      : candidate);
  }
  return index;
}

/** Adds records to an index. Records added first win a code; a name held by two records is ambiguous. */
export function indexReferences(index: ReferenceIndex, candidates: ReferenceCandidate[]): ReferenceIndex {
  for (const candidate of candidates) {
    if (!candidate.id) continue;
    index.byId.set(key(candidate.id), candidate.id);
    const code = key(candidate.code);
    if (code && !index.byCode.has(code)) index.byCode.set(code, candidate.id);
    const name = key(candidate.name);
    if (!name) continue;
    const held = index.byName.get(name);
    if (held === undefined) index.byName.set(name, candidate.id);
    else if (held !== candidate.id) index.byName.set(name, null);
  }
  return index;
}

export type ReferenceMatch =
  | { kind: 'match'; id: string; matchType: ReferenceMatchType; confidence?: number; matchedOn?: string; name?: string }
  | { kind: 'suggest'; suggestions: MatchSuggestion[] }
  | { kind: 'ambiguous' }
  | { kind: 'none' };

/** The record a file value names: by id first, then entity code, then a name only one record holds. */
export function matchReference(index: ReferenceIndex, raw: string): ReferenceMatch {
  const value = key(raw);
  if (!value) return { kind: 'none' };
  const byId = index.byId.get(value);
  if (byId) return { kind: 'match', id: byId, matchType: 'id' };
  const byCode = index.byCode.get(value);
  if (byCode) return { kind: 'match', id: byCode, matchType: 'code' };
  const byName = index.byName.get(value);
  if (byName) return { kind: 'match', id: byName, matchType: 'name' };
  if (byName === null) return { kind: 'ambiguous' };
  if (!index.candidates.size) return { kind: 'none' };
  // Nothing matches exactly: an alias, an identifier, then a name scored by the match rules.
  const resolved = resolveRecord({ text: raw, identifierCodes: index.identifierCodes }, [...index.candidates.values()], index.rules);
  if (resolved.kind === 'match') {
    const held = index.candidates.get(resolved.id);
    return { kind: 'match', id: resolved.id, matchType: resolved.matchedBy, confidence: resolved.confidence, matchedOn: resolved.matchedOn, name: held?.name || undefined };
  }
  if (resolved.kind === 'ambiguous') return { kind: 'ambiguous' };
  if (resolved.kind === 'suggest') return { kind: 'suggest', suggestions: resolved.suggestions };
  return { kind: 'none' };
}

/**
 * Words long enough to find a stored record whose name or alias holds them: the two longest of each value, for
 * an ILIKE search the name index serves. Short and generic words find too much to be worth a query.
 */
const GENERIC = new Set(['fund', 'funds', 'capital', 'partners', 'holdings', 'group', 'credit', 'senior', 'management', 'investments', 'investment', 'company', 'international', 'global', 'services', 'limited', 'trust', 'income', 'debt', 'loan', 'loans']);
export function searchWords(raws: Iterable<string>, perValue = 2): string[] {
  const words = new Set<string>();
  for (const raw of raws) {
    const tokens = normalizeName(raw).split(' ').filter((token) => token.length >= 4 && !GENERIC.has(token) && !/^\d+$/.test(token));
    tokens.sort((left, right) => right.length - left.length);
    for (const token of tokens.slice(0, perValue)) words.add(token);
  }
  return [...words];
}

/** Lower-cased lookups for a set of raw values, for querying codes and names. */
export function referenceLookups(raws: Iterable<string>): { ids: string[]; texts: string[] } {
  const ids = new Set<string>();
  const texts = new Set<string>();
  for (const raw of raws) {
    const value = raw.trim();
    if (!value) continue;
    if (isEntityId(value)) ids.add(value.toLowerCase());
    else texts.add(value);
  }
  return { ids: [...ids], texts: [...texts] };
}
