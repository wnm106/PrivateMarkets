import type { Context } from '../context';
import { loadAbsStructure } from '../lib/abs-structure-store';
import { loadCollateralPool } from '../lib/collateral-pool-store';
import { loadSecurityBook } from '../lib/security-book-store';
import { loadPeInvestment } from '../lib/pe-investment-store';
import { VALUATION_SOURCE_NAME, saveSecurityValuationMark } from '../lib/security-valuation-save';
import { loadSecurityValuation } from '../lib/security-valuation-store';
import { ManualOverrideError } from '../lib/source-write';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const securityBookResolvers = {
  Query: {
    securityBook: async (_: unknown, args: { securityId: string; assetClass?: string | null } & Dates, context: Context) =>
      loadSecurityBook(context.supabase, args),
    securityValuation: async (_: unknown, args: { securityId: string; assetClass?: string | null; assumptions?: Record<string, unknown> | null } & Dates, context: Context) =>
      loadSecurityValuation(context.supabase, args),
    // A class of an asset-backed vehicle: its collateral projected and stepped down the note stack. Nothing is saved.
    absStructure: async (_: unknown, args: { securityId: string; assumptions?: Record<string, unknown> | null } & Dates, context: Context) =>
      loadAbsStructure(context.supabase, args),
    // A deal's collateral records (a loan tape, leases, receivable pools) with their values, for its Collateral tab. Nothing is saved.
    collateralPool: async (_: unknown, args: { dealId: string } & Dates, context: Context) =>
      loadCollateralPool(context.supabase, args),
    // A private equity investment: the company's cap table, the waterfall, and its plan stepped into equity cash flows. Nothing is saved.
    peInvestment: async (_: unknown, args: { securityId?: string | null; dealId?: string | null; scenario?: Record<string, unknown> | null } & Dates, context: Context) =>
      loadPeInvestment(context.supabase, args),
  },
  Mutation: {
    // The model's figure written as Valuation Model values on the security and its positions; the source preference decides the mark.
    saveSecurityValuationMark: async (_: unknown, args: { securityId: string; assetClass?: string | null; assumptions?: Record<string, unknown> | null } & Dates, context: Context) => {
      try {
        return await saveSecurityValuationMark(context.supabase, args);
      } catch (error) {
        if (error instanceof ManualOverrideError) return { ok: false, reason: error.message, source: VALUATION_SOURCE_NAME, asOfDate: null, writes: [] };
        throw error;
      }
    },
  },
};
