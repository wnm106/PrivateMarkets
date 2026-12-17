/**
 * The reviewer's open suggestions, arranged the way the data quality screen is:
 * by record and attribute for a fix, by rule for a rule change. Pure, so the
 * screen, its tabs for the assistant and the tests read them the same way.
 */

import { ruleDisplayName } from '@tapestrai/graphql/src/lib/rule-names';

export interface Suggestion {
  reviewId: string;
  runId: string;
  itemId: string;
  tool: string;
  kind: 'FIX' | 'RULE';
  confidence: string;
  needsReview: boolean;
  summary: string;
  rationale: string | null;
  /** The reviewer's short reason, worded the same for every change on the same grounds. Null for older runs. */
  reason?: string | null;
  evidence: string[];
  entityId: string | null;
  entityName: string | null;
  domainCode: string | null;
  attributeCode: string | null;
  value: string | null;
  ruleCode: string | null;
  ruleName: string | null;
  ruleKind: string | null;
  ruleExpression: string | null;
  sampled: number | null;
  wouldFail: number | null;
  /** APPROVE or REJECT once chosen; null while undecided. */
  choice: 'APPROVE' | 'REJECT' | null;
  /** When one decision about a group made this change and others. */
  groupKey?: string | null;
  groupLabel?: string | null;
  groupSize?: number | null;
}

export interface OpenReview {
  id: string;
  runId: string;
  createdAt: string;
  canReview: boolean;
  blocker: string | null;
  total: number;
  approved: number;
  rejected: number;
}

export const OPEN_REVIEW_FIELDS = 'openReviews { id runId createdAt canReview blocker total approved rejected }';
export const SUGGESTION_FIELDS =
  'openItems { reviewId runId itemId tool kind confidence needsReview summary rationale reason evidence entityId entityName domainCode attributeCode value ruleCode ruleName ruleKind ruleExpression sampled wouldFail choice groupKey groupLabel groupSize }';

export function fieldKey(entityId: string, attributeCode: string | null | undefined): string {
  return `${entityId}:${String(attributeCode || '').toUpperCase()}`;
}

export interface SuggestionIndex {
  all: Suggestion[];
  /** Fixes by record and attribute. */
  byField: Map<string, Suggestion[]>;
  /** Fixes by record. */
  byEntity: Map<string, Suggestion[]>;
  /** Fixes by attribute. */
  byAttribute: Map<string, Suggestion[]>;
  /** Rule changes by the rule they make or change. */
  byRule: Map<string, Suggestion[]>;
  rules: Suggestion[];
}

function push<K>(map: Map<K, Suggestion[]>, key: K, item: Suggestion) {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

export function indexSuggestions(items: readonly Suggestion[]): SuggestionIndex {
  const index: SuggestionIndex = { all: [...items], byField: new Map(), byEntity: new Map(), byAttribute: new Map(), byRule: new Map(), rules: [] };
  for (const item of items) {
    if (item.kind === 'RULE') {
      index.rules.push(item);
      if (item.ruleCode) push(index.byRule, item.ruleCode.toUpperCase(), item);
      continue;
    }
    if (!item.entityId) continue;
    push(index.byField, fieldKey(item.entityId, item.attributeCode), item);
    push(index.byEntity, item.entityId, item);
    if (item.attributeCode) push(index.byAttribute, item.attributeCode.toUpperCase(), item);
  }
  return index;
}

export const EMPTY_INDEX = indexSuggestions([]);

/** The fixes for one record and attribute. */
export function fixesFor(index: SuggestionIndex, entityId: string, attributeCode: string | null | undefined): Suggestion[] {
  return attributeCode ? index.byField.get(fieldKey(entityId, attributeCode)) ?? [] : [];
}

/**
 * What a rule's row carries: fixes for the attribute it checks on the records it
 * fails, and any change to the rule itself.
 */
export function forRule(index: SuggestionIndex, rule: { ruleCode: string; attributeCode: string | null; failingEntities: ReadonlyArray<{ id: string; attributeCode?: string | null }> }): Suggestion[] {
  const fixes = rule.failingEntities.flatMap((entity) => fixesFor(index, entity.id, entity.attributeCode || rule.attributeCode));
  return [...new Set([...fixes, ...(index.byRule.get(rule.ruleCode.toUpperCase()) ?? [])])];
}

/** What the dashboard on screen was asked for. An empty domain code means every entity type. */
export interface DashboardAsk {
  domainCode: string;
  entityId?: string | null;
  mine: boolean;
}

type Ids = ReadonlyArray<{ id: string }>;

/** The parts of a loaded dashboard that say which records and entity types it covers. */
export interface CoveredDashboard {
  summary: { entityCount: number };
  entityTypeScores: ReadonlyArray<{ domainCode: string | null; entityCount: number }> | null;
  quality: ReadonlyArray<{ ruleCode: string; domainCode: string | null; failingEntities: Ids; acceptedEntities: Ids; resolvedEntities: Ids; introducedEntities: Ids }>;
  trajectory: ReadonlyArray<{ changes: Ids }>;
  overrideMatches: Ids;
  consensusConflicts?: Ids | null;
  entities?: Ids;
}

export interface Universe {
  ask: DashboardAsk;
  /** Entity types with at least one record in the query. */
  types: Set<string>;
  /** Records in the query that the dashboard names. */
  records: Set<string>;
  rules: Map<string, { domainCode: string | null }>;
}

/** The entity types, records and rules a loaded dashboard covers. Null when it covers no record. */
export function universeOf(ask: DashboardAsk, dashboard: CoveredDashboard | null, stale: { attributes: ReadonlyArray<{ entityId: string }> } | null = null): Universe | null {
  if (!dashboard || dashboard.summary.entityCount === 0) return null;
  const types = new Set((dashboard.entityTypeScores ?? []).flatMap((row) => (row.domainCode && row.entityCount > 0 ? [row.domainCode.toUpperCase()] : [])));
  const named: Ids[] = [
    dashboard.entities ?? [], dashboard.overrideMatches, dashboard.consensusConflicts ?? [],
    ...dashboard.quality.flatMap((rule) => [rule.failingEntities, rule.acceptedEntities, rule.resolvedEntities, rule.introducedEntities]),
    ...dashboard.trajectory.map((row) => row.changes),
  ];
  const records = new Set(named.flatMap((list) => list.map((row) => row.id)));
  for (const row of stale?.attributes ?? []) records.add(row.entityId);
  return { ask, types, records, rules: new Map(dashboard.quality.map((rule) => [rule.ruleCode.toUpperCase(), { domainCode: rule.domainCode }])) };
}

/** Whether a rule change concerns a record in the query: through its entity type, or the rule being checked there. */
export function ruleInUniverse(rule: { ruleCode: string | null; domainCode: string | null; ruleKind: string | null }, universe: Universe | null): boolean {
  if (!universe) return false;
  const checked = rule.ruleCode ? universe.rules.get(rule.ruleCode.toUpperCase()) : undefined;
  const domain = rule.domainCode || checked?.domainCode;
  if (domain) return universe.types.has(domain.toUpperCase());
  // No entity type: a rule checked here, or a new one, covers every type.
  if (checked || rule.ruleKind === 'NEW_RULE' || rule.ruleKind === 'CLIENT_RULE') return true;
  return !universe.ask.domainCode && !universe.ask.mine && !universe.ask.entityId;
}

/**
 * The suggestions that belong to the query on screen. A fix needs its record in
 * it: under My records or on one record, that record itself; otherwise its
 * entity type. A rule change needs its entity type, as `ruleInUniverse` says.
 */
export function suggestionsInUniverse(items: readonly Suggestion[], universe: Universe | null): Suggestion[] {
  if (!universe) return [];
  const { ask, types, records } = universe;
  return items.filter((item) => {
    if (item.kind === 'RULE') return ruleInUniverse(item, universe);
    if (!item.entityId) return false;
    if (ask.entityId) return item.entityId === ask.entityId;
    // The query lists every one of the person's records that has something to fix, so a record it does not name is not offered.
    if (ask.mine) return records.has(item.entityId);
    if (item.domainCode) return types.has(item.domainCode.toUpperCase());
    return !ask.domainCode || records.has(item.entityId);
  });
}

/** Fixes that answer a rule failure, and the rest (missing values and other fixes). */
export function splitFixes(index: SuggestionIndex, rules: ReadonlyArray<{ ruleCode: string; attributeCode: string | null; failingEntities: ReadonlyArray<{ id: string; attributeCode?: string | null }> }>) {
  const quality = new Set(rules.flatMap((rule) => forRule(index, rule).filter((item) => item.kind === 'FIX')));
  const fixes = index.all.filter((item) => item.kind === 'FIX');
  return { quality: fixes.filter((item) => quality.has(item)), other: fixes.filter((item) => !quality.has(item)) };
}

export function undecided(items: readonly Suggestion[]): Suggestion[] {
  return items.filter((item) => !item.choice);
}

/** What a marker counts, when it says so: "value fix" / "value fixes". */
export interface MarkNoun { one: string; many: string }
export const FIX_NOUN: MarkNoun = { one: 'value fix', many: 'value fixes' };
export const RULE_NOUN: MarkNoun = { one: 'rule change', many: 'rule changes' };

/** "3 suggested · 1 needs you" for a row's marker; with a noun, "3 value fixes · 1 needs you". */
export function markLabel(items: readonly Suggestion[], noun?: MarkNoun): string {
  const open = undecided(items);
  if (open.length === 0) return noun ? `${items.length} ${items.length === 1 ? noun.one : noun.many} decided` : `${items.length} decided`;
  const flagged = open.filter((item) => item.needsReview).length;
  const head = noun ? `${open.length} ${open.length === 1 ? noun.one : noun.many}` : `${open.length} suggested`;
  return `${head}${flagged > 0 ? ` · ${flagged} ${flagged === 1 ? 'needs' : 'need'} you` : ''}`;
}

export function confidenceWord(confidence: string): string {
  const word = confidence.toUpperCase();
  return word === 'HIGH' ? 'High confidence' : word === 'MEDIUM' ? 'Medium confidence' : word === 'LOW' ? 'Low confidence' : 'Confidence not given';
}

export const RULE_KIND_WORD: Record<string, string> = {
  NEW_RULE: 'New shared rule',
  CHANGE_RULE: 'Change to a shared rule',
  RETIRE_RULE: 'Retire a shared rule',
  CLIENT_RULE: 'Rule for this client',
  SWITCH_OFF: 'Switch a shared rule off here',
};

/** Applies a saved choice to the list, so the screen shows it before the reviewer is read again. */
export function withChoice(items: readonly Suggestion[], target: Pick<Suggestion, 'reviewId' | 'itemId'>, choice: Suggestion['choice']): Suggestion[] {
  return items.map((item) => (item.reviewId === target.reviewId && item.itemId === target.itemId ? { ...item, choice } : item));
}

/** How far one review's choices have got, from the items on screen. */
export function reviewProgress(items: readonly Suggestion[], reviewId: string) {
  const mine = items.filter((item) => item.reviewId === reviewId);
  return {
    total: mine.length,
    approved: mine.filter((item) => item.choice === 'APPROVE').length,
    rejected: mine.filter((item) => item.choice === 'REJECT').length,
    open: mine.filter((item) => !item.choice).length,
  };
}

/** The decision a finished review sends: every change with its saved choice. Null while one is still undecided. */
export function finishedDecision(items: readonly Suggestion[], reviewId: string): { items: Record<string, { decision: 'APPROVE' | 'REJECT' }> } | null {
  const mine = items.filter((item) => item.reviewId === reviewId);
  if (mine.length === 0 || mine.some((item) => !item.choice)) return null;
  return { items: Object.fromEntries(mine.map((item) => [item.itemId, { decision: item.choice as 'APPROVE' | 'REJECT' }])) };
}

/** What the assistant is told about the suggestions on screen. */
export function suggestionsSummary(items: readonly Suggestion[]) {
  if (items.length === 0) return null;
  return {
    open: undecided(items).length,
    approved: items.filter((item) => item.choice === 'APPROVE').length,
    rejected: items.filter((item) => item.choice === 'REJECT').length,
    fixesByType: suggestionTypes(items).slice(0, 20).map((type) => ({
      change: type.label || (type.value !== null ? `Set ${type.attributeCode} to ${type.value}` : `${type.attributeCode}: no value found`),
      why: type.why,
      whyFrom: type.whyFrom,
      confidence: type.confidence,
      needsReview: type.needsReview,
      records: type.items.length,
      open: undecided(type.items).length,
      approved: type.items.filter((item) => item.choice === 'APPROVE').length,
    })),
    fixes: items.filter((item) => item.kind === 'FIX').slice(0, 40).map((item) => ({ record: item.entityName, attribute: item.attributeCode, value: item.value, confidence: item.confidence, needsReview: item.needsReview, choice: item.choice, reason: item.reason ?? null, why: item.rationale })),
    ruleChanges: items.filter((item) => item.kind === 'RULE').slice(0, 20).map((item) => ({ rule: ruleDisplayName(item.ruleCode, item.ruleName), kind: item.ruleKind, wouldFail: item.wouldFail, of: item.sampled, choice: item.choice, why: item.rationale })),
  };
}

/** One kind of change the reviewer proposed, for every record it proposed it on. */
export interface SuggestionType {
  key: string;
  /** The reviewer's own label when it decided the group once; otherwise null and the screen names it from the value. */
  label: string | null;
  tool: string;
  attributeCode: string | null;
  value: string | null;
  confidence: string;
  needsReview: boolean;
  /** Why, shown once for the whole kind: the reviewer's reason, or the wording most of its records share. */
  why: string | null;
  /**
   * Where the grouping by reason came from: REASON when the reviewer gave a short
   * reason, WORDING when its records' rationales were matched on their words
   * (runs from before reasons), NONE when it gave no reason at all.
   */
  whyFrom: 'REASON' | 'WORDING' | 'NONE';
  /** How many differently worded rationales the records carry. */
  wordings: number;
  items: Suggestion[];
}

/** Words too common to tell one reason from another. */
const STOP_WORDS = new Set(('a an and are as at be because by for from has have in into is it its of on or so that the their there this to was were which with every each line lines record records value values').split(' '));

/** The words that carry a rationale's meaning: lower case, no numbers, no common words. */
export function reasonWords(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 1 && !STOP_WORDS.has(word)));
}

/** A reason as a key: case, spacing and closing stops do not tell two reasons apart. */
export function reasonKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/[.;:,\s]+$/, '').trim();
}

/** How many words two rationales share, over the words of the shorter one. */
function overlap(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return 0;
  let shared = 0;
  for (const word of small) if (large.has(word)) shared += 1;
  return shared / small.size;
}

/** Rationales that share this much of the shorter one's words say the same thing in other words. */
export const SAME_REASON = 0.8;
/** Below this many meaning words, two rationales match only when they read the same. */
const FEW_WORDS = 4;

/** Past this many differently worded rationales, only those that read the same are put together. */
const MAX_COMPARED = 400;

/**
 * Sorts one value's changes by why. A group decision's changes stay together. A
 * change with the reviewer's short reason goes with the others that give the
 * same reason. Changes from an older run, with only a rationale, go together
 * when their rationales say the same in other words: at least SAME_REASON of
 * the shorter one's meaning words appear in the longer (or, with fewer than
 * FEW_WORDS, the two read the same), directly or through another rationale
 * that matches both.
 */
export function byReason(items: readonly Suggestion[]): Array<{ key: string; from: SuggestionType['whyFrom']; items: Suggestion[] }> {
  const out: Array<{ key: string; from: SuggestionType['whyFrom']; items: Suggestion[] }> = [];
  const add = (key: string, from: SuggestionType['whyFrom'], item: Suggestion) => {
    const found = out.find((cluster) => cluster.key === key);
    if (found) found.items.push(item);
    else out.push({ key, from, items: [item] });
  };
  // Distinct wordings of rationale-only changes, in the order first seen.
  const wordings = new Map<string, Set<string>>();
  const wordingOf = new Map<Suggestion, string>();
  for (const item of items) {
    if (item.groupKey) continue;
    if (item.reason?.trim()) continue;
    const text = item.rationale?.trim();
    if (!text) continue;
    const key = reasonKey(text);
    wordingOf.set(item, key);
    if (!wordings.has(key)) wordings.set(key, reasonWords(text));
  }
  // Join wordings that say the same thing; each joined set is named by its first wording.
  const keys = [...wordings.keys()];
  const parent = new Map(keys.map((key) => [key, key]));
  const root = (key: string): string => {
    let at = key;
    while (parent.get(at) !== at) at = parent.get(at) as string;
    return at;
  };
  if (keys.length <= MAX_COMPARED) {
    for (let i = 0; i < keys.length; i += 1) {
      const a = wordings.get(keys[i]) as Set<string>;
      for (let j = 0; j < i; j += 1) {
        const b = wordings.get(keys[j]) as Set<string>;
        if (Math.min(a.size, b.size) < FEW_WORDS || overlap(a, b) < SAME_REASON) continue;
        const [ri, rj] = [root(keys[i]), root(keys[j])];
        if (ri === rj) continue;
        // The earlier wording names the set, so the order on screen does not depend on which pair matched first.
        if (keys.indexOf(ri) < keys.indexOf(rj)) parent.set(rj, ri);
        else parent.set(ri, rj);
      }
    }
  }
  for (const item of items) {
    if (item.groupKey) add(`G|${item.groupKey}`, 'REASON', item);
    else if (item.reason?.trim()) add(`R|${reasonKey(item.reason)}`, 'REASON', item);
    else if (wordingOf.has(item)) add(`W|${root(wordingOf.get(item) as string)}`, 'WORDING', item);
    else add('N|', 'NONE', item);
  }
  return out;
}

/** The wording most of these changes give, the shorter on a tie. */
function commonWording(items: readonly Suggestion[], from: SuggestionType['whyFrom']): { why: string | null; wordings: number } {
  const counts = new Map<string, { text: string; count: number }>();
  for (const item of items) {
    const text = item.rationale?.trim();
    if (!text) continue;
    const key = reasonKey(text);
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { text, count: 1 });
  }
  const top = [...counts.values()].sort((a, b) => b.count - a.count || a.text.length - b.text.length)[0];
  const first = items[0];
  const reason = first?.groupKey
    ? items.find((item) => item.groupLabel?.trim())?.groupLabel?.trim() || first.reason?.trim() || null
    : first?.reason?.trim() || null;
  return { why: from === 'REASON' ? reason : top?.text ?? null, wordings: counts.size };
}

/**
 * Fixes sorted into the kinds of change they make, so a person can approve a
 * kind at once: the reviewer's group decision when it made one, otherwise the
 * same value set on the same attribute, with the same confidence, for the same
 * reason. The reason is what a person approves on, so
 * two reasons for one value are two kinds. Largest first.
 */
export function suggestionTypes(items: readonly Suggestion[]): SuggestionType[] {
  const byValue = new Map<string, Suggestion[]>();
  for (const item of items) {
    if (item.kind !== 'FIX') continue;
    const attribute = String(item.attributeCode || '').toUpperCase();
    // A group decision is already one value for one reason, decided once.
    const key = item.groupKey
      ? `GROUP|${item.reviewId}|${item.groupKey}`
      : `${item.tool}|${attribute}|${item.value ?? ''}|${item.confidence}|${item.needsReview ? 'CHECK' : ''}`;
    const list = byValue.get(key);
    if (list) list.push(item);
    else byValue.set(key, [item]);
  }
  const types: SuggestionType[] = [];
  for (const [valueKey, list] of byValue) {
    for (const cluster of byReason(list)) {
      const first = cluster.items[0];
      const { why, wordings } = commonWording(cluster.items, cluster.from);
      types.push({
        key: `${valueKey}|${cluster.key}`,
        label: first.groupKey && cluster.items.every((item) => item.groupKey === first.groupKey) ? first.groupLabel || first.summary : null,
        tool: first.tool,
        attributeCode: String(first.attributeCode || '').toUpperCase() || null,
        value: first.value,
        confidence: first.confidence,
        needsReview: first.needsReview,
        why,
        whyFrom: cluster.from,
        wordings,
        items: cluster.items,
      });
    }
  }
  return types.sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
}

/** The decisions behind grouped changes: one per group, with the changes it made, largest first. */
export function groupDecisions(items: readonly Suggestion[]): Array<{ key: string; label: string; items: Suggestion[] }> {
  const groups = new Map<string, { key: string; label: string; items: Suggestion[] }>();
  for (const item of items) {
    if (!item.groupKey) continue;
    const key = `${item.reviewId}|${item.groupKey}`;
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { key, label: item.groupLabel || item.summary, items: [item] });
  }
  return [...groups.values()].filter((group) => group.items.length > 1).sort((a, b) => b.items.length - a.items.length);
}
