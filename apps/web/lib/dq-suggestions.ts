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
  'openItems { reviewId runId itemId tool kind confidence needsReview summary rationale evidence entityId entityName domainCode attributeCode value ruleCode ruleName ruleKind ruleExpression sampled wouldFail choice groupKey groupLabel groupSize }';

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

/** "3 suggested · 1 needs you" for a row's marker. */
export function markLabel(items: readonly Suggestion[]): string {
  const open = undecided(items);
  if (open.length === 0) return `${items.length} decided`;
  const flagged = open.filter((item) => item.needsReview).length;
  return `${open.length} suggested${flagged > 0 ? ` · ${flagged} ${flagged === 1 ? 'needs' : 'need'} you` : ''}`;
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
      confidence: type.confidence,
      needsReview: type.needsReview,
      records: type.items.length,
      open: undecided(type.items).length,
      approved: type.items.filter((item) => item.choice === 'APPROVE').length,
    })),
    fixes: items.filter((item) => item.kind === 'FIX').slice(0, 40).map((item) => ({ record: item.entityName, attribute: item.attributeCode, value: item.value, confidence: item.confidence, needsReview: item.needsReview, choice: item.choice, why: item.rationale })),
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
  items: Suggestion[];
}

/**
 * Fixes sorted into the kinds of change they make, so a person can approve a
 * kind at once: the reviewer's group decision when it made one, otherwise the
 * same value set on the same attribute with the same confidence. Largest first.
 */
export function suggestionTypes(items: readonly Suggestion[]): SuggestionType[] {
  const types = new Map<string, SuggestionType>();
  for (const item of items) {
    if (item.kind !== 'FIX') continue;
    const attribute = String(item.attributeCode || '').toUpperCase() || null;
    const key = item.groupKey
      ? `GROUP|${item.reviewId}|${item.groupKey}`
      : `${item.tool}|${attribute ?? ''}|${item.value ?? ''}|${item.confidence}|${item.needsReview ? 'CHECK' : ''}`;
    const type = types.get(key);
    if (type) type.items.push(item);
    else types.set(key, { key, label: item.groupKey ? item.groupLabel || item.summary : null, tool: item.tool, attributeCode: attribute, value: item.value, confidence: item.confidence, needsReview: item.needsReview, items: [item] });
  }
  return [...types.values()].sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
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
