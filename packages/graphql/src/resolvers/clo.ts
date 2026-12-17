import type { Context } from '../context';
import { chooseMatrixPoint, loadCloBook, loadCloDrift, loadCloOpportunities } from '../lib/clo-book-store';
import { loadCloHypo, type HypoTradeInput } from '../lib/clo-hypo-store';
import { deleteCloHypo, fundClientId, listCloHypos, saveCloHypo } from '../lib/clo-hypo-saved';
import { resolveEntityClientId } from './schema-scope';
import { loadCloModel, reshapeCloModel, saveCloModelBaseline, type TargetChange } from '../lib/clo-model-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

export const cloResolvers = {
  Query: {
    cloBook: async (_: unknown, args: { fundIds: string[] } & Dates, context: Context) =>
      loadCloBook(context.supabase, args),
    cloDrift: async (_: unknown, args: { fundId: string; quarters?: number | null } & Dates, context: Context) =>
      loadCloDrift(context.supabase, args),
    cloOpportunities: async (_: unknown, args: { fundId: string; limit?: number | null } & Dates, context: Context) =>
      loadCloOpportunities(context.supabase, args),
    cloHypo: async (_: unknown, args: { fundId: string; trades: HypoTradeInput[] } & Dates, context: Context) =>
      loadCloHypo(context.supabase, args),
    cloHypos: async (_: unknown, args: { fundId: string }, context: Context) =>
      listCloHypos(context.supabase, args.fundId),
    cloModel: async (_: unknown, args: { fundId: string; baselineId?: string | null } & Dates, context: Context) =>
      loadCloModel(context.supabase, args),
  },
  Mutation: {
    cloSaveHypo: async (_: unknown, args: { fundId: string; hypoId?: string | null; name?: string | null; trades?: unknown }, context: Context) => {
      const clientId = await resolveEntityClientId(context, await fundClientId(context.supabase, args.fundId));
      const userId = context.user?.id ?? null;
      let userName: string | null = context.user?.email ?? null;
      if (userId) {
        const { data } = await context.supabase.schema('tenancy').from('profiles').select('display_name').eq('id', userId).maybeSingle();
        userName = (data as { display_name?: string | null } | null)?.display_name || userName;
      }
      return saveCloHypo(context.supabase, { ...args, userId, userName, clientId });
    },
    cloDeleteHypo: async (_: unknown, args: { hypoId: string }, context: Context) =>
      deleteCloHypo(context.supabase, args.hypoId),
    cloChooseMatrixPoint: async (_: unknown, args: { fundId: string; diversity: number; spreadBps: number; effectiveDate: string; reason: string }, context: Context) =>
      chooseMatrixPoint(context.supabase, args),
    cloReshapeModel: async (_: unknown, args: { fundId: string; changes: TargetChange[]; effectiveDate: string; reason: string; reasonCode?: string | null }, context: Context) =>
      reshapeCloModel(context.supabase, args),
    cloSaveModelBaseline: async (_: unknown, args: { fundId: string; label: string; asOfDate: string }, context: Context) =>
      saveCloModelBaseline(context.supabase, args),
  },
};
