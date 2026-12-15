import type { Context } from '../context';
import { loadInvestorPipeline, loadInvestorSurface } from '../lib/investor-surface';
import { loadInvestorKyc } from '../lib/kyc';
import { hitReview, loadKycQueue, SCREENING_FEED_MAPS, screeningReviewWorkflow } from '../lib/kyc-screening';
import { SCREENING_REVIEW_CODE, SCREENING_REVIEWER_AGENT, WORKFLOW_TEMPLATES } from '../lib/workflow-templates';
import { callerClientId } from './jobs';

type Row = Record<string, unknown>;

/** Whether the client has the screening reviewer and a published Screening alert review. */
async function screeningSetup(context: Context) {
  const clientId = await callerClientId(context);
  if (!clientId) return { clientId: null, ready: false, workflowId: null, hasAgent: false };
  const [workflow, agents] = await Promise.all([
    screeningReviewWorkflow(context.supabase, clientId),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
  ]);
  const hasAgent = !agents.error && ((agents.data as Row[] | null) || []).some((row) => row.agent_code === SCREENING_REVIEWER_AGENT.code && (row.client_id == null || row.client_id === clientId));
  return { clientId, ready: !!workflow && hasAgent, workflowId: workflow?.id ?? null, hasAgent };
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
    screeningFeedMaps: () => Object.values(SCREENING_FEED_MAPS).map(({ provider, label, confirmed, reads }) => ({ provider, label, confirmed, reads })),
  },
  Mutation: {
    setUpScreeningReview: async (_: unknown, __: unknown, context: Context) => {
      const current = await screeningSetup(context);
      if (!current.clientId) throw new Error('Open one client first: the screening review is set up for a client.');
      const template = WORKFLOW_TEMPLATES.find((row) => row.code === SCREENING_REVIEW_CODE);
      if (!template) throw new Error('The Screening alert review template is missing.');
      if (!current.hasAgent) {
        const saved = await context.supabase.rpc('agent_save', {
          p_id: null, p_client_id: current.clientId, p_code: SCREENING_REVIEWER_AGENT.code, p_name: SCREENING_REVIEWER_AGENT.name,
          p_description: SCREENING_REVIEWER_AGENT.description, p_charter: SCREENING_REVIEWER_AGENT.charter,
          p_activities: [], p_domains: [], p_tools: SCREENING_REVIEWER_AGENT.toolNames, p_is_active: true,
        });
        if (saved.error) throw saved.error;
      }
      const list = await context.supabase.rpc('workflow_list', {});
      if (list.error) throw list.error;
      const existing = ((list.data as Row[] | null) || []).find((row) => row.workflow_code === SCREENING_REVIEW_CODE && row.client_id === current.clientId);
      const saved = await context.supabase.rpc('workflow_save', {
        p_id: existing?.id || null, p_client_id: current.clientId, p_code: template.code, p_name: template.name, p_description: template.description,
        p_graph: template.graph, p_change_note: existing ? `Updated from the ${template.name} template` : 'Set up from the investor Review queue',
      });
      if (saved.error) throw saved.error;
      const row = saved.data as Row;
      const published = await context.supabase.rpc('workflow_publish', { p_id: row.id, p_version: row.latest_version });
      if (published.error) throw published.error;
      return screeningSetup(context);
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
