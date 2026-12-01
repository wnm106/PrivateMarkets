/**
 * One matcher for a value a file gives: a value on a list, or a record it names.
 *
 * In order, stopping at the first that finds something:
 *   1. Exact: a list value's code, label or synonym; a record's id, code or name (punctuation, case and legal
 *      suffixes such as "L.P." ignored).
 *   2. Another name of the record (entity_aliases).
 *   3. An identifier (LEI, CUSIP, ISIN, ...) the file gives, against the attributes the match rules key on.
 *   4. Names scored by the match rules, which give a confidence from 0 to 100. A conflicting identifier rules a
 *      record out.
 *
 * A record is matched on a score of its own only at or above its rule's auto score, and only when it leads the
 * next record by LEAD_POINTS. Between the rule's minimum score and that, the closest records are suggested for a
 * person to accept. A list value is never matched on a score: short classification wording scores high against
 * the wrong category ("Asset-Based Loans" and "Asset-Backed Securities"), so a close list value is only suggested.
 *
 * Accepting a suggestion stores the file's wording as an alias of the record or a synonym of the list value, so
 * the next file with that wording matches exactly.
 *
 * Pure: the caller reads the candidates and the rules.
 */

import { scorePair, type MatchClause, type MatchRule, type MatchableEntity } from './match';
import { compactIdentifier, normalizeName } from './similarity';

/** A rule with no auto score matches on its own from this score. */
export const DEFAULT_AUTO_SCORE = 97;
/** A record matched on a score must lead the next record by this many points. */
export const LEAD_POINTS = 5;
/** At most this many suggestions are given. */
export const SUGGESTION_LIMIT = 3;
/** Identifiers shorter than this, once compacted, are not looked up from free text. */
const IDENTIFIER_MIN_LENGTH = 6;

export type MatchedBy = 'id' | 'code' | 'name' | 'alias' | 'identifier' | 'fuzzy';

export interface MatchSuggestion {
  /** The record's id, or the list value's id when it has one (else its code). */
  id: string;
  code: string | null;
  name: string;
  /** 0 to 100. */
  confidence: number;
  /** The wording it was scored against: the name, an alias, a label or a synonym. */
  matchedOn: string;
  via: 'name' | 'alias' | 'label' | 'synonym';
  rule: string | null;
}

export interface RecordCandidate {
  id: string;
  code: string | null;
  name: string | null;
  aliases?: readonly string[];
  /** Identifier values by attribute code (LEI, CUSIP, ISIN, ...). */
  identifiers?: Readonly<Record<string, string>>;
}

export type RecordResolution =
  | { kind: 'match'; id: string; matchedBy: MatchedBy; confidence: number; matchedOn: string; rule: string | null; suggestions: MatchSuggestion[] }
  | { kind: 'suggest'; suggestions: MatchSuggestion[] }
  | { kind: 'ambiguous'; ids: string[]; matchedBy: MatchedBy }
  | { kind: 'none' };

export interface RecordQuery {
  text: string;
  /** Identifiers the file gives beside the name, by attribute code. */
  identifiers?: Readonly<Record<string, string>>;
  /**
   * The attribute codes that identify a record of this type (entity_identifier_definitions). Blank: those the
   * rules key on exactly.
   */
  identifierCodes?: readonly string[];
}

/* ------------------------------------------------------------------ rules */

/** A match rule from its stored rows: metadata_register.match_rules and match_rule_clauses. */
export function matchRuleFromRows(row: any, clauses: readonly any[]): MatchRule & { id: string } {
  const auto = row.auto_score == null || row.auto_score === '' ? null : Number(row.auto_score);
  return {
    id: row.id,
    ruleCode: row.rule_code,
    ruleName: row.rule_name,
    description: row.description || null,
    minScore: Number(row.min_score),
    autoScore: auto != null && Number.isFinite(auto) ? auto : null,
    domainCodes: Array.isArray(row.domain_codes) ? row.domain_codes.map((code: unknown) => String(code).trim().toUpperCase()).filter(Boolean) : [],
    isActive: row.is_active !== false,
    clauses: clauses.filter((clause) => clause.rule_id === row.id).map((clause): MatchClause & { id: string } => ({
      id: clause.id,
      clauseCode: clause.clause_code,
      attributeCodes: clause.attribute_codes || [],
      useEntityName: Boolean(clause.use_entity_name),
      algorithm: clause.algorithm,
      threshold: Number(clause.threshold),
      weight: Number(clause.weight),
      deterministic: Boolean(clause.deterministic),
      isActive: clause.is_active !== false,
    })),
  };
}

export function autoScoreOf(rule: Pick<MatchRule, 'autoScore'>): number {
  return rule.autoScore != null && Number.isFinite(rule.autoScore) ? rule.autoScore : DEFAULT_AUTO_SCORE;
}

/** The active rules a file load scores names of this record type with. None: that type is matched exactly only. */
export function rulesForDomain(rules: readonly MatchRule[], domainCode: string): MatchRule[] {
  const wanted = domainCode.trim().toUpperCase();
  return rules.filter((rule) => rule.isActive && (rule.domainCodes || []).includes(wanted));
}

/** The attribute codes the rules treat as identifiers: those of their exact, deterministic clauses. */
export function identifierCodes(rules: readonly MatchRule[]): string[] {
  const codes = new Set<string>();
  for (const rule of rules) {
    if (!rule.isActive) continue;
    for (const clause of rule.clauses) {
      if (clause.isActive && clause.deterministic && clause.algorithm === 'exact') {
        for (const code of clause.attributeCodes) codes.add(code.toUpperCase());
      }
    }
  }
  return [...codes];
}

/* ----------------------------------------------------------------- shared */

const exactKey = (value: string | null | undefined) => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const nameKey = (value: string | null | undefined) => normalizeName(value || '');

function upperKeys(values: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [code, value] of Object.entries(values || {})) {
    if (String(value ?? '').trim()) out[code.toUpperCase()] = String(value).trim();
  }
  return out;
}

/** The best score of one wording against another across the rules, or null when no rule scores it. */
function scoreWording(
  text: string, identifiers: Record<string, string>,
  wording: string, theirIdentifiers: Record<string, string>,
  rules: readonly MatchRule[],
): { score: number; rule: MatchRule } | null {
  const left: MatchableEntity = { id: 'given', entityCode: '', entityName: text, domainCode: 'MATCH', clientId: '', attributes: identifiers };
  const right: MatchableEntity = { id: 'held', entityCode: '', entityName: wording, domainCode: 'MATCH', clientId: '', attributes: theirIdentifiers };
  let best: { score: number; rule: MatchRule } | null = null;
  for (const rule of rules) {
    const scored = scorePair(left, right, rule);
    if (scored && (!best || scored.score > best.score)) best = { score: scored.score, rule };
  }
  return best;
}

/* ---------------------------------------------------------------- records */

/** The record a file's value names, how it was found, and how sure the match is. */
export function resolveRecord(query: RecordQuery, candidates: readonly RecordCandidate[], rules: readonly MatchRule[]): RecordResolution {
  const text = query.text.trim();
  const given = upperKeys(query.identifiers);
  if (!text && !Object.keys(given).length) return { kind: 'none' };
  const unique = [...new Map(candidates.filter((candidate) => candidate.id).map((candidate) => [candidate.id, candidate])).values()];

  // 1. Exact: id, then code, then a name only one record holds.
  const wanted = exactKey(text);
  if (wanted) {
    const byId = unique.find((candidate) => exactKey(candidate.id) === wanted);
    if (byId) return exact(byId.id, 'id', byId.id);
    const byCode = unique.filter((candidate) => exactKey(candidate.code) === wanted);
    if (byCode.length) return exact(byCode[0].id, 'code', byCode[0].code || text);
    const name = nameKey(text);
    const byName = name ? unique.filter((candidate) => nameKey(candidate.name) === name) : [];
    if (byName.length === 1) return exact(byName[0].id, 'name', byName[0].name || text);
    if (byName.length > 1) return { kind: 'ambiguous', ids: byName.map((candidate) => candidate.id), matchedBy: 'name' };

    // 2. Another name of the record.
    const byAlias = name ? unique.filter((candidate) => (candidate.aliases || []).some((alias) => nameKey(alias) === name)) : [];
    if (byAlias.length === 1) return exact(byAlias[0].id, 'alias', (byAlias[0].aliases || []).find((alias) => nameKey(alias) === name) || text);
    if (byAlias.length > 1) return { kind: 'ambiguous', ids: byAlias.map((candidate) => candidate.id), matchedBy: 'alias' };
  }

  // 3. An identifier: one the file gives beside the name, or the value itself when it is one.
  const codes = query.identifierCodes?.length ? query.identifierCodes.map((code) => code.toUpperCase()) : identifierCodes(rules);
  const compactText = compactIdentifier(text);
  const byIdentifier = unique.filter((candidate) => {
    const theirs = upperKeys(candidate.identifiers);
    return codes.some((code) => {
      const held = theirs[code] ? compactIdentifier(theirs[code]) : '';
      if (!held) return false;
      if (given[code] && compactIdentifier(given[code]) === held) return true;
      return compactText.length >= IDENTIFIER_MIN_LENGTH && compactText === held;
    });
  });
  if (byIdentifier.length === 1) return exact(byIdentifier[0].id, 'identifier', identifierOn(byIdentifier[0], codes, given, compactText) || text);
  if (byIdentifier.length > 1) return { kind: 'ambiguous', ids: byIdentifier.map((candidate) => candidate.id), matchedBy: 'identifier' };

  // 4. Names scored by the rules.
  if (!text) return { kind: 'none' };
  const scored: Array<MatchSuggestion & { auto: number }> = [];
  for (const candidate of unique) {
    const theirs = upperKeys(candidate.identifiers);
    let best: (MatchSuggestion & { auto: number }) | null = null;
    const wordings: Array<[string, 'name' | 'alias']> = [
      ...(candidate.name ? [[candidate.name, 'name'] as [string, 'name']] : []),
      ...(candidate.aliases || []).map((alias) => [alias, 'alias'] as [string, 'alias']),
    ];
    for (const [wording, via] of wordings) {
      const hit = scoreWording(text, given, wording, theirs, rules);
      if (hit && (!best || hit.score > best.confidence)) {
        best = { id: candidate.id, code: candidate.code, name: candidate.name || wording, confidence: hit.score, matchedOn: wording, via, rule: hit.rule.ruleCode, auto: autoScoreOf(hit.rule) };
      }
    }
    if (best) scored.push(best);
  }
  scored.sort((left, right) => right.confidence - left.confidence || (left.name || '').localeCompare(right.name || ''));
  if (!scored.length) return { kind: 'none' };
  const [top, next] = scored;
  const suggestions = scored.slice(0, SUGGESTION_LIMIT).map(({ auto: _auto, ...rest }) => rest);
  if (top.confidence >= top.auto && (!next || top.confidence - next.confidence >= LEAD_POINTS)) {
    return { kind: 'match', id: top.id, matchedBy: 'fuzzy', confidence: top.confidence, matchedOn: top.matchedOn, rule: top.rule, suggestions: suggestions.slice(1) };
  }
  return { kind: 'suggest', suggestions };
}

function exact(id: string, matchedBy: MatchedBy, matchedOn: string): RecordResolution {
  return { kind: 'match', id, matchedBy, confidence: 100, matchedOn, rule: null, suggestions: [] };
}

function identifierOn(candidate: RecordCandidate, codes: string[], given: Record<string, string>, compactText: string): string | null {
  const theirs = upperKeys(candidate.identifiers);
  for (const code of codes) {
    const held = theirs[code];
    if (!held) continue;
    if ((given[code] && compactIdentifier(given[code]) === compactIdentifier(held)) || compactText === compactIdentifier(held)) return `${code} ${held}`;
  }
  return null;
}

/** Words a person reads: "alias 'Cobalt Software, Inc.' (91%)". */
export function describeSuggestion(suggestion: MatchSuggestion): string {
  const on = suggestion.matchedOn && nameKey(suggestion.matchedOn) !== nameKey(suggestion.name) ? ` (as "${suggestion.matchedOn}")` : '';
  return `${suggestion.name}${on}, ${Math.round(suggestion.confidence)}%`;
}

/* ------------------------------------------------------------ list values */

export interface ListEntry {
  /** The list value's id, when the caller has it: accepting a suggestion adds a synonym to it. */
  id?: string | null;
  code: string;
  label: string;
  synonyms: readonly string[];
}

/**
 * The list values closest to wording that is not on the list, best first. Suggestions only: a list value is
 * never chosen on a score. Exact codes, labels and synonyms are matched before this, by the list index.
 */
export function suggestListValues(text: string, entries: readonly ListEntry[], rules: readonly MatchRule[], limit = SUGGESTION_LIMIT): MatchSuggestion[] {
  if (!text.trim()) return [];
  const best = new Map<string, MatchSuggestion>();
  for (const entry of entries) {
    const wordings: Array<[string, 'label' | 'synonym']> = [[entry.label, 'label'], ...entry.synonyms.map((synonym) => [synonym, 'synonym'] as [string, 'synonym'])];
    for (const [wording, via] of wordings) {
      if (!wording) continue;
      const hit = scoreWording(text, {}, wording, {}, rules);
      if (!hit) continue;
      const held = best.get(entry.code);
      if (!held || hit.score > held.confidence) {
        best.set(entry.code, { id: entry.id || entry.code, code: entry.code, name: entry.label, confidence: hit.score, matchedOn: wording, via, rule: hit.rule.ruleCode });
      }
    }
  }
  return [...best.values()].sort((left, right) => right.confidence - left.confidence || left.name.localeCompare(right.name)).slice(0, limit);
}
