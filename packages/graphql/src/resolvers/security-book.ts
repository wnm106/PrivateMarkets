import type { Context } from '../context';
import { loadSecurityBook } from '../lib/security-book-store';
import { loadSecurityValuation } from '../lib/security-valuation-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const securityBookResolvers = {
  Query: {
    securityBook: async (_: unknown, args: { securityId: string; assetClass?: string | null } & Dates, context: Context) =>
      loadSecurityBook(context.supabase, args),
    securityValuation: async (_: unknown, args: { securityId: string; assetClass?: string | null; assumptions?: Record<string, unknown> | null } & Dates, context: Context) =>
      loadSecurityValuation(context.supabase, args),
  },
};
