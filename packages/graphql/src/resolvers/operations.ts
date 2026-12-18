import type { Context } from '../context';
import { clientWarmList, keptAppAnswer, keptOperations, keptTokens, setClientWarm } from '../lib/kept-app';
import { loadOperationsBook } from '../lib/operations-store';
import { surfaceHandoffs } from './surface';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const operationsResolvers = {
  Query: {
    keptTokens: async (_: unknown, args: { questions: string[] }, context: Context) => keptTokens(context.supabase, args.questions),
    keptOperations: async (_: unknown, __: unknown, context: Context) => keptOperations(context.supabase),
    clientWarmList: async (_: unknown, args: { clientId: string }, context: Context) => clientWarmList(context.supabase, args.clientId),
    operationsBook: async (_: unknown, args: { fundIds?: string[] | null } & Dates, context: Context) =>
      // Kept until anything it reads changes (OPERATIONS_BOOK in kept.questions).
      keptAppAnswer(
        context,
        'OPERATIONS_BOOK',
        { fundIds: args.fundIds ? [...args.fundIds].sort() : null, asOfDate: args.asOfDate ?? null, knowledgeDate: args.knowledgeDate ?? null },
        () =>
          // The fund surface's handoffs put a fund with no Structure (a CLO fund, say) in its category, as the Funds list does.
          loadOperationsBook(context.supabase, { ...args, handoffs: surfaceHandoffs(context, 'FUND_SURFACE').catch(() => []) }),
      ),
  },
  Mutation: {
    setClientWarm: async (_: unknown, args: { clientId: string; question: string; warm?: boolean | null }, context: Context) => {
      try {
        await setClientWarm(context.supabase, args.clientId, args.question, args.warm ?? null);
        return { success: true, errors: [] };
      } catch (error: any) {
        return { success: false, errors: [{ field: 'general', message: error?.message || 'Could not save.', code: 'WARM_FAILED' }] };
      }
    },
  },
};
