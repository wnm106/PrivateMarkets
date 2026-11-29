/**
 * The data quality reviewer on the data quality screen: which records a run
 * starts on, the queries, and what the screen tells the assistant. The run's
 * work and what it may change are the workflow's (DQ_REVIEW); see
 * docs/WORKFLOWS.md, "The data quality reviewer".
 */

import type { TabPayload } from './view-context';

/** The most records one run reviews. The agent works through them in one step. */
export const REVIEW_BATCH = 25;

const SEVERITY_ORDER: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

interface FailingEntity {
  id: string;
  entityCode?: string;
  entityName?: string;
  domainCode?: string;
  attributeCode?: string | null;
  attributeName?: string | null;
  actualValue?: string | null;
}

interface FailingRule {
  ruleCode: string;
  ruleName: string;
  severity: string;
  failingEntities: FailingEntity[];
}

export interface ReviewScope {
  /** The run's filters, as Select records takes them. */
  filters: { domainCode?: string; entityIds?: string[]; limit?: number };
  /** What the reviewer is asked to look at. */
  focus: string;
  /** What the button says it will cover. */
  label: string;
  /** How many records were left out by the batch size. */
  leftOut: number;
  /** The records it names, with the failing value where there is one, for the panel behind the label. */
  records: FailingEntity[];
}

/**
 * What one press of "Ask the reviewer" covers: the record on screen; else the
 * records failing the rule that is open; else the records failing the most
 * severe rules in scope; else the first records of the type in scope.
 */
export function reviewScope(input: {
  entityId?: string | null;
  entityName?: string | null;
  domainCode?: string | null;
  openRule?: FailingRule | null;
  rules?: FailingRule[] | null;
  question?: string;
}): ReviewScope {
  const asked = (input.question || '').trim();
  const domain = input.domainCode || undefined;
  if (input.entityId) {
    const who = input.entityName || 'this record';
    return { filters: { entityIds: [input.entityId] }, focus: asked || `Everything that affects the quality of ${who}`, label: who, leftOut: 0, records: [{ id: input.entityId, entityName: input.entityName || undefined }] };
  }
  if (input.openRule) {
    const ids = unique(input.openRule.failingEntities.map((row) => row.id));
    const named = new Map(input.openRule.failingEntities.map((row) => [row.id, row]));
    return {
      records: ids.slice(0, REVIEW_BATCH).map((id) => named.get(id)!),
      filters: { ...(domain ? { domainCode: domain } : {}), entityIds: ids.slice(0, REVIEW_BATCH) },
      focus: asked || `Records failing ${input.openRule.ruleName} (${input.openRule.ruleCode}), and whether the rule is right`,
      label: `${Math.min(ids.length, REVIEW_BATCH)} record${Math.min(ids.length, REVIEW_BATCH) === 1 ? '' : 's'} failing ${input.openRule.ruleName}`,
      leftOut: Math.max(0, ids.length - REVIEW_BATCH),
    };
  }
  const failing = [...(input.rules || [])]
    .filter((rule) => rule.failingEntities.length > 0)
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || b.failingEntities.length - a.failingEntities.length);
  const ids = unique(failing.flatMap((rule) => rule.failingEntities.map((row) => row.id)));
  const named = new Map(failing.flatMap((rule) => rule.failingEntities.map((row) => [row.id, row] as const)).reverse());
  if (ids.length > 0) {
    return {
      records: ids.slice(0, REVIEW_BATCH).map((id) => named.get(id)!),
      filters: { ...(domain ? { domainCode: domain } : {}), entityIds: ids.slice(0, REVIEW_BATCH) },
      focus: asked || 'The records failing the most severe data quality rules, what each failure affects, and whether the rules are right',
      label: `${Math.min(ids.length, REVIEW_BATCH)} record${Math.min(ids.length, REVIEW_BATCH) === 1 ? '' : 's'} failing a rule, most severe first`,
      leftOut: Math.max(0, ids.length - REVIEW_BATCH),
    };
  }
  return {
    filters: { ...(domain ? { domainCode: domain } : {}), limit: REVIEW_BATCH },
    focus: asked || 'Missing required values and anything that looks wrong, and which rules would catch it',
    label: domain ? `the first ${REVIEW_BATCH} ${domain} records` : `the first ${REVIEW_BATCH} records`,
    leftOut: 0,
    records: [],
  };
}

function unique(ids: string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const RUN_FIELDS = 'id status createdAt finishedAt focus recordCount summary remediations ruleSuggestions confident waitingForReview approvedByGrant errorMessage entityIds items { summary tool kind confidence needsReview target entityId attributeCode value }';
const SUGGESTION_FIELDS =
  'id clientName kind ruleCode ruleName domainCode attributeCode ruleType severity ruleExpression ruleDescription rationale evidence sampled wouldFail status sourceRunId decidedByName decidedAt decisionNote updatedAt canDecide current { ruleName severity ruleExpression active }';
const REVIEWER_FIELDS = `clientId ready workflowId publishedVersion canManage hasAgent autoReview { id isActive createdByName lastFiredAt busy } runs { ${RUN_FIELDS} } suggestions { ${SUGGESTION_FIELDS} }`;

export const DQ_REVIEWER_QUERY = `query DqReviewer { dqReviewer { ${REVIEWER_FIELDS} } }`;
export const SET_UP_DQ_REVIEWER = `mutation SetUpDqReviewer { setUpDqReviewer { reviewer { ${REVIEWER_FIELDS} } errors { field message code } } }`;
export const SET_DQ_AUTO_REVIEW = `mutation SetDqAutoReview($on: Boolean!) { setDqAutoReview(on: $on) { reviewer { ${REVIEWER_FIELDS} } errors { field message code } } }`;
export const DECIDE_DQ_RULE_SUGGESTION = `mutation DecideDqRuleSuggestion($id: ID!, $outcome: String!, $note: String, $scope: String) { decideDqRuleSuggestion(id: $id, outcome: $outcome, note: $note, scope: $scope) { suggestion { ${SUGGESTION_FIELDS} } errors { field message code } } }`;
export const ASK_DQ_REVIEWER = `mutation AskDqReviewer($filters: JSON!, $focus: String, $force: Boolean) { askDqReviewer(filters: $filters, focus: $focus, force: $force) { run { id } existing { ${RUN_FIELDS} } errors { field message code } } }`;

export interface ReviewerItem {
  summary: string;
  tool: string;
  kind: 'FIX' | 'RULE';
  confidence: string;
  needsReview: boolean;
  target: string;
  entityId: string | null;
  attributeCode: string | null;
  value: string | null;
}

export interface ReviewerRun {
  id: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  focus: string | null;
  recordCount: number | null;
  summary: string | null;
  remediations: number;
  ruleSuggestions: number;
  confident: number;
  waitingForReview: boolean;
  approvedByGrant: boolean;
  errorMessage: string | null;
  entityIds: string[];
  items: ReviewerItem[];
}

export interface RuleSuggestion {
  id: string;
  clientName: string | null;
  kind: 'NEW_RULE' | 'CHANGE_RULE' | 'RETIRE_RULE';
  ruleCode: string;
  ruleName: string | null;
  domainCode: string | null;
  attributeCode: string | null;
  ruleType: string | null;
  severity: string | null;
  ruleExpression: string | null;
  ruleDescription: string | null;
  rationale: string;
  evidence: string[];
  sampled: number | null;
  wouldFail: number | null;
  status: string;
  sourceRunId: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  updatedAt: string;
  canDecide: boolean;
  current: { ruleName: string | null; severity: string | null; ruleExpression: string | null; active: boolean } | null;
}

export interface Reviewer {
  clientId: string | null;
  ready: boolean;
  workflowId: string | null;
  publishedVersion: number | null;
  canManage: boolean | null;
  hasAgent: boolean;
  autoReview: { id: string; isActive: boolean; createdByName: string | null; lastFiredAt: string | null; busy: boolean } | null;
  runs: ReviewerRun[];
  suggestions: RuleSuggestion[];
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export function runStatusLine(run: ReviewerRun): string {
  if (run.status === 'QUEUED') return 'Waiting to start';
  if (run.status === 'RUNNING') return 'Reviewing now';
  if (run.status === 'FAILED') return `Stopped${run.errorMessage ? `: ${run.errorMessage}` : ''}`;
  if (run.status === 'CANCELLED') return 'Cancelled';
  if (run.waitingForReview) return 'Waiting for your review';
  if (run.approvedByGrant) return 'Applied under the reviewer’s autonomy grant';
  if (run.status === 'SUCCEEDED') return run.remediations + run.ruleSuggestions === 0 ? 'Done: nothing to propose' : 'Done';
  return run.status.charAt(0) + run.status.slice(1).toLowerCase();
}

export function proposalLine(run: ReviewerRun): string {
  const parts: string[] = [];
  if (run.remediations > 0) parts.push(`${run.remediations} fix${run.remediations === 1 ? '' : 'es'} (${run.confident} confident)`);
  if (run.ruleSuggestions > 0) parts.push(`${run.ruleSuggestions} rule suggestion${run.ruleSuggestions === 1 ? '' : 's'}`);
  return parts.length > 0 ? parts.join(' · ') : 'No changes proposed';
}

export const KIND_LABEL: Record<RuleSuggestion['kind'], string> = {
  NEW_RULE: 'New rule',
  CHANGE_RULE: 'Change',
  RETIRE_RULE: 'Retire',
};

// ---------------------------------------------------------------------------
// What the assistant is told
// ---------------------------------------------------------------------------

export const REVIEWER_TAB_INFO = {
  label: 'Data quality: Reviewer',
  purpose: 'What the data quality reviewer agent has looked at, the fixes and rule suggestions it proposed, and the rule suggestions waiting for a tenant admin.',
  howToRead:
    'A run reviews up to 25 records in context (history, sources, related and comparable records, and where each value is used) and proposes fixes and rule suggestions. Nothing is applied until a person approves it in the run’s review, unless the reviewer holds an autonomy grant for that kind of change. An approved rule suggestion is filed, not applied: data quality rules are shared by every client, so a tenant admin accepts or declines it. confident counts fixes the reviewer rated HIGH and did not flag.',
} as const;

/** The reviewer tab for the assistant, built from the same values the card draws. Null data until it has loaded. */
export function reviewerTab(reviewer: Reviewer | null, scope: ReviewScope | null): TabPayload {
  if (!reviewer) return { ...REVIEWER_TAB_INFO, data: null };
  const open = reviewer.suggestions.filter((item) => item.status === 'OPEN');
  return {
    ...REVIEWER_TAB_INFO,
    data: {
      setUp: reviewer.ready,
      reviewsNewFailuresAutomatically: reviewer.autoReview?.isActive === true,
      nextRunWouldCover: scope ? scope.label : null,
      recentRuns: reviewer.runs.slice(0, 6).map((run) => ({
        startedAt: run.createdAt,
        status: runStatusLine(run),
        focus: run.focus,
        records: run.recordCount,
        proposed: proposalLine(run),
        summary: run.summary ? run.summary.slice(0, 600) : null,
      })),
      openRuleSuggestions: open.length,
      ruleSuggestions: open.slice(0, 20).map((item) => ({
        kind: KIND_LABEL[item.kind],
        rule: item.ruleCode,
        name: item.ruleName || item.current?.ruleName || null,
        proposedSeverity: item.severity,
        currentSeverity: item.current?.severity ?? null,
        proposedExpression: item.ruleExpression,
        currentExpression: item.current?.ruleExpression ?? null,
        why: item.rationale,
        triedOn: item.sampled,
        wouldFail: item.wouldFail,
      })),
    },
  };
}
