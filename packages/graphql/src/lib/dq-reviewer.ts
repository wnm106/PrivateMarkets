/**
 * The data quality reviewer, as the data quality screen shows it: whether it is
 * set up for the client, what its recent runs found and proposed, and the rule
 * suggestions waiting for a tenant admin. Pure: the resolver reads the rows.
 */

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
export function reviewerRun(row: Row): DqReviewerRun {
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
    items: items.slice(0, ITEMS_SHOWN).map(reviewerItem),
  };
}

function reviewerItem(item: Row): DqReviewerItem {
  const args: Row = item.args && typeof item.args === 'object' ? item.args : {};
  const rule = isRuleChange(item.tool);
  const value = args.value ?? args.newValue ?? null;
  return {
    summary: String(item.summary || ''),
    tool: String(item.tool || ''),
    kind: rule ? 'RULE' : 'FIX',
    confidence: String(item.confidence || '').toUpperCase(),
    needsReview: item.needsReview === true,
    target: String(item.target?.label || ''),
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
export function coveringRun(runs: DqReviewerRun[], filters: { entityIds?: string[] | null; domainCode?: string | null }, inputs: Map<string, Row>): DqReviewerRun | null {
  const wanted = (filters.entityIds || []).map(String);
  for (const run of runs.filter(isOpenRun)) {
    const input = inputs.get(run.id) || {};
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
  return {
    id: String(row.id),
    clientName: text(row.clientName),
    kind,
    ruleCode: String(row.ruleCode || ''),
    ruleName: text(row.ruleName),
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
