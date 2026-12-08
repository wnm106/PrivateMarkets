import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '../lib/tool-registry';
import { registerWorkflowTools } from './workflow-tools';

type Call = { rpc: string; args: any };

const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

/** A stand-in database client that answers each function from a script. */
function fake(script: Record<string, any>, records: Array<{ id: string; entity_name: string }> = []) {
  const calls: Call[] = [];
  const client: any = {
    schema: () => client,
    rpc: async (name: string, args: any) => {
      calls.push({ rpc: name, args });
      // Records by id are read in one call (entity_rows_json) where the database has it.
      const answer = name === 'entity_rows_json' ? records : script[name];
      if (typeof answer === 'function') return answer(args);
      return { data: answer ?? null, error: null };
    },
    from: () => {
      const builder: any = { select: () => builder, in: () => builder, order: () => builder, range: async () => ({ data: records, error: null }) };
      return builder;
    },
  };
  return { client, calls };
}

function registry() {
  const r = new ToolRegistry();
  registerWorkflowTools(r);
  return r;
}

const proposal = {
  items: [
    { id: 'c1', tool: 'submit_manual_override', summary: 'Set the maturity date', target: { kind: 'record', label: 'Loan A', entityId: 'e1', domainCode: 'POSITION' }, args: {}, confidence: 'HIGH', needsReview: false, rationale: 'From the credit agreement', evidence: [], missing: [] },
    { id: 'c2', tool: 'submit_manual_override', summary: 'Set the currency', target: { kind: 'record', label: 'Loan B' }, args: {}, confidence: 'LOW', needsReview: true, rationale: 'One source only', evidence: [], missing: [] },
  ],
};
const review = { id: 'v1', run_id: 'run-1', node_id: 'review', workflow_name: 'Data quality review', title: 'Review remediations', proposal, status: 'OPEN', can_review: true, created_at: ago(1) };
const stage = { id: 's1', run_id: 'run-2', node_id: 'map', workflow_name: 'File intake', screen: 'load.map', title: 'Map the file', can_act: false, assignees: [{ name: 'Ada' }], status: 'OPEN', created_at: ago(3) };
const runs: Record<string, any[]> = {
  WAITING: [
    { id: 'run-1', workflow_name: 'Data quality review', status: 'WAITING', created_at: ago(1), input: {} },
    { id: 'run-2', workflow_name: 'File intake', status: 'WAITING', created_at: ago(3), input: {} },
  ],
  SUCCEEDED: [
    { id: 'run-3', workflow_name: 'Data quality brief', status: 'SUCCEEDED', created_at: ago(2), finished_at: ago(2), input: {} },
    { id: 'run-old', workflow_name: 'Data quality brief', status: 'SUCCEEDED', created_at: ago(40), finished_at: ago(40), input: {} },
  ],
};
const finished = {
  id: 'run-3', workflow_name: 'Data quality brief', status: 'SUCCEEDED', finished_at: ago(2), reviews: [], events: [],
  steps: [{ node_id: 'brief', node_type: 'agent', node_label: 'Write the brief', output: { summary: 'Two exceptions are open.' } }],
};

const script = {
  workflow_reviews_list: [review],
  workflow_forms_list: [],
  workflow_stages_list: [stage],
  workflow_runs_list: (args: any) => ({ data: runs[args.p_status] ?? [], error: null }),
  workflow_run_get: finished,
};

describe('list_work_in_flight', () => {
  it('is a read, so the assistant runs it without asking', () => {
    expect(registry().effectOf('list_work_in_flight')).toBe('read');
    expect(registry().effectOf('get_workflow_run')).toBe('read');
    expect(registry().effectOf('start_workflow_run')).toBe('write');
  });

  it('splits open decisions by who can act, and links each to where it is made', async () => {
    const { client } = fake(script);
    const result: any = await registry().executeTool('list_work_in_flight', {}, client);
    expect(result.counts).toMatchObject({ waitingOnYou: 1, waitingOnOthers: 1, runsInFlight: 2, finished: 1 });
    expect(result.waitingOnYou[0]).toMatchObject({ workflow: 'Data quality review', detail: '2 proposed changes', about: 'Loan A and Loan B', href: '/workflows/runs/run-1' });
    expect(result.waitingOnOthers[0]).toMatchObject({ waitingOn: 'Ada', href: '/workflows/runs/run-2?decision=map' });
    expect(result.runsInFlight.map((run: any) => run.openDecisions)).toEqual([1, 1]);
    expect(result.finished[0]).toMatchObject({ runId: 'run-3', result: 'Two exceptions are open.', href: '/workflows/runs/run-3' });
    expect(result.problems).toEqual([]);
  });

  it('names a list it could not read instead of reporting it empty', async () => {
    const { client } = fake({ ...script, workflow_forms_list: () => ({ data: null, error: { message: 'permission denied' } }) });
    const result: any = await registry().executeTool('list_work_in_flight', {}, client);
    expect(result.problems).toEqual(['Forms could not be read: permission denied']);
    expect(result.counts.waitingOnYou).toBe(1);
  });

  it('fails when nothing can be read', async () => {
    const denied = () => ({ data: null, error: { message: 'permission denied' } });
    const { client } = fake({ workflow_reviews_list: denied, workflow_forms_list: denied, workflow_stages_list: denied, workflow_runs_list: denied });
    await expect(registry().executeTool('list_work_in_flight', {}, client)).rejects.toThrow(/permission denied/);
  });
});

describe('get_workflow_run', () => {
  it('lists what an open review proposes and which changes need a look', async () => {
    const run = { id: 'run-1', workflow_name: 'Data quality review', status: 'WAITING', current_node: 'review', graph: { nodes: [{ id: 'review', type: 'review', label: 'Review remediations', config: {} }], edges: [] }, reviews: [{ ...review, can_review: undefined }], steps: [], events: [] };
    const { client } = fake({ ...script, workflow_run_get: run });
    const result: any = await registry().executeTool('get_workflow_run', { runId: 'run-1' }, client);
    expect(result).toMatchObject({ status: 'WAITING', currentStep: 'Review remediations' });
    expect(result.decisions).toHaveLength(1);
    expect(result.proposed[0]).toMatchObject({ total: 2, needingALook: 1, shown: 2 });
    expect(result.proposed[0].changes[0]).toMatchObject({ record: 'Loan A', entityId: 'e1', change: 'Set the maturity date', confidence: 'HIGH' });
  });

  it('says when there is no such run', async () => {
    const { client } = fake({});
    await expect(registry().executeTool('get_workflow_run', { runId: 'nope' }, client)).rejects.toThrow(/not found/);
  });
});

describe('starting a workflow that is already under way', () => {
  const published = { id: 'w1', workflow_name: 'Data quality review', published_version: 1, graph: { nodes: [{ id: 'start', type: 'start', label: 'Start', config: { inputs: [{ key: 'focus', label: 'What to look at', type: 'text' }] } }], edges: [] } };
  const base = {
    current_client_ids: ['c1'],
    workflow_get: published,
    workflow_run_start: 'run-9',
    workflow_run_get: { status: 'QUEUED' },
    workflow_runs_list: (args: any) => ({ data: args.p_status === 'WAITING' ? [{ id: 'run-1', client_id: 'c1', status: 'WAITING', created_at: ago(1) }] : [], error: null }),
  };

  it('is refused, with the run under way, both before confirming and when run', async () => {
    const { client, calls } = fake(base);
    await expect(registry().reviewChange('start_workflow_run', { workflowId: 'w1' }, client)).rejects.toThrow(/1 run under way.*\/workflows\/runs\/run-1/);
    await expect(registry().executeTool('start_workflow_run', { workflowId: 'w1' }, client)).rejects.toThrow(/alongsideRunning/);
    expect(calls.some((call) => call.rpc === 'workflow_run_start')).toBe(false);
  });

  it('starts alongside when asked, and says so on the card the person confirms', async () => {
    const { client, calls } = fake(base, [{ id: 'e1', entity_name: 'Harbor Credit Fund' }]);
    const args = { workflowId: 'w1', alongsideRunning: true, input: { filters: { entityIds: ['e1'] }, focus: 'maturity dates' } };
    const card = await registry().reviewChange('start_workflow_run', args, client);
    expect(card).toMatchObject({
      title: 'Start Data quality review',
      items: [{ facts: [{ label: 'Runs on', value: 'Harbor Credit Fund' }, { label: 'What to look at', value: 'maturity dates' }] }],
      warnings: ['1 run of this workflow is already under way. This starts another.'],
    });
    expect(calls.some((call) => call.rpc === 'workflow_run_start')).toBe(false);
    await expect(registry().executeTool('start_workflow_run', args, client)).resolves.toMatchObject({ started: true, runId: 'run-9' });
  });

  it('does not start when it cannot tell what is under way', async () => {
    const { client, calls } = fake({ ...base, workflow_runs_list: () => ({ data: null, error: { message: 'timeout' } }) });
    await expect(registry().executeTool('start_workflow_run', { workflowId: 'w1' }, client)).rejects.toThrow(/could not be checked/);
    expect(calls.some((call) => call.rpc === 'workflow_run_start')).toBe(false);
  });
});
