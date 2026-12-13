import type { Context } from '../context';
import { backtestRule, candidateFrom, decideCashRule, listCashRules, loadBreakPlan, proposeCashRule, type RuleAction } from '../lib/cash-rule-store';
import { today } from '../lib/rec-actions';
import { CASH_RULE_FINDER_AGENT, CASH_RULE_REVIEW_WORKFLOW_CODE, FILTERS_EXAMPLE, WORKFLOW_TEMPLATES } from '../lib/workflow-templates';
import { callerClientId } from './jobs';

/**
 * The cash rule finder on the Operations hub's Match rules tab (docs/CASH_RULES.md). Reads and changes go
 * through cash-rule-store, the same functions the agent's tools call; who may approve is decided there.
 */

type Row = Record<string, any>;

const RUNS_SHOWN = 5;
const ACTIONS: RuleAction[] = ['APPROVE', 'REJECT', 'TURN_ON', 'TURN_OFF', 'RETIRE'];

function finderWorkflow(rows: Row[], clientId: string | null): Row | null {
  return rows.find((row) => row.workflow_code === CASH_RULE_REVIEW_WORKFLOW_CODE && row.client_id === clientId) ?? null;
}

async function readFinder(context: Context) {
  const clientId = await callerClientId(context);
  const [workflows, agents] = await Promise.all([
    context.supabase.rpc('workflow_list', {}),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
  ]);
  const workflow = workflows.error ? null : finderWorkflow((workflows.data as Row[] | null) || [], clientId);
  let runs: Array<{ id: string; status: string; startedAt: string | null; finishedAt: string | null; summary: string | null }> = [];
  if (workflow) {
    const list = await context.supabase.rpc('workflow_runs_list', { p_workflow_id: workflow.id, p_status: null, p_limit: RUNS_SHOWN });
    runs = list.error ? [] : ((list.data as Row[] | null) || []).map((row) => ({
      id: String(row.id),
      status: String(row.status || ''),
      startedAt: row.started_at ?? row.created_at ?? null,
      finishedAt: row.finished_at ?? row.completed_at ?? null,
      summary: typeof row.summary === 'string' ? row.summary : null,
    }));
  }
  const hasAgent = agents.error ? false : ((agents.data as Row[] | null) || []).some((row) => row.agent_code === CASH_RULE_FINDER_AGENT.code && (row.client_id == null || row.client_id === clientId));
  return {
    clientId,
    ready: Boolean(workflow?.published_version),
    workflowId: workflow?.id ?? null,
    canManage: workflow ? workflow.can_manage === true : null,
    hasAgent,
    runs,
  };
}

const scopeOf = (args: { fundIds?: string[] | null; periods?: number | null; asOfDate?: string | null; knowledgeDate?: string | null }) => ({
  fundIds: Array.isArray(args.fundIds) && args.fundIds.length ? args.fundIds.map(String) : null,
  periods: args.periods ?? null,
  asOf: args.asOfDate ?? null,
  knowledge: args.knowledgeDate ?? null,
});

export const cashRuleResolvers = {
  Query: {
    cashRules: (_: unknown, args: { fundId: string; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) =>
      listCashRules(context.supabase, args.fundId, args.asOfDate ?? null, args.knowledgeDate ?? null),
    cashBreakPlan: (_: unknown, args: { fundIds?: string[] | null; periods?: number | null; limit?: number | null; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) =>
      loadBreakPlan(context.supabase, { ...scopeOf(args), limit: args.limit ?? null }),
    backtestCashRule: (_: unknown, args: { rule: Row; fundIds?: string[] | null; periods?: number | null; asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) =>
      backtestRule(context.supabase, candidateFrom(args.rule && typeof args.rule === 'object' ? args.rule : {}), scopeOf(args)),
    cashRuleFinder: (_: unknown, __: unknown, context: Context) => readFinder(context),
  },
  Mutation: {
    proposeCashRule: (
      _: unknown,
      args: { fundId: string; ruleId?: string | null; rule: Row; backtestFundIds?: string[] | null; periods?: number | null; reason?: string | null; asOfDate?: string | null },
      context: Context,
    ) => proposeCashRule(context.supabase, {
      fundId: args.fundId,
      ruleId: args.ruleId ?? null,
      rule: args.rule && typeof args.rule === 'object' ? args.rule : {},
      backtestFundIds: args.backtestFundIds ?? null,
      periods: args.periods ?? null,
      reason: args.reason ?? null,
      madeBy: context.user?.email ?? null,
    }, args.asOfDate || today()),
    decideCashRule: (
      _: unknown,
      args: { fundId: string; ruleId: string; action: string; note?: string | null; firstPeriod?: string | null; asOfDate?: string | null },
      context: Context,
    ) => {
      const action = String(args.action || '').toUpperCase() as RuleAction;
      if (!ACTIONS.includes(action)) throw new Error(`action is one of ${ACTIONS.join(', ')}.`);
      return decideCashRule(context.supabase, { fundId: args.fundId, ruleId: args.ruleId, action, note: args.note ?? null, firstPeriod: args.firstPeriod ?? null }, args.asOfDate || today());
    },
    /** Creates the finder agent if the client has none, and saves and publishes the Cash rule review workflow from its template. */
    setUpCashRuleFinder: async (_: unknown, __: unknown, context: Context) => {
      const clientId = await callerClientId(context);
      if (!clientId) throw new Error('Open one client first: the rule finder is set up for a client.');
      const template = WORKFLOW_TEMPLATES.find((row) => row.code === CASH_RULE_REVIEW_WORKFLOW_CODE);
      if (!template) throw new Error('The Cash rule review template is missing.');
      const agents = await context.supabase.rpc('agents_list', { p_client_id: clientId });
      if (agents.error) throw agents.error;
      const own = ((agents.data as Row[] | null) || []).find((row) => row.agent_code === CASH_RULE_FINDER_AGENT.code && (row.client_id == null || row.client_id === clientId));
      if (!own) {
        const saved = await context.supabase.rpc('agent_save', {
          p_id: null, p_client_id: clientId, p_code: CASH_RULE_FINDER_AGENT.code, p_name: CASH_RULE_FINDER_AGENT.name,
          p_description: CASH_RULE_FINDER_AGENT.description, p_charter: CASH_RULE_FINDER_AGENT.charter,
          p_activities: [], p_domains: [], p_tools: CASH_RULE_FINDER_AGENT.toolNames, p_is_active: true,
        });
        if (saved.error) throw saved.error;
      }
      const list = await context.supabase.rpc('workflow_list', {});
      if (list.error) throw list.error;
      const existing = finderWorkflow((list.data as Row[] | null) || [], clientId);
      const saved = await context.supabase.rpc('workflow_save', {
        p_id: existing?.id || null, p_client_id: clientId, p_code: template.code, p_name: template.name, p_description: template.description,
        p_graph: template.graph, p_change_note: existing ? `Updated from the ${template.name} template` : 'Set up from the Match rules tab',
      });
      if (saved.error) throw saved.error;
      const row = saved.data as Row;
      const published = await context.supabase.rpc('workflow_publish', { p_id: row.id, p_version: row.latest_version });
      if (published.error) throw published.error;
      return readFinder(context);
    },
    /** Starts a Cash rule review on the funds named (none: every fund with a bank account), as the signed-in person. */
    askCashRuleFinder: async (_: unknown, args: { fundIds?: string[] | null; periods?: number | null; focus?: string | null }, context: Context) => {
      const current = await readFinder(context);
      if (!current.workflowId || !current.ready) throw new Error('Set up the rule finder first.');
      const fundIds = (args.fundIds || []).map(String).filter(Boolean);
      const { data, error } = await context.supabase.rpc('workflow_run_start', {
        p_workflow_id: current.workflowId,
        p_client_id: current.clientId,
        p_input: {
          filters: { ...FILTERS_EXAMPLE, domainCode: 'FUND', ...(fundIds.length ? { entityIds: fundIds } : {}) },
          ...(args.periods ? { periods: Math.max(1, Math.min(6, Math.floor(args.periods))) } : {}),
          ...(args.focus ? { focus: String(args.focus).slice(0, 500) } : {}),
        },
        p_version: null,
      });
      if (error) throw error;
      return { runId: String(data) };
    },
  },
};
