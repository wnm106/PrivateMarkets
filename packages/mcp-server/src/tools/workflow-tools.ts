import { prepareRunInput, runSetupOf, type RunSetup } from '@tapestrai/graphql/src/lib/workflow-filters';
import { asGraph } from '@tapestrai/graphql/src/lib/workflow-graph';
import { sessionClientIds } from '../feeds/session-client';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * Starting a workflow from the chat. The guided skill finds the workflow, learns what a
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

const startWorkflowRun: ToolDefinition = {
  name: 'start_workflow_run',
  description: 'Start a run of a published workflow. workflowId comes from list_workflows. Only call it after the person has confirmed the workflow, the records and every value. For records, input.filters is { "domainCode": "FUND", "entityIds": ["<id>", ...] } with ids from list_entities or find_sample_entities, and a workflow with requiresRecords needs entityIds. Every other value goes in input under its key from list_workflows. Returns the run id, its href (the run\'s page) and its status.',
  category: 'workflow',
  inputSchema: {
    type: 'object',
    properties: {
      workflowId: { type: 'string' },
      input: { type: 'object', description: 'filters plus the workflow\'s own input values' },
    },
    required: ['workflowId'],
  },
  execute: async (args, supabase) => {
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
    const { data: runId, error } = await supabase.rpc('workflow_run_start', {
      p_workflow_id: args.workflowId, p_client_id: clientId, p_input: prepared.input, p_version: null,
    });
    if (error) throw error;
    const { data: run } = await supabase.rpc('workflow_run_get', { p_run_id: String(runId) });
    return { started: true, runId: String(runId), href: `/workflows/runs/${String(runId)}`, status: (run as Row | null)?.status ?? 'QUEUED', workflow: (current as Row).workflow_name, version };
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
  registry.registerTool(startWorkflowRun);
  registry.registerTool(getAgentTrackRecord);
}
