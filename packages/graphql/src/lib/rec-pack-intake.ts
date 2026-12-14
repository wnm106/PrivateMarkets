/**
 * Submitting an administrator pack on the reconciliation page.
 *
 * The page stores the file in Load data and starts the client's own workflow that takes a stored report (the NAV
 * reconciliation workflow, or whatever the client built in its place). Which workflow that is, is read from what the
 * workflows are, never from a name: a published workflow that runs on funds and asks for a stored report when it
 * starts. A client's own outranks a shared one, and one a report trigger already starts outranks the rest.
 *
 * The run is pinned to the fund the pack was submitted on, so the report cannot land on another fund.
 * docs/NAV_REPORTS.md, "Submitting a pack on the reconciliation page".
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asGraph } from './workflow-graph';
import { prepareRunInput, runSetupOf, type RunSetup } from './workflow-filters';

/** The run input a stored report is handed over in (REPORT_FILE in workflow-templates.ts, and what a report trigger fills). */
export const REPORT_INPUT = 'importInstanceId';
const OPEN = new Set(['QUEUED', 'RUNNING', 'WAITING']);

export interface IntakeWorkflow {
  id: string;
  name: string;
  clientId: string | null;
  publishedVersion: number | null;
  setup: RunSetup | null;
  /** Active triggers that start it when a filed report arrives. */
  reportTriggers: Array<{ id: string; name: string; entityNames: string[] }>;
}

export interface IntakeRunRow {
  id: string;
  workflowId: string;
  status: string;
  input: Record<string, unknown>;
  openReviews: number;
  createdAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  currentNode: string | null;
}

export interface PackRun {
  id: string;
  /** QUEUED, RUNNING, WAITING (for a person), SUCCEEDED, FAILED or CANCELLED. */
  status: string;
  open: boolean;
  /** Where it stands, in words. */
  standing: string;
  /** The step it is on, by its label, when the run was read in full. */
  step: string | null;
  fileId: string | null;
  fileName: string | null;
  periodEnd: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** How it started: a person submitted the pack here, or a trigger picked the report up. */
  startedBy: 'page' | 'trigger';
}

export interface PackIntake {
  /** The workflow a submitted pack starts. Null when the client has none that takes a stored report. */
  workflow: { id: string; name: string; shared: boolean } | null;
  /** Why a pack cannot be submitted here, and what to do about it. Null when it can. */
  problem: string | null;
  /** Triggers that start that workflow on their own when a report arrives: a pack that fits one needs no second start. */
  triggers: Array<{ name: string; entityNames: string[] }>;
  /** Other workflows that also take a stored report, so the choice is not hidden. */
  alsoTakeReports: string[];
  /** This fund's review runs, newest first. */
  runs: PackRun[];
  /** One is queued, running or waiting for a person. */
  running: boolean;
}

/** Does it run on funds and ask for a stored report at the start? */
export function takesReport(workflow: IntakeWorkflow): boolean {
  if (!workflow.publishedVersion || !workflow.setup) return false;
  if (workflow.setup.appliesTo && workflow.setup.appliesTo !== 'FUND') return false;
  return workflow.setup.inputs.some((field) => field.key === REPORT_INPUT);
}

/** The workflow a submitted pack starts, and the others that could have been it. */
export function pickPackWorkflow(workflows: IntakeWorkflow[]): { chosen: IntakeWorkflow | null; others: IntakeWorkflow[] } {
  const able = workflows.filter(takesReport).sort((left, right) =>
    Number(Boolean(right.clientId)) - Number(Boolean(left.clientId))
    || Number(right.reportTriggers.length > 0) - Number(left.reportTriggers.length > 0)
    || left.name.localeCompare(right.name));
  return { chosen: able[0] ?? null, others: able.slice(1) };
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Is the run about this fund: started here on it, or given a file that was submitted on it? */
function aboutFund(run: IntakeRunRow, fundId: string, fileIds: Set<string>): boolean {
  const filters = run.input.filters as { entityIds?: unknown } | undefined;
  const ids = Array.isArray(filters?.entityIds) ? filters!.entityIds.map(String) : [];
  if (ids.includes(fundId)) return true;
  const file = text(run.input[REPORT_INPUT]);
  return Boolean(file) && fileIds.has(file);
}

function standingOf(run: IntakeRunRow, step: string | null): string {
  if (run.status === 'QUEUED') return 'Queued: it starts in a moment';
  if (run.status === 'RUNNING') return step ? `Running: ${step}` : 'Running';
  if (run.status === 'WAITING') return `Waiting for a person${step ? ` at "${step}"` : ''}${run.openReviews ? ` (${run.openReviews} to do)` : ''}`;
  if (run.status === 'SUCCEEDED') return 'Finished: the pack is loaded and the agent\'s review is on the Agent review tab';
  if (run.status === 'FAILED') return `Failed${run.errorMessage ? `: ${run.errorMessage}` : ''}`;
  if (run.status === 'CANCELLED') return 'Cancelled';
  return run.status;
}

/** This fund's runs, newest first. fileIds are packs submitted on the fund that a trigger may have picked up. */
export function packRuns(
  rows: IntakeRunRow[], workflowId: string, fundId: string,
  options: { fileIds?: string[]; fileNames?: Record<string, string>; steps?: Record<string, string | null> } = {},
): PackRun[] {
  const fileIds = new Set(options.fileIds ?? []);
  return rows
    .filter((run) => run.workflowId === workflowId && aboutFund(run, fundId, fileIds))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((run) => {
      const fileId = text(run.input[REPORT_INPUT]) || null;
      const step = options.steps?.[run.id] ?? null;
      return {
        id: run.id, status: run.status, open: OPEN.has(run.status), standing: standingOf(run, step), step,
        fileId, fileName: (fileId && options.fileNames?.[fileId]) || text(run.input.fileName) || null,
        periodEnd: text(run.input.periodEnd) || null, startedAt: run.createdAt, finishedAt: run.finishedAt,
        startedBy: run.input.trigger ? 'trigger' : 'page',
      };
    });
}

export function buildPackIntake(workflows: IntakeWorkflow[], runs: IntakeRunRow[], fundId: string, options: Parameters<typeof packRuns>[3] = {}): PackIntake {
  const { chosen, others } = pickPackWorkflow(workflows);
  if (!chosen) {
    return {
      workflow: null,
      problem: 'No published workflow takes a stored report. Under Workflows, start one from the NAV reconciliation template and publish it; a pack submitted here then starts it.',
      triggers: [], alsoTakeReports: [], runs: [], running: false,
    };
  }
  const mine = packRuns(runs, chosen.id, fundId, options);
  return {
    workflow: { id: chosen.id, name: chosen.name, shared: !chosen.clientId },
    problem: null,
    triggers: chosen.reportTriggers.map((trigger) => ({ name: trigger.name, entityNames: trigger.entityNames })),
    alsoTakeReports: others.map((workflow) => workflow.name),
    runs: mine.slice(0, 8),
    running: mine.some((run) => run.open),
  };
}

/** The input a pack submitted on a fund starts the run with: the stored file, pinned to that fund. */
export function packRunInput(fundId: string, fileId: string, periodEnd: string | null | undefined, fileName?: string | null): Record<string, unknown> {
  return {
    filters: { domainCode: 'FUND', entityIds: [fundId] },
    [REPORT_INPUT]: fileId,
    periodEnd: periodEnd || '',
    ...(fileName ? { fileName } : {}),
  };
}

/* ------------------------------------------------------------------ store */

type Row = Record<string, any>;

async function readWorkflows(supabase: SupabaseClient): Promise<IntakeWorkflow[]> {
  const { data, error } = await supabase.rpc('workflow_list', {});
  if (error) throw error;
  const published = ((data as Row[] | null) || []).filter((row) => row.published_version);
  // A list carries no graphs: what each asks for at the start is read from its published version.
  return Promise.all(published.map(async (row) => {
    const [{ data: full, error: fullError }, { data: triggers }] = await Promise.all([
      supabase.rpc('workflow_get', { p_id: row.id, p_version: row.published_version }),
      // Triggers are read for whoever may see them; a reader who may not simply sees none.
      supabase.rpc('workflow_triggers_list', { p_workflow_id: row.id }),
    ]);
    if (fullError) throw fullError;
    const graph = (full as Row | null)?.graph;
    return {
      id: String(row.id), name: String(row.workflow_name), clientId: row.client_id ? String(row.client_id) : null,
      publishedVersion: row.published_version ?? null,
      setup: graph ? runSetupOf(asGraph(graph)) : null,
      reportTriggers: ((triggers as Row[] | null) || [])
        .filter((trigger) => trigger.source === 'REPORT' && trigger.is_active === true)
        .map((trigger) => ({
          id: String(trigger.id), name: String(trigger.trigger_name || 'Report trigger'),
          entityNames: Array.isArray(trigger.match?.entityNames) ? trigger.match.entityNames.map(String) : [],
        })),
    };
  }));
}

async function readRuns(supabase: SupabaseClient, workflowId: string): Promise<IntakeRunRow[]> {
  const { data, error } = await supabase.rpc('workflow_runs_list', { p_workflow_id: workflowId, p_status: null, p_limit: 100 });
  if (error) throw error;
  return ((data as Row[] | null) || []).map((row) => ({
    id: String(row.id), workflowId: String(row.workflow_id), status: String(row.status),
    input: row.input && typeof row.input === 'object' ? row.input : {},
    openReviews: Number(row.open_reviews) || 0, createdAt: String(row.created_at), finishedAt: row.finished_at || null,
    errorMessage: row.error_message || null, currentNode: row.current_node || null,
  }));
}

/** The label of the step each open run is on, read from the graph it runs. */
async function openSteps(supabase: SupabaseClient, runs: IntakeRunRow[]): Promise<Record<string, string | null>> {
  const open = runs.filter((run) => OPEN.has(run.status) && run.currentNode).slice(0, 3);
  const entries = await Promise.all(open.map(async (run) => {
    const { data } = await supabase.rpc('workflow_run_get', { p_run_id: run.id });
    const nodes = ((data as Row | null)?.graph?.nodes as Row[] | undefined) || [];
    return [run.id, (nodes.find((node) => node.id === run.currentNode)?.label as string | undefined) ?? null] as const;
  }));
  return Object.fromEntries(entries);
}

/** What a pack submitted on this fund would start, and how this fund's review runs stand. fileIds: packs just submitted here. */
export async function loadPackIntake(supabase: SupabaseClient, fundId: string, fileIds: string[] = []): Promise<PackIntake> {
  const workflows = await readWorkflows(supabase);
  const { chosen } = pickPackWorkflow(workflows);
  if (!chosen) return buildPackIntake(workflows, [], fundId);
  const runs = await readRuns(supabase, chosen.id);
  const mine = packRuns(runs, chosen.id, fundId, { fileIds });
  const [steps, fileNames] = await Promise.all([
    openSteps(supabase, runs.filter((run) => mine.some((item) => item.id === run.id))),
    storedFileNames(supabase, mine.map((run) => run.fileId).filter((id): id is string => Boolean(id))),
  ]);
  return buildPackIntake(workflows, runs, fundId, { fileIds, steps, fileNames });
}

/** The name each stored pack was uploaded under, so a run names its file rather than "Stored file". */
async function storedFileNames(supabase: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return {};
  const { data } = await supabase.schema('entity_instances').from('import_instances').select('id, file_name').in('id', unique);
  return Object.fromEntries(((data as Row[] | null) || []).filter((row) => row.file_name).map((row) => [String(row.id), String(row.file_name)]));
}

export interface SubmitPackResult {
  /** started: a run was started here. existing: this file already has an open run. trigger: a report trigger starts it. */
  outcome: 'started' | 'existing' | 'trigger';
  runId: string | null;
  message: string;
  intake: PackIntake;
}

/**
 * Starts the review of a stored pack on a fund. A file that already has an open run starts nothing more. Where a
 * report trigger starts the workflow on its own, the trigger is left to it unless `startNow` is set: two runs on one
 * file would write every suggestion twice.
 */
export async function submitNavPack(
  supabase: SupabaseClient,
  input: { clientId: string; fundId: string; fileId: string; periodEnd?: string | null; fileName?: string | null; startNow?: boolean | null },
): Promise<SubmitPackResult> {
  const fileId = text(input.fileId);
  if (!fileId) throw new Error('Choose the pack to submit.');
  const periodEnd = text(input.periodEnd);
  if (periodEnd && !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) throw new Error('The period end is a date, year first: 2026-09-30.');
  const workflows = await readWorkflows(supabase);
  const { chosen } = pickPackWorkflow(workflows);
  if (!chosen) throw new Error(buildPackIntake(workflows, [], input.fundId).problem!);
  const runs = await readRuns(supabase, chosen.id);
  const done = async (outcome: SubmitPackResult['outcome'], runId: string | null, message: string): Promise<SubmitPackResult> =>
    ({ outcome, runId, message, intake: await loadPackIntake(supabase, input.fundId, [fileId]) });
  const already = runs.find((run) => OPEN.has(run.status) && text(run.input[REPORT_INPUT]) === fileId);
  if (already) return done('existing', already.id, 'This pack already has a review under way. Nothing more was started.');
  if (chosen.reportTriggers.length && !input.startNow) {
    const trigger = chosen.reportTriggers[0];
    return done('trigger', null,
      `The pack is stored. "${trigger.name}" starts ${chosen.name} on its own when a report arrives${trigger.entityNames.length ? ` from ${trigger.entityNames.join(', ')}` : ''}, so the run appears here within a few minutes. If it does not, the trigger does not cover this report: choose Start the review now.`);
  }
  const prepared = prepareRunInput(chosen.setup ?? { appliesTo: null, requiresRecords: false, inputs: [] }, packRunInput(input.fundId, fileId, periodEnd, input.fileName));
  if ('problem' in prepared) throw new Error(prepared.problem);
  const { data, error } = await supabase.rpc('workflow_run_start', { p_workflow_id: chosen.id, p_client_id: input.clientId, p_input: prepared.input, p_version: null });
  if (error) throw new Error(error.message);
  return done('started', String(data), `${chosen.name} has started on the pack. The agent's review follows once it is loaded.`);
}
