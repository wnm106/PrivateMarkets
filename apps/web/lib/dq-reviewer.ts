/**
 * The data quality reviewer on the data quality screen: which records a run
 * starts on, the queries, and what the screen tells the assistant. The run's
 * work and what it may change are the workflow's (DQ_REVIEW); see
 * docs/WORKFLOWS.md, "The data quality reviewer".
 */

import type { TabPayload } from './view-context';
import { ruleDisplayName } from '@tapestrai/graphql/src/lib/rule-names';
import { OPEN_REVIEW_FIELDS, SUGGESTION_FIELDS as OPEN_ITEM_FIELDS, type OpenReview, type Suggestion } from './dq-suggestions';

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
  /** The groups of the review plan the next run takes, by label, when the plan is in use. */
  groups?: string[];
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
      focus: asked || `Records failing ${input.openRule.ruleName}, and whether the rule is right`,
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
const PASS_FIELDS = 'id startedAt plannedRuns groups queued running waiting done stopped groupsReviewed finished runs { id run groups state }';
const REVIEWER_FIELDS = `clientId ready workflowId publishedVersion canManage hasAgent autoReview { id isActive createdByName lastFiredAt busy } runs { ${RUN_FIELDS} } fullPass { ${PASS_FIELDS} } suggestions { ${SUGGESTION_FIELDS} } ${OPEN_REVIEW_FIELDS} ${OPEN_ITEM_FIELDS}`;

export const DQ_REVIEWER_QUERY = `query DqReviewer { dqReviewer { ${REVIEWER_FIELDS} } }`;
export const SET_UP_DQ_REVIEWER = `mutation SetUpDqReviewer { setUpDqReviewer { reviewer { ${REVIEWER_FIELDS} } errors { field message code } } }`;
export const SET_DQ_AUTO_REVIEW = `mutation SetDqAutoReview($on: Boolean!) { setDqAutoReview(on: $on) { reviewer { ${REVIEWER_FIELDS} } errors { field message code } } }`;
export const DECIDE_DQ_RULE_SUGGESTION = `mutation DecideDqRuleSuggestion($id: ID!, $outcome: String!, $note: String, $scope: String) { decideDqRuleSuggestion(id: $id, outcome: $outcome, note: $note, scope: $scope) { suggestion { ${SUGGESTION_FIELDS} } errors { field message code } } }`;
export const START_DQ_FULL_REVIEW = `mutation StartDqFullReview($domainCode: String, $entityId: ID, $focus: String, $fresh: Boolean) { startDqFullReview(domainCode: $domainCode, entityId: $entityId, focus: $focus, fresh: $fresh) { pass { id runs plannedRuns groups records cost } errors { field message code } } }`;
export const DQ_FULL_REVIEW_PREVIEW_QUERY = `query DqFullReviewPreview($domainCode: String, $entityId: ID, $fresh: Boolean) { dqFullReviewPreview(domainCode: $domainCode, entityId: $entityId, fresh: $fresh) { groups records runs cost inScopeGroups inScopeRecords heldGroups seenGroups seenRecords remembers fresh patternGroups top { key label domainCode records inGroup } } }`;

/** What a full pass would send now, and roughly what it costs. */
export interface PassPreview {
  groups: number;
  records: number;
  runs: number;
  cost: number;
  inScopeGroups: number;
  inScopeRecords: number;
  heldGroups: number;
  seenGroups: number;
  seenRecords: number;
  remembers: boolean;
  fresh: boolean;
  /** Of the groups sent, how many are data patterns (findings of the data profile, no rule yet). */
  patternGroups?: number;
  top: Array<{ key: string; label: string; domainCode: string | null; records: number; inGroup: number }>;
}

/** What a full pass leaves out, in words, or null when it leaves nothing out. */
export function passLeftOut(preview: PassPreview): string | null {
  const parts: string[] = [];
  if (preview.seenGroups > 0 || preview.seenRecords > 0) {
    parts.push(`${preview.seenRecords.toLocaleString()} record${preview.seenRecords === 1 ? '' : 's'} the reviewer has already seen as they are${preview.seenGroups > 0 ? ` (${preview.seenGroups} whole group${preview.seenGroups === 1 ? '' : 's'})` : ''}`);
  }
  if (preview.heldGroups > 0) parts.push(`${preview.heldGroups} group${preview.heldGroups === 1 ? '' : 's'} in reviews already under way or waiting for you`);
  return parts.length > 0 ? `Left out: ${parts.join('; ')}.` : null;
}
export const ASK_DQ_REVIEWER = `mutation AskDqReviewer($filters: JSON!, $groups: [String!], $focus: String, $force: Boolean) { askDqReviewer(filters: $filters, groups: $groups, focus: $focus, force: $force) { run { id } existing { ${RUN_FIELDS} } errors { field message code } } }`;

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

export interface FullPass {
  id: string;
  startedAt: string;
  plannedRuns: number;
  runs: Array<{ id: string; run: number; groups: number; state: 'QUEUED' | 'RUNNING' | 'WAITING' | 'DONE' | 'STOPPED' }>;
  groups: number;
  queued: number;
  running: number;
  waiting: number;
  done: number;
  stopped: number;
  groupsReviewed: number;
  finished: boolean;
}

const PASS_STATE: Record<FullPass['runs'][number]['state'], string> = {
  QUEUED: 'Waiting to start',
  RUNNING: 'Reviewing now',
  WAITING: 'Waiting for your review',
  DONE: 'Done',
  STOPPED: 'Stopped',
};

export function passStateLine(state: FullPass['runs'][number]['state']): string {
  return PASS_STATE[state] ?? state;
}

/** How far a full pass has got, in one line. */
export function passLine(pass: FullPass): string {
  const parts = [`${pass.groupsReviewed} of ${pass.groups} groups reviewed`];
  if (pass.running + pass.queued > 0) parts.push(`${pass.running + pass.queued} of ${pass.runs.length} run${pass.runs.length === 1 ? '' : 's'} still going`);
  if (pass.waiting > 0) parts.push(`${pass.waiting} waiting for your review`);
  if (pass.stopped > 0) parts.push(`${pass.stopped} stopped`);
  if (pass.runs.length < pass.plannedRuns) parts.push(`${pass.plannedRuns - pass.runs.length} did not start`);
  return parts.join(', ');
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
  /** The latest full pass, and how far its runs have got. */
  fullPass: FullPass | null;
  suggestions: RuleSuggestion[];
  /** Reviews of the latest runs still waiting for a person. */
  openReviews: OpenReview[];
  /** Every change in them, keyed to the row of the data quality screen it belongs to. */
  openItems: Suggestion[];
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
    `A run reviews the failure groups ticked in the review plan (one group per rule failing on a type, one per required attribute missing on a type; 5 by default, at most 12), reading the records in context (history, sources, related and comparable records, and where each value is used), and proposes fixes and rule suggestions. A full pass (Review everything) splits every group in scope into runs of at most 12 and starts them all; the job worker does them in the background, and fullPass.progress says how many groups its finished runs covered. Each run's proposals wait in a review of their own. Nothing is applied until a person approves it in the run’s review, unless the reviewer holds an autonomy grant for that kind of change. A person approves or rejects each change beside its record on this screen or on the run page; the choices are kept on the review, and Finish review decides it once every change has one. openReviews counts those choices. An approved rule suggestion is filed, not applied: data quality rules are shared by every client, so a tenant admin accepts or declines it. confident counts fixes the reviewer rated HIGH and did not flag. A rule is named by its display name, as the rule list shows it.`,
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
      nextRunGroups: scope?.groups ?? null,
      fullPass: reviewer.fullPass
        ? {
            startedAt: reviewer.fullPass.startedAt,
            progress: passLine(reviewer.fullPass),
            finished: reviewer.fullPass.finished,
            runs: reviewer.fullPass.runs.map((run) => ({ run: run.run, groups: run.groups, status: passStateLine(run.state) })),
          }
        : null,
      recentRuns: reviewer.runs.slice(0, 6).map((run) => ({
        startedAt: run.createdAt,
        status: runStatusLine(run),
        focus: run.focus,
        records: run.recordCount,
        proposed: proposalLine(run),
        summary: run.summary ? run.summary.slice(0, 600) : null,
      })),
      openReviews: (reviewer.openReviews ?? []).map((review) => ({ startedAt: review.createdAt, changes: review.total, approved: review.approved, rejected: review.rejected, stillToChoose: review.total - review.approved - review.rejected, youCanDecide: review.canReview, whyNot: review.blocker })),
      openRuleSuggestions: open.length,
      ruleSuggestions: open.slice(0, 20).map((item) => ({
        kind: KIND_LABEL[item.kind],
        rule: ruleDisplayName(item.ruleCode, item.ruleName, item.current?.ruleName),
        name: ruleDisplayName(item.ruleCode, item.ruleName, item.current?.ruleName),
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

// ---------------------------------------------------------------------------
// The review plan: what a run covers, chosen by group
// ---------------------------------------------------------------------------

export interface PlanGroup {
  key: string;
  kind: 'RULE' | 'MISSING' | 'PATTERN';
  domainCode: string | null;
  label: string;
  /** For a PATTERN group: what the data profile found (docs/DATA_PATTERNS.md). */
  patternSummary?: string | null;
  ruleCode: string | null;
  ruleName: string | null;
  severity: string | null;
  attributeCode: string | null;
  attributeName: string | null;
  records: number;
  checked: number;
  values: Array<{ value: string; count: number }>;
  usedBy: number;
  readBy: string[];
  impact: number;
  why: string;
}

export interface ReviewPlan {
  groups: PlanGroup[];
  totalGroups: number;
  totalRecords: number;
  defaultGroups: number;
  maxGroups: number;
  costPerRun: number[];
  /** What a full pass over every group in scope takes. */
  fullPass: { groups: number; records: number; runs: number; cost: number };
}

export const DQ_REVIEW_PLAN_QUERY = `query DqReviewPlan($domainCode: String, $entityId: ID) { dqReviewPlan(domainCode: $domainCode, entityId: $entityId) { totalGroups totalRecords defaultGroups maxGroups costPerRun fullPass { groups records runs cost } groups { key kind domainCode label ruleCode ruleName severity attributeCode attributeName records checked values { value count } usedBy readBy impact why patternSummary } } }`;

/** The groups a run takes unless the person changes them: the open rule's, else the ones worth most. */
export function defaultPick(plan: ReviewPlan | null, openRuleCode?: string | null): string[] {
  if (!plan) return [];
  if (openRuleCode) {
    const mine = plan.groups.filter((group) => group.ruleCode?.toUpperCase() === openRuleCode.toUpperCase()).map((group) => group.key);
    if (mine.length > 0) return mine.slice(0, plan.maxGroups);
  }
  return plan.groups.slice(0, plan.defaultGroups).map((group) => group.key);
}

/** What a run over these groups covers, in words, and its rough cost. */
export function pickedLine(plan: ReviewPlan | null, picked: readonly string[]): { label: string; records: number; cost: number | null } {
  const groups = (plan?.groups ?? []).filter((group) => picked.includes(group.key));
  const records = groups.reduce((sum, group) => sum + group.records, 0);
  const cost = groups.length > 0 ? plan?.costPerRun[Math.min(groups.length, plan.costPerRun.length) - 1] ?? null : null;
  const label = groups.length === 0 ? 'no groups' : `${groups.length} group${groups.length === 1 ? '' : 's'}, ${records.toLocaleString()} record${records === 1 ? '' : 's'}`;
  return { label, records, cost };
}
