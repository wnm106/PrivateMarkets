/**
 * The data quality reviewer, as the data quality screen shows it: whether it is
 * set up for the client, what its recent runs found and proposed, and the rule
 * suggestions waiting for a tenant admin. Pure: the resolver reads the rows.
 */

import { SHARED_ID_PROBLEM, hasSharedIds, withListIds } from './workflow-proposal';
import { ruleDisplayName } from './rule-names';
import { DQ_REVIEWER_CODE, DQ_REVIEW_WORKFLOW_CODE } from './workflow-templates';

type Row = Record<string, any>;

/** The agent step whose output a reviewer run's summary is read from. */
export const DQ_REVIEW_AGENT_STEP = 'review_data';
/** The tool a rule suggestion for a shared rule is made with. */
export const RULE_SUGGESTION_TOOL = 'suggest_dq_rule_change';
/** Changes to rules: the client's own, switching a shared one off, or a suggestion. Every other change is a fix to a record. */
const RULE_TOOLS = new Set([RULE_SUGGESTION_TOOL, 'save_dq_rule', 'set_dq_rule_for_client']);

export function isRuleChange(tool: unknown): boolean {
  return RULE_TOOLS.has(String(tool || ''));
}

/** One change a run proposed, for the screen to list behind its counts. */
export interface DqReviewerItem {
  summary: string;
  tool: string;
  kind: 'FIX' | 'RULE';
  confidence: string;
  needsReview: boolean;
  target: string;
  entityId: string | null;
  attributeCode: string | null;
  /** The value a fix would set, when it sets one. */
  value: string | null;
}

export interface DqReviewerRun {
  id: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  focus: string | null;
  /** How many records the run covered, or null when it was not limited to chosen records. */
  recordCount: number | null;
  /** The agent's summary for the reviewer, once it has written one. */
  summary: string | null;
  remediations: number;
  ruleSuggestions: number;
  /** Proposed changes the agent rated HIGH and did not flag. */
  confident: number;
  /** Whether a review of this run is waiting for a person. */
  waitingForReview: boolean;
  /** Approved without waiting, by the agent's autonomy grant. */
  approvedByGrant: boolean;
  errorMessage: string | null;
  /** The records the run covers, when it was limited to chosen ones. */
  entityIds: string[];
  /** What it proposed, at most 40. */
  items: DqReviewerItem[];
}

const ITEMS_SHOWN = 40;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** What one run of the reviewer found and proposed, from its stored steps and reviews. */
export function reviewerRun(row: Row, ruleNames?: ReadonlyMap<string, string>): DqReviewerRun {
  const steps: Row[] = Array.isArray(row.steps) ? row.steps : [];
  const agentStep = steps.find((step) => step.node_id === DQ_REVIEW_AGENT_STEP);
  const output: Row = agentStep?.output && typeof agentStep.output === 'object' ? agentStep.output : {};
  const items: Row[] = Array.isArray(output.proposal?.items) ? output.proposal.items : [];
  const reviews: Row[] = Array.isArray(row.reviews) ? row.reviews : [];
  const ids = row.input?.filters?.entityIds;
  return {
    id: String(row.id),
    status: String(row.status || ''),
    createdAt: String(row.created_at || ''),
    finishedAt: text(row.finished_at),
    focus: text(row.input?.focus),
    recordCount: Array.isArray(ids) ? ids.length : null,
    summary: text(output.summary),
    remediations: items.filter((item) => !isRuleChange(item.tool)).length,
    ruleSuggestions: items.filter((item) => isRuleChange(item.tool)).length,
    confident: items.filter((item) => String(item.confidence).toUpperCase() === 'HIGH' && !item.needsReview).length,
    waitingForReview: reviews.some((review) => review.status === 'OPEN'),
    approvedByGrant: reviews.some((review) => review.status === 'APPROVED' && review.decision && typeof review.decision.autonomy === 'object' && review.decision.autonomy !== null),
    errorMessage: text(row.error_message),
    entityIds: Array.isArray(ids) ? ids.map(String).slice(0, 200) : [],
    items: items.slice(0, ITEMS_SHOWN).map((item) => reviewerItem(item, ruleNames)),
  };
}

function reviewerItem(item: Row, ruleNames?: ReadonlyMap<string, string>): DqReviewerItem {
  const args: Row = item.args && typeof item.args === 'object' ? item.args : {};
  const rule = isRuleChange(item.tool);
  const value = args.value ?? args.newValue ?? null;
  const target = String(item.target?.label || '');
  const known = ruleNames?.get(String(args.ruleCode || '').toUpperCase());
  return {
    summary: String(item.summary || ''),
    tool: String(item.tool || ''),
    kind: rule ? 'RULE' : 'FIX',
    confidence: String(item.confidence || '').toUpperCase(),
    needsReview: item.needsReview === true,
    // A rule change names the rule: its display name, never its code.
    target: rule ? ruleDisplayName(text(args.ruleCode), known, target, text(args.ruleName)) : target,
    entityId: text(args.entityId) ?? text(item.target?.entityId),
    attributeCode: text(args.attributeCode),
    value: value === null || value === undefined ? null : String(value),
  };
}

/** A run still open (queued, running or waiting for review). */
export function isOpenRun(run: Pick<DqReviewerRun, 'status' | 'waitingForReview'>): boolean {
  return run.status === 'QUEUED' || run.status === 'RUNNING' || run.status === 'WAITING' || run.waitingForReview;
}

/**
 * An open run that already covers what a new run would: every record the new
 * run names is among the records an open run names, or both cover the same type
 * without naming records. Asking again would duplicate its proposals.
 */
export function coveringRun(runs: DqReviewerRun[], filters: { entityIds?: string[] | null; domainCode?: string | null }, inputs: Map<string, Row>, groups: string[] = []): DqReviewerRun | null {
  const wanted = (filters.entityIds || []).map(String);
  for (const run of runs.filter(isOpenRun)) {
    const input = inputs.get(run.id) || {};
    // A run of groups covers another when it takes every group asked for, for the same records.
    const hadGroups: string[] = Array.isArray(input.groups) ? input.groups.map(String) : [];
    if (groups.length > 0 || hadGroups.length > 0) {
      const sameRecords = JSON.stringify([...((input.filters?.entityIds as string[] | undefined) || [])].sort()) === JSON.stringify([...wanted].sort());
      if (groups.length > 0 && sameRecords && groups.every((key) => hadGroups.includes(key))) return run;
      continue;
    }
    const had: string[] = Array.isArray(input.filters?.entityIds) ? input.filters.entityIds.map(String) : [];
    if (wanted.length > 0 && had.length > 0 && wanted.every((id) => had.includes(id))) return run;
    if (wanted.length === 0 && had.length === 0 && (input.filters?.domainCode || null) === (filters.domainCode || null)) return run;
  }
  return null;
}

export interface DqRuleSuggestion {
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
  /** What preview_dq_rule found: how many sampled records would fail. */
  sampled: number | null;
  wouldFail: number | null;
  status: string;
  sourceRunId: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  updatedAt: string;
  current: { ruleName: string | null; severity: string | null; ruleExpression: string | null; active: boolean } | null;
  canDecide: boolean;
}

function num(value: unknown): number | null {
  const n = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(n) ? null : n;
}

export function mapSuggestion(row: Row): DqRuleSuggestion {
  const kind = row.kind === 'CHANGE_RULE' || row.kind === 'RETIRE_RULE' ? row.kind : 'NEW_RULE';
  const current = row.current && typeof row.current === 'object' ? row.current : null;
  const currentRuleName = current ? text(current.ruleName) : null;
  return {
    id: String(row.id),
    clientName: text(row.clientName),
    kind,
    ruleCode: String(row.ruleCode || ''),
    ruleName: ruleDisplayName(String(row.ruleCode || ''), text(row.ruleName), currentRuleName),
    domainCode: text(row.domainCode),
    attributeCode: text(row.attributeCode),
    ruleType: text(row.ruleType),
    severity: text(row.severity),
    ruleExpression: text(row.ruleExpression),
    ruleDescription: text(row.ruleDescription),
    rationale: String(row.rationale || ''),
    evidence: Array.isArray(row.evidence) ? row.evidence.map(String).filter(Boolean).slice(0, 12) : [],
    sampled: num(row.observed?.sampled),
    wouldFail: num(row.observed?.wouldFail),
    status: String(row.status || 'OPEN'),
    sourceRunId: text(row.sourceRunId),
    decidedByName: text(row.decidedByName),
    decidedAt: text(row.decidedAt),
    decisionNote: text(row.decisionNote),
    updatedAt: String(row.updatedAt || ''),
    current: current
      ? { ruleName: text(current.ruleName), severity: text(current.severity), ruleExpression: text(current.ruleExpression), active: current.active !== false }
      : null,
    canDecide: row.canDecide === true,
  };
}

/** The client's own published reviewer workflow, out of workflow_list's rows. */
export function reviewerWorkflow(rows: Row[], clientId: string | null): Row | null {
  return rows.find((row) => row.workflow_code === DQ_REVIEW_WORKFLOW_CODE && row.client_id === clientId) ?? null;
}

/** Whether the agent the reviewer runs as exists for the client: its own, or a shared one. */
export function hasReviewerAgent(rows: Row[], clientId: string | null): boolean {
  return rows.some((row) => row.agent_code === DQ_REVIEWER_CODE && (row.client_id === null || row.client_id === undefined || row.client_id === clientId));
}

/** The trigger that reviews new failures automatically, out of a workflow's triggers. */
export function autoReviewTrigger(rows: Row[]): Row | null {
  return rows.find((row) => row.source === 'DQ_FAILURES') ?? null;
}

/**
 * One change an open reviewer review proposed, keyed to the place on the data
 * quality screen it belongs: a record and attribute for a fix, a rule for a
 * rule change. The choice is the one saved on the review so far.
 */
export interface DqSuggestion {
  reviewId: string;
  runId: string;
  /** The change's id within its review. */
  itemId: string;
  tool: string;
  kind: 'FIX' | 'RULE';
  confidence: string;
  needsReview: boolean;
  summary: string;
  rationale: string | null;
  /** Why, in the reviewer's short, reused words; the group decision's label for a group change. Null for runs before reasons. */
  reason: string | null;
  evidence: string[];
  entityId: string | null;
  entityName: string | null;
  domainCode: string | null;
  attributeCode: string | null;
  /** The value a fix would set, when it sets one. */
  value: string | null;
  /** For a rule change: the rule it makes or changes, and what its preview found. */
  ruleCode: string | null;
  ruleName: string | null;
  /** NEW_RULE, CHANGE_RULE, RETIRE_RULE, CLIENT_RULE (save_dq_rule) or SWITCH_OFF (set_dq_rule_for_client). */
  ruleKind: string | null;
  ruleExpression: string | null;
  sampled: number | null;
  wouldFail: number | null;
  /** APPROVE or REJECT once chosen; null while undecided. */
  choice: string | null;
  /** When one decision about a group made this change and others: that decision. */
  groupKey: string | null;
  groupLabel: string | null;
  groupSize: number | null;
}

/** An open review of a reviewer run, with how far the choices have got. */
export interface DqOpenReview {
  id: string;
  runId: string;
  createdAt: string;
  canReview: boolean;
  blocker: string | null;
  total: number;
  approved: number;
  rejected: number;
}

function ruleKindOf(tool: string, args: Row): string | null {
  if (tool === RULE_SUGGESTION_TOOL) return text(args.kind) ?? 'NEW_RULE';
  if (tool === 'save_dq_rule') return 'CLIENT_RULE';
  if (tool === 'set_dq_rule_for_client') return 'SWITCH_OFF';
  return null;
}

/** The open reviews of reviewer runs, and every change in them, out of workflow_run_get rows. */
export function openSuggestions(runRows: Row[], ruleNames?: ReadonlyMap<string, string>): { reviews: DqOpenReview[]; items: DqSuggestion[] } {
  const reviews: DqOpenReview[] = [];
  const items: DqSuggestion[] = [];
  for (const run of runRows) {
    for (const review of (Array.isArray(run.reviews) ? run.reviews : []) as Row[]) {
      if (review.status !== 'OPEN') continue;
      const proposed: Row[] = Array.isArray(review.proposal?.items) ? review.proposal.items : [];
      const draft: Row = review.draft && typeof review.draft === 'object' ? review.draft : {};
      const choiceOf = (id: string) => {
        const decision = String(draft[id]?.decision || '').toUpperCase();
        return decision === 'APPROVE' || decision === 'REJECT' ? decision : null;
      };
      // A review whose changes share ids takes no choices here: one would be saved for all of them.
      const shared = hasSharedIds(proposed);
      reviews.push({
        id: String(review.id),
        runId: String(run.id),
        createdAt: String(review.created_at || ''),
        canReview: review.can_review === true && !shared,
        blocker: shared ? SHARED_ID_PROBLEM : text(review.blocker),
        total: proposed.length,
        approved: proposed.filter((item) => choiceOf(String(item.id)) === 'APPROVE').length,
        rejected: proposed.filter((item) => choiceOf(String(item.id)) === 'REJECT').length,
      });
      const listed = withListIds(proposed);
      for (const [index, item] of proposed.entries()) {
        const args: Row = item.args && typeof item.args === 'object' ? item.args : {};
        const tool = String(item.tool || '');
        const rule = isRuleChange(tool);
        const value = args.value ?? null;
        const ruleCode = rule ? text(args.ruleCode) : null;
        const evidence: unknown[] = Array.isArray(item.evidence) ? item.evidence : Array.isArray(args.evidence) ? args.evidence : [];
        items.push({
          reviewId: String(review.id),
          runId: String(run.id),
          itemId: String(listed[index].id),
          tool,
          kind: rule ? 'RULE' : 'FIX',
          confidence: String(item.confidence || '').toUpperCase(),
          needsReview: item.needsReview === true,
          summary: String(item.summary || ''),
          rationale: text(item.rationale) ?? text(args.rationale),
          reason: text(item.reason) ?? text(item.group?.label),
          evidence: evidence.map(String).filter(Boolean).slice(0, 8),
          entityId: rule ? null : text(args.entityId) ?? text(item.target?.entityId),
          entityName: rule ? null : text(item.target?.label),
          domainCode: text(item.target?.domainCode) ?? text(args.domainCode),
          attributeCode: text(args.attributeCode),
          value: rule || value === null || value === undefined ? null : String(value),
          ruleCode,
          ruleName: rule ? ruleDisplayName(ruleCode, ruleNames?.get(String(ruleCode || '').toUpperCase()), text(item.target?.label), text(args.ruleName)) : null,
          ruleKind: ruleKindOf(tool, args),
          ruleExpression: rule ? text(args.ruleExpression) : null,
          sampled: rule ? num(args.observed?.sampled) : null,
          wouldFail: rule ? num(args.observed?.wouldFail) : null,
          choice: choiceOf(String(item.id)),
          groupKey: text(item.group?.key),
          groupLabel: text(item.group?.label),
          groupSize: num(item.group?.size),
        });
      }
    }
  }
  return { reviews, items };
}

/** One run of a full pass, as the screen lists it. */
export interface DqPassRun {
  id: string;
  /** Its place in the pass, from 1. */
  run: number;
  groups: number;
  /** QUEUED, RUNNING, WAITING (for a person's review), DONE or STOPPED. */
  state: 'QUEUED' | 'RUNNING' | 'WAITING' | 'DONE' | 'STOPPED';
}

/** The latest full pass: every group in scope split into runs, and how far its runs have got. */
export interface DqFullPass {
  id: string;
  startedAt: string;
  /** Runs the pass was split into, and how many of them started. */
  plannedRuns: number;
  runs: DqPassRun[];
  groups: number;
  queued: number;
  running: number;
  waiting: number;
  done: number;
  stopped: number;
  /** Groups in runs the agent has finished (waiting for review or done). */
  groupsReviewed: number;
  /** No run is queued or running. */
  finished: boolean;
}

function passState(row: Row): DqPassRun['state'] {
  const status = String(row.status || '').toUpperCase();
  if (status === 'FAILED' || status === 'CANCELLED') return 'STOPPED';
  if (Number(row.open_reviews) > 0 || status === 'WAITING') return 'WAITING';
  if (status === 'QUEUED') return 'QUEUED';
  if (status === 'RUNNING') return 'RUNNING';
  return 'DONE';
}

/** The latest full pass among workflow_runs_list rows (newest first), or null when none was started. */
export function fullPassOf(rows: Row[]): DqFullPass | null {
  const latest = rows.find((row) => text(row.input?.pass?.id));
  if (!latest) return null;
  const id = String(latest.input.pass.id);
  const mine = rows.filter((row) => row.input?.pass?.id === id);
  const runs: DqPassRun[] = mine
    .map((row) => ({ id: String(row.id), run: Number(row.input.pass.run) || 0, groups: Array.isArray(row.input.groups) ? row.input.groups.length : 0, state: passState(row) }))
    .sort((a, b) => a.run - b.run);
  const count = (state: DqPassRun['state']) => runs.filter((run) => run.state === state).length;
  return {
    id,
    startedAt: String(latest.input.pass.startedAt || latest.created_at || ''),
    plannedRuns: Math.max(Number(latest.input.pass.of) || 0, runs.length),
    runs,
    groups: runs.reduce((sum, run) => sum + run.groups, 0),
    queued: count('QUEUED'),
    running: count('RUNNING'),
    waiting: count('WAITING'),
    done: count('DONE'),
    stopped: count('STOPPED'),
    groupsReviewed: runs.filter((run) => run.state === 'WAITING' || run.state === 'DONE').reduce((sum, run) => sum + run.groups, 0),
    finished: runs.every((run) => run.state !== 'QUEUED' && run.state !== 'RUNNING'),
  };
}

/**
 * The groups a new full pass still has to start: those in scope that no open
 * run over the same records already holds (queued, running, or waiting for a
 * person). Order is kept, most valuable first.
 */
export function passGroupsLeft(keys: readonly string[], rows: Row[], filters: { entityIds?: string[] | null; domainCode?: string | null }): string[] {
  const same = (input: Row) =>
    JSON.stringify([...((input.filters?.entityIds as string[] | undefined) || [])].map(String).sort()) === JSON.stringify([...(filters.entityIds || [])].map(String).sort()) &&
    (input.filters?.domainCode || null) === (filters.domainCode || null);
  const held = new Set<string>();
  for (const row of rows) {
    const state = passState(row);
    if (state === 'DONE' || state === 'STOPPED') continue;
    const input: Row = row.input && typeof row.input === 'object' ? row.input : {};
    if (!same(input)) continue;
    for (const key of Array.isArray(input.groups) ? input.groups : []) held.add(String(key).toUpperCase());
  }
  return keys.filter((key) => !held.has(key.toUpperCase()));
}
