import type { Context } from '../context';
import { loadOperationsBook } from '../lib/operations-store';
import { surfaceHandoffs } from './surface';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const operationsResolvers = {
  Query: {
    operationsBook: async (_: unknown, args: { fundIds?: string[] | null } & Dates, context: Context) =>
      // The fund surface's handoffs put a fund with no Structure (a CLO fund, say) in its category, as the Funds list does.
      loadOperationsBook(context.supabase, { ...args, handoffs: surfaceHandoffs(context, 'FUND_SURFACE').catch(() => []) }),
  },
};
