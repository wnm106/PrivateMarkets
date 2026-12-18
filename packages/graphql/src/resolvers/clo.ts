import type { Context } from '../context';
import { chooseMatrixPoint, loadCloBook, loadCloDrift, loadCloOpportunities } from '../lib/clo-book-store';
import { loadCloHypo, searchCloSecurities, type HypoTradeInput } from '../lib/clo-hypo-store';
import { deleteCloHypo, fundClientId, listCloHypos, saveCloHypo } from '../lib/clo-hypo-saved';
import { clearPortfolioOverride, listOverrideAttributes, listPortfolioOverrides, setPortfolioOverride } from '../lib/portfolio-overrides';
import { asOfDate } from '../lib/fund-surface';
import { knowledgeInstant } from '../lib/temporal-attributes';
import { resolveEntityClientId } from './schema-scope';
import { loadCloModel, reshapeCloModel, saveCloModelBaseline, type TargetChange } from '../lib/clo-model-store';

type Dates = { asOfDate?: string | null; knowledgeDate?: string | null };

/** Who is signed in, as a person's name: the profile's display name, else their sign-in. */
async function userName(context: Context): Promise<string | null> {
  const userId = context.user?.id ?? null;
  let name: string | null = context.user?.email ?? null;
  if (userId) {
    const { data } = await context.supabase.schema('tenancy').from('profiles').select('display_name').eq('id', userId).maybeSingle();
    name = (data as { display_name?: string | null } | null)?.display_name || name;
  }
  return name;
}

/** The attributes a manager may override, and this CLO's overrides in force at the user's dates. */
async function cloOverrides(context: Context, fundId: string, dates: Dates) {
  const asOf = asOfDate(dates.asOfDate);
  const knowledge = knowledgeInstant(dates.knowledgeDate);
  const [attributes, overrides] = await Promise.all([
    listOverrideAttributes(context.supabase),
    listPortfolioOverrides(context.supabase, fundId, asOf, knowledge),
  ]);
  return { fundId, asOfDate: asOf, knowledgeDate: knowledge, attributes, overrides };
}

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
    cloHypoSecurities: async (_: unknown, args: { fundId: string; query: string } & Dates, context: Context) =>
      searchCloSecurities(context.supabase, args),
    cloHypos: async (_: unknown, args: { fundId: string }, context: Context) =>
      listCloHypos(context.supabase, args.fundId),
    cloModel: async (_: unknown, args: { fundId: string; baselineId?: string | null } & Dates, context: Context) =>
      loadCloModel(context.supabase, args),
    cloOverrides: async (_: unknown, args: { fundId: string } & Dates, context: Context) => cloOverrides(context, args.fundId, args),
  },
  Mutation: {
    cloSaveHypo: async (_: unknown, args: { fundId: string; hypoId?: string | null; name?: string | null; trades?: unknown }, context: Context) => {
      const clientId = await resolveEntityClientId(context, await fundClientId(context.supabase, args.fundId));
      return saveCloHypo(context.supabase, { ...args, userId: context.user?.id ?? null, userName: await userName(context), clientId });
    },
    cloDeleteHypo: async (_: unknown, args: { hypoId: string }, context: Context) =>
      deleteCloHypo(context.supabase, args.hypoId),
    cloSetOverride: async (_: unknown, args: { fundId: string; entityId: string; attributeCode: string; value: string; reason: string; validFrom: string } & Dates, context: Context) => {
      await setPortfolioOverride(context.supabase, { ...args, byName: await userName(context) });
      return cloOverrides(context, args.fundId, args);
    },
    cloClearOverride: async (_: unknown, args: { fundId: string; entityId: string; attributeCode: string; from: string } & Dates, context: Context) => {
      await clearPortfolioOverride(context.supabase, { ...args, byName: await userName(context) });
      return cloOverrides(context, args.fundId, args);
    },
    cloChooseMatrixPoint: async (_: unknown, args: { fundId: string; diversity: number; spreadBps: number; effectiveDate: string; reason: string }, context: Context) =>
      chooseMatrixPoint(context.supabase, args),
    cloReshapeModel: async (_: unknown, args: { fundId: string; changes: TargetChange[]; effectiveDate: string; reason: string; reasonCode?: string | null }, context: Context) =>
      reshapeCloModel(context.supabase, args),
    cloSaveModelBaseline: async (_: unknown, args: { fundId: string; label: string; asOfDate: string }, context: Context) =>
      saveCloModelBaseline(context.supabase, args),
  },
};
