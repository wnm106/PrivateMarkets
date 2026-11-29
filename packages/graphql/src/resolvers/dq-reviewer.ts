import type { Context } from '../context';
import { autoReviewTrigger, hasReviewerAgent, mapSuggestion, reviewerRun, reviewerWorkflow } from '../lib/dq-reviewer';
import { DQ_REVIEWER_AGENT, DQ_REVIEW_WORKFLOW_CODE, WORKFLOW_TEMPLATES } from '../lib/workflow-templates';
import { mapTrigger } from './workflows';

/**
 * The data quality reviewer on the data quality screen. Everything is read and
 * changed through the functions the workflow, agent and suggestion pages use;
 * nothing here decides who may do what.
 */

type Row = Record<string, any>;

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

/** How many of the latest runs are read in full for their summaries. */
const RUNS_SHOWN = 6;

function failure(error: unknown, code: string): MutationError {
  const raw = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const pgCode = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message: raw || 'The request failed.', code: pgCode === '42501' ? 'FORBIDDEN' : code };
}

/** The one client this session acts in, or null when there is none or more than one. */
async function soleClient(context: Context): Promise<string | null> {
  const { data, error } = await context.supabase.schema('tenancy').rpc('current_client_ids');
  if (error || !Array.isArray(data)) return null;
  const ids = [...new Set(data.map((row: unknown) => (typeof row === 'string' ? row : row && typeof row === 'object' ? String(Object.values(row)[0]) : '')).filter(Boolean))];
  return ids.length === 1 ? ids[0] : null;
}

async function readReviewer(context: Context) {
  const clientId = await soleClient(context);
  const [workflows, agents, suggestions] = await Promise.all([
    context.supabase.rpc('workflow_list', {}),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
    context.supabase.rpc('dq_rule_suggestions_list', { p_status: null, p_limit: 40 }),
  ]);
  const workflow = workflows.error ? null : reviewerWorkflow((workflows.data as Row[] | null) || [], clientId);
  const published = workflow?.published_version ?? null;
  let runs: ReturnType<typeof reviewerRun>[] = [];
  let trigger: Row | null = null;
  if (workflow) {
    const [list, triggers] = await Promise.all([
      context.supabase.rpc('workflow_runs_list', { p_workflow_id: workflow.id, p_status: null, p_limit: RUNS_SHOWN }),
      context.supabase.rpc('workflow_triggers_list', { p_workflow_id: workflow.id }),
    ]);
    const ids = list.error ? [] : ((list.data as Row[] | null) || []).map((row) => String(row.id));
    const full = await Promise.all(ids.map((id) => context.supabase.rpc('workflow_run_get', { p_run_id: id })));
    runs = full.flatMap((result) => (result.error || !result.data ? [] : [reviewerRun(result.data as Row)]));
    const found = triggers.error ? null : autoReviewTrigger((triggers.data as Row[] | null) || []);
    trigger = found ? mapTrigger(found) : null;
  }
  const all = suggestions.error ? [] : ((suggestions.data as Row[] | null) || []).map(mapSuggestion);
  return {
    clientId,
    ready: Boolean(workflow && published),
    workflowId: workflow?.id ?? null,
    publishedVersion: published,
    canManage: workflow ? workflow.can_manage === true : null,
    hasAgent: agents.error ? false : hasReviewerAgent((agents.data as Row[] | null) || [], clientId),
    autoReview: trigger,
    runs,
    suggestions: all,
  };
}

export const dqReviewerResolvers = {
  Query: {
    dqReviewer: (_: unknown, __: unknown, context: Context) => readReviewer(context),
  },

  Mutation: {
    /** Creates the reviewer agent if the client has none, and saves and publishes the reviewer workflow from its template. */
    setUpDqReviewer: async (_: unknown, __: unknown, context: Context) => {
      const clientId = await soleClient(context);
      if (!clientId) return { reviewer: null, errors: [{ field: null, message: 'Open one client first: the reviewer is set up for a client.', code: 'VALIDATION' }] };
      const template = WORKFLOW_TEMPLATES.find((candidate) => candidate.code === DQ_REVIEW_WORKFLOW_CODE);
      if (!template) return { reviewer: null, errors: [{ field: null, message: 'The reviewer template is missing.', code: 'NOT_FOUND' }] };
      try {
        const agents = await context.supabase.rpc('agents_list', { p_client_id: clientId });
        if (agents.error) throw agents.error;
        if (!hasReviewerAgent((agents.data as Row[] | null) || [], clientId)) {
          const saved = await context.supabase.rpc('agent_save', {
            p_id: null,
            p_client_id: clientId,
            p_code: DQ_REVIEWER_AGENT.code,
            p_name: DQ_REVIEWER_AGENT.name,
            p_description: DQ_REVIEWER_AGENT.description,
            p_charter: DQ_REVIEWER_AGENT.charter,
            p_activities: [],
            p_domains: [],
            p_tools: DQ_REVIEWER_AGENT.toolNames,
            p_is_active: true,
          });
          if (saved.error) throw saved.error;
        }
        const list = await context.supabase.rpc('workflow_list', {});
        if (list.error) throw list.error;
        const existing = reviewerWorkflow((list.data as Row[] | null) || [], clientId);
        const saved = await context.supabase.rpc('workflow_save', {
          p_id: existing?.id || null,
          p_client_id: clientId,
          p_code: template.code,
          p_name: template.name,
          p_description: template.description,
          p_graph: template.graph,
          p_change_note: existing ? `Updated from the ${template.name} template` : `Set up from the data quality screen`,
        });
        if (saved.error) throw saved.error;
        const row = saved.data as Row;
        const published = await context.supabase.rpc('workflow_publish', { p_id: row.id, p_version: row.latest_version });
        if (published.error) throw published.error;
        return { reviewer: await readReviewer(context), errors: [] };
      } catch (error) {
        return { reviewer: null, errors: [failure(error, 'SETUP_FAILED')] };
      }
    },

    /** Turns reviewing new data quality failures automatically on or off. Runs start as the caller. */
    setDqAutoReview: async (_: unknown, args: { on: boolean }, context: Context) => {
      try {
        const current = await readReviewer(context);
        if (!current.workflowId || !current.ready) return { reviewer: null, errors: [{ field: null, message: 'Set up the reviewer first.', code: 'VALIDATION' }] };
        if (!current.autoReview && !args.on) return { reviewer: current, errors: [] };
        const { error } = await context.supabase.rpc('workflow_trigger_save', {
          p_id: current.autoReview?.id || null,
          p_workflow_id: current.workflowId,
          p_name: 'Review new data quality failures',
          p_source: 'DQ_FAILURES',
          p_match: current.autoReview?.match || {},
          p_input: { focus: 'Records that began failing a check since the last scan' },
          p_is_active: args.on,
        });
        if (error) throw error;
        return { reviewer: await readReviewer(context), errors: [] };
      } catch (error) {
        return { reviewer: null, errors: [failure(error, 'TRIGGER_SAVE_FAILED')] };
      }
    },

    decideDqRuleSuggestion: async (_: unknown, args: { id: string; outcome: string; note?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_suggestion_decide', { p_id: args.id, p_outcome: args.outcome, p_note: args.note || null });
      if (error) return { suggestion: null, errors: [failure(error, 'DECIDE_FAILED')] };
      return { suggestion: mapSuggestion(data as Row), errors: [] };
    },
  },
};
