import { asProposal, proposalCounts } from './workflow-proposal';

/**
 * The rows the workflow_* database functions return for the decisions a run
 * waits on, in the shape the API and the assistant read. Pure.
 */

type Row = Record<string, any>;

export function mapReview(row: Row) {
  const proposal = row.proposal ? asProposal(row.proposal) : null;
  const agent = row.proposal && typeof row.proposal === 'object' ? (row.proposal as Row).agent : null;
  return {
    agentCode: agent && typeof agent.code === 'string' ? agent.code : null,
    agentName: agent && typeof agent.name === 'string' ? agent.name : null,
    id: row.id,
    runId: row.run_id,
    clientId: row.client_id,
    nodeId: row.node_id,
    workflowName: row.workflow_name || null,
    title: row.title,
    instructions: row.instructions || null,
    summary: row.summary || null,
    proposal,
    counts: proposal ? proposalCounts(proposal) : null,
    itemCount: proposal ? proposal.items.length : Number(row.item_count) || 0,
    status: row.status,
    decision: row.decision ?? null,
    decidedBy: row.decided_by || null,
    decidedByName: row.decided_by_name || null,
    decidedAt: row.decided_at || null,
    createdAt: row.created_at,
    canReview: row.can_review === true,
    blocker: typeof row.blocker === 'string' ? row.blocker : null,
    assignees: Array.isArray(row.assignees) ? row.assignees : [],
    assignedToMe: row.assigned_to_me === true,
    separateReviewer: row.separate_reviewer === true,
    startedBy: row.started_by || null,
    startedByName: row.started_by_name || null,
    dueAt: row.due_at || null,
    overdue: row.status === 'OPEN' && typeof row.due_at === 'string' && Date.parse(row.due_at) < Date.now(),
    approvalsRequired: typeof row.approvals_required === 'number' ? row.approvals_required : 1,
    approvals: Array.isArray(row.approval_names) ? row.approval_names : [],
    draft: row.draft && typeof row.draft === 'object' && !Array.isArray(row.draft) ? row.draft : {},
  };
}

export function mapForm(row: Row) {
  return {
    id: row.id,
    runId: row.run_id,
    nodeId: row.node_id,
    workflowName: row.workflow_name || null,
    title: row.title,
    instructions: row.instructions || null,
    fields: Array.isArray(row.fields) ? row.fields : [],
    status: row.status,
    answers: row.answers ?? null,
    note: row.note || null,
    externalEmail: row.external_email || null,
    linkActive: row.link_active === true,
    signInRequired: row.sign_in_required === true,
    signedInAt: row.signed_in_at || null,
    files: Array.isArray(row.files) ? row.files : [],
    assignees: Array.isArray(row.assignees) ? row.assignees : [],
    canAnswer: row.can_answer === true,
    blocker: typeof row.blocker === 'string' ? row.blocker : null,
    submittedByName: row.submitted_by_name || row.submitted_by_external || null,
    submittedAt: row.submitted_at || null,
    dueAt: row.due_at || null,
    createdAt: row.created_at,
  };
}

export function mapStage(row: Row) {
  return {
    id: row.id,
    runId: row.run_id,
    nodeId: row.node_id,
    workflowName: row.workflow_name || null,
    screen: row.screen,
    title: row.title,
    instructions: row.instructions || null,
    args: row.args && typeof row.args === 'object' ? row.args : {},
    outcomes: Array.isArray(row.outcomes) ? row.outcomes : [],
    allowedOutcomes: Array.isArray(row.allowed_outcomes) ? row.allowed_outcomes : [],
    status: row.status,
    outcome: row.outcome || null,
    result: row.result ?? null,
    returnedReason: row.returned_reason || null,
    assignees: Array.isArray(row.assignees) ? row.assignees : [],
    canAct: row.can_act === true,
    blocker: typeof row.blocker === 'string' ? row.blocker : null,
    completedByName: row.completed_by_name || null,
    completedAt: row.completed_at || null,
    dueAt: row.due_at || null,
    createdAt: row.created_at,
  };
}
