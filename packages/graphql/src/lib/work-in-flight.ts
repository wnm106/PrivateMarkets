/**
 * Work already under way: the decisions workflow runs are waiting on, the runs
 * in flight, and what finished recently. The assistant reads it before it
 * answers about work or starts any. Tasks are built by workflow-tasks, the same
 * builder the inbox and the home page count with, and a finished run is read by
 * agent-work, as Agents at work does.
 */

import { finishedWork } from './agent-work';
import { asGraph } from './workflow-graph';
import { asProposal } from './workflow-proposal';
import { mapForm, mapReview, mapStage } from './workflow-rows';
import { formTask, reviewTask, stageTask, taskList, type WorkflowTask } from './workflow-tasks';

type Row = Record<string, any>;

/** The caller's own database client, so each read is what they may see. */
export interface WorkDb {
  rpc(fn: string, params?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

const IN_FLIGHT = ['WAITING', 'RUNNING', 'QUEUED'] as const;
const RUNS_PER_STATUS = 50;
const REVIEW_LIMIT = 100;
const FINISHED_SHOWN = 8;
const RESULT_CHARS = 600;
const FINDING_CHARS = 4000;
const PROPOSED_SHOWN = 60;
const DAY = 24 * 60 * 60 * 1000;

export function runHref(runId: string): string {
  return `/workflows/runs/${runId}`;
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? (value.filter((item) => item && typeof item === 'object') as Row[]) : [];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function requestOf(run: Row): string | null {
  const request = run.input?.request;
  return typeof request === 'string' && request.trim() ? request.trim() : null;
}

/** One read. A list the caller cannot read is named in `problems`, so nothing is reported empty by mistake. */
async function list(db: WorkDb, fn: string, params: Record<string, unknown>, what: string, problems: string[]): Promise<Row[]> {
  const { data, error } = await db.rpc(fn, params);
  if (error) {
    problems.push(`${what} could not be read: ${error.message}`);
    return [];
  }
  return rows(data);
}

async function openTasks(db: WorkDb, runId: string | null, now: number, problems: string[]): Promise<WorkflowTask[]> {
  const [reviews, forms, stages] = await Promise.all([
    list(db, 'workflow_reviews_list', { p_status: 'OPEN', p_limit: REVIEW_LIMIT, p_mine: false }, 'Reviews', problems),
    list(db, 'workflow_forms_list', { p_status: 'OPEN', p_run_id: runId }, 'Forms', problems),
    list(db, 'workflow_stages_list', { p_status: 'OPEN', p_run_id: runId }, 'Screens', problems),
  ]);
  // The review list takes no run, so one run's decisions are picked out here.
  const tasks = [
    ...reviews.map((row) => reviewTask(mapReview(row), now)),
    ...forms.map((row) => formTask(mapForm(row), now)),
    ...stages.map((row) => stageTask(mapStage(row), now)),
  ];
  return runId ? tasks.filter((task) => task.runId === runId) : tasks;
}

function decision(task: WorkflowTask) {
  return {
    kind: task.kind,
    title: task.title,
    workflow: task.workflowName,
    about: task.about,
    detail: task.detail,
    since: task.createdAt,
    dueAt: task.dueAt,
    overdue: task.overdue,
    ...(task.canAct ? {} : { waitingOn: task.waitingOn, whyNotYou: task.blocker }),
    runId: task.runId,
    // A form or screen opens on its step; a review is on the run's page.
    href: task.kind === 'review' ? runHref(task.runId) : `${runHref(task.runId)}?decision=${encodeURIComponent(task.nodeId)}`,
  };
}

/** The runs not yet finished, newest first, of one workflow or of all. */
export async function runsInFlight(db: WorkDb, workflowId: string | null, problems: string[] = []): Promise<Row[]> {
  const lists = await Promise.all(
    IN_FLIGHT.map((status) => list(db, 'workflow_runs_list', { p_workflow_id: workflowId, p_status: status, p_limit: RUNS_PER_STATUS }, `${status.toLowerCase()} runs`, problems)),
  );
  return lists.flat().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export async function loadWorkInFlight(db: WorkDb, options: { days?: number; now?: number } = {}) {
  const now = options.now ?? Date.now();
  const days = Math.min(90, Math.max(1, Math.trunc(options.days || 7)));
  const problems: string[] = [];
  const [tasks, active, ...ended] = await Promise.all([
    openTasks(db, null, now, problems),
    runsInFlight(db, null, problems),
    ...['SUCCEEDED', 'FAILED'].map((status) => list(db, 'workflow_runs_list', { p_workflow_id: null, p_status: status, p_limit: RUNS_PER_STATUS }, `${status.toLowerCase()} runs`, problems)),
  ]);
  // Three decision lists and five run lists. With none readable there is nothing to report from.
  if (problems.length === 8) throw new Error(problems[0]);

  const mine = taskList(tasks, now);
  const recent = ended
    .flat()
    .filter((row) => typeof row.finished_at === 'string' && now - Date.parse(row.finished_at) <= days * DAY)
    .sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at)));
  // A list row has no steps, so the newest few are read whole for what they found.
  const full = await Promise.all(recent.slice(0, FINISHED_SHOWN).map((row) => db.rpc('workflow_run_get', { p_run_id: row.id })));
  const finished = full.flatMap((result) => {
    const work = result.error || !result.data ? null : finishedWork(result.data as Row);
    return work ? [{ ...work, result: clip(work.result, RESULT_CHARS), href: runHref(work.runId) }] : [];
  });

  return {
    counts: {
      waitingOnYou: mine.total,
      overdue: mine.overdue,
      waitingOnOthers: mine.waitingOnOthers,
      runsInFlight: active.length,
      finished: recent.length,
    },
    waitingOnYou: mine.tasks.map(decision),
    waitingOnOthers: mine.waiting.map(decision),
    runsInFlight: active.map((run) => ({
      runId: String(run.id),
      workflow: run.workflow_name || null,
      status: String(run.status),
      startedAt: run.started_at || run.created_at || null,
      request: requestOf(run),
      openDecisions: tasks.filter((task) => task.runId === run.id).length,
      href: runHref(String(run.id)),
    })),
    finishedInLastDays: days,
    finished,
    problems,
  };
}

/** One run: what it waits on, what it proposes to change, and what its steps found. */
export async function loadWorkRun(db: WorkDb, runId: string, now: number = Date.now()) {
  const { data, error } = await db.rpc('workflow_run_get', { p_run_id: runId });
  if (error) throw new Error(error.message);
  if (!data) throw new Error('That run was not found.');
  const run = data as Row;
  const problems: string[] = [];
  const open = ['WAITING', 'RUNNING', 'QUEUED'].includes(String(run.status));
  const tasks = open ? await openTasks(db, runId, now, problems) : [];
  const current = asGraph(run.graph).nodes.find((node) => node.id === run.current_node);

  const proposed = rows(run.reviews)
    .filter((review) => review.status === 'OPEN' && review.proposal)
    .map((review) => {
      const items = asProposal(review.proposal).items;
      return {
        review: String(review.title || 'Review'),
        total: items.length,
        needingALook: items.filter((item) => item.needsReview || item.missing.length > 0).length,
        shown: Math.min(items.length, PROPOSED_SHOWN),
        changes: items.slice(0, PROPOSED_SHOWN).map((item) => ({
          record: item.target.label,
          entityId: item.target.entityId || null,
          domainCode: item.target.domainCode || null,
          change: item.summary,
          confidence: item.confidence,
          needsALook: item.needsReview,
          unanswered: item.missing.length,
          why: clip(item.rationale, 240),
        })),
      };
    });

  const findings = rows(run.steps)
    .filter((step) => typeof step.output?.summary === 'string' && step.output.summary.trim())
    .slice(-3)
    .map((step) => ({ step: step.node_label || step.node_id, summary: clip(String(step.output.summary).trim(), FINDING_CHARS) }));

  return {
    runId: String(run.id),
    workflow: run.workflow_name || null,
    status: String(run.status),
    startedAt: run.started_at || run.created_at || null,
    finishedAt: run.finished_at || null,
    currentStep: open ? current?.label || null : null,
    request: requestOf(run),
    error: run.error_message || null,
    changesDecided: finishedWork(run)?.changes || null,
    decisions: tasks.map(decision),
    proposed,
    findings,
    href: runHref(String(run.id)),
    problems,
  };
}
