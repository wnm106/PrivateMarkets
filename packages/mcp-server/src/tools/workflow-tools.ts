import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { loadWorkInFlight, loadWorkRun, runHref, runsInFlight } from '@tapestrai/graphql/src/lib/work-in-flight';
import { parseFilters, prepareRunInput, runSetupOf, type RunSetup } from '@tapestrai/graphql/src/lib/workflow-filters';
import { asGraph } from '@tapestrai/graphql/src/lib/workflow-graph';
import { sessionClientIds } from '../feeds/session-client';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * Workflows from the chat. The assistant reads the work already under way before it
 * answers about work or starts any. The guided skill finds the workflow, learns what a
 * run asks for, and calls start_workflow_run only once the person has confirmed. The
 * database functions check the caller's client and the workflow.run permission.
 */

type Row = Record<string, any>;


async function setupOf(supabase: any, workflowId: string, version: number | null): Promise<RunSetup | null> {
  if (!version) return null;
  const { data, error } = await supabase.rpc('workflow_get', { p_id: workflowId, p_version: version });
  if (error) throw error;
  const graph = (data as Row | null)?.graph;
  return graph ? runSetupOf(asGraph(graph)) : null;
}

const listWorkflows: ToolDefinition = {
  name: 'list_workflows',
  description: 'The workflows that can be started. For each: id, code, name, href (the workflow\'s page), what it does, whether it is published, the type of record it works on (appliesTo), whether a run must name records (requiresRecords), and the other values a run asks for (inputs, each with a key, label and type of text, date or number). Only a published workflow can be started.',
  category: 'workflow',
  inputSchema: { type: 'object', properties: {} },
  execute: async (_args, supabase) => {
    const { data, error } = await supabase.rpc('workflow_list', {});
    if (error) throw error;
    const rows = ((data as Row[] | null) || []).slice(0, 40);
    const workflows = await Promise.all(rows.map(async (row) => {
      const published = row.published_version ?? null;
      const setup = published ? await setupOf(supabase, row.id, published) : null;
      return {
        id: row.id, code: row.workflow_code, name: row.workflow_name, href: `/workflows/${row.id}`, description: row.description || null,
        published: Boolean(published), version: published,
        appliesTo: setup?.appliesTo ?? null, requiresRecords: setup?.requiresRecords ?? false, inputs: setup?.inputs ?? [],
      };
    }));
    return { workflows };
  },
};

const listWorkInFlight: ToolDefinition = {
  name: 'list_work_in_flight',
  description: 'The workflow work already under way in the caller\'s client. waitingOnYou and waitingOnOthers are the open decisions (a review of proposed changes, a form, a screen to work), overdue first. runsInFlight are the runs not yet finished. finished are the newest runs that ended in the last `days`, each with what it found or why it failed. Every item has an href. Call it before answering what is waiting, running, failed or recently found, before taking on work a workflow does, and before starting a workflow. problems names any list that could not be read: say so instead of reporting it empty.',
  category: 'workflow',
  inputSchema: {
    type: 'object',
    properties: { days: { type: 'number', description: 'How far back to include finished runs. 1 to 90. Default 7.' } },
  },
  execute: async (args, supabase) => loadWorkInFlight(supabase, { days: typeof args.days === 'number' ? args.days : undefined }),
};

const getWorkflowRun: ToolDefinition = {
  name: 'get_workflow_run',
  description: 'One workflow run: its status and current step, the decisions it waits on, each change an open review proposes (record, change, confidence, whether it needs a look, why; up to 60, with the totals), and what its steps found. runId comes from list_work_in_flight. Use it to say what a run proposes or found, or which of its changes to look at first.',
  category: 'workflow',
  inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
  execute: async (args, supabase) => loadWorkRun(supabase, String(args.runId || '')),
};

/** Everything a start needs, checked the same way before it is offered for confirmation and when it runs. */
async function prepareStart(args: Row, supabase: any) {
  if (args.input != null && (typeof args.input !== 'object' || Array.isArray(args.input))) throw new Error('input must be an object');
  // A run belongs to one client. Someone in several is refused, not started in whichever came first.
  const clientIds = await sessionClientIds(supabase);
  if (clientIds.length === 0) throw new Error('Choose a client before starting a run.');
  if (clientIds.length > 1) throw new Error('Your account belongs to more than one client, so the client this run is for cannot be told. Nothing was started.');
  const clientId = clientIds[0];
  const { data: current, error: currentError } = await supabase.rpc('workflow_get', { p_id: args.workflowId, p_version: null });
  if (currentError) throw currentError;
  if (!current) throw new Error('That workflow was not found.');
  const version = (current as Row).published_version ?? null;
  if (!version) throw new Error('That workflow is not published, so it cannot be started.');
  const setup = await setupOf(supabase, args.workflowId, version);
  const prepared = prepareRunInput(setup ?? { appliesTo: null, requiresRecords: false, inputs: [] }, args.input || {});
  if ('problem' in prepared) throw new Error(prepared.problem);

  // Work already under way is shown to the person before more of it is started.
  const problems: string[] = [];
  const open = (await runsInFlight(supabase, String(args.workflowId), problems)).filter((run) => !run.client_id || run.client_id === clientId);
  if (problems.length > 0) throw new Error(`Nothing was started, because the runs already under way could not be checked. ${problems[0]}`);
  if (open.length > 0 && args.alongsideRunning !== true) {
    const listed = open.slice(0, 5).map((run) => `${String(run.status).toLowerCase()} since ${String(run.created_at || '').slice(0, 10)} ${runHref(String(run.id))}`).join('; ');
    throw new Error(`Nothing was started: ${(current as Row).workflow_name} already has ${open.length} run${open.length === 1 ? '' : 's'} under way (${listed}). Show the person what is under way, using get_workflow_run for what it holds. Start another only when they say it should run alongside, with alongsideRunning true.`);
  }
  return { clientId, workflow: current as Row, version, setup, input: prepared.input, open: open.length };
}

const startWorkflowRun: ToolDefinition = {
  name: 'start_workflow_run',
  description: 'Start a run of a published workflow. workflowId comes from list_workflows. Call list_work_in_flight first, and start nothing a run under way or just finished already covers. Only call it after the person has confirmed the workflow, the records and every value. For records, input.filters is { "domainCode": "FUND", "entityIds": ["<id>", ...] } with ids from list_entities or find_sample_entities, and a workflow with requiresRecords needs entityIds. Every other value goes in input under its key from list_workflows. A workflow that already has a run under way is refused unless alongsideRunning is true. Returns the run id, its href (the run\'s page) and its status.',
  category: 'workflow',
  inputSchema: {
    type: 'object',
    properties: {
      workflowId: { type: 'string' },
      input: { type: 'object', description: 'filters plus the workflow\'s own input values' },
      alongsideRunning: { type: 'boolean', description: 'True only when the person was shown the runs of this workflow already under way and said to start another.' },
    },
    required: ['workflowId'],
  },
  review: async (args, supabase) => {
    const { workflow, setup, input, open } = await prepareStart(args, supabase);
    const filters = parseFilters(input.filters);
    let records = filters.domainCode ? `Every ${filters.domainCode.toLowerCase().replace(/_/g, ' ')} record it applies to` : 'Every record it applies to';
    if (filters.entityIds.length > 0) {
      const names = (await loadEntities(supabase, filters.entityIds)).map((row) => String(row.entity_name));
      if (names.length < filters.entityIds.length) throw new Error('Some of the chosen records were not found. Find them again before starting the run.');
      records = names.join(', ');
    } else if (filters.entityCodes.length > 0) records = filters.entityCodes.join(', ');
    else if (filters.nameContains) records = `Records with "${filters.nameContains}" in the name`;
    const labels = new Map((setup?.inputs || []).map((field) => [field.key, field.label]));
    const values = Object.entries(input)
      .filter(([key, value]) => key !== 'filters' && value !== '' && value != null)
      .map(([key, value]) => ({ label: labels.get(key) || key, value: typeof value === 'string' ? value : JSON.stringify(value) }));
    return {
      title: `Start ${workflow.workflow_name}`,
      items: [{ heading: String(workflow.workflow_name), facts: [{ label: 'Runs on', value: records }, ...values] }],
      ...(open > 0 ? { warnings: [`${open} run${open === 1 ? ' of this workflow is' : 's of this workflow are'} already under way. This starts another.`] } : {}),
    };
  },
  execute: async (args, supabase) => {
    const { clientId, workflow, version, input } = await prepareStart(args, supabase);
    const { data: runId, error } = await supabase.rpc('workflow_run_start', {
      p_workflow_id: args.workflowId, p_client_id: clientId, p_input: input, p_version: null,
    });
    if (error) throw error;
    const { data: run } = await supabase.rpc('workflow_run_get', { p_run_id: String(runId) });
    return { started: true, runId: String(runId), href: runHref(String(runId)), status: (run as Row | null)?.status ?? 'QUEUED', workflow: workflow.workflow_name, version };
  },
};

const getAgentTrackRecord: ToolDefinition = {
  name: 'get_agent_track_record',
  description:
    'How people decided one named workflow agent\'s proposed changes in the caller\'s client, over the last `days` (default 90): per tool, how many were decided, approved as proposed, approved after an edit, or rejected, the approval rate, and whether that kind of change is earned (meets its autonomy thresholds). Also the totals, the most recent changes people rejected or corrected with their notes, and the standing autonomy grant: which kinds of change the agent may make without waiting for a person, the thresholds, who granted it, and anything stopping it. Use it to answer how an agent is doing, whether it can be trusted with more, or why a run did or did not wait for a review. agentCode is the agent\'s code, such as CASH_MATCHER. Changes a grant approved are counted apart and never count toward earning more.',
  category: 'workflow',
  inputSchema: {
    type: 'object',
    properties: {
      agentCode: { type: 'string', description: 'The agent\'s code.' },
      days: { type: 'number', description: 'How many days back to count. 1 to 730. Default 90.' },
    },
    required: ['agentCode'],
  },
  execute: async (args, supabase) => {
    const clientIds = await sessionClientIds(supabase);
    if (clientIds.length === 0) throw new Error('Choose a client first.');
    if (clientIds.length > 1) throw new Error('Your account belongs to more than one client, so the client to read cannot be told.');
    const { data, error } = await supabase.rpc('agent_track_record', {
      p_client_id: clientIds[0],
      p_agent_code: String(args.agentCode || ''),
      p_days: typeof args.days === 'number' ? args.days : 90,
    });
    if (error) throw error;
    return data;
  },
};

export function registerWorkflowTools(registry: ToolRegistry): void {
  registry.registerTool(listWorkflows);
  registry.registerTool(listWorkInFlight);
  registry.registerTool(getWorkflowRun);
  registry.registerTool(startWorkflowRun);
  registry.registerTool(getAgentTrackRecord);
}
