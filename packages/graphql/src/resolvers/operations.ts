import type { Context } from '../context';
import { loadOperationsBook } from '../lib/operations-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const operationsResolvers = {
  Query: {
    operationsBook: async (_: unknown, args: { fundIds?: string[] | null } & Dates, context: Context) =>
      loadOperationsBook(context.supabase, args),
  },
};
