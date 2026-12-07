import type { Context } from '../context';
import { autoReviewTrigger, coveringRun, hasReviewerAgent, mapSuggestion, openSuggestions, reviewerRun, reviewerWorkflow } from '../lib/dq-reviewer';
import { DQ_REVIEWER_AGENT, DQ_REVIEW_WORKFLOW_CODE, WORKFLOW_TEMPLATES } from '../lib/workflow-templates';
import { DEFAULT_GROUPS, MAX_GROUPS, planAttributeCodes, planGroups, roughCost } from '../lib/dq-review-plan';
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
  const [workflows, agents, suggestions, rules] = await Promise.all([
    context.supabase.rpc('workflow_list', {}),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
    context.supabase.rpc('dq_rule_suggestions_list', { p_status: null, p_limit: 40 }),
    context.supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null }),
  ]);
  /** What each rule is called, so a rule suggestion names it the way a person does and never by its code. */
  const ruleNames = new Map<string, string>();
  if (!rules.error) {
    for (const row of (rules.data as Row[] | null) || []) {
      if (row.rule_code && row.rule_name) ruleNames.set(String(row.rule_code).toUpperCase(), String(row.rule_name));
    }
  }
  const workflow = workflows.error ? null : reviewerWorkflow((workflows.data as Row[] | null) || [], clientId);
  const published = workflow?.published_version ?? null;
  let runs: ReturnType<typeof reviewerRun>[] = [];
  const inputs = new Map<string, Row>();
  let trigger: Row | null = null;
  let open: ReturnType<typeof openSuggestions> = { reviews: [], items: [] };
  if (workflow) {
    const [list, triggers] = await Promise.all([
      context.supabase.rpc('workflow_runs_list', { p_workflow_id: workflow.id, p_status: null, p_limit: RUNS_SHOWN }),
      context.supabase.rpc('workflow_triggers_list', { p_workflow_id: workflow.id }),
    ]);
    const ids = list.error ? [] : ((list.data as Row[] | null) || []).map((row) => String(row.id));
    const full = await Promise.all(ids.map((id) => context.supabase.rpc('workflow_run_get', { p_run_id: id })));
    runs = full.flatMap((result) => (result.error || !result.data ? [] : [reviewerRun(result.data as Row, ruleNames)]));
    open = openSuggestions(full.flatMap((result) => (result.error || !result.data ? [] : [result.data as Row])), ruleNames);
    for (const result of full) if (!result.error && result.data) inputs.set(String((result.data as Row).id), ((result.data as Row).input || {}) as Row);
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
    openReviews: open.reviews,
    openItems: open.items,
    // Not in the schema: what askDqReviewer reads to find a run that already covers the records.
    inputs,
  };
}

export const dqReviewerResolvers = {
  Query: {
    dqReviewer: (_: unknown, __: unknown, context: Context) => readReviewer(context),

    /** The failures in scope as groups, ranked by what fixing them is worth, for the person to choose what a run covers. */
    dqReviewPlan: async (_: unknown, args: { domainCode?: string | null; entityId?: string | null; mine?: boolean | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('data_quality_dashboard', {
        p_domain_code: args.domainCode || null,
        p_from_date: null,
        p_to_date: null,
        p_knowledge_date: null,
        p_entity_id: args.entityId || null,
        p_sections: [],
        ...(args.mine ? { p_mine: true } : {}),
      });
      if (error) throw error;
      const codes = planAttributeCodes(data as Row);
      const usage = codes.length > 0 ? await context.supabase.rpc('dq_attribute_usage', { p_attribute_codes: codes }) : { data: [], error: null };
      if (usage.error) throw usage.error;
      const groups = planGroups(data as Row, (usage.data as Row[] | null) || [], { entityIds: args.entityId ? [args.entityId] : null });
      return {
        groups: groups.slice(0, 40),
        totalGroups: groups.length,
        totalRecords: groups.reduce((sum, group) => sum + group.records, 0),
        defaultGroups: DEFAULT_GROUPS,
        maxGroups: MAX_GROUPS,
        costPerRun: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(roughCost),
      };
    },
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
        // The client's own reviewer agent is brought up to date with the tools the template now uses; a shared one is left alone.
        const own = ((agents.data as Row[] | null) || []).find((row) => row.agent_code === DQ_REVIEWER_AGENT.code && row.client_id === clientId);
        if (own) {
          const tools = [...new Set([...(Array.isArray(own.tool_names) ? own.tool_names : []), ...DQ_REVIEWER_AGENT.toolNames])];
          if (tools.length !== (own.tool_names || []).length) {
            const updated = await context.supabase.rpc('agent_save', {
              p_id: own.id, p_client_id: clientId, p_code: own.agent_code, p_name: own.agent_name, p_description: own.description,
              p_charter: own.charter, p_activities: own.activity_codes || [], p_domains: own.domain_codes || [], p_tools: tools, p_is_active: own.is_active !== false,
            });
            if (updated.error) throw updated.error;
          }
        } else if (!hasReviewerAgent((agents.data as Row[] | null) || [], clientId)) {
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

    /**
     * Starts a review of what is on screen. When an open review already covers
     * the same records it is returned instead, unless force is set.
     */
    askDqReviewer: async (_: unknown, args: { filters: Row; groups?: string[] | null; focus?: string | null; force?: boolean | null }, context: Context) => {
      const current = await readReviewer(context);
      if (!current.workflowId || !current.ready) return { run: null, existing: null, errors: [{ field: null, message: 'Set up the reviewer first.', code: 'VALIDATION' }] };
      const filters = args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters) ? args.filters : {};
      const groups = (args.groups || []).map(String).filter(Boolean).slice(0, MAX_GROUPS);
      const covering = args.force ? null : coveringRun(current.runs, filters, current.inputs, groups);
      if (covering) return { run: null, existing: covering, errors: [] };
      const { data, error } = await context.supabase.rpc('workflow_run_start', {
        p_workflow_id: current.workflowId,
        p_client_id: current.clientId,
        p_input: { filters, ...(groups.length > 0 ? { groups } : {}), ...(args.focus ? { focus: String(args.focus).slice(0, 500) } : {}) },
        p_version: null,
      });
      if (error) return { run: null, existing: null, errors: [failure(error, 'START_FAILED')] };
      return { run: { id: String(data) }, existing: null, errors: [] };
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

    decideDqRuleSuggestion: async (_: unknown, args: { id: string; outcome: string; note?: string | null; scope?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_suggestion_decide', {
        p_id: args.id, p_outcome: args.outcome, p_note: args.note || null, p_for: args.scope === 'CLIENT' ? 'CLIENT' : 'SHARED',
      });
      if (error) return { suggestion: null, errors: [failure(error, 'DECIDE_FAILED')] };
      return { suggestion: mapSuggestion(data as Row), errors: [] };
    },
  },
};
