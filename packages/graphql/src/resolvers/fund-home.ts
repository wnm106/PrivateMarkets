import type { Context } from '../context';
import { loadFundHome } from '../lib/fund-home-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const fundHomeResolvers = {
  Query: {
    fundHome: async (_: unknown, args: { fundId: string } & Dates, context: Context) =>
      loadFundHome(context.supabase, args),
  },
};
