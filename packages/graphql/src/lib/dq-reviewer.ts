/**
 * The data quality reviewer, as the data quality screen shows it: whether it is
 * set up for the client, what its recent runs found and proposed, and the rule
 * suggestions waiting for a tenant admin. Pure: the resolver reads the rows.
 */

import { DQ_REVIEWER_CODE, DQ_REVIEW_WORKFLOW_CODE } from './workflow-templates';

type Row = Record<string, any>;

/** The agent step whose output a reviewer run's summary is read from. */
export const DQ_REVIEW_AGENT_STEP = 'review_data';
/** The tool a rule suggestion is made with. Every other proposed change is a remediation of a record. */
export const RULE_SUGGESTION_TOOL = 'suggest_dq_rule_change';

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
}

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
    remediations: items.filter((item) => item.tool !== RULE_SUGGESTION_TOOL).length,
    ruleSuggestions: items.filter((item) => item.tool === RULE_SUGGESTION_TOOL).length,
    confident: items.filter((item) => String(item.confidence).toUpperCase() === 'HIGH' && !item.needsReview).length,
    waitingForReview: reviews.some((review) => review.status === 'OPEN'),
    approvedByGrant: reviews.some((review) => review.status === 'APPROVED' && review.decision && typeof review.decision.autonomy === 'object' && review.decision.autonomy !== null),
    errorMessage: text(row.error_message),
  };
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
