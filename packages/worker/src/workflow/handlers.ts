import Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { toAgentDef } from '@tapestrai/graphql/src/lib/workflow-agents';
import { EFFORTS, type Effort, type StepModel } from '@tapestrai/graphql/src/lib/workflow-models';
import type { BriefWriterDeps } from '../brief-writer';
import { JobError, type JobHandler } from '../worker';
import { runAgentStep, type AgentModel } from './agent';
import { claudeModel } from './claude';
import { RunBusyError, advanceRun, type EngineDeps } from './engine';
import { geminiModel } from './gemini';
import { workflowOutbound } from './outbound';
import { supabaseWorkflowStore } from './store';
import { workflowTools, type ToolEnv, type WorkflowTools } from './tools';

/**
 * The two workflow jobs.
 *
 *   workflow.advance  moves one run forward until it finishes, fails, or waits for a person.
 *                     Queued when a run starts, when a review is decided, and on retry.
 *   workflow.start    starts a run of a workflow by code. This is the one a person puts on a
 *                     schedule; the run belongs to whoever created the schedule.
 *   workflow.triggers platform job: queues a workflow.start for each trigger with something new
 *                     to act on, as the person who made the trigger.
 */

export function toolEnv(): ToolEnv {
  return {
    url: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    anonKey: process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  };
}

/**
 * The morning brief's writer: the workflow tools, read-only, and Claude.
 * ASSISTANT_BRIEF_MODEL and ASSISTANT_BRIEF_EFFORT choose the model; the
 * default is Sonnet at medium effort, a daily summary rather than a decision.
 */
export function briefWriterDeps(tools: WorkflowTools): BriefWriterDeps {
  let model: AgentModel | null = null;
  const effort = (process.env.ASSISTANT_BRIEF_EFFORT || 'medium').toLowerCase() as Effort;
  return {
    tools: { specs: () => tools.specs(), run: (name, args, actor, need) => tools.run(name, args, actor, need) },
    model: () =>
      (model ??= claudeModel(new Anthropic(), {
        model: process.env.ASSISTANT_BRIEF_MODEL || 'claude-sonnet-5-5',
        effort: EFFORTS.includes(effort) ? effort : 'medium',
      })),
  };
}

export function engineDeps(supabase: SupabaseClient, tools: WorkflowTools = workflowTools(supabase, toolEnv())): EngineDeps {
  // A model is built the first time a step asks for it, so a worker with no
  // model key still runs workflows that have no agent step. Steps choose their
  // own model and effort, so there is one per choice.
  const models = new Map<string, AgentModel>();
  let claude: Anthropic | null = null;
  const model = (choice: StepModel): AgentModel => {
    const key = `${choice.provider}|${choice.model || ''}|${choice.effort || ''}`;
    let found = models.get(key);
    if (!found) {
      found = choice.provider === 'gemini' ? geminiModel(fetch, choice.model) : claudeModel((claude ??= new Anthropic()), { model: choice.model, effort: choice.effort });
      models.set(key, found);
    }
    return found;
  };
  return {
    store: supabaseWorkflowStore(supabase),
    tools,
    agent: (request) => runAgentStep(request, { tools, model }),
    foundation: (args, actor) => tools.foundation(args, actor),
    outbound: workflowOutbound({ supabase }),
    agents: async (clientId, code) => {
      const { data, error } = await supabase.rpc('workflow_worker_agent', { p_client_id: clientId, p_code: code });
      if (error) throw new Error(error.message);
      return toAgentDef(data);
    },
  };
}

export function workflowAdvanceHandler(deps: EngineDeps): JobHandler {
  return async (run, job) => {
    const workflowRunId = typeof run.payload.workflowRunId === 'string' ? run.payload.workflowRunId : '';
    if (!workflowRunId) throw new JobError('The job has no workflowRunId.');
    // The id comes from the job, and a job can be queued with any id. The run must be the job's client's own
    // before it is locked or moved. It is read first because loading a run takes its lock. One answer whether
    // the run is gone or is another client's, so a job cannot be used to learn which ids exist.
    const owner = await deps.store.clientOf(workflowRunId);
    if (!owner || owner !== run.clientId) throw new JobError('This client has no workflow run with that id.');
    try {
      // The job's id is the lock owner, so the same job claimed again after a crash takes its own lock back.
      // That also lets a copy of this job that lost its claim through the lock, so the engine is told when the claim goes.
      const result = await advanceRun(workflowRunId, run.id, deps, job?.signal);
      // Stopped because the claim was lost: there is no outcome of this job's to report.
      job?.signal.throwIfAborted();
      return { workflowRunId, ...result };
    } catch (error) {
      // Held by another job: come back later. Anything else here is the store
      // failing, which is also worth another attempt.
      if (error instanceof RunBusyError) throw new Error(error.message);
      throw error;
    }
  };
}

export function workflowStartHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const code = typeof run.payload.workflowCode === 'string' ? run.payload.workflowCode.trim() : '';
    if (!code) throw new JobError('The job has no workflowCode.');
    if (!run.clientId) throw new JobError('This job needs a client.');
    if (!run.requestedBy) throw new JobError('This job has no owner to run as. Queue it from a schedule or from the Jobs page.');

    const person = await supabase.rpc('workflow_worker_person', { p_user_id: run.requestedBy, p_client_id: run.clientId, p_permissions: ['workflow.run'] });
    if (person.error) throw new Error(person.error.message);
    const problem = (person.data as { problem?: string } | null)?.problem;
    if (problem) throw new JobError(problem);

    const found = await supabase.rpc('workflow_worker_find', { p_client_id: run.clientId, p_code: code });
    if (found.error) throw new Error(found.error.message);
    if (!found.data) throw new JobError(`There is no workflow with the code "${code}" for this client.`);

    const input = run.payload.input && typeof run.payload.input === 'object' && !Array.isArray(run.payload.input) ? run.payload.input : {};
    const started = await supabase.rpc('workflow_run_start', {
      p_workflow_id: found.data,
      p_client_id: run.clientId,
      p_input: input,
      p_version: null,
      p_user_id: run.requestedBy,
    });
    if (started.error) {
      // Not published, or archived since the schedule was made: another attempt will not change that.
      if (started.error.code === '22023' || started.error.code === 'P0002' || started.error.code === '42501') throw new JobError(started.error.message);
      throw new Error(started.error.message);
    }
    return { workflowRunId: String(started.data), workflowCode: code };
  };
}

export function workflowTriggersHandler(supabase: SupabaseClient, now: () => Date = () => new Date()): JobHandler {
  return async () => {
    const { data, error } = await supabase.rpc('job_run_workflow_triggers', { p_now: now().toISOString() });
    if (error) throw new Error(error.message);
    return (data || {}) as Record<string, unknown>;
  };
}
