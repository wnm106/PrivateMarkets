import type { Context } from '../context';
import { loadInvestorPipeline, loadInvestorSurface } from '../lib/investor-surface';
import { loadInvestorKyc } from '../lib/kyc';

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
  },
};
