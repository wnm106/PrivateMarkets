import type { Context } from '../context';
import { loadInvestorPipeline, loadInvestorSurface } from '../lib/investor-surface';
import { loadInvestorCampaigns } from '../lib/investor-campaigns';
import { loadInvestorWaterfall } from '../lib/investor-waterfall';
import { loadInvestorKyc } from '../lib/kyc';
import { loadKycRegister } from '../lib/kyc-register';
import { hitReview, loadKycQueue, SCREENING_FEED_MAPS } from '../lib/kyc-screening';
import {
  ADMIN_REPORT_CODE, AML_REVIEW_CODE, KYC_AGENTS, KYC_REFRESH_CODE, KYC_REVIEW_CODE,
  SCREENING_REVIEW_CODE, SCREENING_REVIEWER_AGENT, WORKFLOW_TEMPLATES,
} from '../lib/workflow-templates';
import { callerClientId } from './jobs';

type Row = Record<string, unknown>;

/** Every workflow the KYC pages run, and the agents they name. Set up together, per client. */
const KYC_WORKFLOW_CODES = [SCREENING_REVIEW_CODE, KYC_REVIEW_CODE, KYC_REFRESH_CODE, AML_REVIEW_CODE, ADMIN_REPORT_CODE];
const KYC_SETUP_AGENTS = [SCREENING_REVIEWER_AGENT, ...KYC_AGENTS];

/** Whether the client has every KYC agent and a published copy of every KYC workflow. */
async function screeningSetup(context: Context) {
  const clientId = await callerClientId(context);
  if (!clientId) return { clientId: null, ready: false, workflowId: null, hasAgent: false, amlWorkflowId: null, missing: [] as string[] };
  const [list, agents] = await Promise.all([
    context.supabase.rpc('workflow_list', {}),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
  ]);
  if (list.error) throw list.error;
  const workflows = ((list.data as Row[] | null) || []).filter((row) => row.client_id === clientId && row.published_version);
  const workflowId = (code: string) => {
    const row = workflows.find((one) => one.workflow_code === code);
    return row ? String(row.id) : null;
  };
  const agentRows = agents.error ? [] : ((agents.data as Row[] | null) || []).filter((row) => row.client_id == null || row.client_id === clientId);
  const missingAgents = KYC_SETUP_AGENTS.filter((agent) => !agentRows.some((row) => row.agent_code === agent.code)).map((agent) => agent.name);
  const missingWorkflows = KYC_WORKFLOW_CODES.filter((code) => !workflowId(code))
    .map((code) => WORKFLOW_TEMPLATES.find((row) => row.code === code)?.name || code);
  const missing = [...missingWorkflows, ...missingAgents];
  return {
    clientId,
    ready: missing.length === 0,
    workflowId: workflowId(SCREENING_REVIEW_CODE),
    amlWorkflowId: workflowId(AML_REVIEW_CODE),
    hasAgent: !missingAgents.length,
    missing,
  };
}

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

const failure = (field: string, error: unknown, fallback: string) => ({
  errors: [{ field, message: error instanceof Error ? error.message : fallback, code: 'INVESTOR_SURFACE' }],
});

export const investorSurfaceResolvers = {
  Query: {
    investorPipeline: async (_: unknown, args: Dates, context: Context) => {
      try {
        return { pipeline: await loadInvestorPipeline(context.supabase, args.asOfDate, args.knowledgeDate), errors: [] };
      } catch (error) {
        return { pipeline: null, ...failure('investorPipeline', error, 'Could not load the investors') };
      }
    },
    investorSurface: async (_: unknown, args: Dates & { investorId: string }, context: Context) => {
      try {
        return { investor: await loadInvestorSurface(context.supabase, args.investorId, args.asOfDate, args.knowledgeDate), errors: [] };
      } catch (error) {
        return { investor: null, ...failure('investorId', error, 'Could not load the investor') };
      }
    },
    // Errors come back as { error } so the tab can say what failed while the other tabs draw.
    investorCampaigns: async (_: unknown, args: Dates & { investorId: string }, context: Context) => {
      try {
        return { campaigns: await loadInvestorCampaigns(context.supabase, args.investorId, args.asOfDate, args.knowledgeDate), error: null };
      } catch (error) {
        return { campaigns: null, error: error instanceof Error ? error.message : 'Could not load the investor\'s campaigns' };
      }
    },
    investorWaterfall: async (_: unknown, args: Dates & { investorId: string }, context: Context) => {
      try {
        return { waterfall: await loadInvestorWaterfall(context.supabase, args.investorId, args.asOfDate, args.knowledgeDate), error: null };
      } catch (error) {
        return { waterfall: null, error: error instanceof Error ? error.message : 'Could not run the investor\'s waterfall' };
      }
    },
    investorKyc: async (_: unknown, args: Dates & { investorId: string }, context: Context) => {
      try {
        return { kyc: await loadInvestorKyc(context.supabase, args.investorId, args.asOfDate, args.knowledgeDate), errors: [] };
      } catch (error) {
        return { kyc: null, ...failure('investorId', error, 'Could not load the investor\'s KYC') };
      }
    },
    kycReviewQueue: async (_: unknown, args: Dates, context: Context) => {
      try {
        return { queue: await loadKycQueue(context.supabase, args.asOfDate, args.knowledgeDate), errors: [] };
      } catch (error) {
        return { queue: null, ...failure('kycReviewQueue', error, 'Could not load the review queue') };
      }
    },
    kycRegister: async (_: unknown, args: Dates, context: Context) => {
      try {
        return { register: await loadKycRegister(context.supabase, args.asOfDate, args.knowledgeDate), errors: [] };
      } catch (error) {
        return { register: null, ...failure('kycRegister', error, 'Could not load the KYC register') };
      }
    },
    kycHitReview: async (_: unknown, args: Dates & { hitId: string }, context: Context) => {
      try {
        const found = await hitReview(context.supabase, args.hitId, args.asOfDate, args.knowledgeDate);
        return {
          hitReview: {
            plan: found.plan,
            workflowReady: found.workflowReady,
            review: found.review && {
              ...found.review,
              proposedDisposition: found.review.proposed?.disposition ?? null,
              proposedReason: found.review.proposed?.reason ?? null,
              confidence: found.review.proposed?.confidence ?? null,
            },
          },
          errors: [],
        };
      } catch (error) {
        return { hitReview: null, ...failure('hitId', error, 'Could not read the hit') };
      }
    },
    kycWorkflowSetup: async (_: unknown, __: unknown, context: Context) => {
      const { ready, missing, amlWorkflowId, workflowId } = await screeningSetup(context);
      return { ready, missing, screeningReady: !!workflowId, amlReady: !!amlWorkflowId };
    },
    screeningFeedMaps: () => Object.values(SCREENING_FEED_MAPS).map(({ provider, label, confirmed, reads }) => ({ provider, label, confirmed, reads })),
  },
  Mutation: {
    setUpScreeningReview: async (_: unknown, __: unknown, context: Context) => {
      const current = await screeningSetup(context);
      if (!current.clientId) throw new Error('Open one client first: the KYC workflows are set up for a client.');
      const agents = await context.supabase.rpc('agents_list', { p_client_id: current.clientId });
      if (agents.error) throw agents.error;
      const agentRows = ((agents.data as Row[] | null) || []).filter((row) => row.client_id == null || row.client_id === current.clientId);
      for (const agent of KYC_SETUP_AGENTS) {
        if (agentRows.some((row) => row.agent_code === agent.code)) continue;
        const saved = await context.supabase.rpc('agent_save', {
          p_id: null, p_client_id: current.clientId, p_code: agent.code, p_name: agent.name,
          p_description: agent.description, p_charter: agent.charter,
          p_activities: [], p_domains: [], p_tools: agent.toolNames, p_is_active: true,
        });
        if (saved.error) throw saved.error;
      }
      const list = await context.supabase.rpc('workflow_list', {});
      if (list.error) throw list.error;
      for (const code of KYC_WORKFLOW_CODES) {
        const template = WORKFLOW_TEMPLATES.find((row) => row.code === code);
        if (!template) throw new Error(`The ${code} workflow template is missing.`);
        const existing = ((list.data as Row[] | null) || []).find((row) => row.workflow_code === code && row.client_id === current.clientId);
        const saved = await context.supabase.rpc('workflow_save', {
          p_id: existing?.id || null, p_client_id: current.clientId, p_code: template.code, p_name: template.name, p_description: template.description,
          p_graph: template.graph, p_change_note: existing ? `Updated from the ${template.name} template` : 'Set up from the investor KYC pages',
        });
        if (saved.error) throw saved.error;
        const row = saved.data as Row;
        const published = await context.supabase.rpc('workflow_publish', { p_id: row.id, p_version: row.latest_version });
        if (published.error) throw published.error;
      }
      return screeningSetup(context);
    },
    startAmlAlertReview: async (_: unknown, args: { alertIds: string[] }, context: Context) => {
      const current = await screeningSetup(context);
      if (!current.amlWorkflowId) throw new Error('Set up the KYC workflows first.');
      const alertIds = (args.alertIds || []).map(String).filter(Boolean);
      if (!alertIds.length) throw new Error('Say which AML alerts to review.');
      const { data, error } = await context.supabase.rpc('workflow_run_start', {
        p_workflow_id: current.amlWorkflowId, p_client_id: current.clientId, p_input: { alertIds }, p_version: null,
      });
      if (error) throw error;
      return { runId: String(data) };
    },
    startScreeningReview: async (_: unknown, args: { resultIds?: string[] | null; hitIds?: string[] | null }, context: Context) => {
      const current = await screeningSetup(context);
      if (!current.workflowId) throw new Error('Set up the Screening alert review first.');
      const resultIds = (args.resultIds || []).map(String).filter(Boolean);
      const hitIds = (args.hitIds || []).map(String).filter(Boolean);
      if (!resultIds.length && !hitIds.length) throw new Error('Say which screening results or hits to review.');
      const { data, error } = await context.supabase.rpc('workflow_run_start', {
        p_workflow_id: current.workflowId, p_client_id: current.clientId,
        p_input: { resultIds, ...(hitIds.length ? { hitIds } : {}) }, p_version: null,
      });
      if (error) throw error;
      return { runId: String(data) };
    },
  },
};
