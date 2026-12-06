import type { Context } from '../context';
import { loadBdcBook } from '../lib/bdc-book-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const bdcResolvers = {
  Query: {
    bdcBook: async (_: unknown, args: { fundId: string } & Dates, context: Context) =>
      loadBdcBook(context.supabase, args),
  },
};
